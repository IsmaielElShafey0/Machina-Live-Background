#!/usr/bin/env node
// Renders one frame of a scene off-screen (demo audio) and saves it as a PNG.
//
//   node scripts/snapshot.js --scene=machina [--palette=neon] [--view=open,close] [--at=3.4]
//                            [--out=shots/machina/full.png] [--nohud] [--size=2560x1080] [--crop=x,y,w,h]
//                            [--quality=balanced] [--frames=16 --every=0.25] [--width=640]
//   node scripts/snapshot.js --settings [--view=general] [--size=1080x760] [--ui=<state>] --out=shots/s.png
//
// --view flags: open (force mouth open), closed, sleep (standby), close (scene's close-up camera),
//               nopost, nobloom, nohalo, nobeams, nodust (debug toggles a scene may honor)
// --at: seconds of animation before the capture (try several to see motion over time)
// --size: canvas size in pixels (default 1920x1080), to check other screen shapes
// --quality: ultra | high | balanced | battery, the quality tier of this run (default: high)
// --frames, --every: save that many pictures (<out>-00.png, -01.png, ...), each `every` seconds
//   of scene time after the one before (default 0.25): hover previews, looking at motion
// --width: the width of the saved picture in pixels (thumbnails); the default is the working size
// --settings: capture the settings window (src/settings) instead of a scene; --view names the
//   view it opens on, --size the window's size, --ui a state of the interface the page knows how
//   to show (an open menu, a dialog); the page gets it as the second part of its address,
//   "#<view>/<state>", and defines which states there are
// --crop: keep only this region (fractions of the frame: x,y,w,h) at full resolution
// --effects=off|subtle|full, --fit=cover|contain: options of an added wallpaper (docs/WALLPAPERS.md);
//   set MACHINA_LIBRARY to render wallpapers from another library folder
// Prints the renderer log, including a "snapshot-stats" line with draw calls and frame time.
'use strict';

const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { frameFile } = require('../src/main/capture');

const ROOT = path.join(__dirname, '..');
const args = process.argv.slice(2);
const get = (k) => (args.find((a) => a.startsWith(`--${k}=`)) || '').split('=').slice(1).join('=') || null;

const scene = get('scene') || 'machina';
const frames = Math.max(1, Math.min(99, Math.round(Number(get('frames'))) || 1));
const view = get('view');
const out = path.resolve(ROOT, get('out') || path.join('shots', scene, `${scene}${view ? '-' + view.replace(/,/g, '-') : ''}.png`));
fs.mkdirSync(path.dirname(out), { recursive: true });

const electron = path.join(ROOT, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron');
const eargs = [ROOT, `--snapshot=${out}`, `--scene=${scene}`];
for (const k of ['palette', 'view', 'at', 'size', 'crop', 'effects', 'fit', 'quality', 'frames', 'every', 'width', 'ui']) if (get(k)) eargs.push(`--${k}=${get(k)}`);
if (args.includes('--nohud')) eargs.push('--nohud');
if (args.includes('--settings')) eargs.push('--settings'); // capture the settings window instead

const child = spawn(electron, eargs, { env: { ...process.env, MACHINA_DEBUG: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
const noise = /X4122|^\s*$|^\(\d|DevTools|GPU process|gpu_process|network_service|dxgi_duplicator/;
const print = (d) => String(d).split(/\r?\n/).filter((l) => !noise.test(l)).forEach((l) => console.log(l));
child.stdout.on('data', print);
child.stderr.on('data', print);
// Every frame of a run is a scene loaded afresh.
const patience = 120 + (frames - 1) * 30;
const timer = setTimeout(() => { console.log(`snapshot timed out after ${patience} s`); child.kill(); }, patience * 1000);
// Each run uses a throwaway Electron profile (see src/main/main.js); remove ours and stale ones.
function cleanProfiles() {
  const dir = path.join(os.tmpdir(), 'machina-snapshots');
  let entries = [];
  try { entries = fs.readdirSync(dir); } catch { return; }
  for (const name of entries) {
    const p = path.join(dir, name);
    try {
      if (name === String(child.pid) || Date.now() - fs.statSync(p).mtimeMs > 15 * 60e3) fs.rmSync(p, { recursive: true, force: true });
    } catch { /* still locked; a later run cleans it */ }
  }
}

child.on('exit', (code) => {
  clearTimeout(timer);
  // The same names main.js gives the frames of a run (src/main/capture.js).
  const files = frames > 1 ? Array.from({ length: frames }, (_, i) => frameFile(out, i)) : [out];
  const ok = files.every((file) => fs.existsSync(file));
  console.log(ok ? `saved ${files.length > 1 ? `${files[0]} … ${path.basename(files.at(-1))}` : out}` : `FAILED (exit ${code}) — ${files.filter((file) => !fs.existsSync(file)).length} of ${files.length} image(s) not written`);
  setTimeout(() => { cleanProfiles(); process.exit(ok ? 0 : 1); }, 1500);
});
