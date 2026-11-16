// The log file: lines, rotation, the memory tail, and a chatty source being cut short.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Log, hookConsole } = require('../../src/main/log');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'machina-log-'));
const read = (file) => fs.readFileSync(file, 'utf8');

test('lines carry a time and a level, errors reach the disk at once', () => {
  const dir = tmp();
  const log = new Log({ dir: path.join(dir, 'logs'), now: () => new Date(2026, 10, 10, 9, 5, 3, 7) });
  log.info('started %s', 'machina');
  assert.equal(fs.existsSync(log.file), false, 'ordinary lines wait for the next flush');
  log.error('boom');
  assert.deepEqual(read(log.file).split('\n'), ['2026-11-10 09:05:03.007   started machina', '2026-11-10 09:05:03.007 E boom', '']);
  log.warn('careful');
  log.flush();
  assert.ok(read(log.file).endsWith('W careful\n'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('an Error is written with its stack, one log line per line', () => {
  const dir = tmp();
  const log = new Log({ dir });
  log.error('failed:', new Error('no device'));
  const lines = read(log.file).trim().split('\n');
  assert.ok(lines[0].endsWith('E failed: Error: no device'));
  assert.ok(lines.length > 1 && lines.every((l) => / E /.test(l.slice(23, 26))));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the file is capped: one old file is kept, never more than two', () => {
  const dir = tmp();
  const log = new Log({ dir, maxBytes: 2000 });
  for (let i = 0; i < 400; i++) {
    log.info(`line ${i} ${'x'.repeat(40)}`);
    log.flush();
  }
  assert.deepEqual(fs.readdirSync(dir).sort(), ['machina.log', 'machina.old.log']);
  assert.ok(fs.statSync(log.file).size <= 2000);
  assert.ok(fs.statSync(log.oldFile).size <= 2000);
  assert.ok(read(log.file).includes('line 399 '));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('tail() gives the last lines, also after a restart', () => {
  const dir = tmp();
  const first = new Log({ dir });
  for (let i = 0; i < 30; i++) first.info(`old ${i}`);
  first.flush();
  const second = new Log({ dir });
  second.info('new 0');
  const tail = second.tail(5);
  assert.equal(tail.length, 5);
  assert.ok(tail[4].endsWith('new 0'));
  assert.ok(tail[3].endsWith('old 29'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('without a folder nothing is written, the tail still works (snapshot runs)', () => {
  const log = new Log();
  log.error('only in memory');
  assert.ok(log.tail(1)[0].endsWith('only in memory'));
});

test('a source that floods is cut short and the cut is reported', () => {
  let t = 0;
  const log = new Log({ now: () => new Date(t) });
  let passed = 0;
  for (let i = 0; i < 600; i++) {
    t += 16; // one line per frame for ten seconds
    if (log.allow('page', 40, 10000)) passed++;
  }
  assert.equal(passed, 40);
  t += 1000;
  assert.equal(log.allow('page', 40, 10000), true, 'a new window lets lines through again');
  assert.ok(log.tail(1)[0].includes('560 more lines from page were left out'));
  assert.equal(log.allow('other', 1), true, 'sources are counted apart');
});

test('a log that cannot be written never throws', () => {
  const dir = tmp();
  const blocker = path.join(dir, 'file');
  fs.writeFileSync(blocker, '');
  const log = new Log({ dir: path.join(blocker, 'logs') }); // a folder inside a file cannot exist
  assert.doesNotThrow(() => log.error('still fine'));
  assert.ok(log.tail(1)[0].endsWith('still fine'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('hookConsole copies console output into the log and still prints it', () => {
  const printed = [];
  const fake = { log: (...a) => printed.push(['log', ...a]), info() {}, warn() {}, error: (...a) => printed.push(['error', ...a]) };
  const log = new Log();
  hookConsole(log, fake);
  fake.log('[machina] attached:', 'raised', { a: 1 });
  fake.error('[machina] bad');
  assert.deepEqual(printed, [['log', '[machina] attached:', 'raised', { a: 1 }], ['error', '[machina] bad']]);
  const tail = log.tail(2);
  assert.ok(tail[0].endsWith('   [machina] attached: raised { a: 1 }'));
  assert.ok(tail[1].endsWith(' E [machina] bad'));
});
