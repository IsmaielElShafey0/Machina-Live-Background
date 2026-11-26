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

test('Android PCM: 16-bit little-endian base64 becomes -1..1 floats', async () => {
  const { decodePcm16 } = await web('sound.js');
  const ints = Int16Array.from([0, 16384, -16384, 32767, -32768]);
  const b64 = Buffer.from(ints.buffer).toString('base64');
  const floats = decodePcm16(b64);
  assert.strictEqual(floats.length, 5);
  assert.deepStrictEqual([...floats], [0, 0.5, -0.5, 32767 / 32768, -1].map(Math.fround));
});
