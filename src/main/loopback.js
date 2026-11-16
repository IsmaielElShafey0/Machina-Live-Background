'use strict';

// Runs bin/machina-loopback.exe (native WASAPI loopback capture) and hands out mono PCM batches.
// Chromium's own loopback (getDisplayMedia audio) fails on some output devices, e.g. 7.1 USB
// headsets (IAudioClient::Initialize → AUDCLNT_E_UNSUPPORTED_FORMAT), so we capture ourselves.
//
// The helper is a separate, unsigned program: an antivirus may block or remove it, and it can die
// like any process. None of that may stop the wallpaper, so every way of failing ends in a retry or
// in `usable` turning false, which makes the page listen through Chromium instead.

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const TIMING = {
  retry: 3000, // first wait before starting the helper again; doubles with every failure
  retryMax: 60000,
  fastExit: 4000, // a helper gone this soon after starting never really ran
  healthy: 30000, // a run this long forgives earlier failures
  giveUp: 5, // failed starts in a row before the helper is left alone
};

// Reads the helper's stream: packets of [uint32 rate][uint32 frames][frames × float32], back to back.
class PacketParser {
  constructor(onPacket) {
    this.onPacket = onPacket;
    this.buffer = Buffer.alloc(0);
  }

  // False when the bytes can't be a packet: the stream has no marker to find the next one by, so it
  // has to be started again. Without this check a bad header reads as a huge frame count and every
  // later byte is buffered while waiting for it.
  push(chunk) {
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    let offset = 0;
    while (this.buffer.length - offset >= 8) {
      const rate = this.buffer.readUInt32LE(offset);
      const frames = this.buffer.readUInt32LE(offset + 4);
      if (rate < 8000 || rate > 768000 || frames > rate) {
        this.buffer = Buffer.alloc(0);
        return false;
      }
      const end = offset + 8 + frames * 4;
      if (this.buffer.length < end) break;
      // Copy out (the chunk buffer is reused by Node and may be unaligned for Float32Array).
      const samples = new Float32Array(frames);
      Buffer.from(samples.buffer).set(this.buffer.subarray(offset + 8, end));
      this.onPacket(rate, samples);
      offset = end;
    }
    this.buffer = this.buffer.subarray(offset);
    return true;
  }
}

class Loopback {
  // onUsable(usable): the page should switch between the helper's audio and Chromium's capture.
  constructor(exePath, onBatch, { onUsable = () => {}, log = console, timing = {}, spawn: spawnFn = spawn, exists = fs.existsSync } = {}) {
    this.exePath = exePath;
    this.onBatch = onBatch;
    this.onUsable = onUsable;
    this.log = log;
    this.timing = { ...TIMING, ...timing };
    this.spawn = spawnFn;
    this.exists = exists;
    this.proc = null;
    this.state = 'idle'; // idle | running | waiting | failed | stopped
    this.usable = false; // what the wallpaper page is told to listen to
    this.stopped = false;
    this.tried = false;
    this.proven = false; // the current streak of runs has lasted past `fastExit` at least once
    this.failures = 0; // runs in a row that ended before `healthy`
    this.fastExits = 0; // runs in a row that ended before `fastExit`
    this.startedAt = 0;
    this.format = ''; // "48000 Hz, 2 ch, 32-bit float", from the helper
    this.lastError = '';
    this.pending = [];
    this.pendingLength = 0;
    this.rate = 48000;
    this.parser = null;
    this.flushTimer = null;
    this.retryTimer = null;
    this.settleTimer = null;
  }

  get available() {
    return this.exists(this.exePath);
  }

  // Starts the helper. Never throws; false means it is not running (a retry may be on its way).
  start() {
    if (this.proc) return true;
    clearTimeout(this.retryTimer);
    this.stopped = false;
    const first = !this.tried;
    this.tried = true;
    if (!this.available) {
      // Nothing to wait for (a build without the helper, or an antivirus removed it).
      this.lastError = 'the audio helper is missing';
      this.log.error(`[machina] audio helper not found at ${this.exePath}; listening through Chromium instead`);
      this.state = 'failed';
      this._setUsable(false);
      return false;
    }
    let proc;
    try {
      proc = this.spawn(this.exePath, [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    } catch (err) {
      // A blocked or damaged exe makes spawn() itself throw.
      return this._ended(null, `could not start (${err.message})`);
    }
    this.proc = proc;
    this.startedAt = Date.now();
    this.state = 'running';
    this.parser = new PacketParser((rate, samples) => this._packet(rate, samples));
    proc.stdout.on('data', (chunk) => {
      if (proc !== this.proc || this.parser.push(chunk)) return;
      this.log.error('[machina] audio helper sent data that is not audio, restarting it');
      try { proc.kill(); } catch { /* exited */ }
    });
    proc.stderr.on('data', (d) => this._helperSaid(String(d)));
    // Writing to a helper that has just died must not surface as an unhandled stream error.
    for (const stream of [proc.stdin, proc.stdout, proc.stderr]) stream.on('error', () => {});
    proc.once('error', (err) => this._ended(proc, `failed (${err.message})`));
    proc.once('exit', (code, signal) => this._ended(proc, `exited (${code === null ? signal : code})`));
    // ~60 batches per second keeps latency low without flooding IPC.
    this.flushTimer = setInterval(() => this._flush(), 16);
    // The first start is trusted, so the page loads straight into native audio. After a failure the
    // helper has to stay up for a moment before the page is switched (back) to it.
    if (first) this._setUsable(true);
    this.settleTimer = setTimeout(() => {
      this.proven = true;
      this._setUsable(true);
    }, this.timing.fastExit);
    return true;
  }

  // Tries again after the helper was given up on (the PC woke up, or the user asked for a reload).
  retry() {
    if (this.stopped || this.proc || this.state !== 'failed') return;
    this.failures = 0;
    this.fastExits = 0;
    this.start();
  }

  stop() {
    this.stopped = true;
    this.state = 'stopped';
    clearInterval(this.flushTimer);
    clearTimeout(this.retryTimer);
    clearTimeout(this.settleTimer);
    if (this.proc) {
      try { this.proc.stdin.end(); } catch { /* already gone */ }
      const p = this.proc;
      setTimeout(() => { try { p.kill(); } catch { /* exited */ } }, 500).unref();
    }
  }

  // The helper is gone ('error' and 'exit' may both report it) or never started (proc null).
  _ended(proc, why) {
    if (proc && proc !== this.proc) return false;
    const ran = proc ? Date.now() - this.startedAt : 0;
    this.proc = null;
    this.parser = null;
    clearInterval(this.flushTimer);
    clearTimeout(this.settleTimer);
    this.pending = [];
    this.pendingLength = 0;
    if (this.stopped) return false;
    this.lastError = why;
    const { retry, retryMax, fastExit, healthy, giveUp } = this.timing;
    if (ran >= healthy) {
      this.failures = 0;
      this.fastExits = 0;
    } else {
      this.failures++;
      this.fastExits = ran < fastExit ? this.fastExits + 1 : 0;
    }
    const gaveUp = this.fastExits >= giveUp;
    // A helper that worked a moment ago is expected back within seconds and the page keeps waiting
    // for it; one that never held on is not, and the page listens through Chromium meanwhile.
    if (this.fastExits && (!this.proven || gaveUp)) {
      this.proven = false;
      this._setUsable(false);
    }
    if (gaveUp) {
      this.state = 'failed';
      this.log.error(`[machina] audio helper ${why}; giving up after ${giveUp} failed starts, listening through Chromium instead`);
      return false;
    }
    const wait = Math.min(retryMax, retry * 2 ** Math.max(0, this.failures - 1));
    this.state = 'waiting';
    this.log.error(`[machina] audio helper ${why}, starting it again in ${Math.round(wait / 1000)} s`);
    this.retryTimer = setTimeout(() => this.start(), wait);
    return false;
  }

  _setUsable(value) {
    if (this.usable === value) return;
    this.usable = value;
    try {
      this.onUsable(value);
    } catch (err) {
      this.log.error('[machina] audio source change failed:', err);
    }
  }

  _helperSaid(text) {
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const format = /capturing (\d+ Hz, \d+ ch, .+)$/.exec(line);
      if (format) this.format = format[1];
      this.log.log(line.trim());
    }
  }

  _packet(rate, samples) {
    this.rate = rate;
    this.pending.push(samples);
    this.pendingLength += samples.length;
    // Never let a stalled consumer grow memory: keep at most ~0.5 s.
    while (this.pendingLength > this.rate / 2 && this.pending.length > 1) {
      this.pendingLength -= this.pending.shift().length;
    }
  }

  _flush() {
    if (!this.pendingLength) return;
    const out = new Float32Array(this.pendingLength);
    let o = 0;
    for (const p of this.pending) {
      out.set(p, o);
      o += p.length;
    }
    this.pending = [];
    this.pendingLength = 0;
    this.onBatch(this.rate, out);
  }
}

function helperPath(root, packaged) {
  return packaged
    ? path.join(process.resourcesPath, 'bin', 'machina-loopback.exe')
    : path.join(root, 'bin', 'machina-loopback.exe');
}

module.exports = { Loopback, PacketParser, helperPath, TIMING };
