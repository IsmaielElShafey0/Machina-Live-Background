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
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const VIDEO = new Set(['.mp4', '.webm', '.mov', '.m4v', '.ogv']);
const IMAGE = new Set(['.gif', '.webp', '.png', '.apng', '.jpg', '.jpeg', '.avif', '.bmp']);
const ARCHIVE = new Set(['.machina', '.zip']);
const TYPES = new Set(['scene', 'video', 'image', 'web', 'portrait']);
const LIMITS = { files: 6000, bytes: 4 * 1024 ** 3 };
const JUNK = /^(thumbs\.db|desktop\.ini|\.ds_store|__macosx|\.git|node_modules)$/i;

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

const ext = (file) => path.extname(file).toLowerCase();
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
const exists = (file) => { try { fs.accessSync(file); return true; } catch { return false; } };
const isFile = (file) => { try { return fs.statSync(file).isFile(); } catch { return false; } };

function slug(text) {
  const s = String(text || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
  return /^[a-z]/.test(s) ? s : `wallpaper${s ? '-' + s : ''}`;
}

function titleFrom(file) {
  const base = path.basename(file, path.extname(file)).replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
  return base ? base.charAt(0).toUpperCase() + base.slice(1) : 'Wallpaper';
}

const clean = (s, max = 160) => (typeof s === 'string' ? s.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max) : '');

// ---------------------------------------------------------------- zip archives

// Reads a .zip/.machina file into { name, data } entries. Plain zip: stored or deflated entries, no
// zip64, no encryption. Paths that would leave the archive are refused.
function readZip(file, limits = LIMITS) {
  const buf = fs.readFileSync(file);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new ImportError('This file is not a zip archive.');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  if (count > limits.files) throw new ImportError(`The archive has too many files (over ${limits.files}).`);
  const entries = [];
  let total = 0;
  for (let k = 0; k < count; k++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new ImportError('The archive is damaged.');
    const flags = buf.readUInt16LE(p + 8), method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20), usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const attrs = buf.readUInt32LE(p + 38), local = buf.readUInt32LE(p + 42);
    const name = buf.toString(flags & 0x800 ? 'utf8' : 'latin1', p + 46, p + 46 + nlen).replace(/\\/g, '/');
    p += 46 + nlen + xlen + clen;
    if (name.endsWith('/')) continue; // folder
    if (((attrs >>> 16) & 0o170000) === 0o120000) continue; // symlink
    if (flags & 1) throw new ImportError('Encrypted archives are not supported.');
    if (csize === 0xffffffff || usize === 0xffffffff) throw new ImportError('Archives over 4 GB are not supported.');
    const parts = name.split('/');
    if (name.startsWith('/') || /^[a-z]:/i.test(name) || parts.some((s) => s === '..')) throw new ImportError(`The archive contains an unsafe path: ${name}`);
    total += usize;
    if (total > limits.bytes) throw new ImportError('The archive is too large to unpack.');
    const lnlen = buf.readUInt16LE(local + 26), lxlen = buf.readUInt16LE(local + 28);
    const raw = buf.subarray(local + 30 + lnlen + lxlen, local + 30 + lnlen + lxlen + csize);
    let data;
    if (method === 0) data = raw;
    else if (method === 8) data = zlib.inflateRawSync(raw, { maxOutputLength: Math.max(usize, 1) });
    else throw new ImportError(`The archive uses an unsupported compression (method ${method}).`);
    if (data.length !== usize) throw new ImportError(`The archive is damaged (${name}).`);
    entries.push({ name, data });
  }
  return entries;
}

// Writes a zip of every file under `dir` (deflated). Used by scripts/pack-wallpaper.js.
function writeZip(dir, out) {
  const files = [];
  (function walk(rel) {
    for (const d of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      if (JUNK.test(d.name)) continue;
      const r = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) walk(r);
      else if (d.isFile()) files.push(r);
    }
  })('');
  const locals = [], centrals = [];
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
    locals.push(head, nameBuf, body);
    centrals.push(central, nameBuf);
    offset += head.length + nameBuf.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  fs.writeFileSync(out, Buffer.concat([...locals, cd, end]));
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

// Wallpaper Engine "general.properties" or Lively "LivelyProperties.json" → { key: { type, value, … } }.
function readProperties(raw) {
  if (!raw || typeof raw !== 'object') return undefined;
  const out = {};
  for (const [key, p] of Object.entries(raw)) {
    if (!p || typeof p !== 'object' || !/^[\w.-]{1,64}$/.test(key)) continue;
    const prop = { type: clean(p.type, 24) || 'text', text: clean(p.text || p.title || key, 80) };
    for (const k of ['value', 'min', 'max', 'step', 'precision', 'fraction', 'condition', 'order']) if (p[k] !== undefined) prop[k] = p[k];
    if (Array.isArray(p.options)) prop.options = p.options.slice(0, 64).map((o) => (o && typeof o === 'object' ? { label: clean(String(o.label ?? o.value), 80), value: o.value } : { label: clean(String(o), 80), value: o }));
    if (Array.isArray(p.items)) prop.options = p.items.slice(0, 64).map((label, i) => ({ label: clean(String(label), 80), value: i }));
    out[key] = prop;
  }
  return Object.keys(out).length ? out : undefined;
}

// Works out what a folder holds and returns a draft manifest (paths relative to the folder).
function describeFolder(root, hint = {}) {
  const files = listFiles(root);
  const has = (f) => files.includes(f);
  const draft = { name: hint.name || titleFrom(root), source: { format: 'folder', name: path.basename(root) } };

  if (has('scene.json')) {
    let m;
    try {
      m = readJson(path.join(root, 'scene.json'));
    } catch (err) {
      throw new ImportError(`scene.json is not valid JSON: ${err.message}`);
    }
    if (!m || typeof m !== 'object') throw new ImportError('scene.json must hold an object.');
    const type = m.type || (m.media ? (VIDEO.has(ext(m.media)) ? 'video' : 'image') : m.entry ? 'web' : m.layers ? 'portrait' : 'scene');
    if (!TYPES.has(type)) throw new ImportError(`Unknown wallpaper type "${type}".`);
    const need = type === 'scene' ? ['index.js'] : type === 'web' ? [m.entry] : type === 'portrait' ? [m.layers && m.layers.idle, m.layers && m.layers.talk] : [m.media];
    for (const f of need) if (!f || !has(f)) throw new ImportError(`scene.json names ${f ? `"${f}"` : 'no file'} for this ${type} wallpaper, but the folder doesn't have it.`);
    return { ...m, ...draft, name: clean(m.name) || draft.name, type, source: { format: 'machina', name: draft.source.name }, preview: has('thumb.jpg') ? 'thumb.jpg' : undefined, files };
  }

  if (has('project.json')) {
    // Wallpaper Engine (Steam Workshop folder).
    let p;
    try {
      p = readJson(path.join(root, 'project.json'));
    } catch (err) {
      throw new ImportError(`project.json is not valid JSON: ${err.message}`);
    }
    const kind = String(p.type || '').toLowerCase();
    const base = {
      name: clean(p.title) || draft.name, description: clean(p.description, 300),
      source: { format: 'wallpaper-engine', name: draft.source.name, workshop: p.workshopid ? String(p.workshopid) : undefined },
      properties: readProperties(p.general && p.general.properties), preview: p.preview && has(p.preview) ? p.preview : undefined, files,
    };
    if (kind === 'video' && p.file && has(p.file) && VIDEO.has(ext(p.file))) return { ...base, type: 'video', media: p.file };
    if (kind === 'web' && p.file && has(p.file)) return { ...base, type: 'web', entry: p.file };
    if (kind === 'scene' || kind === 'application') {
      throw new ImportError(`This Wallpaper Engine wallpaper is a "${kind}" wallpaper, which only runs in Wallpaper Engine. Machina can add Wallpaper Engine video and web wallpapers.`);
    }
    throw new ImportError('This Wallpaper Engine folder is missing its wallpaper file.');
  }

  if (has('LivelyInfo.json')) {
    // Lively Wallpaper (library folder or .zip).
    let l;
    try {
      l = readJson(path.join(root, 'LivelyInfo.json'));
    } catch (err) {
      throw new ImportError(`LivelyInfo.json is not valid JSON: ${err.message}`);
    }
    const type = LIVELY_TYPES[l.Type];
    if (!type) throw new ImportError('This Lively wallpaper is an app or game wallpaper, which only runs in Lively. Machina can add Lively video, picture and web wallpapers.');
    const file = String(l.FileName || '').replace(/\\/g, '/');
    if (l.IsAbsolutePath) throw new ImportError(`This Lively wallpaper points at a file outside its folder (${file}). Add that file directly instead.`);
    if (!file || !has(file)) throw new ImportError('This Lively folder is missing its wallpaper file.');
    let props;
    try { props = has('LivelyProperties.json') ? readProperties(readJson(path.join(root, 'LivelyProperties.json'))) : undefined; } catch { props = undefined; }
    const preview = ['preview.gif', 'preview.jpg', 'preview.png', 'thumbnail.jpg', 'thumbnail.png'].find(has);
    const base = {
      name: clean(l.Title) || draft.name, description: clean(l.Desc, 300), author: clean(l.Author, 80),
      source: { format: 'lively', name: draft.source.name }, properties: props, preview, files,
    };
    return type === 'web' ? { ...base, type, entry: file } : { ...base, type, media: file };
  }

  const html = ['index.html', 'index.htm'].find(has);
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

// ---------------------------------------------------------------- the library

class Library {
  // dir: where imported wallpapers live. reserved(): ids already taken (the built-in scenes).
  constructor({ dir, reserved = () => new Set(), log = () => {} }) {
    this.dir = dir;
    this.reserved = reserved;
    this.log = log;
    this.metas = new Map();
  }

  get linksFile() { return path.join(this.dir, 'links.json'); }

  links() {
    try {
      const list = readJson(this.linksFile);
      return Array.isArray(list) ? list.filter((l) => l && typeof l.id === 'string' && typeof l.path === 'string') : [];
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
      const type = m.type || (exists(path.join(dir, 'index.js')) ? 'scene' : m.media ? (VIDEO.has(ext(m.media)) ? 'video' : 'image') : m.entry ? 'web' : m.layers ? 'portrait' : '');
      if (!TYPES.has(type)) throw new Error(`unknown type "${type}"`);
      const meta = { ...m, ...base, id, name: clean(m.name) || id, type, palettes: Array.isArray(m.palettes) && m.palettes.length ? m.palettes : PRESET_PALETTES };
      const need = type === 'scene' ? ['index.js'] : type === 'web' ? [m.entry] : type === 'portrait' ? [m.layers && m.layers.idle, m.layers && m.layers.talk] : [m.media];
      for (const f of need) if (!f || !isFile(path.join(dir, f))) throw new Error(`missing ${f || 'file'}`);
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
    const taken = new Set([...this.reserved(), ...this.metas.keys(), ...this.links().map((l) => l.id)]);
    let id = slug(want), n = 2;
    while (taken.has(id) || exists(path.join(this.dir, id))) id = `${slug(want).slice(0, 36)}-${n++}`;
    return id;
  }

  // Adds a file or folder to the library. confirm(draft) may veto it (code wallpapers ask first).
  // Resolves to { id, name, type } or throws ImportError with a message for the person.
  async add(source, { confirm = async () => true } = {}) {
    if (!exists(source)) throw new ImportError(`${source} doesn't exist.`);
    fs.mkdirSync(this.dir, { recursive: true });
    const staging = path.join(this.dir, '.incoming', crypto.randomBytes(6).toString('hex'));
    fs.mkdirSync(staging, { recursive: true });
    try {
      let root = staging, draft;
      const stat = fs.statSync(source);
      const e = ext(source);
      if (stat.isFile() && ARCHIVE.has(e)) {
        for (const { name, data } of readZip(source)) {
          const out = path.join(staging, ...name.split('/'));
          fs.mkdirSync(path.dirname(out), { recursive: true });
          fs.writeFileSync(out, data);
        }
        // An archive holding one folder: that folder is the wallpaper.
        const top = fs.readdirSync(staging).filter((n) => !JUNK.test(n));
        if (top.length === 1 && fs.statSync(path.join(staging, top[0])).isDirectory()) root = path.join(staging, top[0]);
        draft = describeFolder(root, { name: titleFrom(source) });
        if (draft.source.format === 'folder') draft.source = { format: 'archive', name: path.basename(source) };
      } else if (stat.isFile() && (VIDEO.has(e) || IMAGE.has(e))) {
        const media = `media${e}`;
        fs.copyFileSync(source, path.join(staging, media));
        draft = { name: titleFrom(source), type: VIDEO.has(e) ? 'video' : 'image', media, source: { format: 'file', name: path.basename(source) } };
      } else if (stat.isFile() && (/\.html?$/i.test(source) || /^(scene|project|livelyinfo)\.json$/i.test(path.basename(source)))) {
        return await this.add(path.dirname(source), { confirm });
      } else if (stat.isDirectory()) {
        draft = describeFolder(source);
        if (draft.type === 'scene' && !(await confirm(draft))) throw new ImportError('');
        for (const f of draft.files) {
          const out = path.join(staging, ...f.split('/'));
          fs.mkdirSync(path.dirname(out), { recursive: true });
          fs.copyFileSync(path.join(source, ...f.split('/')), out);
        }
      } else {
        throw new ImportError(`Machina can't add ${path.basename(source)}: use a video, a picture, a .machina package or a wallpaper folder.`);
      }
      if (draft.type === 'scene' && stat.isFile() && !(await confirm(draft))) throw new ImportError('');

      const id = this._uniqueId(draft.name);
      const dest = path.join(this.dir, id);
      if (root !== staging) fs.renameSync(root, dest);
      else fs.renameSync(staging, dest);
      const preview = draft.preview && draft.preview !== 'thumb.jpg' && isFile(path.join(dest, draft.preview)) ? path.join(dest, draft.preview) : null;
      this._writeManifest(dest, id, draft);
      this.scan();
      this.log(`[library] added "${draft.name}" as ${id} (${draft.type})`);
      // `preview`: a picture the wallpaper came with, for the caller to turn into thumb.jpg.
      return { id, name: draft.name, type: draft.type, preview, needsThumb: !isFile(path.join(dest, 'thumb.jpg')) };
    } finally {
      fs.rmSync(staging, { recursive: true, force: true });
      try { fs.rmdirSync(path.dirname(staging)); } catch { /* other imports still running */ }
    }
  }

  _writeManifest(dir, id, draft) {
    const m = { ...draft, id, name: clean(draft.name) || id };
    delete m.files;
    delete m.preview;
    m.source = { ...draft.source, imported: new Date().toISOString() };
    if (m.type !== 'scene' || !Array.isArray(m.palettes) || !m.palettes.length) m.palettes = m.palettes && m.palettes.length ? m.palettes : PRESET_PALETTES;
    m.defaultPalette = m.palettes.some((p) => p.id === m.defaultPalette) ? m.defaultPalette : m.palettes[0].id;
    const tag = { video: '// VIDEO', image: '// IMAGE', web: '// WEB', portrait: '// PORTRAIT', scene: '// SCENE' }[m.type];
    m.hud = { title: m.name.toUpperCase().slice(0, 24), tag, vocal: 'SINGING', ...(m.hud || {}) };
    fs.writeFileSync(path.join(dir, 'scene.json'), JSON.stringify(m, null, 2));
  }

  // Updates fields of an imported wallpaper's manifest (palettes from the probe, …).
  update(id, patch) {
    const dir = this.dirOf(id);
    if (!dir || this.metas.get(id).live) return;
    const file = path.join(dir, 'scene.json');
    const m = readJson(file);
    fs.writeFileSync(file, JSON.stringify({ ...m, ...patch }, null, 2));
    this.scan();
  }

  // A singing portrait from pictures picked one by one. files: { idle, talk, half?, blink?,
  // talkBlink?, background? } (absolute paths).
  async createPortrait(name, files) {
    if (!files.idle || !files.talk) throw new ImportError('A portrait needs a picture with the mouth closed and one with it open.');
    fs.mkdirSync(this.dir, { recursive: true });
    const id = this._uniqueId(name || 'Portrait');
    const staging = path.join(this.dir, '.incoming', crypto.randomBytes(6).toString('hex'));
    fs.mkdirSync(staging, { recursive: true });
    try {
      const layers = {};
      for (const [key, file] of Object.entries(files)) {
        if (!file || !PORTRAIT_NAMES[key]) continue;
        const e = ext(file);
        if (!(IMAGE.has(e) || (key === 'background' && VIDEO.has(e)))) throw new ImportError(`${path.basename(file)} is not a picture Machina can use.`);
        layers[key] = `${key}${e}`;
        fs.copyFileSync(file, path.join(staging, layers[key]));
      }
      const dest = path.join(this.dir, id);
      fs.renameSync(staging, dest);
      this._writeManifest(dest, id, { name: clean(name) || 'Portrait', type: 'portrait', layers, source: { format: 'portrait', name: path.basename(files.idle) } });
      this.scan();
      return { id, name: clean(name) || 'Portrait', type: 'portrait', needsThumb: true };
    } finally {
      fs.rmSync(staging, { recursive: true, force: true });
      try { fs.rmdirSync(path.dirname(staging)); } catch { /* other imports still running */ }
    }
  }

  // Links a folder in place (creators editing a wallpaper). It must have a scene.json.
  link(folder) {
    if (!isFile(path.join(folder, 'scene.json'))) throw new ImportError('A live folder needs a scene.json (see the creator guide).');
    const m = readJson(path.join(folder, 'scene.json'));
    const list = this.links().filter((l) => path.resolve(l.path) !== path.resolve(folder));
    const id = this._uniqueId(m.id || m.name || path.basename(folder));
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

module.exports = { Library, ImportError, readZip, writeZip, describeFolder, slug, VIDEO, IMAGE, ARCHIVE, PRESET_PALETTES };
