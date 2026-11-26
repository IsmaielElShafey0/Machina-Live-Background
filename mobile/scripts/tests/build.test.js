// The phone build ships the desktop renderer unchanged: every copied file byte-identical to its
// source, the wallpaper page with the bridge line as its only change, and every world listed.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const MOBILE = path.join(__dirname, '..', '..');
const ROOT = path.join(MOBILE, '..');
const WWW = path.join(MOBILE, 'www');

test('the build copies the renderer byte for byte (--check)', () => {
  const out = execFileSync(process.execPath, [path.join(MOBILE, 'scripts', 'build-web.js'), '--check'], { encoding: 'utf8' });
  assert.match(out, /checked \d+ files against their sources/);
});

test('the bridge runs before every script of the wallpaper page', () => {
  const html = fs.readFileSync(path.join(WWW, 'src', 'renderer', 'index.html'), 'utf8');
  const bridge = html.indexOf('<script src="../../mobile/bridge.js"></script>');
  assert.ok(bridge > 0, 'bridge tag present');
  assert.strictEqual(html.split('mobile/bridge.js').length, 2, 'exactly once');
  const firstOther = html.search(/<script(?![^>]*bridge\.js)/);
  assert.ok(bridge < firstOther, 'before the page\'s own scripts');
});

test('every world of the desktop app is listed, with its palettes and preview', () => {
  const scenes = JSON.parse(fs.readFileSync(path.join(WWW, 'mobile', 'scenes.json'), 'utf8'));
  const folders = fs.readdirSync(path.join(ROOT, 'src', 'renderer', 'scenes'), { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(ROOT, 'src', 'renderer', 'scenes', d.name, 'scene.json')))
    .map((d) => d.name);
  const hidden = folders.filter((id) => JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'scenes', id, 'scene.json'), 'utf8')).hidden);
  assert.deepStrictEqual(scenes.map((s) => s.id).sort(), folders.filter((id) => !hidden.includes(id)).sort());
  assert.strictEqual(scenes[0].id, 'machina', 'Machina first, as on the desktop');
  for (const s of scenes) {
    assert.ok(s.palettes.length > 0, `${s.id} has palettes`);
    assert.ok(s.thumb, `${s.id} has a preview`);
    assert.ok(fs.existsSync(path.join(WWW, 'src', 'renderer', 'scenes', s.id, 'index.js')), `${s.id} code is shipped`);
  }
});

test('three.js and the addons the scenes import are shipped', () => {
  for (const file of ['build/three.module.js', 'build/three.core.js', 'examples/jsm/utils/BufferGeometryUtils.js', 'examples/jsm/geometries/RoundedBoxGeometry.js']) {
    assert.ok(fs.existsSync(path.join(WWW, 'node_modules', 'three', file)), file);
  }
});

test('the shell finds its Capacitor runtime and icons, and the live wallpaper its page', () => {
  for (const file of ['index.html', 'mobile/vendor/capacitor.js', 'src/settings/icons.js', 'assets/logo.svg', 'mobile/pcm-tap.js', 'mobile/page.js', 'wallpaper.html', 'mobile/wallpaper.js']) {
    assert.ok(fs.existsSync(path.join(WWW, file)), file);
  }
});
