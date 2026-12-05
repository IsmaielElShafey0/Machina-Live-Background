// The phone's resolution ladder (web/mobile/render.js): what it does when the GPU can't keep up,
// when the script can't, and when there is room to spare.
'use strict';

const { test, before } = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { execFileSync } = require('child_process');
const { pathToFileURL } = require('url');

const MOBILE = path.join(__dirname, '..', '..');
// MACHINA_WWW: a build of its own (scripts/build-web.js --out), next to an app build that is running.
const WWW = process.env.MACHINA_WWW || path.join(MOBILE, 'www');
let R;

before(async () => {
  // render.js imports the renderer's pacing.js, which only sits next to it in the built www/.
  execFileSync(process.execPath, [path.join(MOBILE, 'scripts', 'build-web.js'), ...(process.env.MACHINA_WWW ? [`--out=${WWW}`] : [])]);
  R = await import(pathToFileURL(path.join(WWW, 'mobile', 'render.js')).href);
});

// Feeds ten reports a second for `seconds`, starting at `t0` ms; returns the time after.
function feed(res, { fps, goal = 60, script = 2, seconds, t0, hz = 0 }) {
  let t = t0;
  for (let i = 0; i < seconds * 10; i++, t += 100) res.sample(fps, goal, t, script, hz);
  return t;
}

test('a GPU that cannot keep up: one rung down at a time, then half the frame rate', () => {
  const moves = [];
  const res = new R.Resolution({ level: 3, onChange: (l) => moves.push(l) });
  let t = feed(res, { fps: 30, seconds: 4.2, t0: 0 }); // settles 2.5 s, then 1.5 s slow
  assert.strictEqual(res.level, 4, 'one rung down after a second and a half under the goal');
  t = feed(res, { fps: 30, seconds: 40, t0: t });
  assert.strictEqual(res.level, R.LEVELS.length - 1, 'down to the fewest pixels');
  assert.strictEqual(res.fpsCap, 30, 'then 60 becomes an even 30');
  assert.deepStrictEqual(moves.slice(0, 4), [4, 5, 6, 7]);
});

test('script-bound: one rung down first, and when that does not help the rate halves', () => {
  const res = new R.Resolution({ level: 2 });
  let t = feed(res, { fps: 40, script: 14, seconds: 4.2, t0: 0 });
  assert.strictEqual(res.level, 3, 'a GPU that is behind also makes the script wait: fewer pixels first');
  assert.strictEqual(res.fpsCap, 0);
  t = feed(res, { fps: 40, script: 14, seconds: 5, t0: t });
  assert.strictEqual(res.level, 3, 'no further: pixels did not help');
  assert.strictEqual(res.fpsCap, 30);
});

test('a step up that fails is taken back, and never caps the rate', () => {
  const res = new R.Resolution({ level: 4 });
  let t = feed(res, { fps: 60, script: 11.5, seconds: 9, t0: 0 });
  assert.strictEqual(res.level, 3, 'room to spare');
  t = feed(res, { fps: 30, script: 11.5, seconds: 3, t0: t });
  assert.strictEqual(res.level, 4, 'back down within about two seconds');
  assert.strictEqual(res.fpsCap, 0, 'a too-slow rung is not the script');
});

test('a cap is lifted again after a while, and put back at once if the full rate still fails', () => {
  const res = new R.Resolution({ level: R.LEVELS.length - 1 });
  let t = feed(res, { fps: 40, script: 14, seconds: 5, t0: 0 });
  assert.strictEqual(res.fpsCap, 30);
  t = feed(res, { fps: 30, goal: 30, seconds: 62, t0: t });
  assert.strictEqual(res.fpsCap, 0, 'trying the full rate again after a minute');
  const level = res.level; // capped, the GPU had room: it climbed meanwhile
  t = feed(res, { fps: 40, script: 14, seconds: 2.5, t0: t });
  assert.strictEqual(res.fpsCap, 30, 'still too slow: capped again');
  assert.strictEqual(res.level, level, 'without a rung down first');
  assert.ok(res.state(t).moves.some((m) => /full frame rate/.test(m.text)), 'the diagnostics show it');
});

test('the next even rate down depends on the display', () => {
  assert.strictEqual(R.slowerFps(60, 120), 40);
  assert.strictEqual(R.slowerFps(45, 90), 30);
  assert.strictEqual(R.slowerFps(60, 60), 30);
  assert.strictEqual(R.slowerFps(120, 120), 60);
  assert.strictEqual(R.slowerFps(72, 144), 48);
  assert.strictEqual(R.slowerFps(60, 0), 30, 'display unknown: half');
  assert.strictEqual(R.slowerFps(60, 120, [60, 90, 120]), 45, 'a phone that switches: 45 at 90 Hz beats 40');
  assert.strictEqual(R.slowerFps(45, 90, [60, 90, 120]), 40);
  const res = new R.Resolution({ level: R.LEVELS.length - 1 });
  feed(res, { fps: 40, goal: 60, script: 14, seconds: 5, t0: 0, hz: 120 });
  assert.strictEqual(res.fpsCap, 40, 'on 120 Hz, 60 becomes 40, not 30');
});

test('another world forgets the rungs that were too slow', () => {
  const res = new R.Resolution({ level: 4 });
  let t = feed(res, { fps: 60, seconds: 9, t0: 0 });
  t = feed(res, { fps: 30, seconds: 3, t0: t });
  assert.strictEqual(res.level, 4);
  res.forget(t);
  feed(res, { fps: 60, seconds: 9, t0: t });
  assert.strictEqual(res.level, 3, 'rung 3 is tried at once for the new world');
});

test('a 120 fps aim that cannot be held settles on 60, not 30', () => {
  const res = new R.Resolution({ level: R.LEVELS.length - 1 });
  feed(res, { fps: 85, goal: 120, seconds: 6, t0: 0 });
  assert.strictEqual(res.fpsCap, 60);
});

test('sharpness first: a rate above 60 goes before a rung under the floor does', () => {
  const res = new R.Resolution({ level: 1, floor: 3 });
  res.modes = [60, 90, 120];
  let t = feed(res, { fps: 70, goal: 120, seconds: 13, t0: 0, hz: 120 }); // two rungs, then the cap: 4 s each
  assert.strictEqual(res.level, 3, 'down to the floor at the full rate');
  assert.strictEqual(res.fpsCap, 90, 'then 120 becomes 90 where the panel has it');
  t = feed(res, { fps: 70, goal: 90, seconds: 5, t0: t, hz: 90 });
  assert.strictEqual(res.fpsCap, 60, 'then 60');
  assert.strictEqual(res.level, 3, 'with the floor rung kept');
  t = feed(res, { fps: 45, goal: 60, seconds: 5, t0: t, hz: 120 });
  assert.strictEqual(res.level, 4, 'under 60, pixels go first');
  assert.strictEqual(res.fpsCap, 60);
});

test('a lifted cap that the GPU cannot hold comes back without costing a rung', () => {
  const res = new R.Resolution({ level: 3, floor: 3 });
  let t = feed(res, { fps: 70, goal: 120, seconds: 5, t0: 0, hz: 120 });
  assert.strictEqual(res.fpsCap, 60);
  t = feed(res, { fps: 60, goal: 60, seconds: 62, t0: t, hz: 120 });
  assert.strictEqual(res.fpsCap, 0, 'the full rate is tried again after a minute');
  const level = res.level;
  t = feed(res, { fps: 70, goal: 120, seconds: 2.5, t0: t, hz: 120 });
  assert.strictEqual(res.fpsCap, 60, 'capped again at once');
  assert.strictEqual(res.level, level, 'at the same rung');
});

test('a phone that nearly holds 120 on few pixels gives the rate for the pixels', () => {
  // The Realme 12 Pro+ on 1.3.3: 114 of 120 fps at 210 thousand pixels, neither slow nor fast.
  const res = new R.Resolution({ level: 6, floor: 3 });
  let t = feed(res, { fps: 114, goal: 120, seconds: 13, t0: 0, hz: 120 });
  assert.strictEqual(res.level, 6);
  assert.strictEqual(res.fpsCap, 60, 'ten seconds without a step up: 60 instead');
  t = feed(res, { fps: 60, goal: 60, seconds: 28, t0: t, hz: 120 });
  assert.strictEqual(res.level, 3, 'and the room goes to pixels, a rung every few seconds');
  assert.strictEqual(res.fpsCap, 60);
  // Under the floor a cap is never lifted, however long it has been.
  const low = new R.Resolution({ level: 5, floor: 3 });
  t = feed(low, { fps: 70, goal: 120, seconds: 5, t0: 0, hz: 120 });
  assert.strictEqual(low.fpsCap, 60);
  t = feed(low, { fps: 60, goal: 60, seconds: 8, t0: t, hz: 120 });
  t = feed(low, { fps: 40, goal: 60, seconds: 3, t0: t, hz: 120 }); // rung 4 is too slow: back to 5
  assert.strictEqual(low.level, 5);
  for (let i = 0; i < 3000 && low.level === 5; i++) t = feed(low, { fps: 57, goal: 60, seconds: 0.1, t0: t, hz: 120 });
  assert.strictEqual(low.fpsCap, 60, 'five minutes on: still 60');
});

test('a phone with room climbs at the full rate and is never capped', () => {
  const res = new R.Resolution({ level: 5, floor: 3 });
  feed(res, { fps: 120, goal: 120, seconds: 40, t0: 0, hz: 120 });
  assert.strictEqual(res.fpsCap, 0);
  assert.strictEqual(res.level, 0);
});

test('with the floor at the last rung, pixels go before the rate does', () => {
  const res = new R.Resolution({ level: 4, floor: R.LEVELS.length - 1 });
  let t = feed(res, { fps: 70, goal: 120, seconds: 13, t0: 0, hz: 120 });
  assert.strictEqual(res.level, 7);
  assert.strictEqual(res.fpsCap, 0);
  t = feed(res, { fps: 114, goal: 120, seconds: 30, t0: t, hz: 120 });
  assert.strictEqual(res.fpsCap, 0, 'and 114 of 120 stays as it is');
});

test('a cap lifts one even rate at a time, and a rate that holds is kept', () => {
  assert.strictEqual(R.fasterFps(60, 120, 60, [60, 90, 120]), 90);
  assert.strictEqual(R.fasterFps(90, 120, 90, [60, 90, 120]), 0, 'nothing between 90 and 120: the full rate is next');
  assert.strictEqual(R.fasterFps(60, 120, 120), 0, 'a panel that stays at 120 Hz has nothing between 60 and 120');
  assert.strictEqual(R.fasterFps(40, 60, 120, [60, 90, 120]), 45);
  const res = new R.Resolution({ level: 3, floor: 3 });
  res.modes = [60, 90, 120];
  res.target = 120;
  let t = feed(res, { fps: 70, goal: 120, seconds: 5, t0: 0, hz: 120 });
  t = feed(res, { fps: 70, goal: 90, seconds: 5, t0: t, hz: 90 });
  assert.strictEqual(res.fpsCap, 60);
  while (res.fpsCap === 60 && t < 200000) t = feed(res, { fps: 60, goal: 60, seconds: 0.1, t0: t, hz: 60 });
  assert.ok(t > 60000 && t < 80000, `two steps down in one slow spell: a minute after the second, not two (${t} ms)`);
  assert.strictEqual(res.fpsCap, 90, '90 is tried first');
  t = feed(res, { fps: 90, goal: 90, seconds: 4, t0: t, hz: 90 });
  assert.strictEqual(res.fpsCap, 0, '90 held: the full rate is next');
  t = feed(res, { fps: 100, goal: 120, seconds: 2.5, t0: t, hz: 120 });
  assert.strictEqual(res.fpsCap, 90, '120 did not hold: back to 90, not to 60');
});

test('a lifted cap that falls far short waits much longer before the next try', () => {
  const far = new R.Resolution({ level: 3, floor: 3 });
  const near = new R.Resolution({ level: 3, floor: 3 });
  for (const [res, fps] of [[far, 66], [near, 104]]) {
    let t = feed(res, { fps: 66, goal: 120, seconds: 5, t0: 0, hz: 120 });
    t = feed(res, { fps: 60, goal: 60, seconds: 62, t0: t, hz: 120 });
    assert.strictEqual(res.fpsCap, 0);
    t = feed(res, { fps, goal: 120, seconds: 2.5, t0: t, hz: 120 });
    assert.strictEqual(res.fpsCap, 60);
    res.at = t;
  }
  assert.ok(far.state(far.at).capRetryIn >= 400, `far short: ${far.state(far.at).capRetryIn} s`);
  assert.ok(near.state(near.at).capRetryIn <= 130, `close: ${near.state(near.at).capRetryIn} s`);
});

test('a world starts at the rate it settled on last time', () => {
  const res = new R.Resolution({ level: 4, floor: 3 });
  res.forget(0);
  res.capAt(60, 0);
  assert.strictEqual(res.fpsCap, 60);
  let t = feed(res, { fps: 60, goal: 60, seconds: 200, t0: 0, hz: 120 });
  assert.strictEqual(res.fpsCap, 60, 'no try for the first five minutes');
  t = feed(res, { fps: 60, goal: 60, seconds: 110, t0: t, hz: 120 });
  assert.strictEqual(res.fpsCap, 0, 'then one');
});

// A cap under 60 is what makes a world feel slow, and a hot phone or a busy moment can leave one
// behind. So an old one is not taken on trust.
test('an old cap under 60 from last time is tried again within seconds, and goes when the phone holds more', () => {
  const res = new R.Resolution({ level: 5, floor: 3 });
  res.target = 60;
  res.forget(0);
  res.capAt(30, 0); // no stamp: nobody knows when the phone showed it
  assert.ok(res.state(0).early);
  let t = feed(res, { fps: 30, goal: 30, seconds: 7, t0: 0, hz: 60 });
  assert.strictEqual(res.fpsCap, 30, 'not in a world\'s first seconds, which are busy ones');
  t = feed(res, { fps: 30, goal: 30, seconds: 2, t0: t, hz: 60 });
  assert.strictEqual(res.fpsCap, 0, 'after five even seconds, not after five minutes');
  assert.strictEqual(res.level, 7, 'on half the pixels: twice the rate costs the GPU no more');
  t = feed(res, { fps: 60, goal: 60, seconds: 30, t0: t, hz: 60 });
  assert.strictEqual(res.fpsCap, 0, 'the full rate holds: it stays');
  assert.ok(res.level <= 4, 'and the room then goes to pixels, a rung every few seconds');
});

test('an old cap that the phone still needs comes back at once, and is tried a minute later, then ever less often', () => {
  const capacity = R.LEVELS[7].budget * 60 * 0.8; // 48 of 60 on the fewest pixels; at 30 it holds rung 6
  const notes = [];
  const res = new R.Resolution({ level: 6, floor: 3, log: (text) => notes.push(text) });
  res.target = 60;
  res.forget(0);
  res.capAt(30, 0, -7200000); // the phone showed it two hours ago
  assert.ok(res.state(0).early);
  let t = phone(res, { capacity, seconds: 12, t0: 0 });
  assert.strictEqual(res.fpsCap, 30, 'tried, and back within about two seconds');
  assert.strictEqual(res.level, 6, 'on the rung it had');
  assert.ok(notes.some((text) => /full frame rate again on rung 7/.test(text)) && notes.some((text) => /still too slow at the higher rate on rung 7/.test(text)));
  assert.ok(res.capSeenAt > 7000 && res.capSeenAt <= t, 'the phone showed it just now');
  assert.ok(!res.state(t).early);
  const tries = () => notes.filter((text) => /full frame rate again/.test(text)).length;
  t = phone(res, { capacity, seconds: 48, t0: t });
  assert.strictEqual(tries(), 1, 'not again within the minute');
  t = phone(res, { capacity, seconds: 30, t0: t });
  assert.strictEqual(tries(), 2, 'a minute on: the first may have met a busy moment');
  t = phone(res, { capacity, seconds: 3510, t0: t });
  assert.strictEqual(res.fpsCap, 30);
  assert.ok(tries() >= 8 && tries() <= 10, `in an hour: after 1, 2, 4 and 8 minutes, then every ten (${tries()})`);
});

test('a cap the phone showed lately is taken on trust for a minute', () => {
  const res = new R.Resolution({ level: 5, floor: 3 });
  res.target = 60;
  res.forget(0);
  res.capAt(30, 0, -120000); // two minutes ago
  assert.ok(!res.state(0).early);
  let t = feed(res, { fps: 30, goal: 30, seconds: 55, t0: 0, hz: 60 });
  assert.strictEqual(res.fpsCap, 30, 'like a cap found just now: not in the first minute');
  t = feed(res, { fps: 30, goal: 30, seconds: 10, t0: t, hz: 60 });
  assert.strictEqual(res.fpsCap, 0, 'then it is tried');
});

test('on a panel with more refresh rates an old cap climbs one even rate at a time', () => {
  const res = new R.Resolution({ level: 3, floor: 3 });
  res.target = 60;
  res.modes = [60, 90, 120];
  res.forget(0);
  res.capAt(30, 0);
  const seen = [];
  let t = 0;
  for (let i = 0; i < 300 && res.fpsCap; i++) {
    const cap = res.fpsCap; // the page draws what the ladder allows
    t = feed(res, { fps: cap, goal: cap, seconds: 0.1, t0: t, hz: 120 });
    if (res.fpsCap !== cap) seen.push([res.fpsCap, t / 1000]);
  }
  assert.deepStrictEqual(seen.map((s) => s[0]), [40, 45, 0]);
  assert.ok(seen[0][1] > 7 && seen[2][1] - seen[0][1] < 8, `the first after five even seconds, the others seconds apart (${seen.map((s) => s[1])})`);
  assert.strictEqual(res.level, 5, 'two rungs for twice the rate, counted from where the run began');
});

// A phone whose GPU draws `capacity` pixels a second (times `busy`): what the page reports on the
// rung and at the rate the ladder has it, ten times a second.
function phone(res, { capacity, busy = 1, target = 60, seconds, t0, hz = 60 }) {
  let t = t0;
  for (let i = 0; i < seconds * 10; i++, t += 100) {
    const goal = res.fpsCap ? Math.min(target, res.fpsCap) : target;
    res.sample(Math.min(goal, (capacity * busy) / R.LEVELS[res.level].budget), goal, t, 2, hz);
  }
  return t;
}

test('a world capped at 30 gets its 60 back on the pixels the phone holds at 60', () => {
  // Holds rung 4 at 60 with a little to spare, and starts with a cap of 30 it once needed.
  const capacity = R.LEVELS[4].budget * 60 * 1.02;
  const notes = [];
  const res = new R.Resolution({ level: 4, floor: 3, log: (text) => notes.push(text) });
  res.target = 60;
  res.forget(0);
  res.capAt(30, 0, -60000); // the phone showed it a minute ago: on trust for now
  // At 30 there is room, so the ladder climbs, to a rung the phone only holds at 30. (Up to 1.3.3
  // the 60 was then tried on that rung, failed every time, and the world stayed at 30.)
  let t = phone(res, { capacity, seconds: 55, t0: 0 });
  assert.strictEqual(res.fpsCap, 30);
  assert.strictEqual(res.level, 2);
  t = phone(res, { capacity, seconds: 60, t0: t });
  assert.strictEqual(res.fpsCap, 0, '60 again when the cap is tried');
  assert.strictEqual(res.level, 4, 'on the rung this phone holds at 60');
  assert.ok(notes.some((text) => /full frame rate again on rung 5/.test(text)), 'tried on half the pixels of rung 2');
  assert.ok(!notes.some((text) => /still too slow at the higher rate/.test(text)));
});

test('a busy half minute costs a world its 60 for about a minute, not for good', () => {
  const capacity = R.LEVELS[4].budget * 60 * 1.02;
  const res = new R.Resolution({ level: 4, floor: 3 });
  res.target = 60;
  let t = phone(res, { capacity, busy: 0.2, seconds: 30, t0: 0 }); // a fifth of its GPU: hot, or busy elsewhere
  assert.strictEqual(res.fpsCap, 30, 'down to the fewest pixels, then 30');
  assert.strictEqual(res.level, 7);
  t = phone(res, { capacity, seconds: 100, t0: t });
  assert.strictEqual(res.fpsCap, 0);
  assert.strictEqual(res.level, 4, 'back where it was');
});

test('a phone that cannot hold more keeps its cap and its rung', () => {
  const capacity = R.LEVELS[7].budget * 60 * 0.7; // 42 of 60 on the fewest pixels
  const res = new R.Resolution({ level: 7, floor: 3 });
  res.target = 60;
  let t = phone(res, { capacity, seconds: 100, t0: 0 });
  assert.strictEqual(res.fpsCap, 30, 'tried after a minute, and back');
  assert.strictEqual(res.level, 6, 'the rung it climbed to at 30 is kept');
  assert.ok(res.state(t).moves.some((m) => /still too slow at the higher rate on rung 7/.test(m.text)));
  assert.ok(res.state(t).capRetryIn > 60 && res.state(t).capRetryIn < 130, `the next try two minutes after this one (${res.state(t).capRetryIn} s)`);
});

test('a cap carries the time the phone last showed it', () => {
  const res = new R.Resolution({ level: R.LEVELS.length - 1 });
  let t = feed(res, { fps: 40, script: 14, seconds: 5, t0: 0 });
  assert.strictEqual(res.fpsCap, 30);
  assert.ok(res.capSeenAt > 0 && res.capSeenAt <= t, 'found in this visit: now');
  t = feed(res, { fps: 30, goal: 30, seconds: 62, t0: t });
  assert.strictEqual(res.fpsCap, 0);
  assert.strictEqual(res.capSeenAt, null, 'lifted: nothing shown yet');
  res.capAt(45, t, t - 1000);
  res.forget(t);
  assert.strictEqual(res.capSeenAt, null, 'another world');
  assert.ok(!res.state(t).early);
});

test('the canvas is larger than what is rendered, and never larger than the panel', () => {
  for (const [i, rung] of R.LEVELS.entries()) {
    assert.ok(rung.canvas >= rung.budget * 1.7, `rung ${i}: the page's own filter does most of the upscale`);
    if (i) assert.ok(rung.budget < R.LEVELS[i - 1].budget && rung.canvas <= R.LEVELS[i - 1].canvas, `rung ${i} is cheaper than rung ${i - 1}`);
  }
  assert.strictEqual(R.renderFor(0, 360, 804, 3).maxPixelRatio, 3, 'rung 0 is the panel itself on a 1080 x 2412 screen');
});

test('room to spare: one rung up after six seconds at the goal, and a rung that was too slow waits', () => {
  const res = new R.Resolution({ level: 4 });
  let t = feed(res, { fps: 60, seconds: 9, t0: 0 }); // 2.5 s settle + 6 s at the goal
  assert.strictEqual(res.level, 3);
  t = feed(res, { fps: 30, seconds: 5, t0: t }); // too slow there
  assert.strictEqual(res.level, 4);
  t = feed(res, { fps: 60, seconds: 10, t0: t }); // fine again, but rung 3 is blocked for a minute
  assert.strictEqual(res.level, 4);
  feed(res, { fps: 60, seconds: 60, t0: t });
  assert.ok(res.level < 4, 'tried again later');
});

test('nothing is learned while the page does not draw or sleeps', () => {
  const res = new R.Resolution({ level: 3 });
  feed(res, { fps: 0, seconds: 20, t0: 0 });
  feed(res, { fps: 30, goal: 0, seconds: 20, t0: 20000 });
  assert.strictEqual(res.level, 3);
});

test('rungs are pixel counts, whatever the CSS pixel ratio', () => {
  const a = R.renderFor(3, 412, 915, 2.625);
  const b = R.renderFor(3, 360, 800, 3);
  const px = (r, w, h) => Math.round(w * r.maxPixelRatio) * Math.round(h * r.maxPixelRatio);
  assert.ok(Math.abs(px(a, 412, 915) - R.LEVELS[3].canvas) / R.LEVELS[3].canvas < 0.02);
  assert.ok(Math.abs(px(b, 360, 800) - R.LEVELS[3].canvas) / R.LEVELS[3].canvas < 0.02);
  assert.strictEqual(R.renderFor(0, 360, 640, 1).maxPixelRatio, 1, 'never above the screen');
  assert.ok(R.renderFor(99, 412, 915, 2.625).renderBudget > 0, 'an out-of-range rung is clamped');
  assert.strictEqual(R.goalFps(60, 90), 45);
  assert.strictEqual(R.goalFps(60, 120), 60);
  assert.strictEqual(R.goalFps(120, 60), 60);
});
