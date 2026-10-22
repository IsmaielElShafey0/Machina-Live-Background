#!/usr/bin/env node
// Packs a wallpaper folder into a .machina file: a zip of the folder that anyone with Machina adds by
// double-clicking it (docs/WALLPAPERS.md). The folder is checked the way Machina will read it first.
//
//   node scripts/pack-wallpaper.js <folder> [out.machina]
'use strict';

const fs = require('fs');
const path = require('path');
const { describeFolder, writeZip, slug, ImportError } = require('../src/main/library');

const dir = process.argv[2] && path.resolve(process.argv[2]);
if (!dir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
  console.error('usage: node scripts/pack-wallpaper.js <wallpaper folder> [out.machina]');
  process.exit(2);
}

let draft;
try {
  draft = describeFolder(dir);
} catch (err) {
  console.error(err instanceof ImportError ? `Machina can't use this folder: ${err.message}` : err);
  process.exit(1);
}
if (draft.source.format !== 'machina') console.warn(`note: no scene.json; Machina will read this as a ${draft.type} wallpaper (${draft.source.format}).`);

const out = path.resolve(process.argv[3] || path.join(path.dirname(dir), `${slug(draft.name)}.machina`));
if (out.startsWith(dir + path.sep)) {
  console.error('Write the package outside the folder you are packing.');
  process.exit(2);
}
const count = writeZip(dir, out);
console.log(`${draft.name} (${draft.type}): ${count} files → ${out} (${(fs.statSync(out).size / 1048576).toFixed(1)} MB)`);
