#!/usr/bin/env node
// Renders a 16:9 preview of every scene (or the ones named) into its folder as thumb.jpg, for the
// scene gallery in the settings window.
//
//   node scripts/make-thumbs.js [sceneId ...]
'use strict';

const { spawnSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const SCENES = path.join(ROOT, 'src', 'renderer', 'scenes');
const wanted = process.argv.slice(2);
const ids = fs.readdirSync(SCENES).filter((id) => fs.existsSync(path.join(SCENES, id, 'scene.json')) && (!wanted.length || wanted.includes(id)));

let failed = 0;
for (const id of ids) {
  const out = path.join(SCENES, id, 'thumb.jpg');
  const r = spawnSync(process.execPath, [path.join(__dirname, 'snapshot.js'), `--scene=${id}`, '--nohud', '--at=4.2', `--out=${out}`], { encoding: 'utf8' });
  const ok = r.status === 0 && fs.existsSync(out);
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${id}${ok ? '' : `\n${r.stdout}\n${r.stderr}`}`);
}
process.exit(failed ? 1 : 0);
