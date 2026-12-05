// How many pixels the phone renders. Phones run from flagships to budget models, and slow down as
// they warm up, so no fixed resolution fits them all. The shell keeps each world at its frame rate
// by choosing a rung on this ladder (sent to src/renderer/main.js as maxPixelRatio, the canvas's
// resolution, and renderBudget, the pixels the scene itself renders): it watches the frame rate
// the page reports and steps down when frames are missed, back up when there is room.

import { frameDivisor } from '../src/renderer/pacing.js';

// Sharpest first, in pixels, so a rung costs the same whatever the phone's display size setting
// (its CSS pixel ratio). A 1080 x 2400 panel has 2.6 million.
// `budget` is what a frame costs: the scene and its picture pipeline render that many pixels, at
// about 14 times the GPU time per pixel of the last pass (bench.js --hash=drawlog). `canvas` is
// where that last pass, the page's own bicubic filter, puts them: a good deal more pixels than
// rendered, so the browser's plain stretch to the screen has little left to do. (Up to 1.3.3 the
// canvas was only 1.3 times the budget and the browser blew it up two to three times over.)
export const LEVELS = [
  { canvas: 2.7e6, budget: 1.5e6 },
  { canvas: 2.3e6, budget: 1.05e6 },
  { canvas: 1.7e6, budget: 0.78e6 },
  { canvas: 1.28e6, budget: 0.58e6 },
  { canvas: 0.92e6, budget: 0.42e6 },
  { canvas: 0.66e6, budget: 0.3e6 },
  { canvas: 0.46e6, budget: 0.21e6 },
  { canvas: 0.33e6, budget: 0.15e6 },
];

// A rung as the page's settings, for a screen of w x h CSS pixels at `dpr` device pixels each.
export function renderFor(level, w, h, dpr) {
  const rung = LEVELS[Math.min(LEVELS.length - 1, Math.max(0, level | 0))];
  const ratio = Math.min(dpr || 1, Math.sqrt(rung.canvas / Math.max(1, w * h)));
  return { maxPixelRatio: Math.round(Math.max(0.5, ratio) * 1000) / 1000, renderBudget: rung.budget };
}

// The frame rate the page can reach on this display: a refresh rate the target divides evenly
// (src/renderer/pacing.js, as the page itself paces). This has to come from the display, not from
// the page's frame times: when the GPU is the limit the page's own refresh estimate slows with it.
export function goalFps(target, hz) {
  if (!(hz > 0)) return target;
  return hz / frameDivisor(hz, target);
}

// The highest even rate under `goal`: every k-th refresh of the display (120 Hz: 60 -> 40; 90 Hz:
// 45 -> 30; 60 Hz: 60 -> 30), or of another refresh rate the panel offers (`modes`, where the phone
// switches when asked: 60 on a 60/90/120 Hz panel -> 45 at 90 Hz). Never under 30.
export function slowerFps(goal, hz, modes = []) {
  const rates = modes.length ? modes : hz > 0 ? [hz] : [];
  let best = 0;
  for (const rate of rates) {
    for (let k = 1; k <= 8; k++) {
      const f = rate / k;
      if (f <= goal - 1 && f >= 29.5 && f > best) best = f;
    }
  }
  return best ? Math.round(best * 10) / 10 : Math.max(30, Math.round(goal / 2));
}

// The lowest even rate above `cap` and under `target`, the way slowerFps goes down (60 at 60 Hz ->
// 90 on a 60/90/120 Hz panel). 0: none in between, the target itself is next.
export function fasterFps(cap, target, hz, modes = []) {
  const rates = modes.length ? modes : hz > 0 ? [hz] : [];
  let best = 0;
  for (const rate of rates) {
    for (let k = 1; k <= 8; k++) {
      const f = rate / k;
      if (f >= cap + 1 && f <= target - 1 && (!best || f < best)) best = f;
    }
  }
  return best ? Math.round(best * 10) / 10 : 0;
}

const SETTLE_MS = 2500; // after a change: new render targets, the scene's intro
const PROBE_SETTLE_MS = 1200; // after a step up: only the render targets change
const DOWN_AFTER_MS = 1500; // this long under the goal: one rung down
const PROBE_DOWN_MS = 800; // this long under the goal right after a step up: back down
const PROBE_MS = 5000; // a slow spell this soon after a step up blames the step, not the script
const UP_AFTER_MS = 6000; // this long at the goal: try one rung up
const STUCK_MS = 10000; // this long under the floor rung at a rate above SMOOTH_FPS, without a step up
const RETRY_MS = 60000; // a rung that was too slow is not tried again for this long (doubling)
const CAP_RETRY_MS = 60000; // a frame-rate cap is lifted again after this long (twice as long after each try that fails)
const HELD_MS = 120000; // a lifted cap that lasted this long was no longer needed: the next cap waits CAP_RETRY_MS again
const CAP_LEARNED_MS = 300000; // ...and a cap of SMOOTH_FPS or more that the world already had last time, after this long
const CAP_TRUST_MS = 300000; // a cap under SMOOTH_FPS from last time is taken on trust this long after the phone last showed it
const EARLY_MS = 5000; // ...and an older one is tried again once frames have come evenly for this long
const CAP_WAIT_MAX = 1800000;
// Under SMOOTH_FPS the next try is never further away than this. A try that fails costs two uneven
// seconds; a cap that is no longer needed costs every minute it stays.
const CAP_WAIT_SLOW_MAX = 600000;
const FAR = 0.75; // a try above SMOOTH_FPS that reaches less than this share of the rate: the next waits four times as long as after a near miss
const SLOW = 0.88; // under 88% of the goal is too slow
const FAST = 0.96;
const SCRIPT_SHARE = 0.65; // script over this share of a frame: the script is the limit
// Sharpness comes before a frame rate above this: at the floor rung and under it, 120 becomes 90
// and 60 before another rung goes, and a phone that sits under the floor at such a rate without
// room to step up gives the rate for the pixels. (1.3.3 let a 120 fps aim take a phone down to 210
// thousand pixels, a twelfth of its screen, and kept it there at 114 fps: a mosaic.) At this rate
// and under it, pixels go first.
export const SMOOTH_FPS = 60;

export class Resolution {
  // level: where to start; sharpest/cheapest: the rungs it may use; floor: the rung kept before a
  // frame rate above SMOOTH_FPS is; onChange(level) when it moves.
  constructor({ level = 3, sharpest = 0, cheapest = LEVELS.length - 1, floor = 3, onChange = () => {}, log = () => {} } = {}) {
    this.sharpest = sharpest;
    this.cheapest = cheapest;
    this.floor = floor;
    this.level = this.clampLevel(level);
    this.onChange = onChange;
    this.log = log;
    this.fpsCap = 0; // a lower even rate, once the floor rung (or the script) can't hold more
    this.target = 0; // the frame rate the user chose (the shell's knowledge): caps lift toward it
    this.modes = []; // refresh rates the phone switches to when asked (the shell's knowledge)
    this.moves = []; // the last few decisions, for the diagnostics: { at, text }
    this._blocked = new Map(); // rung -> { until, wait }
    this._probeAt = -1e9; // when it last stepped up
    this._liftedAt = -1e9; // when it last lifted a cap
    this._capWas = 0; // ...and the cap before that
    this._levelWas = 0; // ...and the rung before that
    this._liftBase = null; // { level, fps }: where the first of a run of lifts started
    this._capWait = CAP_RETRY_MS;
    this._capRetry = 0;
    // When the phone last showed that it holds no more than fpsCap (frames missed, a lift that
    // failed), on the clock of sample(). null: no cap, or nobody knows. The shell saves it with the
    // cap (shell.js, learn).
    this.capSeenAt = null;
    this._early = false; // the cap is an old one from another visit: tried again at once (capAt)
    this._suspect = null; // { level, fps }: the script looked like the limit there
    this._reset(0);
  }

  clampLevel(level) {
    return Math.min(this.cheapest, Math.max(this.sharpest, Number.isInteger(level) ? level : 3));
  }

  _reset(now, settle = SETTLE_MS) {
    this._settled = now + settle;
    this._slowSince = 0;
    this._fastSince = 0;
    this._stuckSince = 0;
    this._spell = { ms: 0, n: 0 };
  }

  // The page drew a new world, or the settings changed what a frame costs: measure afresh.
  restart(now) {
    this._reset(now);
    this._probeAt = -1e9;
    this._liftedAt = -1e9;
    this._suspect = null;
  }

  // Another world: what was too slow for the last one says nothing about this one.
  forget(now) {
    this._blocked.clear();
    this.fpsCap = 0;
    this.capSeenAt = null;
    this._early = false;
    this._capWait = CAP_RETRY_MS;
    this.restart(now);
  }

  // The rate this world settled on last time (store.js `rungs`): start there, without missing
  // frames at the full rate first. A cap of SMOOTH_FPS or more gave the rate for pixels and is
  // tried later than one found just now would be.
  // A cap under SMOOTH_FPS is the one that makes a world feel slow, and a hot phone or a busy
  // moment can leave one behind. `seenAt` says when the phone last showed that it holds no more,
  // on this clock (before the page loaded: negative). Within CAP_TRUST_MS the cap is tried after
  // a minute, like one found just now. Older, or of no known age, the next rate up is tried once
  // frames have come evenly for EARLY_MS (not sooner: a world's first seconds are busy ones), and
  // the cap stands only if that fails.
  capAt(fps, now, seenAt = null) {
    const slow = fps < SMOOTH_FPS - 0.5;
    this.fpsCap = fps;
    this.capSeenAt = seenAt;
    this._early = slow && (seenAt === null || now - seenAt >= CAP_TRUST_MS);
    this._capRetry = now + (slow ? CAP_RETRY_MS : CAP_LEARNED_MS);
    // (the wait doubles when a try fails: an old cap that is still needed is tried again a minute on)
    this._capWait = !slow ? CAP_LEARNED_MS : this._early ? CAP_RETRY_MS / 2 : CAP_RETRY_MS;
  }

  // One report from the page (about ten a second): the frames it drew over the last half second,
  // the rate it should reach (goalFps), the milliseconds of script each frame took and the
  // display's refresh rate. Nothing is learned while it doesn't draw, or draws slower on purpose
  // (asleep: 30 fps).
  sample(fps, goal, now, scriptMs = 0, hz = 0) {
    if (!(fps > 0) || !(goal > 0)) {
      this._reset(now);
      return;
    }
    if (now < this._settled) return;
    // Under the floor rung at a rate above SMOOTH_FPS: a phone with room steps up within
    // UP_AFTER_MS. One that doesn't (it holds 95% of 120, or the rung above was too slow) gives
    // the rate instead, and climbs at the lower one.
    if (this.level > this.floor && goal > SMOOTH_FPS + 1 && slowerFps(goal, hz, this.modes) >= SMOOTH_FPS - 0.5) {
      this._stuckSince ||= now;
      if (now - this._stuckSince >= STUCK_MS) return this._capRate(now, fps, goal, hz, 'sharpness first');
    } else {
      this._stuckSince = 0;
    }
    if (fps < goal * SLOW) {
      this._fastSince = 0;
      if (!this._slowSince) {
        this._slowSince = now;
        this._spell = { ms: 0, n: 0 };
      }
      this._spell.ms += scriptMs;
      this._spell.n++;
      const probing = now - this._probeAt < PROBE_MS;
      const lifted = now - this._liftedAt < PROBE_MS;
      if (now - this._slowSince < (probing || lifted ? PROBE_DOWN_MS : DOWN_AFTER_MS)) return;
      const ms = this._spell.ms / this._spell.n;
      const scripted = ms > (1000 / goal) * SCRIPT_SHARE;
      // The cap was lifted and the higher rate still can't be held: back to that cap at once,
      // without giving a rung for it. Far from the rate, the next try waits much longer: each one
      // costs a second or two of uneven frames, and on some panels a flicker.
      if (lifted) {
        this._liftedAt = -1e9;
        this._capWait = this._capWas < SMOOTH_FPS - 0.5 ? Math.min(this._capWait * 2, CAP_WAIT_SLOW_MAX) : Math.min(this._capWait * (fps < goal * FAR ? 8 : 2), CAP_WAIT_MAX);
        const on = this.level !== this._levelWas ? ` on rung ${this.level}` : '';
        this.level = this._levelWas; // the pixels the try took come back with the cap
        return this._capRate(now, fps, goal, hz, scripted ? `still too slow at the higher rate${on} (${ms.toFixed(1)} ms a frame)` : `still too slow at the higher rate${on}`, this._capWas);
      }
      // Right after a step up the step is to blame: back down (and that rung waits a while).
      if (probing) {
        this._suspect = null;
        return this._down(now, fps, goal, hz);
      }
      // The script takes most of a frame: fewer pixels may not help, a lower rate does. One rung
      // down first, since a GPU that can't keep up also makes the page's calls wait; if that
      // doesn't help (or there is no rung left), the rate goes down.
      if (scripted) {
        const tried = this._suspect;
        if ((tried && tried.level < this.level && fps < tried.fps * 1.08) || this.level >= this.cheapest) {
          this._suspect = null;
          return this._capRate(now, fps, goal, hz, `the script is the limit (${ms.toFixed(1)} ms a frame)`);
        }
        this._suspect = { level: this.level, fps };
      } else {
        this._suspect = null;
      }
      this._down(now, fps, goal, hz);
    } else if (fps >= goal * FAST) {
      this._slowSince = 0;
      this._fastSince ||= now;
      // Capped a while ago: the phone may have cooled, or the busy moment passed. One even rate
      // up at a time (60 -> 90 -> 120), each kept if it holds. Not under the floor rung, where
      // room goes to pixels first.
      const pixelsFirst = this.level > this.floor && this.fpsCap >= SMOOTH_FPS - 0.5;
      // An old cap under SMOOTH_FPS doesn't wait for its turn (capAt): 30 -> 40 -> 45 -> 60, while
      // each holds, the first after EARLY_MS of even frames and the others seconds apart.
      const early = this._early && this.fpsCap < SMOOTH_FPS - 0.5;
      const even = early && now - this._liftedAt >= PROBE_MS ? EARLY_MS : 2000;
      if (this.fpsCap && !pixelsFirst && (early || now >= this._capRetry) && now - this._fastSince >= even) {
        // One of a run (30 -> 40 -> 45 -> 60, seconds apart) counts from where the run began.
        if (!this._liftBase || now - this._liftedAt >= PROBE_MS) this._liftBase = { level: this.level, fps: goal };
        this._capWas = this.fpsCap;
        this._levelWas = this.level;
        this.fpsCap = this.target > 0 ? fasterFps(this.fpsCap, this.target, hz, this.modes) : 0;
        this.capSeenAt = null; // nothing shows yet that the phone holds no more than this
        this._liftedAt = now;
        // Capped under SMOOTH_FPS the ladder went on climbing, so the world now draws more pixels
        // than the phone holds at any higher rate: a try at this rung fails every time, and the
        // world stays at 30 for good (1.3.3, and an emulator that was busy for a minute). Under
        // SMOOTH_FPS the rate comes before pixels, so the try takes the pixels it needs: the rung
        // the phone can draw as many times a second as it now draws this one. If the rate holds
        // there, the ladder climbs again from it; if not, cap and rung come back as they were.
        const rate = this.fpsCap || (this.target > 0 ? goalFps(this.target, hz) : 0);
        if (this._capWas < SMOOTH_FPS - 0.5 && rate > this._liftBase.fps) this.level = Math.max(this.level, this._rungFor(this._liftBase, rate));
        const where = this.level !== this._levelWas ? ` on rung ${this.level} (${Math.round(LEVELS[this.level].budget / 1000)}k rendered)` : '';
        this._note(now, this.fpsCap ? `trying ${this.fpsCap} fps again${where}` : `trying the full frame rate again${where}`);
        this._reset(now, PROBE_SETTLE_MS);
        this.onChange(this.level);
        return;
      }
      if (now - this._fastSince >= UP_AFTER_MS) this._up(now);
    } else {
      this._slowSince = 0;
      this._fastSince = 0;
    }
  }

  _down(now, fps, goal, hz) {
    // At the floor, or under it: a rate above SMOOTH_FPS goes before another rung does.
    if (this.level >= this.floor && slowerFps(goal, hz, this.modes) >= SMOOTH_FPS - 0.5) {
      return this._capRate(now, fps, goal, hz, this.level >= this.cheapest ? 'fewest pixels' : 'sharpness first');
    }
    // The rung we leave was too slow: don't come back to it for a while, longer each time.
    const blocked = this._blocked.get(this.level);
    const wait = blocked ? Math.min(blocked.wait * 2, 600000) : RETRY_MS;
    this._blocked.set(this.level, { until: now + wait, wait });
    if (this.level < this.cheapest) {
      this._move(this.level + 1, now, `${fps.toFixed(0)} of ${goal.toFixed(0)} fps`);
    } else if (fps < goal * 0.8) {
      this._capRate(now, fps, goal, hz, 'fewest pixels');
    } else {
      this._reset(now);
    }
  }

  // The next even rate down, held evenly, looks better than an uneven rate in between (120 Hz:
  // 60 becomes 40; 90 Hz: 45 becomes 30). Never under 30.
  // `back`: the cap to return to (a lift that failed), instead of the next rate down.
  _capRate(now, fps, goal, hz, why, back = 0) {
    const cap = back || slowerFps(goal, hz, this.modes);
    if (goal > 31 && cap >= 29.5 && (!this.fpsCap || cap < this.fpsCap)) {
      // The next try comes a minute after frames were missed. Each step down the rates in one
      // slow spell (60 -> 45 -> 40) counts from that step and waits no longer than the first: up
      // to 1.3.4's first builds every step doubled the wait, and a busy half minute left a 120 Hz
      // phone at 40 for eight minutes. The wait grows where it should: after a try that failed
      // (sample) and after one that held less than HELD_MS. Once a try holds, it starts over, and
      // so it does with the first cap under SMOOTH_FPS, whatever a rate above it had waited.
      if (!back) {
        const slow = cap < SMOOTH_FPS - 0.5;
        if (this._liftedAt > -1e8) this._capWait = now - this._liftedAt >= HELD_MS ? CAP_RETRY_MS : Math.min(this._capWait * 2, slow ? CAP_WAIT_SLOW_MAX : CAP_WAIT_MAX);
        else if (slow && !(this.fpsCap && this.fpsCap < SMOOTH_FPS - 0.5)) this._capWait = CAP_RETRY_MS;
      }
      this.fpsCap = cap;
      this.capSeenAt = now;
      this._early = false;
      this._liftedAt = -1e9;
      this._capRetry = now + this._capWait;
      this._note(now, `${why} at ${fps.toFixed(0)} of ${goal.toFixed(0)} fps, capping at ${cap} fps`);
      this._reset(now);
      this.onChange(this.level);
    } else {
      this._liftedAt = -1e9;
      this._reset(now);
    }
  }

  // The sharpest rung with no more pixels a second at `rate` than `base.level` has at `base.fps`.
  // (1.06: a rung a hair over still counts. A rung that holds draws at least 96% of its rate, and
  // 88% is enough to keep one, so up to 1.09 is covered.)
  _rungFor(base, rate) {
    const pixels = LEVELS[base.level].budget * (base.fps / rate) * 1.06;
    let level = base.level;
    while (level < this.cheapest && LEVELS[level].budget > pixels) level++;
    return level;
  }

  _up(now) {
    const next = this.level - 1;
    const blocked = this._blocked.get(next);
    // Nothing to try: count the time at the goal afresh (no settling, nothing changed).
    if (next < this.sharpest || (blocked && now < blocked.until)) {
      this._fastSince = now;
      return;
    }
    this._probeAt = now;
    this._move(next, now, 'room to spare', PROBE_SETTLE_MS);
  }

  _move(level, now, why, settle = SETTLE_MS) {
    this.level = level;
    this._note(now, `rung ${level} (${Math.round(LEVELS[level].canvas / 1000)}k px canvas, ${Math.round(LEVELS[level].budget / 1000)}k rendered): ${why}`);
    this._reset(now, settle);
    this.onChange(level);
  }

  _note(now, text) {
    this.log(`resolution: ${text}`);
    this.moves.push({ at: now, text });
    if (this.moves.length > 6) this.moves.shift();
  }

  // What it decided, for the diagnostics.
  state(now) {
    const blocked = [];
    for (const [rung, b] of this._blocked) if (b.until > now) blocked.push([rung, Math.round((b.until - now) / 1000)]);
    // pixelsFirst: capped under the floor rung, where no higher rate is tried (sample).
    const pixelsFirst = !!this.fpsCap && this.level > this.floor && this.fpsCap >= SMOOTH_FPS - 0.5;
    // early: an old cap from another visit, tried again as soon as frames come evenly (capAt).
    const early = !!this.fpsCap && this._early && this.fpsCap < SMOOTH_FPS - 0.5;
    return { level: this.level, fpsCap: this.fpsCap, pixelsFirst, early, capRetryIn: this.fpsCap ? Math.max(0, Math.round((this._capRetry - now) / 1000)) : 0, blocked, moves: this.moves.map((m) => ({ ago: Math.round((now - m.at) / 1000), text: m.text })) };
  }
}

// Where a phone starts before it has measured anything: how much memory it reports is a rough
// guide to its GPU. A rung it learned for a world (store.js `levels`) wins.
export function startLevel({ memory = 0 } = {}) {
  if (memory && memory <= 3) return 6;
  if (memory && memory <= 4) return 5;
  return 4;
}
