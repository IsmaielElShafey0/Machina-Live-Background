// The audio helper: its packet stream, and what happens when it will not start or keeps dying.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const { Loopback, PacketParser } = require('../../src/main/loopback');

const quiet = { log() {}, error() {} };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function packet(rate, samples) {
  const b = Buffer.alloc(8 + samples.length * 4);
  b.writeUInt32LE(rate, 0);
  b.writeUInt32LE(samples.length, 4);
  samples.forEach((s, i) => b.writeFloatLE(s, 8 + i * 4));
  return b;
}

test('packets are read whole, however the bytes are split', () => {
  const got = [];
  const parser = new PacketParser((rate, samples) => got.push([rate, [...samples]]));
  const stream = Buffer.concat([packet(48000, [0.5, -0.5, 0.25]), packet(44100, [1]), packet(48000, [])]);
  for (let i = 0; i < stream.length; i += 3) assert.equal(parser.push(stream.subarray(i, i + 3)), true);
  assert.deepEqual(got, [[48000, [0.5, -0.5, 0.25]], [44100, [1]], [48000, []]]);
  assert.equal(parser.buffer.length, 0);
});

test('a header that cannot be audio stops the stream instead of buffering it', () => {
  const parser = new PacketParser(() => assert.fail('no packet expected'));
  // What a desynced stream looks like: sample data where a header should be.
  const junk = Buffer.alloc(64);
  for (let i = 0; i < 16; i++) junk.writeFloatLE(0.123 * (i + 1), i * 4);
  assert.equal(parser.push(junk), false);
  assert.equal(parser.buffer.length, 0, 'nothing is kept');
  // More than a second of frames in one packet is not something the helper sends either.
  const huge = Buffer.alloc(8);
  huge.writeUInt32LE(48000, 0);
  huge.writeUInt32LE(48001, 4);
  assert.equal(new PacketParser(() => {}).push(huge), false);
});

// A stand-in for child_process.spawn: every call makes a process the test can end.
function fakeSpawn({ throws = false } = {}) {
  const made = [];
  const spawn = () => {
    if (spawn.throws) throw new Error('spawn UNKNOWN');
    const proc = new EventEmitter();
    proc.stdout = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.stdin = Object.assign(new EventEmitter(), { end() { proc.ended = true; } });
    proc.kill = () => { proc.killed = true; setImmediate(() => proc.emit('exit', null, 'SIGTERM')); };
    made.push(proc);
    return proc;
  };
  spawn.throws = throws;
  spawn.made = made;
  return spawn;
}

const timing = { retry: 10, retryMax: 80, fastExit: 40, healthy: 200, giveUp: 3 };
const started = [];
const make = (spawn, extra = {}) => {
  const changes = [];
  const lb = new Loopback('helper.exe', extra.onBatch || (() => {}), { spawn, exists: () => extra.exists !== false, log: quiet, timing, onUsable: (u) => changes.push(u) });
  started.push(lb);
  return { lb, changes };
};
// A failed assertion must not leave a restart timer running (the test run would never end).
test.afterEach(() => started.splice(0).forEach((lb) => lb.stop()));

test('a helper that starts is trusted at once, so the page loads with native audio', () => {
  const spawn = fakeSpawn();
  const { lb, changes } = make(spawn);
  assert.equal(lb.start(), true);
  assert.equal(lb.usable, true);
  assert.equal(lb.state, 'running');
  assert.deepEqual(changes, [true]);
  lb.stop();
});

test('spawn() throwing (a blocked exe) is not an error for the caller', async () => {
  const spawn = fakeSpawn({ throws: true });
  const { lb, changes } = make(spawn);
  assert.equal(lb.start(), false);
  assert.equal(lb.usable, false, 'the page is sent to Chromium capture right away');
  assert.equal(lb.state, 'waiting');
  await sleep(150); // 10 + 20 ms of retries, then it gives up
  assert.equal(lb.state, 'failed');
  assert.equal(lb.usable, false);
  assert.deepEqual(changes, [], 'usable never flipped, so the page was never reloaded');
  await sleep(100);
  assert.equal(lb.state, 'failed', 'no more tries after giving up');
});

test('a missing helper is not retried', () => {
  const spawn = fakeSpawn();
  const { lb } = make(spawn, { exists: false });
  assert.equal(lb.start(), false);
  assert.equal(lb.state, 'failed');
  assert.equal(spawn.made.length, 0);
});

test("'error' without 'exit' (what Node does for a failed spawn) clears the process", () => {
  const spawn = fakeSpawn();
  const { lb, changes } = make(spawn);
  lb.start();
  spawn.made[0].emit('error', new Error('spawn EACCES'));
  assert.equal(lb.proc, null);
  assert.equal(lb.usable, false, 'never proven: the page falls back');
  assert.deepEqual(changes, [true, false]);
  lb.stop();
});

test('a helper that worked and dies is restarted while the page keeps waiting for it', async () => {
  const spawn = fakeSpawn();
  const { lb, changes } = make(spawn);
  lb.start();
  await sleep(60); // past fastExit: proven
  spawn.made[0].emit('exit', 1, null);
  assert.equal(lb.usable, true);
  assert.equal(lb.state, 'waiting');
  await sleep(30);
  assert.equal(spawn.made.length, 2, 'started again');
  assert.equal(lb.state, 'running');
  assert.deepEqual(changes, [true], 'no flip, no page reload');
  lb.stop();
});

test('waits double from 3 s to 60 s, and a healthy run starts over', () => {
  const spawn = fakeSpawn();
  const waits = [];
  const { lb } = make(spawn);
  lb.log = { log() {}, error(msg) { const m = /again in (\d+) s/.exec(msg); if (m) waits.push(Number(m[1])); } };
  lb.timing = { retry: 3000, retryMax: 60000, fastExit: 0, healthy: 1e9, giveUp: 99 };
  const runOnce = () => {
    lb.start();
    spawn.made[spawn.made.length - 1].emit('exit', 1, null);
    clearTimeout(lb.retryTimer);
  };
  for (let i = 0; i < 7; i++) runOnce();
  assert.deepEqual(waits, [3, 6, 12, 24, 48, 60, 60]);
  lb.timing.healthy = 0; // the next run counts as a long one
  runOnce();
  assert.equal(waits.pop(), 3);
  lb.stop();
});

test('after giving up the page is told once, and retry() brings native audio back', async () => {
  const spawn = fakeSpawn();
  const { lb, changes } = make(spawn);
  lb.start();
  await sleep(60); // proven
  spawn.made[0].emit('exit', 1, null); // from here on it dies as soon as it starts: three times, the limit
  for (const [i, wait] of [[1, 20], [2, 30], [3, 50]]) {
    await sleep(wait);
    assert.equal(spawn.made.length, i + 1);
    assert.equal(lb.usable, true, 'still expected back');
    spawn.made[i].emit('exit', 1, null);
  }
  assert.equal(lb.state, 'failed');
  assert.deepEqual(changes, [true, false], 'one switch to Chromium capture');
  lb.retry();
  assert.equal(lb.state, 'running');
  assert.equal(lb.usable, false, 'not trusted until it has stayed up');
  await sleep(60);
  assert.deepEqual(changes, [true, false, true], 'and one switch back');
  lb.stop();
});

test('stop() ends the helper through its stdin and nothing restarts', async () => {
  const spawn = fakeSpawn();
  const { lb } = make(spawn);
  lb.start();
  lb.stop();
  assert.equal(spawn.made[0].ended, true);
  spawn.made[0].emit('exit', 0, null);
  await sleep(40);
  assert.equal(spawn.made.length, 1);
  assert.equal(lb.state, 'stopped');
});

test('audio reaches onBatch in batches, and a desynced stream restarts the helper', async () => {
  const spawn = fakeSpawn();
  const batches = [];
  const { lb } = make(spawn, { onBatch: (rate, samples) => batches.push([rate, samples.length]) });
  lb.start();
  const proc = spawn.made[0];
  proc.stdout.emit('data', Buffer.concat([packet(48000, [0.1, 0.2]), packet(48000, [0.3])]));
  await sleep(40);
  assert.deepEqual(batches, [[48000, 3]]);
  proc.stdout.emit('data', Buffer.from('this is not a packet header at all'));
  assert.equal(proc.killed, true);
  lb.stop();
});

test('the capture format is read from what the helper says', () => {
  const spawn = fakeSpawn();
  const { lb } = make(spawn);
  lb.start();
  spawn.made[0].stderr.emit('data', '[loopback] capturing 48000 Hz, 2 ch, 32-bit float\r\n');
  assert.equal(lb.format, '48000 Hz, 2 ch, 32-bit float');
  lb.stop();
});
