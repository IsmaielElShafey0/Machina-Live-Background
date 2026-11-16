// The now-playing helper: reading its lines defensively, and keeping it running without ever
// letting it get in the way.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { NowPlaying, parseLine } = require('../../src/main/nowplaying');

const quiet = { log() {}, error() {} };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('lines: a track, nothing playing, and everything else ignored', () => {
  assert.deepEqual(parseLine('{"title":"Song","artist":"Band","playing":true}'), { title: 'Song', artist: 'Band', playing: true });
  assert.deepEqual(parseLine('{"title":"Song"}'), { title: 'Song', artist: '', playing: false });
  assert.equal(parseLine('null'), null);
  assert.equal(parseLine('{"title":"","artist":"Band"}'), null, 'no title is nothing to show');
  assert.equal(parseLine('{"title":7}'), null);
  for (const junk of ['', 'hello', '{"title":', '[1]', '"text"', '5', 7, undefined]) assert.equal(parseLine(junk), undefined, String(junk));
});

test('lines: length caps and control characters', () => {
  const track = parseLine(JSON.stringify({ title: `  A\u0000B\u001b[31m\n${'x'.repeat(500)}`, artist: 'y'.repeat(500), playing: 'yes', extra: { a: 1 } }));
  assert.equal(track.title.length, 200);
  assert.equal(/[\u0000-\u001f]/.test(track.title), false);
  assert.equal(track.title.startsWith('A B [31m'), true);
  assert.equal(track.artist.length, 200);
  assert.equal(track.playing, false, 'only a real true counts');
  assert.deepEqual(Object.keys(track), ['title', 'artist', 'playing']);
  assert.equal(parseLine(`{"title":"${'x'.repeat(5000)}"}`), undefined, 'a line longer than any real one');
});

// A stand-in for child_process.spawn: each call gives a controllable fake process.
function fakeSpawn() {
  const procs = [];
  const spawn = () => {
    const proc = new EventEmitter();
    proc.stdout = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.stdin = Object.assign(new EventEmitter(), { ended: false, end() { this.ended = true; } });
    proc.killed = false;
    proc.kill = () => { proc.killed = true; };
    procs.push(proc);
    return proc;
  };
  return { spawn, procs };
}

function helper(options = {}) {
  const changes = [];
  const fake = fakeSpawn();
  const np = new NowPlaying('helper.exe', (t) => changes.push(t), { log: quiet, spawn: fake.spawn, exists: () => true, timing: { retry: 10, retryMax: 40, healthy: 60000, giveUp: 3 }, ...options });
  return { np, changes, procs: fake.procs };
}

test('runs only while wanted, and tells each change once', () => {
  const { np, changes, procs } = helper();
  assert.equal(np.state, 'off');
  np.set(true);
  assert.equal(procs.length, 1);
  assert.equal(np.state, 'running');
  procs[0].stdout.emit('data', Buffer.from('{"title":"One","artist":"A","playing":true}\n{"title":"One","artist":"A","playing":true}\n'));
  procs[0].stdout.emit('data', Buffer.from('{"title":"Two","art'));
  procs[0].stdout.emit('data', Buffer.from('ist":"B","playing":false}\nnot json\nnull\n'));
  assert.deepEqual(changes, [{ title: 'One', artist: 'A', playing: true }, { title: 'Two', artist: 'B', playing: false }, null]);
  np.set(true); // no second process
  assert.equal(procs.length, 1);
  procs[0].stdout.emit('data', Buffer.from('{"title":"Three","artist":"","playing":true}\n'));
  np.set(false);
  assert.equal(procs[0].stdin.ended, true, 'the helper is asked to leave by closing its stdin');
  assert.equal(np.state, 'off');
  assert.equal(changes.at(-1), null, 'a stopped helper means nothing is playing');
  procs[0].emit('exit', 0, null); // its exit after being stopped starts nothing
  assert.equal(procs.length, 1);
});

test('a helper that dies is started again with growing waits, then left alone', async () => {
  const { np, changes, procs } = helper();
  np.set(true);
  procs[0].stdout.emit('data', Buffer.from('{"title":"One","artist":"A","playing":true}\n'));
  procs[0].emit('exit', 1, null);
  assert.equal(np.state, 'waiting');
  assert.equal(changes.at(-1), null);
  await sleep(25);
  assert.equal(procs.length, 2, 'started again');
  procs[1].emit('error', new Error('spawn EPERM'));
  procs[1].emit('exit', 1, null); // both events for one death count once
  await sleep(45);
  assert.equal(procs.length, 3);
  procs[2].emit('exit', 1, null);
  assert.equal(np.state, 'failed', 'three failed runs in a row');
  await sleep(60);
  assert.equal(procs.length, 3, 'no more attempts in this session');
  // Switching the setting off and on is a fresh start.
  np.set(false);
  np.set(true);
  assert.equal(procs.length, 4);
  np.set(false);
});

test('"this Windows has no media session" (exit code 2) is not retried', async () => {
  const { np, procs } = helper();
  np.set(true);
  procs[0].emit('exit', 2, null);
  assert.equal(np.state, 'failed');
  await sleep(30);
  assert.equal(procs.length, 1);
});

test('a missing or blocked helper never throws', () => {
  const missing = helper({ exists: () => false });
  missing.np.set(true);
  assert.equal(missing.np.state, 'failed');
  assert.equal(missing.procs.length, 0);
  assert.equal(missing.np.available, false);

  const blocked = new NowPlaying('helper.exe', () => {}, { log: quiet, exists: () => true, spawn: () => { throw new Error('EACCES'); }, timing: { retry: 5, giveUp: 1 } });
  blocked.set(true);
  assert.equal(blocked.state, 'failed');
  blocked.set(false);
});

test('a flood without line ends does not grow the buffer', () => {
  const { np, changes, procs } = helper();
  np.set(true);
  for (let i = 0; i < 50; i++) procs[0].stdout.emit('data', Buffer.from('x'.repeat(1000)));
  assert.equal(np.buffer.length <= 9000, true);
  procs[0].stdout.emit('data', Buffer.from('\n{"title":"After","artist":"","playing":true}\n'));
  assert.equal(changes.at(-1).title, 'After');
  np.set(false);
});
