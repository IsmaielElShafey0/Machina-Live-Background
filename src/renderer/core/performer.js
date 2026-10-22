// Shared "acting" layer. Turns audio + cursor into the expressive state every character uses, so all
// scenes sing, blink, nod, look around, fall asleep and wake up the same way. Scenes only map these
// values onto their own rig.
//
// All angles are radians, all levels 0..1 unless noted.

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const damp = (a, b, lambda, dt) => a + (b - a) * (1 - Math.exp(-lambda * dt));
// Share of the lip-sync signal that reaches the mouth: every character opens a little less than the
// full voice range, at every audio sensitivity.
const MOUTH_RANGE = 0.85;
const smooth = (e0, e1, x) => {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};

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
    this.breathe = 0; // -1..1 slow sine
    this.beatHit = false; // true on the frame a kick lands

    // --- head
    this.nod = 0; // spring displacement; ~±1, multiply by ~0.1 rad
    this.look = { x: 0, y: 0 }; // smoothed gaze target, -1..1 (x right, y down)
    this.lookActive = false; // true while the real cursor drives the gaze
    this.yaw = 0; // ready-to-use head rotation (includes idle, sway, sleep droop)
    this.pitch = 0; // positive = look down
    this.roll = 0;

    // --- face
    this.jaw = 0; // mouth opening
    this.mouth = { open: 0, wide: 0, round: 0 }; // viseme blend: wide = "ee/s", round = "oo/oh"
    this.blink = 1; // 1 open … 0 closed (blink only)
    this.eyeOpen = 1; // blink × sleepiness × squint while singing (+ wake pop)

    // --- glow buses (multipliers for emissive materials; already include dim)
    this.glow = { trim: 1, core: 1, mouth: 0.25, mid: 1, high: 1, blink: 0.35 };

    this._nodVel = 0;
    this._lastBeat = -1;
    this._beatCount = 0;
    this._glance = { x: 0, y: 0 };
    this._glanceTimer = 3;
    this._blinkTimer = 2.5;
    this._blinkT = -1;
  }

  update(dt, t, audio, input) {
    this.t = t;

    // sleep / wake
    const sleepTarget = this.canSleep && audio.silentFor > this.sleepAfter ? 1 : 0;
    const wasAsleep = this.sleep > 0.5;
    this.sleep = damp(this.sleep, sleepTarget, sleepTarget ? 0.6 : 5, dt);
    if (wasAsleep && this.sleep < 0.5) this.wake = 1;
    this.wake = Math.max(0, this.wake - dt * 1.2);
    this.awake = 1 - this.sleep;
    this.dim = 1 - this.sleep * 0.6;

    // mood
    this.groove = damp(this.groove, audio.beat, 0.7, dt);
    const happyTarget = smooth(0.06, 0.14, this.groove) * smooth(0.25, 0.45, audio.energy) * this.awake;
    this.happy = damp(this.happy, happyTarget, 2.5, dt);
    this.breathe = Math.sin(t * 1.15);

    // nod spring kicked by beats
    // Count kicks rather than testing audio.beat: it decays within the frame it is set, so a
    // threshold near 1 misses most beats.
    this.beatHit = false;
    const kicked = audio.beatCount !== this._beatCount;
    this._beatCount = audio.beatCount;
    if (kicked && t - this._lastBeat > 0.15) {
      this._nodVel += 1.4 * (0.4 + audio.bass) * this.awake;
      this._lastBeat = t;
      this.beatHit = true;
    }
    this._nodVel += (-90 * this.nod - 11 * this._nodVel) * dt;
    this.nod += this._nodVel * dt;

    // gaze: real cursor when it moved recently, otherwise idle glances
    this._glanceTimer -= dt;
    if (this._glanceTimer <= 0) {
      this._glanceTimer = 2.5 + Math.random() * 5;
      this._glance = { x: (Math.random() - 0.5) * 0.9, y: (Math.random() - 0.5) * 0.5 };
    }
    this.lookActive = !!input.active;
    const target = input.active ? input.look : this._glance;
    this.look.x = damp(this.look.x, target.x * this.awake, 3, dt);
    this.look.y = damp(this.look.y, target.y * this.awake, 3, dt);

    // head pose
    const idleYaw = Math.sin(t * 0.37) * 0.05 + Math.sin(t * 0.13) * 0.04;
    const sway = Math.sin((t * Math.PI * 2 * 124) / 60 / 2) * 0.05 * this.happy;
    this.yaw = damp(this.yaw, (this.look.x * 0.38 + idleYaw) * this.awake, 4, dt);
    this.pitch = damp(this.pitch, this.look.y * 0.16 - audio.jaw * 0.07 + this.sleep * 0.2, 4, dt);
    this.roll = damp(this.roll, sway - this.look.x * 0.04 + Math.sin(t * 0.21) * 0.02, 3, dt);

    // mouth
    this.jaw = damp(this.jaw, audio.jaw * MOUTH_RANGE * this.awake, 30, dt);
    const tone = audio.tone || 0;
    this.mouth.open = this.jaw;
    this.mouth.wide = damp(this.mouth.wide, clamp01((audio.sibilance || 0) * 0.9 + Math.max(0, tone) * 0.6) * this.awake, 18, dt);
    this.mouth.round = damp(this.mouth.round, clamp01(Math.max(0, -tone) * 0.9) * this.jaw, 18, dt);

    // eyes
    this._blinkTimer -= dt;
    if (this._blinkTimer <= 0) {
      this._blinkT = 0;
      this._blinkTimer = 2 + Math.random() * 4.5;
    }
    let blink = 1;
    if (this._blinkT >= 0) {
      this._blinkT += dt;
      const k = this._blinkT / 0.16;
      blink = k < 1 ? Math.abs(Math.cos(k * Math.PI)) : 1;
      if (k >= 1) this._blinkT = -1;
    }
    this.blink = blink;
    this.eyeOpen = blink * (1 - this.sleep * 0.88) * (1 - audio.jaw * 0.12) + this.wake * 0.3;

    // glow buses
    const d = this.dim;
    const g = this.glow;
    g.trim = (0.85 + audio.high * 0.5 + audio.beat * 0.6 + this.wake) * d;
    g.core = (0.7 + audio.bass * 1.4 + audio.beat * 1.2 + Math.sin(t * 2.2) * 0.12 + this.wake * 2) * d;
    g.mouth = (0.25 + this.jaw * 3.2) * d;
    g.mid = (0.8 + audio.mid * 1.2 + audio.beat * 0.4) * d;
    g.high = (0.8 + audio.high * 1.5) * d;
    g.blink = Math.max((t % 1.6) < 0.12 ? 1.6 : 0.35, audio.beat * 2) * (1 - this.sleep * 0.3);
    return this;
  }
}
