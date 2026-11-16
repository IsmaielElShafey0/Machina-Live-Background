// Shared "acting" layer. Turns audio + cursor into the expressive state every character uses, so all
// scenes sing, blink, nod, look around, breathe, fall asleep and wake up the same way. Scenes only
// map these values onto their own rig.
//
// All angles are radians, all levels 0..1 unless noted.

import { KickEnvelope } from './glow.js';
import { random } from './random.js';

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const clamp1 = (v) => Math.min(1, Math.max(-1, v));
const damp = (a, b, lambda, dt) => a + (b - a) * (1 - Math.exp(-lambda * dt));
// Share of the lip-sync signal that reaches the mouth: every character opens a little less than the
// full voice range, at every audio sensitivity.
const MOUTH_RANGE = 0.85;
const smooth = (e0, e1, x) => {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};
// The nod spring, as the per-frame step it used to be integrated with behaved at 60 fps (stiffness
// 90, damping 11 on paper): decay rate and ringing frequency in rad/s. Solved exactly below, so the
// nod is the same at any frame rate.
const NOD_DECAY = 6.075;
const NOD_FREQ = 7.93;
// A blink: the lids drop fast, stay shut, open slower (seconds).
const BLINK_CLOSE = 0.055;
const BLINK_SHUT = 0.035;
const BLINK_OPEN = 0.12;

export class Performer {
  constructor() {
    this.t = 0;

    // --- state
    this.sleep = 0; // 1 after ~20 s of silence (standby), eases back on sound
    this.canSleep = true; // the user can turn standby off (settings: allowSleep)
    this.sleepAfter = 20; // seconds of silence before standby (settings: sleepAfter)
    this.awake = 1; // 1 - sleep
    this.wake = 0; // flashes to 1 when waking up, decays over ~0.8 s
    this.dim = 1; // global glow multiplier (1 awake, 0.4 asleep)
    this.groove = 0; // running average of beat activity
    this.happy = 0; // 0 talking/neutral … 1 grooving to a steady beat
    this.breath = 0.5; // lung fill: slow cycle at rest, spent while singing, snatched back between phrases
    this.breathe = 0; // the same as -1..1 (breath * 2 - 1), for chest and shoulders
    this.intensity = 1; // the user's beat-flash intensity (settings: intensity); scales the beat terms of the glow buses

    // --- beat
    this.beatHit = false; // true on the frame a kick lands
    this.kick = new KickEnvelope(); // shared beat-flash envelope, updated here every frame
    this.bar = 0; // beat of the bar the nearest kick belongs to, 0..3
    this.barHit = false; // true on the frame of a bar's first kick
    this.phrase = false; // true on the frame every fourth bar starts (16 kicks), and on a drop

    // --- head
    this.nod = 0; // spring displacement; ~±1, multiply by ~0.1 rad
    this.look = { x: 0, y: 0 }; // smoothed gaze target, -1..1 (x right, y down): what the head follows
    this.lookActive = false; // true while the real cursor drives the gaze
    this.eye = { x: 0, y: 0 }; // where the eyes point, -1..1: they jump there in saccades, ahead of look
    this.yaw = 0; // ready-to-use head rotation (includes idle, sway, sleep droop)
    this.pitch = 0; // positive = look down
    this.roll = 0;

    // --- face
    this.jaw = 0; // mouth opening
    this.mouth = { open: 0, wide: 0, round: 0 }; // viseme blend: wide = "ee/s", round = "oo/oh"
    this.blink = 1; // 1 open … 0 closed (blink only)
    this.eyeOpen = 1; // blink × sleepiness × squint while singing (+ wake pop)
    this.sing = 0; // singing right now (holds through the gaps between syllables)
    this.effort = 0; // a loud passage being pushed out: squeeze the eyes, lean into it
    this.brow = 0; // -1 knitted … +1 raised
    this.smile = 0;

    // --- glow buses (multipliers for emissive materials; already include dim)
    this.glow = { trim: 1, core: 1, mouth: 0.25, mid: 1, high: 1, blink: 0.35 };

    this._nodVel = 0;
    this._lastBeat = -1;
    this._beatCount = 0;
    this._kickBar = -1; // bar position of the last kick
    this._bars = 0;
    this._drop = 0;
    this._glance = { x: 0, y: 0 };
    this._glanceTimer = 3;
    this._blinkTimer = 2.5;
    this._blinkT = -1; // seconds into the current blink, -1 between blinks
    this._blinkShut = false; // the lids have been drawn closed for a frame
    this._blinkTwice = false;
    this._sinceBlink = 9;
    this._eyeFrom = { x: 0, y: 0 }; // the saccade in flight (or last flown)
    this._eyeTo = { x: 0, y: 0 };
    this._eyeT = 1;
    this._eyeTime = 0.05;
    this._eyeRest = 0; // seconds before the eyes may jump again
    this._fix = { x: 0, y: 0 }; // where around the idle glance the eyes rest right now
    this._fixTimer = 1;
    this._flick = { x: 0, y: 0 }; // micro-saccade
    this._flickTimer = 0.5;
    this._quiet = 9; // seconds since the mouth last moved
    this._sungFor = 0;
    this._heldFor = 0;
    this._lung = 0; // breathing phase, radians
    this._gasp = false;
    this._sway = 0; // groove sway phase, radians
    this._swayBpm = 124;
  }

  update(dt, t, audio, input) {
    this.t = t;
    const confidence = audio.tempoConfidence;
    const locked = confidence > 0.4;
    const drop = audio.drop;

    // sleep / wake
    const sleepTarget = this.canSleep && audio.silentFor > this.sleepAfter ? 1 : 0;
    const wasAsleep = this.sleep > 0.5;
    this.sleep = damp(this.sleep, sleepTarget, sleepTarget ? 0.6 : 5, dt);
    if (wasAsleep && this.sleep < 0.5) this.wake = 1;
    this.wake = Math.max(0, this.wake - dt * 1.2);
    this.awake = 1 - this.sleep;
    this.dim = 1 - this.sleep * 0.6;

    // mood
    // The beat envelope reads 1 on the frame of a kick; averaged over the frame (and scaled to the
    // area it had when it was read one 60 Hz step late) the mood thresholds stay where they were.
    const pulse = Math.max(0, audio.beat - 2.25 * dt) * 0.93;
    // A drop is the groove arriving all at once: no warming up to it.
    this.groove = Math.max(damp(this.groove, pulse, 0.7, dt), drop * 0.2);
    const happyTarget = smooth(0.06, 0.14, this.groove) * smooth(0.25, 0.45, audio.energy) * this.awake;
    this.happy = damp(this.happy, happyTarget, 2.5, dt);

    // beat: count kicks rather than testing audio.beat, which a slow frame can step over
    this.beatHit = false;
    this.barHit = false;
    this.phrase = false;
    const kicked = audio.beatCount !== this._beatCount;
    this._beatCount = audio.beatCount;
    if (kicked && t - this._lastBeat > 0.15) {
      this._nodVel += 1.4 * (0.4 + audio.bass) * this.awake;
      this._lastBeat = t;
      this.beatHit = true;
    }
    // Bars: with a tempo, the audio's count (a kick that lands just before its beat already belongs
    // to it); without one, every kick is the next beat.
    const dropped = drop > this._drop + 0.5;
    this._drop = drop;
    if (locked) this.bar = (audio.bar + (audio.beatPhase > 0.75 ? 1 : 0)) & 3;
    else if (this.beatHit) this.bar = (this.bar + 1) & 3;
    if (dropped) {
      // A drop is the first beat of a new phrase, whatever the count said.
      if (!locked) this.bar = 0;
      this.barHit = true;
      this.phrase = true;
      this._kickBar = 0;
      this._bars = 1;
    } else if (this.beatHit) {
      this.barHit = this.bar === 0 && this._kickBar !== 0;
      this._kickBar = this.bar;
      if (this.barHit) this.phrase = (this._bars++ & 3) === 0;
    }

    // nod spring kicked by beats, with a hint of wind-up just before a kick that is expected
    if (locked && audio.beatPhase > 0.86) this._nodVel -= 2.2 * this.awake * smooth(0.4, 0.8, confidence) * smooth(0.05, 0.12, this.groove) * dt;
    const decay = Math.exp(-NOD_DECAY * dt);
    const cos = Math.cos(NOD_FREQ * dt);
    const sin = Math.sin(NOD_FREQ * dt);
    const swing = (this._nodVel + NOD_DECAY * this.nod) / NOD_FREQ;
    const nod = decay * (this.nod * cos + swing * sin);
    this._nodVel = decay * (this._nodVel * cos - (NOD_DECAY * swing + NOD_FREQ * this.nod) * sin);
    this.nod = nod;

    // voice: singing holds through the gaps between syllables. Effort is a note held wide open, or
    // the tension of a build-up.
    this._quiet = audio.jaw > 0.1 ? 0 : this._quiet + dt;
    const singing = this._quiet < 0.15 ? this.awake : 0;
    this.sing = damp(this.sing, singing, singing ? 25 : 6, dt);
    this._heldFor = Math.min(1.5, Math.max(0, this._heldFor + (audio.jaw > 0.75 ? dt : -dt * 2)));
    const effort = Math.max(smooth(0.35, 1, this._heldFor), audio.build * 0.6) * this.awake;
    this.effort = damp(this.effort, effort, 4, dt);

    // breathing: one slow cycle at rest (the old sine); a sung phrase spends the air slowly, the
    // gap after it snatches it back, and a phrase that outlasts the lungs takes a quick catch-breath
    const phrase = this._quiet < 0.45 && this.awake > 0.5;
    const phraseOver = !phrase && this._sungFor > 0.6; // true on the frame a phrase ends
    this._sungFor = phrase ? this._sungFor + dt : 0;
    let falling = Math.cos(this._lung) < 0;
    if (phraseOver && falling) {
      this._lung = Math.PI - this._lung; // same fill, now on the way up
      this._gasp = true;
      falling = false;
    } else if (falling) this._gasp = false;
    const lungRate = phrase ? (falling ? 0.45 + 0.5 * this.effort : 6.5) : this._gasp ? 6.5 : 1.15;
    this._lung = (this._lung + lungRate * dt) % (Math.PI * 2);
    this.breathe = damp(this.breathe, Math.sin(this._lung), 12, dt);
    this.breath = 0.5 + 0.5 * this.breathe;

    // gaze: real cursor when it moved recently, otherwise idle glances
    this._glanceTimer -= dt;
    if (this._glanceTimer <= 0) {
      this._glanceTimer = 2.5 + random() * 5;
      this._glance.x = (random() - 0.5) * 0.9;
      this._glance.y = (random() - 0.5) * 0.5;
    }
    this.lookActive = !!input.active;
    const target = input.active ? input.look : this._glance;
    this.look.x = damp(this.look.x, target.x * this.awake, 3, dt);
    this.look.y = damp(this.look.y, target.y * this.awake, 3, dt);
    this._eyes(dt, target, !input.active);

    // head pose
    const idleYaw = Math.sin(t * 0.37) * 0.05 + Math.sin(t * 0.13) * 0.04;
    this.yaw = damp(this.yaw, (this.look.x * 0.38 + idleYaw) * this.awake, 4, dt);
    this.pitch = damp(this.pitch, this.look.y * 0.16 - audio.jaw * 0.07 + this.sleep * 0.2, 4, dt);
    this.roll = damp(this.roll, this._swing(dt, t, audio) - this.look.x * 0.04 + Math.sin(t * 0.21) * 0.02, 3, dt);

    // mouth
    this.jaw = damp(this.jaw, audio.jaw * MOUTH_RANGE * this.awake, 30, dt);
    const tone = audio.tone;
    this.mouth.open = this.jaw;
    this.mouth.wide = damp(this.mouth.wide, clamp01(audio.sibilance * 0.9 + Math.max(0, tone) * 0.6) * this.awake, 18, dt);
    this.mouth.round = damp(this.mouth.round, clamp01(Math.max(0, -tone) * 0.9) * this.jaw, 18, dt);

    // eyelids
    this._sinceBlink += dt;
    this._blinkTimer -= dt;
    if (this._blinkTimer <= 0 && this._blinkT < 0) this._blink(random() < 0.12);
    this.blink = this._lids(dt);
    this.eyeOpen = this.blink * (1 - this.sleep * 0.88) * (1 - audio.jaw * 0.12) + this.wake * 0.3;

    // expression: brows lift on bright notes, a wake-up or a drop and knit under effort; the smile
    // comes with the groove
    const brow = this.sing * tone * 0.6 + this.wake * 0.6 + drop * 0.7 - this.effort * 0.35;
    this.brow = damp(this.brow, clamp1(brow) * this.awake, 5, dt);
    this.smile = damp(this.smile, clamp01(this.happy * 0.8 + drop * 0.3 + this.wake * 0.2 - this.effort * 0.3) * this.awake, 3, dt);

    // glow buses
    const d = this.dim;
    const g = this.glow;
    const beat = audio.beat * this.intensity;
    g.trim = (0.85 + audio.high * 0.5 + beat * 0.6 + this.wake) * d;
    g.core = (0.7 + audio.bass * 1.4 + beat * 1.2 + Math.sin(t * 2.2) * 0.12 + this.wake * 2) * d;
    g.mouth = (0.25 + this.jaw * 3.2) * d;
    g.mid = (0.8 + audio.mid * 1.2 + beat * 0.4) * d;
    g.high = (0.8 + audio.high * 1.5) * d;
    g.blink = Math.max((t % 1.6) < 0.12 ? 1.6 : 0.35, beat * 2) * (1 - this.sleep * 0.3);

    this.kick.update(dt, t, audio, this);
    return this;
  }

  // Eyes get to a new target first and in one jump (40-70 ms); small drifts are followed smoothly.
  // Left alone they shift between resting points around the glance and twitch a little.
  _eyes(dt, target, idle) {
    const awake = this.awake;
    this._fixTimer -= dt;
    let jump = false;
    if (this._fixTimer <= 0) {
      this._fixTimer = 0.4 + random() * 2.1;
      this._fix.x = idle ? (random() - 0.5) * 0.28 : 0;
      this._fix.y = idle ? (random() - 0.5) * 0.16 : 0;
      jump = idle;
    }
    this._flickTimer -= dt;
    if (this._flickTimer <= 0) {
      this._flickTimer = 0.25 + random() * 0.65;
      this._flick.x = (random() - 0.5) * 0.06;
      this._flick.y = (random() - 0.5) * 0.04;
    }
    const aimX = clamp1(target.x + (idle ? this._fix.x : 0)) * awake;
    const aimY = clamp1(target.y + (idle ? this._fix.y : 0)) * awake;
    const to = this._eyeTo;
    const far = Math.hypot(aimX - to.x, aimY - to.y);
    this._eyeRest -= dt;
    if (this._eyeRest <= 0 && (far > 0.16 || (jump && far > 0.03))) {
      this._eyeFrom.x = this.eye.x;
      this._eyeFrom.y = this.eye.y;
      to.x = aimX;
      to.y = aimY;
      this._eyeT = 0;
      this._eyeTime = 0.04 + 0.03 * Math.min(1, far);
      this._eyeRest = 0.12 + random() * 0.1;
      // A big shift of gaze takes a blink with it.
      if (far > 0.55 && this._blinkT < 0 && this._sinceBlink > 0.6 && this.sleep < 0.5) this._blink(false);
    } else if (this._eyeT >= 1) {
      to.x = damp(to.x, aimX, 10, dt);
      to.y = damp(to.y, aimY, 10, dt);
    }
    this._eyeT = Math.min(1, this._eyeT + dt / this._eyeTime);
    const k = this._eyeT * this._eyeT * (3 - 2 * this._eyeT);
    this.eye.x = clamp1(this._eyeFrom.x + (to.x - this._eyeFrom.x) * k + this._flick.x * awake);
    this.eye.y = clamp1(this._eyeFrom.y + (to.y - this._eyeFrom.y) * k + this._flick.y * awake);
  }

  // Groove sway: half a cycle per beat, upright on the beat. It runs at the song's tempo and is
  // pulled onto the predicted kicks while the tempo is trusted; without one it keeps its last pace.
  _swing(dt, t, audio) {
    const confidence = audio.tempoConfidence;
    if (audio.bpm > 0) this._swayBpm = audio.bpm;
    this._sway += (dt * Math.PI * this._swayBpm) / 60;
    if (confidence > 0.4) {
      let off = (this._sway - audio.beatPhase * Math.PI) / Math.PI;
      off -= Math.round(off);
      this._sway -= off * Math.PI * (1 - Math.exp(-6 * dt)) * smooth(0.4, 0.7, confidence);
    }
    this._sway %= Math.PI * 2;
    return Math.sin(this._sway) * 0.05 * this.happy * (0.5 + 0.5 * clamp01(confidence));
  }

  _blink(twice) {
    this._blinkT = 0;
    this._blinkShut = false;
    this._blinkTwice = twice;
    this._blinkTimer = 2 + random() * 4.5;
    this._sinceBlink = 0;
  }

  // Lid opening through a blink. The lids are held shut until one frame has drawn them closed, so a
  // blink reads at 30 fps and under too.
  _lids(dt) {
    if (this._blinkT < 0) return 1;
    this._blinkT += dt;
    const x = this._blinkT;
    if (x < BLINK_CLOSE) return 1 - (x / BLINK_CLOSE) ** 2;
    if (x < BLINK_CLOSE + BLINK_SHUT || !this._blinkShut) {
      this._blinkShut = true;
      this._blinkT = Math.min(x, BLINK_CLOSE + BLINK_SHUT);
      return 0;
    }
    const k = (x - BLINK_CLOSE - BLINK_SHUT) / BLINK_OPEN;
    if (k < 1) return k * k * (3 - 2 * k);
    this._blinkT = -1;
    // Now and then a second blink follows straight away.
    if (this._blinkTwice) this._blinkTimer = 0.06 + random() * 0.1;
    this._blinkTwice = false;
    return 1;
  }
}
