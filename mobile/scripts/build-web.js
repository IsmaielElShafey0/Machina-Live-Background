// Builds mobile/www, the web app Capacitor ships inside the Android and iOS apps.
//
// Nothing in the worlds is rewritten for phones: the desktop renderer (src/renderer: scenes, render
// core, picture pipeline, audio analysis, HUD) and three.js are copied byte for byte, at the same
// relative paths the desktop app serves them from, so every import and every asset address resolves
// exactly as it does in Electron. The only file that differs is the copy of the wallpaper page,
// src/renderer/index.html, which gets one extra line: the phone bridge (mobile/bridge.js) that plays
// the part of Electron's preload. The phone's own shell (web/) goes next to it.
//
//   node scripts/build-web.js            build www/
//   node scripts/build-web.js --check    build, then verify every copy against its source
//   node scripts/build-web.js --out=DIR  build into DIR instead (a bench copy next to a running build)
'use strict';

const fs = require('fs');
const path = require('path');

const MOBILE = path.join(__dirname, '..');
const ROOT = path.join(MOBILE, '..');
const OUT = process.argv.find((a) => a.startsWith('--out='));
const WWW = OUT ? path.resolve(OUT.slice(6)) : path.join(MOBILE, 'www');
const WEB = path.join(MOBILE, 'web');
const THREE = path.join(ROOT, 'node_modules', 'three');

// What the desktop installer leaves out of the scene folders (package.json "build.files").
const SKIP = [/(^|\/)(NOTES|README)\.md$/, /\.(ps1|mjs)$/];
const BRIDGE_TAG = '<script src="../../mobile/bridge.js"></script>';

const copies = []; // [source, target] of every file copied unchanged, for --check

function fail(message) {
  console.error(`build-web: ${message}`);
  process.exit(1);
}

function copyFile(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
  copies.push([from, to]);
}

function copyTree(from, to, skip = []) {
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dst = path.join(to, entry.name);
    const rel = path.relative(from, src).split(path.sep).join('/');
    if (entry.isDirectory()) copyTree(src, dst, skip);
    else if (!skip.some((re) => re.test(rel) || re.test(src.split(path.sep).join('/')))) copyFile(src, dst);
  }
}

// ------------------------------------------------------------------ three.js

// The scenes import 'three' and 'three/addons/...' through the page's import map. Only the module
// build and the addons that are really imported (followed through their own imports) are copied.
const IMPORT = /\b(?:import|export)\s*(?:[^'"`;]*?\sfrom\s*)?['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;

function specifiers(file) {
  const code = fs.readFileSync(file, 'utf8');
  const out = [];
  for (const m of code.matchAll(IMPORT)) out.push(m[1] || m[2]);
  return out;
}

function copyThree(rendererFiles) {
  if (!fs.existsSync(path.join(THREE, 'build', 'three.module.js'))) {
    fail(`three.js is missing at ${THREE}. Run "npm install" in the repository root first.`);
  }
  const target = path.join(WWW, 'node_modules', 'three');
  copyFile(path.join(THREE, 'package.json'), path.join(target, 'package.json'));
  copyFile(path.join(THREE, 'LICENSE'), path.join(target, 'LICENSE'));
  // three.module.js re-exports three.core.js.
  for (const name of ['three.module.js', 'three.core.js']) copyFile(path.join(THREE, 'build', name), path.join(target, 'build', name));

  const jsm = path.join(THREE, 'examples', 'jsm');
  const seen = new Set();
  const queue = [];
  const want = (file) => {
    if (seen.has(file)) return;
    if (!fs.existsSync(file)) fail(`an import points at ${file}, which does not exist`);
    seen.add(file);
    queue.push(file);
  };
  for (const file of rendererFiles) {
    for (const spec of specifiers(file)) if (spec.startsWith('three/addons/')) want(path.join(jsm, spec.slice('three/addons/'.length)));
  }
  while (queue.length) {
    const file = queue.shift();
    copyFile(file, path.join(target, 'examples', 'jsm', path.relative(jsm, file)));
    for (const spec of specifiers(file)) {
      if (spec.startsWith('.')) want(path.resolve(path.dirname(file), spec));
      else if (spec.startsWith('three/addons/')) want(path.join(jsm, spec.slice('three/addons/'.length)));
    }
  }
  return seen.size;
}

// ------------------------------------------------------------------ scenes

// The same rules as the desktop app's scene scan (src/main/main.js, scanScenes): a folder with a
// scene.json whose id is the folder name, at least one palette and an index.js; Machina first.
function sceneList() {
  const dir = path.join(ROOT, 'src', 'renderer', 'scenes');
  const found = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const folder = path.join(dir, entry.name);
    const file = path.join(folder, 'scene.json');
    if (!fs.existsSync(file)) continue;
    const meta = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (meta.id !== entry.name || !Array.isArray(meta.palettes) || !meta.palettes.length) fail(`${file}: needs id (= folder name) and palettes`);
    if (!fs.existsSync(path.join(folder, 'index.js'))) fail(`${folder}: missing index.js`);
    if (meta.hidden) continue;
    const thumbs = {};
    for (const p of meta.palettes) {
      if (fs.existsSync(path.join(folder, `thumb-${p.id}.jpg`))) thumbs[p.id] = `thumb-${p.id}.jpg`;
    }
    found.push({ ...meta, type: 'scene', thumb: fs.existsSync(path.join(folder, 'thumb.jpg')) ? 'thumb.jpg' : null, thumbs });
  }
  return found.sort((a, b) => (a.id === 'machina' ? -1 : b.id === 'machina' ? 1 : a.name.localeCompare(b.name)));
}

// ------------------------------------------------------------------ build

function listJs(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listJs(p));
    else if (entry.name.endsWith('.js')) out.push(p);
  }
  return out;
}

function build() {
  const started = Date.now();
  fs.rmSync(WWW, { recursive: true, force: true });
  fs.mkdirSync(WWW, { recursive: true });

  // The renderer, unchanged.
  const renderer = path.join(ROOT, 'src', 'renderer');
  copyTree(renderer, path.join(WWW, 'src', 'renderer'), SKIP);
  // The settings window's icon set and mark, for the phone's controls.
  copyFile(path.join(ROOT, 'src', 'settings', 'icons.js'), path.join(WWW, 'src', 'settings', 'icons.js'));
  copyFile(path.join(ROOT, 'src', 'settings', 'gear.svg'), path.join(WWW, 'src', 'settings', 'gear.svg'));
  copyFile(path.join(ROOT, 'src', 'settings', 'changelog.json'), path.join(WWW, 'src', 'settings', 'changelog.json'));
  for (const name of ['logo.svg', 'icon.png']) copyFile(path.join(ROOT, 'assets', name), path.join(WWW, 'assets', name));
  const addons = copyThree(listJs(renderer));

  // The wallpaper page: the same file plus the phone bridge, which must run before its scripts.
  const page = path.join(WWW, 'src', 'renderer', 'index.html');
  const html = fs.readFileSync(page, 'utf8');
  const anchor = '<meta charset="utf-8">';
  if (html.split(anchor).length !== 2) fail('src/renderer/index.html no longer has exactly one <meta charset="utf-8"> to put the bridge after');
  fs.writeFileSync(page, html.replace(anchor, `${anchor}\n  ${BRIDGE_TAG}`));
  const patched = copies.findIndex(([, to]) => to === page);
  copies.splice(patched, 1);

  // The phone shell, and Capacitor's plugin proxies for it (the shell has no bundler).
  copyTree(WEB, WWW, [/(^|\/)package\.json$/]);
  const capacitor = path.join(MOBILE, 'node_modules', '@capacitor', 'core', 'dist', 'capacitor.js');
  if (!fs.existsSync(capacitor)) fail('@capacitor/core is missing. Run "npm install" in mobile/ first.');
  copyFile(capacitor, path.join(WWW, 'mobile', 'vendor', 'capacitor.js'));

  // What the shell needs to know about the worlds, and about this build.
  const scenes = sceneList();
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const mobilePkg = JSON.parse(fs.readFileSync(path.join(MOBILE, 'package.json'), 'utf8'));
  const threePkg = JSON.parse(fs.readFileSync(path.join(THREE, 'package.json'), 'utf8'));
  fs.writeFileSync(path.join(WWW, 'mobile', 'scenes.json'), JSON.stringify(scenes, null, 1));
  fs.writeFileSync(path.join(WWW, 'mobile', 'build.json'), JSON.stringify({
    version: mobilePkg.version,
    desktopVersion: pkg.version,
    three: threePkg.version,
    scenes: scenes.map((s) => s.id),
    built: new Date().toISOString(),
  }, null, 1));

  const bytes = copies.reduce((sum, [, to]) => sum + fs.statSync(to).size, 0);
  console.log(`build-web: ${scenes.length} worlds (${scenes.map((s) => s.id).join(', ')}), three.js ${threePkg.version} + ${addons} addon files, ${copies.length} files copied (${(bytes / 1e6).toFixed(1)} MB) in ${Date.now() - started} ms`);
  return scenes;
}

// Every copied file must be byte-identical to its source.
function check() {
  let bad = 0;
  for (const [from, to] of copies) {
    if (!fs.readFileSync(from).equals(fs.readFileSync(to))) {
      console.error(`differs: ${path.relative(ROOT, to)}`);
      bad++;
    }
  }
  const page = fs.readFileSync(path.join(WWW, 'src', 'renderer', 'index.html'), 'utf8');
  const original = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'index.html'), 'utf8');
  if (page.replace(`\n  ${BRIDGE_TAG}`, '') !== original) {
    console.error('differs: the wallpaper page holds more than the bridge line');
    bad++;
  }
  if (bad) fail(`${bad} file(s) differ from their source`);
  console.log(`build-web: checked ${copies.length + 1} files against their sources`);
}

build();
if (process.argv.includes('--check')) check();
