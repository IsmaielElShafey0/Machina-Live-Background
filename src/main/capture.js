'use strict';

// What the files made from the wallpaper's picture are called, and finding the previews a scene
// ships. No Electron in here.

const fs = require('fs');
const path = require('path');

const two = (n) => String(n).padStart(2, '0');

// "abyss-2026-11-11-214530.png": the wallpaper's id and the local time, safe as a file name.
function pictureName(sceneId, date = new Date()) {
  const id = String(sceneId).replace(/[^a-z0-9_-]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'wallpaper';
  return `${id}-${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}-${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}.png`;
}

// "shots/x.png" → "shots/x-03.png": the files of a run that saves several frames.
function frameFile(file, index) {
  const dot = file.lastIndexOf('.');
  const cut = dot > Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\')) ? dot : file.length;
  return `${file.slice(0, cut)}-${two(index)}${file.slice(cut)}`;
}

// The extra previews a built-in scene may ship beside thumb.jpg (scripts/make-thumbs.js): one
// picture per palette (thumb-<paletteId>.jpg) and a short loop (preview/00.jpg, 01.jpg, …) for
// the settings window to play under the pointer. → file names relative to the scene's folder:
// { thumbs: { paletteId: name }, frames: [name, …] }.
function previewFiles(dir, paletteIds) {
  const thumbs = {};
  for (const id of paletteIds) {
    // The id becomes part of a file name and of an address: plain ids only.
    if (/^[\w-]+$/.test(id) && fs.existsSync(path.join(dir, `thumb-${id}.jpg`))) thumbs[id] = `thumb-${id}.jpg`;
  }
  const frames = [];
  for (let i = 0; i < 100; i++) {
    const name = `preview/${two(i)}.jpg`;
    if (!fs.existsSync(path.join(dir, name))) break;
    frames.push(name);
  }
  return { thumbs, frames };
}

module.exports = { pictureName, frameFile, previewFiles };
