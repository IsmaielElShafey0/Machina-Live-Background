'use strict';

// Runs bin/machina-loopback.exe (native WASAPI loopback capture) and hands out mono PCM batches.
// Chromium's own loopback (getDisplayMedia audio) fails on some output devices, e.g. 7.1 USB
// headsets (IAudioClient::Initialize → AUDCLNT_E_UNSUPPORTED_FORMAT), so we capture ourselves.

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

class Loopback {
  constructor(exePath, onBatch) {
    this.exePath = exePath;
    this.onBatch = onBatch;
    this.proc = null;
    this.stopped = false;
    this.pending = [];
    this.pendingLength = 0;
    this.rate = 48000;
    this.buffer = Buffer.alloc(0);
    this.flushTimer = null;
  }

  get available() {
    return fs.existsSync(this.exePath);
  }

  start() {
    if (!this.available || this.proc) return false;
    this.stopped = false;
    this.proc = spawn(this.exePath, [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.proc.stdout.on('data', (chunk) => this._read(chunk));
    this.proc.stderr.on('data', (d) => console.log(String(d).trim()));
    this.proc.on('exit', (code) => {
      this.proc = null;
      clearInterval(this.flushTimer);
      if (!this.stopped) {
        console.error(`[machina] loopback helper exited (${code}), restarting`);
        setTimeout(() => this.start(), 3000);
      }
    });
    this.proc.on('error', (err) => console.error('[machina] loopback helper failed:', err.message));
    // ~60 batches per second keeps latency low without flooding IPC.
    this.flushTimer = setInterval(() => this._flush(), 16);
    return true;
  }

  stop() {
    this.stopped = true;
    clearInterval(this.flushTimer);
    if (this.proc) {
      try { this.proc.stdin.end(); } catch { /* already gone */ }
      const p = this.proc;
      setTimeout(() => { try { p.kill(); } catch { /* exited */ } }, 500);
    }
  }

  _read(chunk) {
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    let offset = 0;
    while (this.buffer.length - offset >= 8) {
      const rate = this.buffer.readUInt32LE(offset);
      const frames = this.buffer.readUInt32LE(offset + 4);
      const end = offset + 8 + frames * 4;
      if (this.buffer.length < end) break;
      // Copy out (the chunk buffer is reused by Node and may be unaligned for Float32Array).
      const samples = new Float32Array(frames);
      Buffer.from(samples.buffer).set(this.buffer.subarray(offset + 8, end));
      this.rate = rate;
      this.pending.push(samples);
      this.pendingLength += frames;
      offset = end;
    }
    this.buffer = this.buffer.subarray(offset);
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

module.exports = { Loopback, helperPath };
