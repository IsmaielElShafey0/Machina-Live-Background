#!/usr/bin/env node
// Measures the z-order walk behind "pause while a maximized or fullscreen window covers the desktop"
// on this PC: how many top-level windows there are, what one check costs and which window decides.
// The app runs the check once a second.
//
//   node scripts/tests/bench-cover.js [--size=WxH] [--all]
//
// --size: the monitor, in the pixels this process sees. Plain Node is not DPI-aware, so by default
// the size of the desktop window itself is used (Electron sees physical pixels instead).
// --all: list every visible top-level window, not only the ones that decide.
'use strict';

const desktop = require('../../src/main/desktop');
const cover = require('../../src/main/cover');

const args = process.argv.slice(2);
const size = (args.find((a) => a.startsWith('--size=')) || '').slice(7);
const shellWindow = [...desktop.topWindows()].find((w) => w.desktop);
const rect = shellWindow && shellWindow.rect;
const [width, height] = size ? size.split('x').map(Number) : rect ? [rect.right - rect.left, rect.bottom - rect.top] : [1920, 1080];
const mon = { x: 0, y: 0, width, height };

const first = process.hrtime.bigint();
const covered = desktop.isMonitorCovered(mon);
const firstMs = Number(process.hrtime.bigint() - first) / 1e6;

const RUNS = 500;
const start = process.hrtime.bigint();
for (let i = 0; i < RUNS; i++) desktop.isMonitorCovered(mon);
const ms = Number(process.hrtime.bigint() - start) / 1e6 / RUNS;

let total = 0;
for (const _w of desktop.topWindows({ hidden: true })) total++;
const visible = [...desktop.topWindows()];
console.log(`monitor ${width}x${height}: covered=${covered}`);
console.log(`top-level windows: ${total} (${visible.length} visible)`);
console.log(`first check ${firstMs.toFixed(2)} ms, then ${ms.toFixed(3)} ms per check (average of ${RUNS})`);
for (const w of visible) {
  const verdict = cover.judge(w, mon);
  const r = w.rect || {};
  if (verdict !== 'pass' || args.includes('--all')) {
    console.log(`  ${verdict.padEnd(7)} ${w.cls.padEnd(36)} ${r.left},${r.top} ${r.right - r.left}x${r.bottom - r.top} ex=${w.ex.toString(16)} zoomed=${w.zoomed} cloaked=${w.cloaked}`);
  }
  if (verdict !== 'pass' && !args.includes('--all')) break;
}
