#!/usr/bin/env node
// Runs bin/machina-loopback.exe by itself and checks its stream: packet headers, sample rate, how
// much audio arrives, and that it leaves when its stdin closes (how Machina stops it).
//
//   node scripts/tests/helper-stream.js [--seconds=4] [--tone]
//
// WASAPI loopback delivers nothing while nothing plays, so the script plays a WAV through the
// default output while it listens: silence by default (inaudible, but it makes packets flow), or
// with --tone a very quiet 440 Hz tone, which also proves that real samples come through.
'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PacketParser, helperPath } = require('../../src/main/loopback');

const args = process.argv.slice(2);
const seconds = Number((args.find((a) => a.startsWith('--seconds=')) || '').slice(10)) || 4;
const tone = args.includes('--tone');
const exe = helperPath(path.join(__dirname, '..', '..'), false);
if (!fs.existsSync(exe)) {
  console.log(`FAILED: ${exe} is missing (build it with native/build-native.cmd)`);
  process.exit(1);
}

// 16-bit mono WAV: silence, or a 440 Hz tone at -50 dBFS.
function wav(file, duration) {
  const rate = 48000, n = Math.round(rate * duration);
  const data = Buffer.alloc(n * 2);
  if (tone) for (let i = 0; i < n; i++) data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 104), i * 2);
  const head = Buffer.alloc(44);
  head.write('RIFF', 0); head.writeUInt32LE(36 + data.length, 4); head.write('WAVEfmt ', 8); head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write('data', 36); head.writeUInt32LE(data.length, 40);
  fs.writeFileSync(file, Buffer.concat([head, data]));
}

const sound = path.join(os.tmpdir(), `machina-helper-test-${process.pid}.wav`);
wav(sound, seconds);

let packets = 0, frames = 0, sumSquares = 0, peak = 0, rate = 0, bad = false;
const parser = new PacketParser((r, samples) => {
  packets++;
  frames += samples.length;
  rate = r;
  for (const s of samples) {
    sumSquares += s * s;
    if (Math.abs(s) > peak) peak = Math.abs(s);
  }
});

const started = Date.now();
const helper = spawn(exe, [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
helper.stdout.on('data', (chunk) => { if (!parser.push(chunk)) bad = true; });
helper.stderr.on('data', (d) => process.stdout.write(`  helper: ${String(d).trim()}\n`));
helper.on('error', (err) => { console.log(`FAILED: could not start the helper: ${err.message}`); process.exit(1); });

// Play the WAV once the capture is running, then close the helper's stdin.
setTimeout(() => {
  const player = spawn('powershell', ['-NoProfile', '-Command', `(New-Object System.Media.SoundPlayer '${sound}').PlaySync()`], { windowsHide: true, stdio: 'ignore' });
  player.on('exit', () => {
    const closedAt = Date.now();
    helper.stdin.end();
    const killer = setTimeout(() => { console.log('FAILED: the helper did not leave within 3 s of stdin closing'); helper.kill(); }, 3000);
    helper.on('exit', (code) => {
      clearTimeout(killer);
      fs.rmSync(sound, { force: true });
      const heard = frames / (rate || 1);
      const rms = Math.sqrt(sumSquares / Math.max(1, frames));
      console.log(`packets=${packets} frames=${frames} rate=${rate} Hz audio=${heard.toFixed(2)} s (the WAV lasts ${seconds} s) rms=${rms.toExponential(2)} peak=${peak.toExponential(2)}`);
      console.log(`exit code ${code}, ${Date.now() - closedAt} ms after stdin closed (ran ${((Date.now() - started) / 1000).toFixed(1)} s)`);
      const ok = !bad && code === 0 && packets > 0 && rate >= 8000 && heard > seconds * 0.8 && (!tone || peak > 0);
      console.log(ok ? 'OK: the helper streams' : `FAILED: ${bad ? 'the stream had a bad packet header' : !packets ? 'no packets arrived (is there an audio output device?)' : 'see the numbers above'}`);
      process.exit(ok ? 0 : 1);
    });
  });
}, 700);
