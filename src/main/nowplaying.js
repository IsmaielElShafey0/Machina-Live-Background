'use strict';

// Runs bin/machina-nowplaying.exe (native/nowplaying.cs), which prints the track the PC is playing
// as one line of JSON per change, and hands each one on. Like the audio helper it is a separate,
// unsigned program that an antivirus may block and that can die like any process; the HUD line it
// feeds is a nicety, so every way of failing ends quietly in "nothing is playing".

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { isPlain, cleanText } = require('./checks');

const TIMING = {
  retry: 5000, // first wait before starting the helper again; doubles with every failure
  retryMax: 120000,
  healthy: 30000, // a run this long forgives earlier failures
  giveUp: 4, // failed runs in a row before the helper is left alone for this session
};
const MAX_LINE = 4096;
// The helper's "this Windows has no media session": starting it again would not change that.
const UNSUPPORTED = 2;

// One line from the helper → { title, artist, playing }, null (nothing is playing), or undefined
// for a line that is neither (it is ignored).
function parseLine(line) {
  if (typeof line !== 'string' || line.length > MAX_LINE) return undefined;
  let data;
  try {
    data = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (data === null) return null;
  if (!isPlain(data)) return undefined;
  const title = cleanText(data.title, 200);
  return title ? { title, artist: cleanText(data.artist, 200), playing: data.playing === true } : null;
}

class NowPlaying {
  // onChange(track | null): what is playing changed (also to null when the helper stops).
  constructor(exePath, onChange, { log = console, timing = {}, spawn: spawnFn = spawn, exists = fs.existsSync } = {}) {
    this.exePath = exePath;
    this.onChange = onChange;
    this.log = log;
    this.timing = { ...TIMING, ...timing };
    this.spawn = spawnFn;
    this.exists = exists;
    this.proc = null;
    this.wanted = false;
    this.state = 'off'; // off | running | waiting | failed
    this.track = null;
    this.failures = 0;
    this.startedAt = 0;
    this.buffer = '';
    this.retryTimer = null;
  }

  get available() {
    return this.exists(this.exePath);
  }

  // Starts or stops the helper to match `wanted`. Never throws.
  set(wanted) {
    if (wanted === this.wanted) return;
    this.wanted = wanted;
    if (wanted) {
      this.failures = 0;
      this._start();
    } else {
      this._stop();
    }
  }

  _start() {
    clearTimeout(this.retryTimer);
    if (this.proc || !this.wanted) return;
    if (!this.available) {
      this.log.error('[machina] the now-playing helper is missing; the HUD shows no track');
      this.state = 'failed';
      return;
    }
    let proc;
    try {
      proc = this.spawn(this.exePath, [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    } catch (err) {
      // A blocked or damaged exe makes spawn() itself throw.
      this._ended(null, `could not start (${err.message})`);
      return;
    }
    this.proc = proc;
    this.startedAt = Date.now();
    this.state = 'running';
    this.buffer = '';
    proc.stdout.on('data', (chunk) => { if (proc === this.proc) this._read(String(chunk)); });
    proc.stderr.on('data', (d) => {
      for (const line of String(d).split(/\r?\n/)) if (line.trim()) this.log.log(line.trim().slice(0, 300));
    });
    for (const stream of [proc.stdin, proc.stdout, proc.stderr]) stream.on('error', () => {});
    proc.once('error', (err) => this._ended(proc, `failed (${err.message})`));
    proc.once('exit', (code, signal) => this._ended(proc, `exited (${code === null ? signal : code})`, code));
  }

  _stop() {
    clearTimeout(this.retryTimer);
    this.state = 'off';
    const proc = this.proc;
    this.proc = null;
    if (proc) {
      // The helper leaves when its stdin closes; the kill is for one that does not.
      try { proc.stdin.end(); } catch { /* already gone */ }
      setTimeout(() => { try { proc.kill(); } catch { /* exited */ } }, 500).unref();
    }
    this._tell(null);
  }

  _read(text) {
    this.buffer += text;
    // A helper that never ends its line is not allowed to fill the memory.
    if (this.buffer.length > MAX_LINE * 2 && !this.buffer.includes('\n')) this.buffer = '';
    const lines = this.buffer.split('\n');
    this.buffer = lines.pop();
    for (const line of lines) {
      const track = parseLine(line.trim());
      if (track !== undefined) this._tell(track);
    }
  }

  _tell(track) {
    if (JSON.stringify(track) === JSON.stringify(this.track)) return;
    this.track = track;
    try {
      this.onChange(track);
    } catch (err) {
      this.log.error('[machina] now playing:', err);
    }
  }

  // The helper is gone ('error' and 'exit' may both report it) or never started (proc null).
  _ended(proc, why, code) {
    if (proc && proc !== this.proc) return;
    const ran = proc ? Date.now() - this.startedAt : 0;
    this.proc = null;
    this._tell(null);
    if (!this.wanted) return;
    const { retry, retryMax, healthy, giveUp } = this.timing;
    this.failures = ran >= healthy ? 1 : this.failures + 1;
    if (code === UNSUPPORTED || this.failures >= giveUp) {
      this.state = 'failed';
      this.log.error(`[machina] now-playing helper ${why}; the HUD shows no track`);
      return;
    }
    const wait = Math.min(retryMax, retry * 2 ** (this.failures - 1));
    this.state = 'waiting';
    this.log.error(`[machina] now-playing helper ${why}, starting it again in ${Math.round(wait / 1000)} s`);
    this.retryTimer = setTimeout(() => this._start(), wait);
  }
}

function helperPath(root, packaged) {
  return path.join(packaged ? process.resourcesPath : root, 'bin', 'machina-nowplaying.exe');
}

module.exports = { NowPlaying, parseLine, helperPath, TIMING };
