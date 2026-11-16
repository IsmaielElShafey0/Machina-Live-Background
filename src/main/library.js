'use strict';

// The wallpaper library: wallpapers people add themselves, next to the built-in scenes. Each one is a
// folder <library>/<id>/ holding its files and a scene.json manifest (docs/WALLPAPERS.md):
//
//   type "scene"     code: index.js exporting createScene(ctx), like the built-in scenes
//   type "video"     media: a video file
//   type "image"     media: a still or animated picture (GIF, WebP, APNG, …)
//   type "web"       entry: an HTML page, run sandboxed with the Wallpaper Engine / Lively audio API
//   type "portrait"  layers: pictures of a character with its mouth closed and open (eyes closed
//                    optional) that Machina makes sing
//
// Imports copy everything into the library, so the originals can be moved or deleted. Folders can also
// be linked "live" for creators: they stay where they are and are read in place.

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { Transform } = require('stream');
const { pipeline } = require('stream/promises');

const VIDEO = new Set(['.mp4', '.webm', '.mov', '.m4v', '.ogv']);
const IMAGE = new Set(['.gif', '.webp', '.png', '.apng', '.jpg', '.jpeg', '.avif', '.bmp']);
const ARCHIVE = new Set(['.machina', '.zip']);
const TYPES = new Set(['scene', 'video', 'image', 'web', 'portrait']);
const LIMITS = { files: 6000, bytes: 4 * 1024 ** 3 };
const JUNK = /^(thumbs\.db|desktop\.ini|\.ds_store|__macosx|\.git|node_modules)$/i;
const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

// Colors for wallpapers that don't bring their own. The probe adds one taken from the picture itself.
const PRESET_PALETTES = [
  { id: 'neon', name: 'Neon Noir', primary: '#00eaff', secondary: '#ff1f6d', accent: '#ffd23f' },
  { id: 'ice', name: 'Ice', primary: '#7fd8ff', secondary: '#a98bff', accent: '#ffffff' },
  { id: 'ember', name: 'Ember', primary: '#ff7a1a', secondary: '#ff2d55', accent: '#ffd166' },
  { id: 'mono', name: 'Mono', primary: '#e8ecff', secondary: '#8f98c4', accent: '#ffffff' },
];

const PORTRAIT_NAMES = {
  idle: /^(idle|closed|mouth[-_ ]?closed|neutral|base|default|character)$/i,
  talk: /^(talk|talking|open|mouth[-_ ]?open|speak|speaking|sing|singing)$/i,
  half: /^(half|mouth[-_ ]?half|half[-_ ]?open)$/i,
  blink: /^(blink|eyes[-_ ]?closed|closed[-_ ]?eyes)$/i,
  talkBlink: /^(talk[-_ ]?blink|blink[-_ ]?talk|open[-_ ]?blink|talking[-_ ]?blink)$/i,
  background: /^(background|bg|backdrop|scene)$/i,
};

const LIVELY_TYPES = { 1: 'web', 2: 'web', 7: 'video', 8: 'image', 11: 'image', 12: 'image' };

class ImportError extends Error {}

// What went wrong, in words for the person who added the wallpaper. Node's own wording
// ("EPERM: operation not permitted, rename 'C:\…'") helps nobody.
const REASONS = {
  ENOSPC: 'the disk is full',
  EPERM: 'Windows blocked the files (another program, often an antivirus scan, is using them; wait a moment and try again)',
  EACCES: 'Windows blocked the files (another program, often an antivirus scan, is using them; wait a moment and try again)',
  EBUSY: 'another program is using the files (wait a moment and try again)',
  ENOENT: 'a file went missing on the way (check that it still exists and try again)',
  ENOTEMPTY: 'a folder with that name is in the way (try again)',
  EEXIST: 'a folder with that name is in the way (try again)',
  ENAMETOOLONG: 'a file path in it is too long for Windows (move it into a folder with a shorter name)',
  EMFILE: 'too many files are open (close some programs and try again)',
  EIO: 'the disk reported an error while reading it',
  Z_DATA_ERROR: 'the archive is damaged',
  Z_BUF_ERROR: 'the archive is damaged',
};
const reasonOf = (err) => ((err && REASONS[err.code]) || (err && err.message) || 'unknown error').replace(/\.+$/, '');

// The message to show for a failed import. ImportErrors are already written for people.
function describeError(err) {
  if (err instanceof ImportError) return err.message;
  return `Machina couldn't add it: ${reasonOf(err)}.`;
}

// Moving a folder that was written a moment ago often fails once on Windows: an antivirus or the
// search indexer is still reading the new files. It lets go within a fraction of a second.
const HELD = new Set(['EPERM', 'EBUSY', 'EACCES']);
async function renameWhenFree(from, to, { tries = 6, wait = 100, rename = fs.promises.rename } = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await rename(from, to);
    } catch (err) {
      if (!HELD.has(err.code) || attempt >= tries) throw err;
      await new Promise((resolve) => setTimeout(resolve, wait * attempt));
    }
  }
}

const ext = (file) => path.extname(file).toLowerCase();
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
const exists = (file) => { try { fs.accessSync(file); return true; } catch { return false; } };
const isFile = (file) => { try { return fs.statSync(file).isFile(); } catch { return false; } };

// Writes a file that may have been copied in read-only (Windows keeps the attribute on copy).
function writeFile(file, data) {
  try { fs.chmodSync(file, 0o666); } catch { /* not there yet */ }
  fs.writeFileSync(file, data);
}

function slug(text) {
  const s = String(text || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
  return /^[a-z]/.test(s) ? s : `wallpaper${s ? '-' + s : ''}`;
}

function titleFrom(file) {
  const base = path.basename(file, path.extname(file)).replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
  return base ? base.charAt(0).toUpperCase() + base.slice(1) : 'Wallpaper';
}

const clean = (s, max = 160) => (typeof s === 'string' ? s.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');

// Palettes from a manifest: only well-formed ones (an id and three colors) survive; extra keys a
// scene uses for itself (skin, metal, …) pass through.
function cleanPalettes(list) {
  if (!Array.isArray(list)) return null;
  const out = [];
  for (const p of list.slice(0, 24)) {
    if (!p || typeof p !== 'object' || typeof p.id !== 'string' || !/^[\w-]{1,40}$/.test(p.id) || out.some((q) => q.id === p.id)) continue;
    if (![p.primary, p.secondary, p.accent].every((c) => typeof c === 'string' && HEX.test(c))) continue;
    out.push({ ...p, name: clean(p.name, 40) || p.id });
  }
  return out.length ? out : null;
}

// `font` is the HUD's typeface hint (src/renderer/hud.js); anything else falls back to the default there.
const HUD_FONTS = new Set(['mono', 'sans', 'serif']);
const cleanHud = (h) => (h && typeof h === 'object'
  ? { title: clean(h.title, 32), tag: clean(h.tag, 32), vocal: clean(h.vocal, 24), font: HUD_FONTS.has(h.font) ? h.font : undefined }
  : undefined);

// Folders that are clearly not one wallpaper: a drive, the user's home and its standard folders.
function isShellFolder(dir) {
  const full = path.resolve(dir).replace(/[\\/]+$/, '').toLowerCase();
  if (path.parse(path.resolve(dir)).root.replace(/[\\/]+$/, '').toLowerCase() === full) return true;
  const home = os.homedir();
  const shells = [home, ...['Desktop', 'Downloads', 'Documents', 'Pictures', 'Videos', 'Music', 'OneDrive'].map((d) => path.join(home, d))];
  if (shells.some((s) => path.resolve(s).toLowerCase() === full)) return true;
  return /[\\/](windows|program files( \(x86\))?|programdata|users)$/i.test(full);
}

// ---------------------------------------------------------------- zip archives

// A name inside an archive that is safe to write on Windows: relative, no "..", no drive or stream
// syntax, no device names or names Windows would silently change.
function safeEntryName(name) {
  if (!name || name.startsWith('/') || /^[a-z]:/i.test(name) || /[<>:"|?*\u0000-\u001f]/.test(name)) return false;
  return name.split('/').every((part) => part && part !== '..' && part !== '.' && !/[. ]$/.test(part) && !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part));
}

// Unpacks a .zip/.machina file into `dest`, one entry at a time and streamed, so big videos never sit
// in memory. Plain zip only: stored or deflated entries, no zip64, no encryption. Refuses unsafe
// names, links, and entries that would unpack to far more than they weigh (zip bombs).
async function extractZip(file, dest, limits = LIMITS) {
  const fd = await fs.promises.open(file, 'r');
  try {
    const { size } = await fd.stat();
    const tailLen = Math.min(size, 22 + 65535);
    const tail = Buffer.alloc(tailLen);
    await fd.read(tail, 0, tailLen, size - tailLen);
    let eocd = -1;
    for (let i = tailLen - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new ImportError('This file is not a zip archive.');
    const count = tail.readUInt16LE(eocd + 10), cdSize = tail.readUInt32LE(eocd + 12), cdOffset = tail.readUInt32LE(eocd + 16);
    if (count === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) throw new ImportError('Archives over 4 GB are not supported.');
    if (count > limits.files) throw new ImportError(`The archive has too many files (over ${limits.files}).`);
    if (cdOffset + cdSize > size) throw new ImportError('The archive is damaged.');
    const cd = Buffer.alloc(cdSize);
    await fd.read(cd, 0, cdSize, cdOffset);

    const entries = [];
    let p = 0, total = 0;
    for (let k = 0; k < count; k++) {
      if (p + 46 > cd.length || cd.readUInt32LE(p) !== 0x02014b50) throw new ImportError('The archive is damaged.');
      const flags = cd.readUInt16LE(p + 8), method = cd.readUInt16LE(p + 10);
      const csize = cd.readUInt32LE(p + 20), usize = cd.readUInt32LE(p + 24);
      const nlen = cd.readUInt16LE(p + 28), xlen = cd.readUInt16LE(p + 30), clen = cd.readUInt16LE(p + 32);
      const attrs = cd.readUInt32LE(p + 38), local = cd.readUInt32LE(p + 42);
      const name = cd.toString(flags & 0x800 ? 'utf8' : 'latin1', p + 46, p + 46 + nlen).replace(/\\/g, '/');
      p += 46 + nlen + xlen + clen;
      if (name.endsWith('/')) continue; // folder
      if (((attrs >>> 16) & 0o170000) === 0o120000) continue; // symbolic link
      if (flags & 1) throw new ImportError('Encrypted archives are not supported.');
      if (csize === 0xffffffff || usize === 0xffffffff || local === 0xffffffff) throw new ImportError('Archives over 4 GB are not supported.');
      if (!safeEntryName(name)) throw new ImportError(`The archive contains an unsafe path: ${name}`);
      if (method !== 0 && method !== 8) throw new ImportError(`The archive uses an unsupported compression (method ${method}).`);
      if (usize > 32 * 1024 ** 2 && usize > csize * 100) throw new ImportError(`The archive is malformed: ${name} would unpack to ${Math.round(usize / 1024 ** 2)} MB from ${Math.round(csize / 1024)} KB.`);
      total += usize;
      if (total > limits.bytes) throw new ImportError('The archive is too large to unpack.');
      entries.push({ name, method, csize, usize, local });
    }

    const root = path.resolve(dest);
    for (const e of entries) {
      const out = path.resolve(root, ...e.name.split('/'));
      if (!out.startsWith(root + path.sep)) throw new ImportError(`The archive contains an unsafe path: ${e.name}`);
      const head = Buffer.alloc(30);
      await fd.read(head, 0, 30, e.local);
      if (head.readUInt32LE(0) !== 0x04034b50) throw new ImportError(`The archive is damaged (${e.name}).`);
      const start = e.local + 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
      await fs.promises.mkdir(path.dirname(out), { recursive: true });
      if (!e.csize) {
        if (e.usize) throw new ImportError(`The archive is damaged (${e.name}).`);
        await fs.promises.writeFile(out, Buffer.alloc(0));
        continue;
      }
      let written = 0;
      const meter = new Transform({
        transform(chunk, _enc, done) {
          written += chunk.length;
          done(written > e.usize ? new ImportError(`The archive is damaged (${e.name}).`) : null, chunk);
        },
      });
      const steps = [fs.createReadStream(file, { start, end: start + e.csize - 1 })];
      if (e.method === 8) steps.push(zlib.createInflateRaw());
      await pipeline(...steps, meter, fs.createWriteStream(out));
      if (written !== e.usize) throw new ImportError(`The archive is damaged (${e.name}).`);
    }
  } catch (err) {
    if (err instanceof ImportError) throw err;
    throw new ImportError(`The archive couldn't be unpacked: ${reasonOf(err)}.`);
  } finally {
    await fd.close();
  }
}

// Writes a zip of every file under `dir` (deflated where it helps), one file at a time. Used by
// scripts/pack-wallpaper.js.
function writeZip(dir, out) {
  const files = [];
  let total = 0;
  (function walk(rel) {
    for (const d of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      if (JUNK.test(d.name)) continue;
      const r = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) walk(r);
      else if (d.isFile()) { files.push(r); total += fs.statSync(path.join(dir, r)).size; }
    }
  })('');
  if (total >= 0xffffffff) throw new ImportError('The folder is over 4 GB; .machina packages are limited to 4 GB.');
  const fd = fs.openSync(out, 'w');
  try {
    const centrals = [];
    let offset = 0;
    for (const name of files) {
      const data = fs.readFileSync(path.join(dir, name));
      const packed = zlib.deflateRawSync(data, { level: 9 });
      const store = packed.length >= data.length;
      const body = store ? data : packed;
      const crc = zlib.crc32(data) >>> 0;
      const nameBuf = Buffer.from(name, 'utf8');
      const head = Buffer.alloc(30);
      head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(0x800, 6);
      head.writeUInt16LE(store ? 0 : 8, 8); head.writeUInt32LE(crc, 14);
      head.writeUInt32LE(body.length, 18); head.writeUInt32LE(data.length, 22); head.writeUInt16LE(nameBuf.length, 26);
      const central = Buffer.alloc(46);
      central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
      central.writeUInt16LE(0x800, 8); central.writeUInt16LE(store ? 0 : 8, 10); central.writeUInt32LE(crc, 16);
      central.writeUInt32LE(body.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(nameBuf.length, 28);
      central.writeUInt32LE(offset, 42);
      for (const b of [head, nameBuf, body]) fs.writeSync(fd, b);
      centrals.push(central, nameBuf);
      offset += head.length + nameBuf.length + body.length;
    }
    const cd = Buffer.concat(centrals);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
    end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
    fs.writeSync(fd, cd);
    fs.writeSync(fd, end);
  } finally {
    fs.closeSync(fd);
  }
  return files.length;
}

// ---------------------------------------------------------------- what is this?

// Lists files under `root` (relative paths, forward slashes), skipping junk and links.
function listFiles(root, limits = LIMITS) {
  const out = [];
  let bytes = 0;
  (function walk(rel) {
    for (const d of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      if (JUNK.test(d.name) || d.isSymbolicLink()) continue;
      const r = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) walk(r);
      else if (d.isFile()) {
        out.push(r);
        bytes += fs.statSync(path.join(root, r)).size;
        if (out.length > limits.files) throw new ImportError(`The folder has too many files (over ${limits.files}).`);
        if (bytes > limits.bytes) throw new ImportError('The folder is too large to add.');
      }
    }
  })('');
  return out;
}

// The portrait layers in a folder of pictures named by convention (idle.png, talk.png, …).
function portraitLayers(files) {
  const layers = {};
  for (const f of files) {
    if (f.includes('/')) continue;
    const e = ext(f), stem = path.basename(f, path.extname(f));
    for (const [key, re] of Object.entries(PORTRAIT_NAMES)) {
      if (!re.test(stem)) continue;
      if (key === 'background' ? IMAGE.has(e) || VIDEO.has(e) : IMAGE.has(e)) layers[key] = f;
    }
  }
  return layers.idle && layers.talk ? layers : null;
}

// Wallpaper Engine "general.properties", Lively "LivelyProperties.json" or Machina "properties" →
// { key: { type, text, value, … } }.
function readProperties(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out = {};
  for (const [key, p] of Object.entries(raw)) {
    if (!p || typeof p !== 'object' || !/^[\w.-]{1,64}$/.test(key)) continue;
    const prop = { type: clean(p.type, 24) || 'text', text: clean(p.text || p.title || key, 80) };
    for (const k of ['value', 'min', 'max', 'step', 'precision', 'fraction', 'condition', 'order']) {
      if (p[k] !== undefined && (typeof p[k] !== 'object' || p[k] === null)) prop[k] = typeof p[k] === 'string' ? p[k].slice(0, 2000) : p[k];
    }
    if (Array.isArray(p.options)) prop.options = p.options.slice(0, 64).map((o) => (o && typeof o === 'object' ? { label: clean(String(o.label ?? o.value), 80), value: o.value } : { label: clean(String(o), 80), value: o }));
    if (Array.isArray(p.items)) prop.options = p.items.slice(0, 64).map((label, i) => ({ label: clean(String(label), 80), value: i }));
    out[key] = prop;
  }
  return Object.keys(out).length ? out : undefined;
}

// Works out what a folder holds and returns a draft manifest (paths relative to the folder, in the
// folder's own spelling). hint.entry: the page someone picked, for a folder with no manifest.
function describeFolder(root, hint = {}) {
  const files = listFiles(root);
  const byLower = new Map(files.map((f) => [f.toLowerCase(), f]));
  // Manifests name files loosely ("Index.html", ".\\video.mp4"); find them as they are on disk.
  const find = (f) => (typeof f === 'string' && f ? byLower.get(f.replace(/\\/g, '/').replace(/^(\.\/)+/, '').toLowerCase()) : undefined);
  const draft = { name: hint.name || titleFrom(root), source: { format: 'folder', name: path.basename(root) } };

  if (find('scene.json')) {
    let m;
    try {
      m = readJson(path.join(root, find('scene.json')));
    } catch (err) {
      throw new ImportError(`scene.json is not valid JSON: ${err.message}`);
    }
    if (!m || typeof m !== 'object' || Array.isArray(m)) throw new ImportError('scene.json must hold an object.');
    const type = m.type || (m.media ? (VIDEO.has(ext(String(m.media))) ? 'video' : 'image') : m.entry ? 'web' : m.layers ? 'portrait' : 'scene');
    if (!TYPES.has(type)) throw new ImportError(`Unknown wallpaper type "${clean(String(type), 40)}".`);
    const out = {
      ...m, ...draft, type, name: clean(m.name) || draft.name, description: clean(m.description, 300), author: clean(m.author, 80),
      palettes: cleanPalettes(m.palettes) || undefined, hud: cleanHud(m.hud), properties: readProperties(m.properties),
      source: { format: 'machina', name: draft.source.name }, preview: find('thumb.jpg'), files,
    };
    const missing = (f, what) => new ImportError(`scene.json names ${f ? `"${clean(String(f), 80)}"` : 'no file'} as the ${what}, but the folder doesn't have it.`);
    if (type === 'scene' && !find('index.js')) throw new ImportError('A scene wallpaper needs an index.js next to its scene.json.');
    if (type === 'web') out.entry = find(m.entry) || (() => { throw missing(m.entry, 'page'); })();
    if (type === 'video' || type === 'image') out.media = find(m.media) || (() => { throw missing(m.media, type); })();
    if (type === 'portrait') {
      const layers = {};
      for (const key of Object.keys(PORTRAIT_NAMES)) if (m.layers && m.layers[key]) layers[key] = find(m.layers[key]) || (() => { throw missing(m.layers[key], `${key} picture`); })();
      if (!layers.idle || !layers.talk) throw new ImportError('A portrait needs an "idle" (mouth closed) and a "talk" (mouth open) picture in its layers.');
      out.layers = layers;
    }
    return out;
  }

  if (find('project.json')) {
    // Wallpaper Engine (Steam Workshop folder).
    let p;
    try {
      p = readJson(path.join(root, find('project.json')));
    } catch (err) {
      throw new ImportError(`project.json is not valid JSON: ${err.message}`);
    }
    const kind = String(p.type || '').toLowerCase();
    const file = find(p.file);
    const base = {
      name: clean(p.title) || draft.name, description: clean(p.description, 300),
      source: { format: 'wallpaper-engine', name: draft.source.name, workshop: p.workshopid ? clean(String(p.workshopid), 24) : undefined },
      properties: readProperties(p.general && p.general.properties), preview: find(p.preview), files,
    };
    if (kind === 'video' && file && VIDEO.has(ext(file))) return { ...base, type: 'video', media: file };
    if (kind === 'web' && file) return { ...base, type: 'web', entry: file };
    if (kind === 'scene' || kind === 'application') {
      throw new ImportError(`This Wallpaper Engine wallpaper is a "${kind}" wallpaper, which only runs in Wallpaper Engine. Machina can add Wallpaper Engine video and web wallpapers.`);
    }
    throw new ImportError('This Wallpaper Engine folder is missing its wallpaper file.');
  }

  if (find('livelyinfo.json')) {
    // Lively Wallpaper (library folder or .zip).
    let l;
    try {
      l = readJson(path.join(root, find('livelyinfo.json')));
    } catch (err) {
      throw new ImportError(`LivelyInfo.json is not valid JSON: ${err.message}`);
    }
    const type = LIVELY_TYPES[l.Type];
    if (!type) throw new ImportError('This Lively wallpaper is an app or game wallpaper, which only runs in Lively. Machina can add Lively video, picture and web wallpapers.');
    if (l.IsAbsolutePath) throw new ImportError(`This Lively wallpaper points at a file outside its folder (${clean(String(l.FileName), 120)}). Add that file directly instead.`);
    const file = find(l.FileName);
    if (!file) throw new ImportError('This Lively folder is missing its wallpaper file.');
    let props;
    try { props = find('livelyproperties.json') ? readProperties(readJson(path.join(root, find('livelyproperties.json')))) : undefined; } catch { props = undefined; }
    const preview = ['preview.jpg', 'preview.png', 'thumbnail.jpg', 'thumbnail.png', 'preview.gif'].map(find).find(Boolean);
    const base = {
      name: clean(l.Title) || draft.name, description: clean(l.Desc, 300), author: clean(l.Author, 80),
      source: { format: 'lively', name: draft.source.name }, properties: props, preview, files,
    };
    return type === 'web' ? { ...base, type, entry: file } : { ...base, type, media: file };
  }

  const html = find(hint.entry) || find('index.html') || find('index.htm');
  if (html) return { ...draft, type: 'web', entry: html, files };

  const layers = portraitLayers(files);
  if (layers) return { ...draft, type: 'portrait', layers, files };

  const videos = files.filter((f) => VIDEO.has(ext(f))), images = files.filter((f) => IMAGE.has(ext(f)));
  if (videos.length === 1) return { ...draft, type: 'video', media: videos[0], name: hint.name || titleFrom(videos[0]), files };
  if (!videos.length && images.length === 1) return { ...draft, type: 'image', media: images[0], name: hint.name || titleFrom(images[0]), files };

  throw new ImportError(videos.length + images.length > 1
    ? 'This folder holds several videos or pictures. Add the one you want on its own, or name the pictures idle.png and talk.png to make a singing portrait.'
    : "Machina couldn't find a wallpaper in this folder: no scene.json, project.json (Wallpaper Engine), LivelyInfo.json (Lively), index.html, video or picture.");
}

async function copyFiles(from, to, files) {
  for (const f of files) {
    const out = path.join(to, ...f.split('/'));
    await fs.promises.mkdir(path.dirname(out), { recursive: true });
    await fs.promises.copyFile(path.join(from, ...f.split('/')), out);
  }
}

// ---------------------------------------------------------------- the library

class Library {
  // dir: where imported wallpapers live. reserved(): ids already taken (the built-in scenes).
  constructor({ dir, reserved = () => new Set(), log = () => {} }) {
    this.dir = dir;
    this.reserved = reserved;
    this.log = log;
    this.metas = new Map();
    this.installing = new Set(); // ids of imports on their way into place
  }

  get linksFile() { return path.join(this.dir, 'links.json'); }

  links() {
    try {
      const list = readJson(this.linksFile);
      return Array.isArray(list) ? list.filter((l) => l && typeof l.id === 'string' && /^[a-z][a-z0-9-]{0,47}$/.test(l.id) && typeof l.path === 'string') : [];
    } catch {
      return [];
    }
  }

  // Every wallpaper in the library, plus linked folders. Broken ones are listed with `broken`.
  scan() {
    const found = new Map();
    let names = [];
    try {
      names = fs.readdirSync(this.dir, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.')).map((d) => d.name);
    } catch {
      // no library yet
    }
    for (const id of names) found.set(id, this._read(id, path.join(this.dir, id), false));
    for (const link of this.links()) if (!found.has(link.id)) found.set(link.id, this._read(link.id, link.path, true));
    this.metas = found;
    return [...found.values()];
  }

  _read(id, dir, live) {
    const base = { id, name: id, dir, live, library: true, palettes: PRESET_PALETTES };
    try {
      const m = readJson(path.join(dir, 'scene.json'));
      if (!m || typeof m !== 'object' || Array.isArray(m)) throw new Error('scene.json must hold an object');
      const type = m.type || (exists(path.join(dir, 'index.js')) ? 'scene' : m.media ? (VIDEO.has(ext(String(m.media))) ? 'video' : 'image') : m.entry ? 'web' : m.layers ? 'portrait' : '');
      if (!TYPES.has(type)) throw new Error(`unknown type "${clean(String(type), 40)}"`);
      const palettes = cleanPalettes(m.palettes) || PRESET_PALETTES;
      const meta = {
        ...m, ...base, id, type, palettes,
        name: clean(m.name) || id, description: clean(m.description, 300), author: clean(m.author, 80),
        defaultPalette: palettes.some((p) => p.id === m.defaultPalette) ? m.defaultPalette : palettes[0].id,
        hud: cleanHud(m.hud), properties: readProperties(m.properties),
      };
      const named = (f) => typeof f === 'string' && f && isFile(path.join(dir, f)) && !!inside(dir, f);
      const need = type === 'scene' ? ['index.js'] : type === 'web' ? [m.entry] : type === 'portrait' ? [m.layers && m.layers.idle, m.layers && m.layers.talk] : [m.media];
      for (const f of need) if (!named(f)) throw new Error(`missing ${typeof f === 'string' && f ? clean(f, 80) : 'file'}`);
      if (type === 'portrait') meta.layers = Object.fromEntries(Object.keys(PORTRAIT_NAMES).filter((k) => named(m.layers[k])).map((k) => [k, m.layers[k]]));
      meta.thumb = isFile(path.join(dir, 'thumb.jpg'));
      return meta;
    } catch (err) {
      this.log(`[library] "${id}" can't load: ${err.message}`);
      return { ...base, type: 'broken', broken: err.message };
    }
  }

  dirOf(id) {
    const m = this.metas.get(id);
    return m ? m.dir : null;
  }

  _uniqueId(want) {
    const taken = new Set([...this.reserved(), ...this.metas.keys(), ...this.installing, ...this.links().map((l) => l.id)].map((s) => s.toLowerCase()));
    let id = slug(want), n = 2;
    while (taken.has(id) || exists(path.join(this.dir, id))) id = `${slug(want).slice(0, 36)}-${n++}`;
    return id;
  }

  _staging() {
    const dir = path.join(this.dir, '.incoming', crypto.randomBytes(6).toString('hex'));
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  // Runs after an import, whether it worked or not, so it must not turn a finished import into a
  // failed one: leftovers that are still held stay for the next import to clear.
  _clearStaging(staging) {
    try {
      fs.rmSync(staging, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
    } catch (err) {
      this.log(`[library] could not clear ${staging}: ${err.message}`);
    }
    try { fs.rmdirSync(path.dirname(staging)); } catch { /* other imports still running */ }
  }

  // Moves a finished wallpaper into place and writes its manifest; undoes the move if that fails.
  async _install(folder, draft) {
    const id = this._uniqueId(draft.name);
    const dest = path.join(this.dir, id);
    // The move can take a few tries; a second import must not pick the same id meanwhile.
    this.installing.add(id);
    try {
      await renameWhenFree(folder, dest);
    } finally {
      this.installing.delete(id);
    }
    try {
      this._writeManifest(dest, id, draft);
    } catch (err) {
      fs.rmSync(dest, { recursive: true, force: true });
      throw err;
    }
    this.scan();
    return { id, dest };
  }

  // Adds a file or folder to the library. confirm(draft) may veto it (code wallpapers ask first).
  // Resolves to { id, name, type, preview } or throws ImportError with a message for the person
  // (an empty message when they declined).
  async add(source, { confirm = async () => true } = {}) {
    if (!exists(source)) throw new ImportError(`${source} doesn't exist.`);
    const stat = fs.statSync(source);
    const e = ext(source);
    // A page or manifest stands for its folder (a page's scripts and pictures sit next to it).
    if (stat.isFile() && (/\.html?$/i.test(source) || /^(scene|project|livelyinfo)\.json$/i.test(path.basename(source)))) {
      if (isShellFolder(path.dirname(source))) throw new ImportError(`${path.basename(source)} is loose in ${path.dirname(source)}. Put the page and the files it uses in a folder of their own, then add that folder.`);
      return this._addFolder(path.dirname(source), { confirm, entry: /\.html?$/i.test(source) ? path.basename(source) : undefined });
    }
    if (stat.isDirectory()) return this._addFolder(source, { confirm });
    fs.mkdirSync(this.dir, { recursive: true });
    const staging = this._staging();
    try {
      let root = staging, draft;
      if (stat.isFile() && ARCHIVE.has(e)) {
        await extractZip(source, staging);
        // An archive holding one folder: that folder is the wallpaper.
        const top = fs.readdirSync(staging).filter((n) => !JUNK.test(n));
        if (top.length === 1 && fs.statSync(path.join(staging, top[0])).isDirectory()) root = path.join(staging, top[0]);
        draft = describeFolder(root, { name: titleFrom(source) });
        if (draft.source.format === 'folder') draft.source = { format: 'archive', name: path.basename(source) };
        if (draft.type === 'scene' && !(await confirm(draft))) throw new ImportError('');
      } else if (stat.isFile() && (VIDEO.has(e) || IMAGE.has(e))) {
        const media = `media${e}`;
        await fs.promises.copyFile(source, path.join(staging, media));
        draft = { name: titleFrom(source), type: VIDEO.has(e) ? 'video' : 'image', media, source: { format: 'file', name: path.basename(source) } };
      } else {
        throw new ImportError(`Machina can't add ${path.basename(source)}: use a video, a picture, a .machina package or a wallpaper folder.`);
      }
      // Awaited here: the staging folder may only be cleared once the wallpaper has left it.
      return await this._finish(root, draft);
    } finally {
      this._clearStaging(staging);
    }
  }

  async _addFolder(folder, { confirm, entry }) {
    if (isShellFolder(folder)) throw new ImportError(`${folder} is a whole system folder. Put the wallpaper's files in a folder of their own and add that folder.`);
    const draft = describeFolder(folder, { entry });
    if (draft.type === 'scene' && !(await confirm(draft))) throw new ImportError('');
    fs.mkdirSync(this.dir, { recursive: true });
    const staging = this._staging();
    try {
      await copyFiles(folder, staging, draft.files);
      return await this._finish(staging, draft);
    } finally {
      this._clearStaging(staging);
    }
  }

  async _finish(folder, draft) {
    const { id, dest } = await this._install(folder, draft);
    const preview = draft.preview && draft.preview !== 'thumb.jpg' && isFile(path.join(dest, draft.preview)) ? draft.preview : null;
    this.log(`[library] added "${draft.name}" as ${id} (${draft.type})`);
    // `preview`: a picture the wallpaper came with (relative to its folder), for the caller to turn
    // into thumb.jpg.
    return { id, name: clean(draft.name) || id, type: draft.type, preview, needsThumb: !isFile(path.join(dest, 'thumb.jpg')) };
  }

  _writeManifest(dir, id, draft) {
    const m = { ...draft, id, name: clean(draft.name) || id };
    delete m.files;
    delete m.preview;
    m.source = { ...draft.source, imported: new Date().toISOString() };
    m.palettes = cleanPalettes(m.palettes) || PRESET_PALETTES;
    m.defaultPalette = m.palettes.some((p) => p.id === m.defaultPalette) ? m.defaultPalette : m.palettes[0].id;
    const tag = { video: '// VIDEO', image: '// IMAGE', web: '// WEB', portrait: '// PORTRAIT', scene: '// SCENE' }[m.type];
    m.hud = { title: m.name.toUpperCase().slice(0, 24), tag, vocal: 'SINGING', ...Object.fromEntries(Object.entries(m.hud || {}).filter(([, v]) => v)) };
    writeFile(path.join(dir, 'scene.json'), JSON.stringify(m, null, 2));
  }

  // Updates fields of an imported wallpaper's manifest (palettes from the probe, …).
  update(id, patch) {
    const dir = this.dirOf(id);
    if (!dir || this.metas.get(id).live) return;
    const file = path.join(dir, 'scene.json');
    writeFile(file, JSON.stringify({ ...readJson(file), ...patch }, null, 2));
    this.scan();
  }

  // A singing portrait from pictures picked one by one. files: { idle, talk, half?, blink?,
  // talkBlink?, background? } (absolute paths).
  async createPortrait(name, files) {
    if (!files || !files.idle || !files.talk) throw new ImportError('A portrait needs a picture with the mouth closed and one with it open.');
    fs.mkdirSync(this.dir, { recursive: true });
    const staging = this._staging();
    try {
      const layers = {};
      for (const [key, file] of Object.entries(files)) {
        if (!file || typeof file !== 'string' || !Object.hasOwn(PORTRAIT_NAMES, key)) continue;
        const e = ext(file);
        if (!(IMAGE.has(e) || (key === 'background' && VIDEO.has(e))) || !isFile(file)) throw new ImportError(`${path.basename(file)} is not a picture Machina can use.`);
        layers[key] = `${key}${e}`;
        await fs.promises.copyFile(file, path.join(staging, layers[key]));
      }
      const label = clean(name, 60) || 'Portrait';
      const { id } = await this._install(staging, { name: label, type: 'portrait', layers, source: { format: 'portrait', name: path.basename(files.idle) } });
      return { id, name: label, type: 'portrait', needsThumb: true };
    } finally {
      this._clearStaging(staging);
    }
  }

  // Links a folder in place (creators editing a wallpaper). It must have a scene.json.
  link(folder) {
    if (!isFile(path.join(folder, 'scene.json'))) throw new ImportError('A live folder needs a scene.json (see the creator guide).');
    let m;
    try {
      m = readJson(path.join(folder, 'scene.json'));
    } catch (err) {
      throw new ImportError(`scene.json is not valid JSON: ${err.message}`);
    }
    const list = this.links().filter((l) => path.resolve(l.path) !== path.resolve(folder));
    const id = this._uniqueId(clean(String(m.id || m.name || path.basename(folder)), 60));
    list.push({ id, path: folder });
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(this.linksFile, JSON.stringify(list, null, 2));
    this.scan();
    return { id, name: clean(m.name) || id, type: this.metas.get(id).type, live: true };
  }

  // Removes a wallpaper: imported folders go to the Recycle Bin (trash(path) is passed in), live
  // folders are only unlinked.
  async remove(id, trash) {
    const m = this.metas.get(id);
    if (!m) return false;
    if (m.live) fs.writeFileSync(this.linksFile, JSON.stringify(this.links().filter((l) => l.id !== id), null, 2));
    else await trash(m.dir);
    this.scan();
    return true;
  }
}

// `rel` inside `base`, or null when it would leave it.
function inside(base, rel) {
  const full = path.resolve(base, rel);
  const root = path.resolve(base);
  return full === root || full.startsWith(root + path.sep) ? full : null;
}

module.exports = { Library, ImportError, describeError, reasonOf, renameWhenFree, extractZip, writeZip, describeFolder, slug, inside, VIDEO, IMAGE, ARCHIVE, PRESET_PALETTES };
