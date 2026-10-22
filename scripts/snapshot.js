#!/usr/bin/env node
// Renders one frame of a scene off-screen (demo audio) and saves it as a PNG.
//
//   node scripts/snapshot.js --scene=machina [--palette=neon] [--view=open,close] [--at=3.4]
//                            [--out=shots/machina/full.png] [--nohud] [--size=2560x1080] [--crop=x,y,w,h]
//
// --view flags: open (force mouth open), closed, sleep (standby), close (scene's close-up camera),
//               nopost, nobloom, nohalo, nobeams, nodust (debug toggles a scene may honor)
// --at: seconds of animation before the capture (try several to see motion over time)
// --size: canvas size in pixels (default 1920x1080), to check other screen shapes
// --settings: capture the settings window (src/settings) instead of a scene
// --crop: keep only this region (fractions of the frame: x,y,w,h) at full resolution
// --effects=off|subtle|full, --fit=cover|contain: options of an added wallpaper (docs/WALLPAPERS.md);
//   set MACHINA_LIBRARY to render wallpapers from another library folder
// Prints the renderer log, including a "snapshot-stats" line with draw calls and frame time.
'use strict';

const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const ROOT = path.join(__dirname, '..');
const args = process.argv.slice(2);
const get = (k) => (args.find((a) => a.startsWith(`--${k}=`)) || '').split('=').slice(1).join('=') || null;

const scene = get('scene') || 'machina';
const view = get('view');
const out = path.resolve(ROOT, get('out') || path.join('shots', scene, `${scene}${view ? '-' + view.replace(/,/g, '-') : ''}.png`));
fs.mkdirSync(path.dirname(out), { recursive: true });

const electron = path.join(ROOT, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron');
const eargs = [ROOT, `--snapshot=${out}`, `--scene=${scene}`];
for (const k of ['palette', 'view', 'at', 'size', 'crop', 'effects', 'fit']) if (get(k)) eargs.push(`--${k}=${get(k)}`);
if (args.includes('--nohud')) eargs.push('--nohud');
if (args.includes('--settings')) eargs.push('--settings'); // capture the settings window instead

const child = spawn(electron, eargs, { env: { ...process.env, MACHINA_DEBUG: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
const noise = /X4122|^\s*$|^\(\d|DevTools|GPU process|gpu_process|network_service|dxgi_duplicator/;
const print = (d) => String(d).split(/\r?\n/).filter((l) => !noise.test(l)).forEach((l) => console.log(l));
child.stdout.on('data', print);
child.stderr.on('data', print);
const timer = setTimeout(() => { console.log('snapshot timed out after 120 s'); child.kill(); }, 120000);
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
  const ok = fs.existsSync(out);
  console.log(ok ? `saved ${out}` : `FAILED (exit ${code}) — no image written`);
  setTimeout(() => { cleanProfiles(); process.exit(ok ? 0 : 1); }, 1500);
});
