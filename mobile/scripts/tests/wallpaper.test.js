// The Android live wallpaper: what it makes of the app's settings, the bridge it shares with the
// app's shell, and that the build and the Android project carry it.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const MOBILE = path.join(__dirname, '..', '..');
const web = (file) => import(pathToFileURL(path.join(MOBILE, 'web', 'mobile', file)).href);

const META = {
  id: 'oni',
  name: 'Oni: Shrine',
  defaultPalette: 'ember',
  palettes: [{ id: 'ember', primary: '#ff5a1f' }, { id: 'ghost', primary: '#9fe8ff' }],
  thumb: 'thumb.jpg',
  thumbs: { ember: 'thumb-ember.jpg' },
};
const MACHINA = { id: 'machina', name: 'Machina', defaultPalette: 'neon', palettes: [{ id: 'neon' }] };

test('the wallpaper draws at most 30 frames a second', async () => {
  const { wallpaperSettings, WALLPAPER_FPS } = await web('page.js');
  const { DEFAULTS } = await web('store.js');
  assert.strictEqual(WALLPAPER_FPS, 30);
  for (const fps of [30, 60, 120]) assert.strictEqual(wallpaperSettings({ ...DEFAULTS, fps }).fps, 30);
});

test('the wallpaper hears the room, the phone or the demo beat', async () => {
  const { wallpaperSettings } = await web('page.js');
  const { DEFAULTS } = await web('store.js');
  const heard = (source, microphone) => wallpaperSettings({ ...DEFAULTS, source }, { microphone }).source;
  assert.strictEqual(heard('mic', true), 'mic');
  assert.strictEqual(heard('mic', false), 'demo', 'no microphone permission: nobody can grant it to a wallpaper');
  assert.strictEqual(heard('system', false), 'system');
  assert.strictEqual(heard('music', true), 'demo', 'songs play only inside the app');
  assert.strictEqual(heard('demo', true), 'demo');
});

test('the wallpaper keeps the app\'s world, colors and look', async () => {
  const { wallpaperSettings } = await web('page.js');
  const { clean } = await web('store.js');
  const app = clean({ scene: 'oni', palettes: { oni: 'ghost' }, quality: 'high', look: { bloom: 1.5 }, hudStyle: 'clock' });
  const s = wallpaperSettings(app);
  assert.strictEqual(s.scene, 'oni');
  assert.deepStrictEqual(s.palettes, { oni: 'ghost' });
  assert.strictEqual(s.quality, 'high');
  assert.strictEqual(s.look.bloom, 1.5);
  assert.strictEqual(s.hudStyle, 'clock');
  assert.strictEqual(app.fps, 60, 'the app\'s own settings are left alone');
});

test('renderer settings: the desktop shape, with the chosen colors and the wallpaper\'s frame rate', async () => {
  const { rendererSettings } = await web('page.js');
  const { DEFAULTS } = await web('store.js');
  const s = { ...DEFAULTS, scene: 'oni', palettes: { oni: 'ghost' }, source: 'mic' };
  const out = rendererSettings(s, { meta: META, fallbackMeta: MACHINA, covered: true, hudInset: { top: 66 }, fps: 30 });
  assert.strictEqual(out.fps, 30);
  assert.strictEqual(out.covered, true);
  assert.strictEqual(out.nativeAudio, true);
  assert.strictEqual(out.palette.id, 'ghost');
  assert.strictEqual(out.sceneMeta.id, 'oni');
  assert.strictEqual(out.sceneMeta.thumb, undefined, 'no gallery files for the page');
  assert.strictEqual(out.fallbackMeta.id, 'machina');
  assert.deepStrictEqual(out.hudInset, { top: 66 });
  assert.strictEqual(rendererSettings({ ...s, source: 'demo' }, { meta: META, fallbackMeta: MACHINA, covered: false }).nativeAudio, false);
  assert.strictEqual(rendererSettings({ ...s, palettes: {} }, { meta: META, fallbackMeta: MACHINA }).palette.id, 'ember', 'the world\'s default colors');
});

test('the wallpaper runs the Balanced tier, or Saver where the app does', async () => {
  const { wallpaperQuality } = await web('page.js');
  for (const quality of ['ultra', 'high', 'balanced']) assert.strictEqual(wallpaperQuality({ quality }), 'balanced');
  assert.strictEqual(wallpaperQuality({ quality: 'battery' }), 'battery');
});

test('the wallpaper takes its rung from what the app measured for the world', async () => {
  const { wallpaperRung } = await web('page.js');
  const budgets = [1.5e6, 1.05e6, 0.78e6, 0.58e6, 0.42e6, 0.3e6, 0.21e6, 0.15e6]; // render.js LEVELS
  const rung = (rungs, more = {}) => wallpaperRung({ scene: 'oni', rungs, ...more }, budgets);
  assert.strictEqual(rung(undefined), 5, 'nothing measured: the middle');
  assert.strictEqual(rung({ machina: [0, 120] }), 5, 'a measure of another world says nothing');
  assert.strictEqual(rung({ oni: ['0', 120] }), 5, 'not a rung');
  assert.strictEqual(rung({ oni: [0, 120] }), 3, 'a phone with room to spare: the sharpest a wallpaper goes');
  assert.strictEqual(rung({ oni: [2, 60] }), 4, '780k at 60: a third of that at 30 is 546k, so 420k');
  assert.strictEqual(rung({ oni: [4, 60] }), 5, '420k at 60: 294k, so 300k');
  assert.strictEqual(rung({ oni: [5, 60] }), 6, '300k at 60: 210k');
  assert.strictEqual(rung({ oni: [5, 30] }), 7, '300k at 30: 105k, so the fewest');
  assert.strictEqual(rung({ oni: [7, 30] }), 7);
  assert.strictEqual(rung({ oni: [5, 30, 1764745200000] }), 7, 'the time a cap was last seen changes nothing here');
  assert.strictEqual(rung({ oni: [7, 30] }, { wallpaperSharp: true }), 3, '"Sharper live wallpaper" is what the user asked for');
});

test('a phone renders the pixels of its rung whatever the tier, and the hold reaches the page', async () => {
  const { rendererSettings, PHONE_TIER } = await web('page.js');
  const { DEFAULTS } = await web('store.js');
  assert.strictEqual(PHONE_TIER.scale, 1, 'the render scale of the tier is off: Balanced and Saver took 36 to 64% of the pixels of a rung away');
  const at = (opts) => rendererSettings({ ...DEFAULTS }, { meta: MACHINA, fallbackMeta: MACHINA, ...opts });
  assert.strictEqual(at({}).tierOverrides.scale, 1);
  assert.strictEqual(at({}).hold, false);
  assert.strictEqual(at({ hold: true }).hold, true);
});

test('the bridge keeps settings and the covered state until the page listens', async () => {
  const { Page, bridge } = await web('page.js');
  const page = new Page({ JSON });
  const machina = bridge(page, { demo: false, settings: () => ({ fps: 30 }) });
  page.emit('covered', true);
  page.emit('cursor', { x: 0, y: 0 }); // an event, not a state: dropped
  const covered = await new Promise((resolve) => machina.onCovered(resolve));
  assert.strictEqual(covered, true);
  assert.deepStrictEqual(await machina.getSettings(), { fps: 30 });
  let cursor = null;
  machina.onCursor((p) => { cursor = p; });
  assert.strictEqual(cursor, null);
  page.emit('cursor', { x: 0.5, y: -0.5 });
  assert.deepStrictEqual(cursor, { x: 0.5, y: -0.5 });
  page.alive = false;
  page.emit('cursor', { x: 1, y: 1 });
  assert.deepStrictEqual(cursor, { x: 0.5, y: -0.5 }, 'a page that left hears nothing');
});

// (build.test.js checks that www/ gets it: test files run side by side, and it rebuilds www/.)
test('the wallpaper page hosts the renderer and runs wallpaper.js', () => {
  const html = fs.readFileSync(path.join(MOBILE, 'web', 'wallpaper.html'), 'utf8');
  assert.match(html, /<iframe id="stage"/);
  assert.match(html, /src="mobile\/wallpaper\.js"/);
  const js = fs.readFileSync(path.join(MOBILE, 'web', 'mobile', 'wallpaper.js'), 'utf8');
  assert.match(js, /const RENDERER = `src\/renderer\/index\.html/);
  assert.match(js, /window\.MachinaShell = \{/, 'the renderer\'s bridge (mobile/bridge.js) connects to it');
});

test('Android declares the live wallpaper service', () => {
  const main = path.join(MOBILE, 'android', 'app', 'src', 'main');
  const manifest = fs.readFileSync(path.join(main, 'AndroidManifest.xml'), 'utf8');
  const service = /<service\s[^>]*android:name="\.MachinaWallpaperService"[\s\S]*?<\/service>/.exec(manifest);
  assert.ok(service, 'the service is in the manifest');
  assert.match(service[0], /android:permission="android\.permission\.BIND_WALLPAPER"/);
  assert.match(service[0], /<action android:name="android\.service\.wallpaper\.WallpaperService"/);
  const meta = /android:name="android\.service\.wallpaper"\s+android:resource="@xml\/([a-z_]+)"/.exec(service[0]);
  assert.ok(meta, 'the wallpaper description is linked');
  assert.ok(fs.existsSync(path.join(main, 'res', 'xml', `${meta[1]}.xml`)), 'and exists');
  assert.ok(fs.existsSync(path.join(main, 'java', 'com', 'machina', 'wallpaper', 'MachinaWallpaperService.java')));
});
