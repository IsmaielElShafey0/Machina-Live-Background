// A wallpaper page that keeps crashing: reload with growing waits, fall back, then stop.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { CrashGuard } = require('../../src/main/recovery');

const MIN = 60000;

// A page that is loaded at `t` and dies `lived` ms later.
const run = (guard, t, lived) => {
  guard.loaded(t);
  return guard.crashed(t + lived);
};

test('one crash is a plain reload after a short wait', () => {
  assert.deepEqual(run(new CrashGuard(), 0, 2 * 60 * MIN), { action: 'reload', delay: 1500 });
});

test('crashes soon after each reload wait longer and ask for a safer setup at the third', () => {
  const guard = new CrashGuard();
  assert.deepEqual(run(guard, 0, 4000), { action: 'reload', delay: 1500 });
  assert.deepEqual(run(guard, 6000, 4000), { action: 'reload', delay: 5000 });
  assert.deepEqual(run(guard, 16000, 4000), { action: 'safe', delay: 15000 });
  assert.deepEqual(run(guard, 36000, 4000), { action: 'safe', delay: 15000 });
});

test('a page that hangs is only caught after half a minute: it still counts as a streak', () => {
  const guard = new CrashGuard();
  const actions = [];
  for (let i = 0; i < 3; i++) actions.push(run(guard, i * MIN, 40000).action);
  assert.deepEqual(actions, ['reload', 'reload', 'safe']);
});

test('a page that ran fine for a while starts over', () => {
  const guard = new CrashGuard();
  for (let i = 0; i < 20; i++) assert.deepEqual(run(guard, i * 60 * MIN, 6 * MIN), { action: 'reload', delay: 1500 });
  run(guard, 0, 1000);
  run(guard, 2000, 1000);
  assert.deepEqual(run(guard, 4000, 10 * MIN), { action: 'reload', delay: 1500 }, 'a long run in between ends the streak');
});

test('the sixth crash in a streak stops the reloading, until reset', () => {
  const guard = new CrashGuard();
  const actions = [];
  for (let i = 0; i < 7; i++) actions.push(run(guard, i * 20000, 3000).action);
  assert.deepEqual(actions, ['reload', 'reload', 'safe', 'safe', 'safe', 'stop', 'stop']);
  assert.equal(run(guard, 60 * MIN, 30 * MIN).action, 'stop', 'stays stopped: nothing reloads it by itself');
  guard.reset();
  assert.deepEqual(run(guard, 120 * MIN, 1000), { action: 'reload', delay: 1500 });
});
