// The phone shell's settings rules and the PCM decoding of Android's capture.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { pathToFileURL } = require('url');

const web = (file) => import(pathToFileURL(path.join(__dirname, '..', '..', 'web', 'mobile', file)).href);

test('stored settings: garbage gives the defaults', async () => {
  const { clean, DEFAULTS } = await web('store.js');
  assert.deepStrictEqual(clean(null), DEFAULTS);
  assert.deepStrictEqual(clean('nonsense'), DEFAULTS);
  assert.deepStrictEqual(clean([1, 2]), DEFAULTS);
});

test('stored settings: good values are kept, bad ones fall back', async () => {
  const { clean, DEFAULTS } = await web('store.js');
  const s = clean({
    scene: 'oni',
    quality: 'ultra',
    fps: 45, // not offered
    source: 'system',
    intensity: 5, // out of range
    hudStyle: 'clock',
    palettes: { oni: 'ghost', 'bad id!': 'x', anime: 3 },
    look: { bloom: 1.5, brightness: 2, grain: 'lots' },
    favorites: ['oni', 'oni', 'abyss', '../etc'],
  });
  assert.strictEqual(s.scene, 'oni');
  assert.strictEqual(s.quality, 'ultra');
  assert.strictEqual(s.fps, DEFAULTS.fps);
  assert.strictEqual(s.source, 'system');
  assert.strictEqual(s.intensity, DEFAULTS.intensity);
  assert.strictEqual(s.hudStyle, 'clock');
  assert.deepStrictEqual(s.palettes, { oni: 'ghost' });
  assert.strictEqual(s.look.bloom, 1.5);
  assert.strictEqual(s.look.brightness, DEFAULTS.look.brightness);
  assert.strictEqual(s.look.grain, DEFAULTS.look.grain);
  assert.deepStrictEqual(s.favorites, ['oni', 'abyss']);
});

test('stored settings: where each world settled, and the sharpness switches', async () => {
  const { clean, DEFAULTS } = await web('store.js');
  assert.strictEqual(DEFAULTS.sharpFirst, true, 'a sharp picture comes before a rate above 60');
  assert.strictEqual(DEFAULTS.wallpaperHold, true, 'the wallpaper keeps still while the home screen moves');
  assert.strictEqual(DEFAULTS.wallpaperSharp, false);
  const s = clean({
    levels: { oni: 6 }, // 1.3.3: its rungs stood for other pixel counts
    rungs: { oni: [4, 60], anime: [3, 120], abyss: [2], dragon: ['3', 60], machina: [3, 5], 'bad id!': [3, 60], alien: [13, 60], draco: [5, 30, 1764745200000.4], siren: [6, 45, 'lately'], ghost: [7, 30, -5] },
    sharpFirst: false,
    wallpaperHold: 'no',
  });
  assert.strictEqual(s.levels, undefined);
  // (the third value: when the phone last showed that it holds no more than a capped rate)
  assert.deepStrictEqual(s.rungs, { oni: [4, 60], anime: [3, 120], draco: [5, 30, 1764745200000], siren: [6, 45], ghost: [7, 30] });
  assert.strictEqual(s.sharpFirst, false);
  assert.strictEqual(s.wallpaperHold, true);
});

test('Android PCM: 16-bit little-endian base64 becomes -1..1 floats', async () => {
  const { decodePcm16 } = await web('sound.js');
  const ints = Int16Array.from([0, 16384, -16384, 32767, -32768]);
  const b64 = Buffer.from(ints.buffer).toString('base64');
  const floats = decodePcm16(b64);
  assert.strictEqual(floats.length, 5);
  assert.deepStrictEqual([...floats], [0, 0.5, -0.5, 32767 / 32768, -1].map(Math.fround));
});

// A slip in one of these stops the whole app at a black screen, and nothing else here runs them
// (they need the page): at least they must parse.
test('every script of the shell parses', () => {
  const fs = require('fs');
  const { spawnSync } = require('child_process');
  const dir = path.join(__dirname, '..', '..', 'web', 'mobile');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.js'));
  assert.ok(files.includes('shell.js') && files.includes('wallpaper.js'));
  for (const file of files) {
    const r = spawnSync(process.execPath, ['--check', path.join(dir, file)], { encoding: 'utf8' });
    assert.strictEqual(r.status, 0, `${file}: ${r.stderr.split('\n').slice(0, 4).join(' | ')}`);
  }
});
