// The playlist: next, previous, random, the shuffle bag and the rotation clock.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Playlist, RotationClock } = require('../../src/main/playlist');

// A repeatable "random": the same seed gives the same run.
function seeded(seed) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

const ALL = ['machina', 'abyss', 'alien', 'anime', 'calavera', 'dragon', 'oni'];

// Follows the playlist the way the app does: pick, then report the move.
function play(list, dir, state, options) {
  const pick = list.pick(dir, { pool: ALL, current: state.current, ...options });
  if (!pick) return null;
  list.moved(state.current, pick.id, pick.back);
  state.current = pick.id;
  return pick.id;
}

test('shuffle: every wallpaper once per round, never the same one twice in a row', () => {
  for (const seed of [1, 2, 3, 42, 1000]) {
    const list = new Playlist({ random: seeded(seed) });
    const state = { current: 'machina' };
    const shown = ['machina'];
    for (let i = 0; i < 70; i++) shown.push(play(list, 1, state));
    for (let i = 1; i < shown.length; i++) assert.notEqual(shown[i], shown[i - 1], `seed ${seed}: repeat at ${i}`);
    // A round is the wallpaper that was showing when it began plus the six others: all seven.
    for (let round = 0; round < 10; round++) assert.deepEqual(shown.slice(round * 6, round * 6 + 7).sort(), [...ALL].sort(), `seed ${seed}: round ${round}`);
  }
});

test('random uses the same bag whatever the order', () => {
  const list = new Playlist({ random: seeded(7) });
  const state = { current: 'machina' };
  const shown = new Set(['machina']);
  for (let i = 0; i < 6; i++) shown.add(play(list, 'random', state, { order: 'sequence' }));
  assert.equal(shown.size, 7);
});

test('sequence: menu order, wrapping around, both ways', () => {
  const list = new Playlist();
  const state = { current: 'dragon' };
  assert.equal(play(list, 1, state, { order: 'sequence' }), 'oni');
  assert.equal(play(list, 1, state, { order: 'sequence' }), 'machina');
  const fresh = new Playlist();
  assert.deepEqual(fresh.pick(-1, { pool: ALL, current: 'machina', order: 'sequence' }), { id: 'oni', back: true });
  // A wallpaper outside the pool is showing: the pool starts from its beginning.
  assert.equal(fresh.pick(1, { pool: ['abyss', 'oni'], current: 'anime', order: 'sequence' }).id, 'abyss');
});

test('previous walks back through what was shown, also outside the pool', () => {
  const list = new Playlist({ random: seeded(5) });
  const state = { current: 'machina' };
  const a = play(list, 1, state);
  const b = play(list, 1, state);
  assert.equal(play(list, -1, state), a);
  assert.equal(play(list, -1, state), 'machina');
  assert.notEqual(b, a);
  // Nothing left to go back to: the wallpaper before this one in menu order.
  assert.equal(play(list, -1, state, { order: 'sequence' }), 'oni');

  const picky = new Playlist();
  picky.moved('anime', 'abyss'); // a pick by hand, from a wallpaper that is no favourite
  assert.deepEqual(picky.pick(-1, { pool: ['abyss', 'oni'], playable: ALL, current: 'abyss' }), { id: 'anime', back: true });
  // A wallpaper that broke or was removed since is skipped.
  picky.moved('dragon', 'abyss');
  picky.moved('gone', 'abyss');
  assert.equal(picky.pick(-1, { pool: ALL, playable: ALL, current: 'abyss' }).id, 'dragon');
});

test('a pick by hand counts as played in the current round', () => {
  const list = new Playlist({ random: seeded(9), left: ['abyss', 'oni', 'anime'] });
  list.moved('machina', 'oni');
  assert.deepEqual(list.left, ['abyss', 'anime']);
  const state = { current: 'oni' };
  const next = [play(list, 1, state, { pool: ['abyss', 'oni', 'anime'] }), play(list, 1, state, { pool: ['abyss', 'oni', 'anime'] })];
  assert.deepEqual(next.sort(), ['abyss', 'anime']);
});

test('the bag follows the pool: removed wallpapers leave it, a restart continues the round', () => {
  const list = new Playlist({ random: seeded(3), left: ['abyss', 'gone', 'oni'] });
  const first = list.pick(1, { pool: ['machina', 'abyss', 'oni'], current: 'machina' }).id;
  assert.equal(['abyss', 'oni'].includes(first), true);
  assert.equal(list.left.includes('gone'), false);
  assert.equal(list.left.length, 1);
});

test('nothing to go to: one wallpaper, or none', () => {
  const list = new Playlist();
  for (const dir of [1, -1, 'random']) {
    assert.equal(list.pick(dir, { pool: ['machina'], current: 'machina' }), null);
    assert.equal(list.pick(dir, { pool: [], current: 'machina' }), null);
    assert.equal(list.pick(dir, { pool: ['machina'], current: 'machina', order: 'sequence' }), null);
  }
  // One other wallpaper: it is the answer every time.
  assert.equal(list.pick(1, { pool: ['machina', 'oni'], current: 'machina' }).id, 'oni');
  assert.equal(list.pick('random', { pool: ['oni'], current: 'machina' }).id, 'oni');
});

test('history is capped', () => {
  const list = new Playlist();
  for (let i = 0; i < 200; i++) list.moved(`w${i}`, `w${i + 1}`);
  assert.equal(list.history.length, 50);
  assert.equal(list.history.at(-1), 'w199');
});

test('the rotation clock counts watched seconds only', () => {
  const clock = new RotationClock();
  let due = 0;
  for (let i = 0; i < 299; i++) due += clock.tick(300, true) ? 1 : 0;
  assert.equal(due, 0);
  assert.equal(clock.remaining(300), 1);
  for (let i = 0; i < 1000; i++) due += clock.tick(300, false) ? 1 : 0; // paused, covered, asleep
  assert.equal(due, 0);
  assert.equal(clock.tick(300, true), true);
  assert.equal(clock.remaining(300), 300, 'starts over');
  for (let i = 0; i < 100; i++) clock.tick(300, true);
  clock.reset(); // a pick by hand
  assert.equal(clock.remaining(300), 300);
  assert.equal(clock.tick(0, true), false, 'no period, no rotation');
  // A shorter period chosen while waiting: due at the next tick, not after another full wait.
  for (let i = 0; i < 400; i++) clock.tick(900, true);
  assert.equal(clock.tick(300, true), true);
});
