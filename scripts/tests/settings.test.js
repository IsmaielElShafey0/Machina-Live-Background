// settings.json: validation key by key, unknown keys kept, safe writes and recovery.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  DEFAULTS, SETTING_RULES, PARTS, CLEANERS, LOCAL_KEYS, sanitizeSettings, patchParts, syncLegacy, exportSettings, importSettings, resetSettings,
  writeFileAtomic, SettingsStore,
} = require('../../src/main/settings-store');

const quiet = { log() {}, error() {} };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'machina-settings-'));

test('an empty file gives the defaults, and they are a fresh copy', () => {
  const { settings, dropped } = sanitizeSettings({});
  assert.deepEqual(settings, DEFAULTS);
  assert.deepEqual(dropped, []);
  settings.palettes.machina = 'neon';
  assert.deepEqual(DEFAULTS.palettes, {});
});

test('what 1.2.0 writes loads unchanged', () => {
  const saved = {
    scene: 'anime', palettes: { machina: 'ember', anime: 'sakura' }, quality: 'ultra', fps: 120, sensitivity: 1.6, followMouse: false,
    pauseWhenCovered: false, hud: false, paused: true, allowSleep: false, sleepAfter: 300,
    wallpaperOptions: { 'my-video': { effects: 'full', fit: 'contain' }, city: { props: { bars: 64, color: '0 1 1' } } },
  };
  const { settings, dropped } = sanitizeSettings(structuredClone(saved));
  // Every 1.2.0 value as it was; the settings added since at their defaults, except the two choices
  // that replaced a switch, which follow the switch.
  assert.deepEqual(settings, { ...structuredClone(DEFAULTS), ...saved, hudStyle: 'off', whenCovered: 'keep' });
  assert.deepEqual(dropped, []);
});

test('1.2.0 switches and the choices that replaced them stay in step', () => {
  const load = (raw) => sanitizeSettings(raw).settings;
  assert.deepEqual([load({}).hudStyle, load({}).hud, load({}).whenCovered, load({}).pauseWhenCovered], ['full', true, 'pause', true]);
  // Only the choice in the file: the switch follows it.
  assert.equal(load({ hudStyle: 'clock' }).hud, true);
  assert.equal(load({ hudStyle: 'off' }).hud, false);
  assert.equal(load({ whenCovered: 'slow' }).pauseWhenCovered, true);
  assert.equal(load({ whenCovered: 'keep' }).pauseWhenCovered, false);
  // Both, in agreement: nothing changes.
  assert.equal(load({ hud: true, hudStyle: 'minimal' }).hudStyle, 'minimal');
  assert.equal(load({ pauseWhenCovered: true, whenCovered: 'slow' }).whenCovered, 'slow');
  // Both, disagreeing: 1.2.0 ran since and flipped its switch.
  assert.equal(load({ hud: false, hudStyle: 'minimal' }).hudStyle, 'off');
  assert.equal(load({ hud: true, hudStyle: 'off' }).hudStyle, 'full');
  assert.equal(load({ pauseWhenCovered: false, whenCovered: 'slow' }).whenCovered, 'keep');
  // A bad choice falls back to its default and then follows the switch.
  assert.deepEqual([load({ hud: false, hudStyle: 'huge' }).hudStyle, load({ hud: false, hudStyle: 'huge' }).hud], ['off', false]);
  const s = { hudStyle: 'off', whenCovered: 'slow', hud: true, pauseWhenCovered: false };
  assert.deepEqual(syncLegacy(s), { hudStyle: 'off', whenCovered: 'slow', hud: false, pauseWhenCovered: true });
});

test('the new plain settings: ranges and choices', () => {
  const ok = { intensity: [0.3, 1, 1.3], cameraMotion: [0, 1.5], hudStyle: ['full', 'minimal', 'clock', 'off'], onBattery: ['keep', 'saver', 'pause'], whenCovered: ['pause', 'slow', 'keep'], nowPlaying: [true, false], clickRipples: [true, false] };
  const bad = { intensity: [0.29, 1.31, '1', NaN, null], cameraMotion: [-0.1, 1.6, Infinity], hudStyle: ['big', true, ''], onBattery: [false, 'same'], whenCovered: [true, 'stop'], nowPlaying: [1, 'yes'], clickRipples: [0, null] };
  for (const [key, values] of Object.entries(ok)) for (const v of values) assert.equal(SETTING_RULES[key](v), true, `${key}=${v}`);
  for (const [key, values] of Object.entries(bad)) for (const v of values) assert.equal(SETTING_RULES[key](v), false, `${key}=${v}`);
});

test('look, rotate and hotkeys keep their good parts and default the rest', () => {
  const { settings } = sanitizeSettings({
    look: { brightness: 0.2, bloom: 0.5, grain: 9, scanlines: 0, extra: 1 },
    rotate: { mode: 'interval', minutes: 7, order: 'sequence', pool: 'favourites', palettes: 'shuffle' },
    hotkeys: { next: 'ctrl+alt+right', previous: 'A', pause: 'Ctrl+C', settings: 'win+shift+m', other: 'Ctrl+Alt+O' },
  });
  assert.deepEqual(settings.look, { brightness: 1, bloom: 0.5, grain: 1, scanlines: 0, fringe: 1, vignette: 1 });
  assert.deepEqual(settings.rotate, { mode: 'interval', minutes: 15, order: 'sequence', pool: 'all', palettes: 'shuffle' });
  assert.deepEqual(settings.hotkeys, { next: 'Ctrl+Alt+Right', previous: '', pause: '', settings: 'Shift+Super+M' });
  for (const raw of [{ look: 5 }, { rotate: 'on' }, { hotkeys: [] }]) {
    const r = sanitizeSettings(raw);
    assert.deepEqual(r.dropped, Object.keys(raw));
    assert.deepEqual(r.settings[Object.keys(raw)[0]], DEFAULTS[Object.keys(raw)[0]]);
  }
});

test('a change to a setting made of parts is all or nothing', () => {
  const look = structuredClone(DEFAULTS.look);
  assert.deepEqual(patchParts('look', look, { bloom: 0.4, grain: 0 }), { ...look, bloom: 0.4, grain: 0 });
  for (const patch of [{ bloom: 2.1 }, { bloom: 0.4, glow: 1 }, { brightness: 0.1 }, {}, null, 'bloom', [1]]) assert.equal(patchParts('look', look, patch), undefined, JSON.stringify(patch));
  assert.deepEqual(patchParts('rotate', DEFAULTS.rotate, { mode: 'launch' }).mode, 'launch');
  assert.equal(patchParts('rotate', DEFAULTS.rotate, { minutes: 10 }), undefined);
  assert.deepEqual(patchParts('hotkeys', DEFAULTS.hotkeys, { next: 'alt+ctrl+n' }), { ...DEFAULTS.hotkeys, next: 'Ctrl+Alt+N' });
  assert.deepEqual(patchParts('hotkeys', { ...DEFAULTS.hotkeys, next: 'Ctrl+Alt+N' }, { next: '' }), DEFAULTS.hotkeys);
  assert.equal(patchParts('hotkeys', DEFAULTS.hotkeys, { next: 'N' }), undefined);
  assert.equal(patchParts('scene', 'machina', { x: 1 }), undefined, 'only the settings made of parts');
});

test('favourites, custom palettes, the window and the first-run flags are cleaned', () => {
  const { settings, dropped } = sanitizeSettings({
    favorites: ['oni', 'oni', 7, '', 'abyss'],
    rotateBag: ['a', null],
    customPalettes: { anime: [{ id: 'custom-1', name: ' Mine ', base: 'sakura', primary: '#F0A', secondary: '#00ff00', accent: '#123456' }, { id: 'x', primary: '#fff', secondary: '#fff', accent: '#fff' }], oni: 'nope' },
    window: { bounds: { x: 10.4, y: 20, width: 900, height: 700 }, maximized: 1, view: 'Look!' },
    welcomed: 'no',
    lastSeenVersion: 12,
  });
  assert.deepEqual(settings.favorites, ['oni', 'abyss']);
  assert.deepEqual(settings.rotateBag, ['a']);
  assert.deepEqual(settings.customPalettes, { anime: [{ id: 'custom-1', name: 'Mine', base: 'sakura', primary: '#ff00aa', secondary: '#00ff00', accent: '#123456' }] });
  assert.deepEqual(settings.window, { bounds: { x: 10, y: 20, width: 900, height: 700 }, maximized: false, view: '' });
  assert.equal(settings.welcomed, true);
  assert.equal(settings.lastSeenVersion, '');
  assert.deepEqual(dropped.sort(), ['lastSeenVersion', 'welcomed']);
});

test('export leaves out what belongs to this PC; import takes only known settings and keeps it', () => {
  const current = { ...structuredClone(DEFAULTS), window: { bounds: { x: 1, y: 2, width: 800, height: 600 }, maximized: true, view: 'look' }, lastSeenVersion: '1.3.0', rotateBag: ['oni'], futureKey: 1 };
  const out = exportSettings({ ...current, scene: 'oni' });
  for (const key of LOCAL_KEYS) assert.equal(key in out, false, key);
  assert.equal('futureKey' in out, false);
  assert.equal(out.scene, 'oni');

  const result = importSettings({ scene: 'dragon', fps: 999, look: { bloom: 0.2 }, window: { view: 'evil' }, welcomed: false, madeUp: { a: 1 }, __proto__: { polluted: 1 } }, current);
  assert.equal(result.settings.scene, 'dragon');
  assert.equal(result.settings.fps, 60);
  assert.equal(result.settings.look.bloom, 0.2);
  assert.deepEqual(result.dropped, ['fps']);
  assert.equal('madeUp' in result.settings, false);
  assert.deepEqual(result.settings.window, current.window);
  assert.equal(result.settings.welcomed, true);
  assert.equal(result.settings.lastSeenVersion, '1.3.0');
  for (const raw of [null, [], 'x', {}, { madeUp: 1 }, { window: {} }]) assert.equal(importSettings(raw, current), null, JSON.stringify(raw));

  const reset = resetSettings({ ...current, scene: 'oni', hotkeys: { ...DEFAULTS.hotkeys, next: 'Ctrl+Alt+N' } });
  assert.deepEqual(reset, { ...structuredClone(DEFAULTS), window: current.window, lastSeenVersion: '1.3.0', rotateBag: ['oni'] });
});

test('bad values fall back to their default, one key at a time', () => {
  const { settings, dropped } = sanitizeSettings({
    scene: 42, palettes: 'neon', quality: 'insane', fps: 144, sensitivity: '1', followMouse: 'yes', hud: null, paused: 1,
    sleepAfter: 7, wallpaperOptions: [1, 2], allowSleep: false,
  });
  assert.equal(settings.scene, 'machina');
  assert.deepEqual(settings.palettes, {});
  assert.equal(settings.quality, 'high');
  assert.equal(settings.fps, 60);
  assert.equal(settings.sensitivity, 1);
  assert.equal(settings.followMouse, true);
  assert.equal(settings.hud, true);
  assert.equal(settings.paused, false);
  assert.equal(settings.sleepAfter, 20);
  assert.deepEqual(settings.wallpaperOptions, {});
  assert.equal(settings.allowSleep, false, 'a good value next to bad ones is kept');
  assert.deepEqual(dropped.sort(), ['followMouse', 'fps', 'hud', 'palettes', 'paused', 'quality', 'scene', 'sensitivity', 'sleepAfter', 'wallpaperOptions']);
});

test('palettes: null no longer throws (it stopped Machina from starting)', () => {
  for (const palettes of [null, 'x', 7, []]) assert.deepEqual(sanitizeSettings({ palettes, theme: 'ember' }).settings.palettes, { machina: 'ember' });
});

test('structured settings keep their good entries and lose the bad ones', () => {
  const { settings } = sanitizeSettings({
    palettes: { machina: 'neon', anime: 5, '': 'x', oni: { id: 'x' } },
    wallpaperOptions: { video: { effects: 'full', fit: 'stretch', extra: 1 }, web: { props: { a: 1 } }, junk: 'x', empty: { fit: 'nope' } },
  });
  assert.deepEqual(settings.palettes, { machina: 'neon' });
  assert.deepEqual(settings.wallpaperOptions, { video: { effects: 'full' }, web: { props: { a: 1 } } });
});

test('unknown keys survive (an older or newer version wrote them)', () => {
  const { settings, dropped } = sanitizeSettings({ display: { id: 2 }, futureFlag: true, scene: 'oni' });
  assert.deepEqual(settings.display, { id: 2 });
  assert.equal(settings.futureFlag, true);
  assert.equal(settings.scene, 'oni');
  assert.deepEqual(dropped, []);
});

test('the v1 "theme" key becomes the Machina palette and is not kept', () => {
  const a = sanitizeSettings({ theme: 'ember' }).settings;
  assert.deepEqual(a.palettes, { machina: 'ember' });
  assert.equal('theme' in a, false);
  const b = sanitizeSettings({ theme: 'ember', palettes: { machina: 'ice' } }).settings;
  assert.deepEqual(b.palettes, { machina: 'ice' }, 'a palette chosen since wins');
});

test('a file that is not an object, or tries __proto__, is harmless', () => {
  for (const raw of [null, [], 'text', 3]) assert.deepEqual(sanitizeSettings(raw).settings, DEFAULTS);
  const { settings } = sanitizeSettings(JSON.parse('{"__proto__": {"polluted": true}, "palettes": {"__proto__": "x"}}'));
  assert.equal(settings.polluted, undefined);
  assert.equal({}.polluted, undefined);
});

test('every default passes its own rule, and every setting has one', () => {
  for (const [key, rule] of Object.entries(SETTING_RULES)) assert.equal(rule(DEFAULTS[key]), true, key);
  for (const [key, parts] of Object.entries(PARTS)) for (const [part, rule] of Object.entries(parts)) assert.equal(rule(DEFAULTS[key][part]), true, `${key}.${part}`);
  for (const [key, clean] of Object.entries(CLEANERS)) assert.deepEqual(clean(structuredClone(DEFAULTS[key])), DEFAULTS[key], key);
  for (const key of Object.keys(DEFAULTS)) assert.equal(Object.hasOwn(SETTING_RULES, key) || Object.hasOwn(CLEANERS, key), true, `${key} has no validator`);
});

test('first run, then a saved change is read back', () => {
  const dir = tmp();
  const file = path.join(dir, 'settings.json');
  const store = new SettingsStore({ file, delay: 5, log: quiet });
  const first = store.load();
  assert.equal(first.firstRun, true);
  first.settings.scene = 'abyss';
  store.save(first.settings, true);
  assert.equal(fs.existsSync(`${file}.tmp`), false, 'no temporary file left behind');
  const again = new SettingsStore({ file, log: quiet }).load();
  assert.equal(again.firstRun, false);
  assert.equal(again.settings.scene, 'abyss');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a run of changes is written once, with the last values', async () => {
  const dir = tmp();
  const file = path.join(dir, 'settings.json');
  const store = new SettingsStore({ file, delay: 40, log: quiet });
  const { settings } = store.load();
  const flushes = [];
  const flush = store.flush.bind(store);
  store.flush = () => { flushes.push(settings.sensitivity); flush(); };
  for (let i = 0; i < 50; i++) {
    settings.sensitivity = i;
    store.save(settings);
  }
  assert.equal(fs.existsSync(file), false, 'nothing written yet');
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.deepEqual(flushes, [49], 'one write, after the last change');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).sensitivity, 49);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('flush() writes what is waiting (quit must not lose the last change)', () => {
  const dir = tmp();
  const file = path.join(dir, 'settings.json');
  const store = new SettingsStore({ file, delay: 60000, log: quiet });
  const { settings } = store.load();
  settings.paused = true;
  store.save(settings);
  store.flush();
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).paused, true);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a damaged file is kept aside and the last session comes back', () => {
  const dir = tmp();
  const file = path.join(dir, 'settings.json');
  // Session 1 saved this; session 2 loads it and changes something, which backs up what it loaded.
  fs.writeFileSync(file, JSON.stringify({ scene: 'oni', quality: 'ultra' }));
  const s2 = new SettingsStore({ file, log: quiet });
  const loaded = s2.load();
  loaded.settings.scene = 'dragon';
  s2.save(loaded.settings, true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'settings.backup.json'), 'utf8')).scene, 'oni');
  // Someone breaks the file by hand.
  fs.writeFileSync(file, '{ "scene": "dragon", ');
  const s3 = new SettingsStore({ file, log: quiet });
  const recovered = s3.load();
  assert.equal(recovered.recovered, 'backup');
  assert.equal(recovered.firstRun, false, 'not a first run: the settings window must not pop up at sign-in');
  assert.equal(recovered.settings.scene, 'oni');
  assert.equal(recovered.settings.quality, 'ultra');
  assert.equal(fs.readdirSync(dir).filter((n) => /^settings\.corrupt-\d+\.json$/.test(n)).length, 1, 'the damaged file is kept');
  // Saving now must not copy anything over the good backup.
  s3.save(recovered.settings, true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'settings.backup.json'), 'utf8')).scene, 'oni');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a damaged file with no backup starts from the defaults', () => {
  const dir = tmp();
  const file = path.join(dir, 'settings.json');
  fs.writeFileSync(file, Buffer.alloc(64)); // what a power cut used to leave: a file of zeros
  const r = new SettingsStore({ file, log: quiet }).load();
  assert.equal(r.recovered, 'defaults');
  assert.deepEqual(r.settings, DEFAULTS);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a UTF-8 byte order mark (Notepad) is not a damaged file', () => {
  const dir = tmp();
  const file = path.join(dir, 'settings.json');
  fs.writeFileSync(file, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('{"scene":"alien"}')]));
  const r = new SettingsStore({ file, log: quiet }).load();
  assert.equal(r.recovered, null);
  assert.equal(r.settings.scene, 'alien');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a read-only store never touches the disk (snapshot runs)', () => {
  const dir = tmp();
  const file = path.join(dir, 'settings.json');
  const store = new SettingsStore({ file, log: quiet, readOnly: true });
  const { settings } = store.load();
  store.save(settings, true);
  assert.deepEqual(fs.readdirSync(dir), []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('writeFileAtomic replaces the file and leaves no temporary file', () => {
  const dir = tmp();
  const file = path.join(dir, 'deep', 'a.json');
  writeFileAtomic(file, 'one');
  writeFileAtomic(file, 'two');
  assert.equal(fs.readFileSync(file, 'utf8'), 'two');
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['a.json']);
  fs.rmSync(dir, { recursive: true, force: true });
});
