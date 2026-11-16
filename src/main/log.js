'use strict';

// Machina's log file: <userData>/logs/machina.log, with the previous one kept as machina.old.log.
// An installed build has no console, so without this file a wallpaper that stays black leaves
// nothing to look at. Lines are also kept in memory for the diagnostics report.
//
// No Electron in here, so scripts/tests can load it.

const fs = require('fs');
const path = require('path');
const util = require('util');

const MAX_BYTES = 512 * 1024; // per file; two files at most
const MEMORY_LINES = 400;
const FLUSH_MS = 1000;

const pad = (n, width = 2) => String(n).padStart(width, '0');
const stamp = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;

class Log {
  // dir: null keeps lines in memory only (snapshot runs have a throwaway profile).
  constructor({ dir = null, maxBytes = MAX_BYTES, now = () => new Date() } = {}) {
    this.dir = dir;
    this.file = dir ? path.join(dir, 'machina.log') : null;
    this.oldFile = dir ? path.join(dir, 'machina.old.log') : null;
    this.maxBytes = maxBytes;
    this.now = now;
    this.lines = [];
    this.pending = [];
    this.size = -1; // unknown until the first write
    this.timer = null;
    this.budgets = new Map();
  }

  // level: 'info' | 'warn' | 'error'. Arguments are formatted like console.log's.
  write(level, ...args) {
    const text = util.format(...args);
    for (const part of text.split(/\r?\n/)) {
      if (!part.trim()) continue;
      const line =`${stamp(this.now())} ${level === 'info' ? ' ' : level === 'warn' ? 'W' : 'E'} ${part}`;
      this.lines.push(line);
      if (this.file) this.pending.push(line);
    }
    if (this.lines.length > MEMORY_LINES * 2) this.lines.splice(0, this.lines.length - MEMORY_LINES);
    if (!this.file) return;
    // Errors go to disk at once (the next thing to happen may be a crash); the rest once a second.
    if (level === 'error') this.flush();
    else if (!this.timer) {
      this.timer = setTimeout(() => this.flush(), FLUSH_MS);
      if (this.timer.unref) this.timer.unref();
    }
  }

  info(...args) { this.write('info', ...args); }
  warn(...args) { this.write('warn', ...args); }
  error(...args) { this.write('error', ...args); }

  // True while `source` is within its budget of lines. A scene that throws on every frame would
  // otherwise write sixty lines a second; what was dropped is summed up when the window ends.
  allow(source, max = 40, windowMs = 10000) {
    const t = this.now().getTime();
    let b = this.budgets.get(source);
    if (!b || t - b.start >= windowMs) {
      if (b && b.dropped) this.write('warn', `[log] ${b.dropped} more lines from ${source} were left out`);
      b = { start: t, count: 0, dropped: 0 };
      this.budgets.set(source, b);
    }
    if (b.count < max) {
      b.count++;
      return true;
    }
    b.dropped++;
    return false;
  }

  // Writes what is waiting. Logging never throws: a full disk or a locked file loses lines, not the app.
  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    if (!this.file || !this.pending.length) return;
    const data = this.pending.join('\n') + '\n';
    this.pending = [];
    try {
      if (this.size < 0) {
        fs.mkdirSync(this.dir, { recursive: true });
        try { this.size = fs.statSync(this.file).size; } catch { this.size = 0; }
      }
      if (this.size + Buffer.byteLength(data) > this.maxBytes && this.size > 0) {
        fs.rmSync(this.oldFile, { force: true });
        fs.renameSync(this.file, this.oldFile);
        this.size = 0;
      }
      fs.appendFileSync(this.file, data);
      this.size += Buffer.byteLength(data);
    } catch {
      this.size = -1; // look again next time (the folder may have been removed)
    }
  }

  // The last n lines, oldest first: from memory, topped up from the files after a restart.
  tail(n = 200) {
    if (this.lines.length >= n || !this.file) return this.lines.slice(-n);
    this.flush();
    let text = '';
    for (const file of [this.oldFile, this.file]) {
      try { text += fs.readFileSync(file, 'utf8'); } catch { /* not there */ }
    }
    return text.split(/\r?\n/).filter(Boolean).slice(-n);
  }
}

// Sends console.log / warn / error to the log as well, so every existing message lands in the file.
function hookConsole(log, target = console) {
  for (const [method, level] of [['log', 'info'], ['info', 'info'], ['warn', 'warn'], ['error', 'error']]) {
    const original = target[method].bind(target);
    target[method] = (...args) => {
      log.write(level, ...args);
      try { original(...args); } catch { /* no console to write to */ }
    };
  }
}

module.exports = { Log, hookConsole };
