#!/usr/bin/env node
// Renders the previews of every built-in scene (or the ones named) into its folder, for the scene
// gallery in the settings window:
//
//   thumb.jpg              the scene in its default palette (what the gallery falls back to)
//   thumb-<paletteId>.jpg  one per palette, 640 px wide
//   preview/00.jpg … 15.jpg  with --frames: a 16-frame loop over two bars of the demo song,
//                          320 px wide, played while the pointer is over the card
//
//   node scripts/make-thumbs.js [sceneId ...] [--frames] [--out=<folder>]
//
// --out: write to <folder>/<sceneId>/ instead of the scenes' own folders (to look before replacing).
'use strict';

const { spawnSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const SCENES = path.join(ROOT, 'src', 'renderer', 'scenes');
const args = process.argv.slice(2);
const wanted = args.filter((a) => !a.startsWith('--'));
const withFrames = args.includes('--frames');
const outRoot = (args.find((a) => a.startsWith('--out=')) || '').slice('--out='.length);
const ids = fs.readdirSync(SCENES).filter((id) => fs.existsSync(path.join(SCENES, id, 'scene.json')) && (!wanted.length || wanted.includes(id)));

// The moment the pictures are taken, and the loop: two bars of the 124 BPM demo song in 16 steps.
const AT = 4.2;
const LOOP_FRAMES = 16;
const LOOP_STEP = ((8 * 60) / 124 / LOOP_FRAMES).toFixed(4);

let failed = 0;
function snapshot(label, out, flags, made = [out]) {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'snapshot.js'), '--nohud', `--at=${AT}`, `--out=${out}`, ...flags], { encoding: 'utf8' });
  const ok = r.status === 0 && made.every((file) => fs.existsSync(file));
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${ok ? '' : `\n${r.stdout}\n${r.stderr}`}`);
}

for (const id of ids) {
  const meta = JSON.parse(fs.readFileSync(path.join(SCENES, id, 'scene.json'), 'utf8'));
  const dir = outRoot ? path.resolve(outRoot, id) : path.join(SCENES, id);
  snapshot(`${id} thumb.jpg`, path.join(dir, 'thumb.jpg'), [`--scene=${id}`]);
  for (const palette of meta.palettes) {
    // The name ends up in a file name and in an address: plain ids only.
    if (!/^[\w-]+$/.test(palette.id)) continue;
    snapshot(`${id} thumb-${palette.id}.jpg`, path.join(dir, `thumb-${palette.id}.jpg`), [`--scene=${id}`, `--palette=${palette.id}`, '--width=640']);
  }
  if (!withFrames) continue;
  // The snapshot tool numbers a run of frames <name>-00.jpg …; the loop wants preview/00.jpg ….
  const loop = path.join(dir, 'preview');
  fs.rmSync(loop, { recursive: true, force: true });
  const numbered = Array.from({ length: LOOP_FRAMES }, (_, i) => path.join(loop, `f-${String(i).padStart(2, '0')}.jpg`));
  snapshot(`${id} preview/00.jpg … ${LOOP_FRAMES - 1}.jpg`, path.join(loop, 'f.jpg'), [`--scene=${id}`, `--frames=${LOOP_FRAMES}`, `--every=${LOOP_STEP}`, '--width=320'], numbered);
  for (const file of numbered) if (fs.existsSync(file)) fs.renameSync(file, path.join(loop, path.basename(file).slice(2)));
}
process.exit(failed ? 1 : 0);
