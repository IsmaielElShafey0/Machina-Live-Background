#!/usr/bin/env node
// Tests for the pure parts of the shared render core (src/renderer/core): no GPU, no DOM.
//   node scripts/test-core.mjs
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { KickEnvelope, Spring, KICK_GLSL } from '../src/renderer/core/glow.js';
import { mergeStatic, taper, creased, profileGeometry, ribbonGeometry } from '../src/renderer/core/geometry.js';
import { MouthCavity } from '../src/renderer/core/mouth.js';
import { skinMaterial } from '../src/renderer/core/skin.js';
import { polygonize, chain, chamferBox, sphere, roundBox, curvature, thinness, visibility, cellSize } from '../src/renderer/core/sdf.js';
import { resolvePalette, resolveColor, emissive } from '../src/renderer/core/palette.js';
import { noiseTexture } from '../src/renderer/core/textures.js';

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log(`ok   ${name}`); } catch (err) { console.log(`FAIL ${name}\n     ${err.message}`); process.exitCode = 1; }
};
const near = (a, b, eps, what = '') => assert.ok(Math.abs(a - b) <= eps, `${what} ${a} vs ${b} (±${eps})`);

// ------------------------------------------------------------------ Spring

test('Spring is stable and settles at dt = 0.1, for soft, stiff and overdamped settings', () => {
  for (const cfg of [{}, { stiffness: 900, damping: 4 }, { stiffness: 40, damping: 60 }, { stiffness: 100, damping: 20 }, { stiffness: 5000, damping: 1 }]) {
    const s = new Spring(cfg);
    s.kick(25);
    let peak = 0, energy0 = 0.5 * 25 * 25;
    for (let i = 0; i < 400; i++) {
      s.update(0.1, 0);
      assert.ok(Number.isFinite(s.x) && Number.isFinite(s.v), 'finite');
      peak = Math.max(peak, Math.abs(s.x));
      // A damped spring never gains energy.
      const energy = 0.5 * s.v * s.v + 0.5 * (cfg.stiffness ?? 120) * s.x * s.x;
      assert.ok(energy <= energy0 * (1 + 1e-9) + 1e-9, `energy grew: ${energy} > ${energy0}`);
      energy0 = energy;
    }
    assert.ok(peak < 25, `overshoot ${peak}`);
    if ((cfg.damping ?? 14) >= 4) near(s.x, 0, 1e-3, 'settles');
  }
});

test('Spring: one step of dt equals many small steps (exact integration), and it follows a target', () => {
  const a = new Spring({ stiffness: 200, damping: 9, value: 1 }), b = new Spring({ stiffness: 200, damping: 9, value: 1 });
  a.kick(3); b.kick(3);
  a.update(0.1, 0.25);
  for (let i = 0; i < 100; i++) b.update(0.001, 0.25);
  near(a.x, b.x, 1e-9, 'x'); near(a.v, b.v, 1e-8, 'v');
  for (let i = 0; i < 200; i++) a.update(0.05, 0.25);
  near(a.x, 0.25, 1e-6, 'target');
});

// ------------------------------------------------------------------ KickEnvelope

// The pre-v2 envelope (two kicks), kept here as the reference for backwards compatibility.
class OldKick {
  constructor(decay = 4) { this.decay = decay; this.flash = 0; this._count = -1; this._t = [-99, -99]; this._a = [0, 0]; }
  update(dt, t, audio, perf) {
    const count = audio.beatCount || 0;
    const kicked = (perf.beatHit || count !== this._count) && this._count !== -1;
    this._count = count;
    if (kicked && perf.sleep < 0.5 && t - this._t[0] > 0.12) {
      const amp = Math.min(1.5, this.flash * 0.35 + 0.8 + (audio.bass || 0) * 0.5);
      this._t[1] = this._t[0]; this._a[1] = this._a[0]; this._t[0] = t; this._a[0] = amp;
    }
    this.flash = this.at(t, 0);
    return this;
  }
  at(t, delay) {
    let v = 0;
    for (let i = 0; i < 2; i++) { const x = t - this._t[i] - delay; if (x >= 0) v = Math.max(v, this._a[i] * Math.exp(-x * this.decay)); }
    return v;
  }
}

// 124 BPM four-on-the-floor with irregular extra hits, at 60 fps.
function drive(envelopes, seconds, onFrame) {
  const audio = { beatCount: 0, bass: 0.5 }, perf = { beatHit: false, sleep: 0, awake: 1, mouth: { open: 0.3 } };
  let next = 0.2, n = 0;
  for (let f = 0; f < seconds * 60; f++) {
    const t = f / 60;
    perf.beatHit = false;
    if (t >= next) { audio.beatCount++; perf.beatHit = true; audio.bass = 0.3 + 0.6 * ((n * 0.37) % 1); next += n % 7 === 3 ? 0.19 : 0.484; n++; }
    for (const e of envelopes) e.update(1 / 60, t, audio, perf);
    onFrame(t, audio, perf);
  }
}

test('KickEnvelope: flash, short delays and the newest-kick slots match the two-kick envelope', () => {
  for (const decay of [3.6, 4, 5, 6]) {
    const now = new KickEnvelope(decay), old = new OldKick(decay);
    drive([now, old], 12, (t) => {
      near(now.flash, old.flash, 1e-12, `flash @${t.toFixed(2)} decay ${decay}`);
      for (const delay of [0.05, 0.12]) near(now.at(t, delay), old.at(t, delay), 1e-12, `at(${delay})`);
      assert.equal(now._t[0], old._t[0]); assert.equal(now._a[0], old._a[0]);
    });
  }
});

test('KickEnvelope.at reaches back through six kicks (delays longer than a beat)', () => {
  const k = new KickEnvelope(4), times = [];
  const audio = { beatCount: 0, bass: 0.5 }, perf = { beatHit: false, sleep: 0 };
  k.update(0.016, 0, audio, perf);
  for (let i = 0; i < 6; i++) {
    const t = 1 + i * 0.5;
    audio.beatCount++;
    k.update(0.016, t, audio, perf);
    times.push(t);
  }
  assert.equal(k.count, 6);
  const now = 3.6;                      // 0.1 s after the sixth kick
  // A light 2.55 s down the chain is still answering the first kick (t = 1), 0.05 s after it arrived.
  near(k.at(now, 2.55), k._a[5] * Math.exp(-0.05 * 4), 1e-12, 'first kick');
  // Every kick is individually reachable.
  for (let i = 0; i < 6; i++) near(k.at(now, now - times[i]), k._a[5 - i], 1e-12, `kick ${i}`);
  assert.equal(k.at(now, 2.7), 0, 'before the first kick arrives');
  // The two-kick envelope could not do this: a light 1.05 s away would have stayed dark.
  assert.ok(k.at(now, 1.05) > 0.9);
  const old = new OldKick(4);
  old._t = [k._t[0], k._t[1]]; old._a = [k._a[0], k._a[1]];
  assert.equal(old.at(now, 1.05), 0);
});

test('KickEnvelope: age, count, strong, uniform, gain, sleep and a time restart', () => {
  const k = new KickEnvelope(4), audio = { beatCount: 0, bass: 0.9 }, perf = { beatHit: false, sleep: 0 };
  k.update(0.016, 0, audio, perf);
  assert.equal(k.age, 99); assert.deepEqual(k.uniform.value.toArray(), [99, 0, 99, 0]);
  audio.beatCount = 1; k.update(0.016, 1, audio, perf);
  assert.equal(k.strong, true); assert.equal(k.count, 1); assert.equal(k.age, 0);
  near(k.flash, 0.8 + 0.45, 1e-12, 'amplitude');
  audio.beatCount = 2; audio.bass = 0.2; k.update(0.016, 1.5, audio, perf);
  assert.equal(k.strong, false);
  k.update(0.016, 1.75, audio, perf);
  const u = k.uniform.value;
  near(u.x, 0.25, 1e-12); near(u.z, 0.75, 1e-12); near(u.y, k._a[0], 1e-12); near(u.w, k._a[1], 1e-12);
  // GLSL twin: the sum over the two newest kicks.
  const glsl = (delay, decay) => [[u.x, u.y], [u.z, u.w]].reduce((s, [age, amp]) => s + (age >= delay ? amp * Math.exp(-decay * (age - delay)) : 0), 0);
  near(glsl(0.5, 4), u.w * Math.exp(-4 * 0.25), 1e-12, 'only the older kick has arrived at delay 0.5');
  assert.ok(/float kickFlash\(vec4 k, float delay, float decay\)/.test(KICK_GLSL));
  // Global gain scales what is read, not the envelope's own dynamics.
  const raw = k.flash;
  KickEnvelope.gain = 0.5;
  k.update(0.016, 1.75, audio, perf);
  near(k.flash, raw * 0.5, 1e-12); near(k.at(1.75, 0), raw * 0.5, 1e-12); near(k.uniform.value.y, k._a[0] * 0.5, 1e-12);
  KickEnvelope.gain = 1;
  // Asleep: kicks are ignored.
  perf.sleep = 0.9; audio.beatCount = 3; k.update(0.016, 3, audio, perf);
  assert.equal(k.count, 2);
  // Scene time restarted: old kicks are dropped rather than blocking new ones.
  perf.sleep = 0; k.update(0.016, 0.1, audio, perf); assert.equal(k.age, 99);
  audio.beatCount = 4; k.update(0.016, 0.3, audio, perf); assert.equal(k.count, 3);
});

// ------------------------------------------------------------------ geometry

test('mergeStatic keeps colour and custom attributes shared by a whole bucket, drops the rest', () => {
  const root = new THREE.Group(), mover = new THREE.Group();
  root.add(mover); mover.position.set(1, 2, 3);
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true }), plain = new THREE.MeshStandardMaterial();
  const box = (x, extra = {}) => {
    const g = new THREE.BoxGeometry(1, 1, 1);
    const n = g.attributes.position.count;
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3).fill(x), 3));
    g.setAttribute('aGlow', new THREE.BufferAttribute(new Float32Array(n).fill(x), 1));
    for (const [name, size] of Object.entries(extra)) g.setAttribute(name, new THREE.BufferAttribute(new Float32Array(n * size).fill(7), size));
    return g;
  };
  const a = new THREE.Mesh(box(0.25), mat), b = new THREE.Mesh(box(0.75, { aOnlyHere: 1 }), mat);
  a.position.x = -2; b.position.x = 2;
  mover.add(a, b);
  // A second bucket: one mesh has no colour, so colour is dropped there but the merge still happens.
  const c = new THREE.Mesh(box(1), plain), d = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), plain);
  root.add(c, d);
  const out = mergeStatic(root, [mover]);
  assert.equal(out.length, 2);
  const m = mover.children[0].geometry;
  assert.equal(mover.children.length, 1);
  assert.deepEqual(Object.keys(m.attributes).sort(), ['aGlow', 'color', 'normal', 'position', 'uv']);
  assert.equal(m.attributes.position.count, 72);
  // Values travel with their vertices: first mesh then second, and positions land in the mover's frame.
  near(m.attributes.color.getX(0), 0.25, 1e-6); near(m.attributes.color.getX(71), 0.75, 1e-6);
  near(m.attributes.aGlow.getX(0), 0.25, 1e-6); near(m.attributes.aGlow.getX(40), 0.75, 1e-6);
  m.computeBoundingBox();
  near(m.boundingBox.min.x, -2.5, 1e-6); near(m.boundingBox.max.x, 2.5, 1e-6);
  const p = root.children.find((o) => o.isMesh).geometry;
  assert.deepEqual(Object.keys(p.attributes).sort(), ['normal', 'position', 'uv']);
});

test('mergeStatic: no-shadow bucket, keep set, noMerge flag and mixed base attributes', () => {
  const root = new THREE.Group(), mat = new THREE.MeshStandardMaterial();
  const mk = () => { const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat); m.castShadow = m.receiveShadow = true; root.add(m); return m; };
  const big = [mk(), mk()], trim = [mk(), mk(), mk()], kept = mk(), flagged = mk();
  flagged.userData.noMerge = true;
  const out = mergeStatic(root, [], new Set([kept]), { noShadow: new Set(trim) });
  assert.equal(out.length, 2);
  const bare = out.find((m) => m.userData.noShadow), solid = out.find((m) => !m.userData.noShadow);
  assert.equal(bare.castShadow, false); assert.equal(bare.receiveShadow, false);
  assert.equal(bare.geometry.attributes.position.count, trim.length * 36);
  assert.equal(solid.castShadow, true); assert.equal(solid.geometry.attributes.position.count, big.length * 36);
  assert.ok(root.children.includes(kept) && root.children.includes(flagged));
  // A bucket whose meshes disagree on uv is left alone, as before.
  const r2 = new THREE.Group(), g = new THREE.BoxGeometry(1, 1, 1); g.deleteAttribute('uv');
  r2.add(new THREE.Mesh(g, mat), new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat));
  assert.equal(mergeStatic(r2, []).length, 0); assert.equal(r2.children.length, 2);
});

test('taper keeps flat normals by default and creased smooth normals on request', () => {
  const pts = []; for (let i = 0; i <= 24; i++) { const a = (i / 24) * Math.PI; pts.push([Math.cos(a), Math.sin(a)]); }
  const flat = taper(profileGeometry(pts, 1, 0), 0, 1, 0.3), smooth = taper(profileGeometry(pts, 1, 0), 0, 1, 0.3, 0.6);
  assert.equal(flat.attributes.position.count, smooth.attributes.position.count);
  // Count distinct normals among the vertices that sit at one point of the curved rim.
  const spread = (g) => {
    const seen = new Map(), p = g.attributes.position, n = g.attributes.normal;
    for (let i = 0; i < p.count; i++) {
      const key = [p.getX(i), p.getY(i), p.getZ(i)].map((v) => v.toFixed(4)).join();
      const nk = [n.getX(i), n.getY(i), n.getZ(i)].map((v) => v.toFixed(3)).join();
      if (!seen.has(key)) seen.set(key, new Set());
      seen.get(key).add(nk);
    }
    let total = 0; for (const s of seen.values()) total += s.size;
    return total / seen.size;
  };
  assert.ok(spread(smooth) < spread(flat) - 0.5, `normals per point: creased ${spread(smooth).toFixed(2)} vs flat ${spread(flat).toFixed(2)}`);
  assert.ok(creased(new THREE.BoxGeometry(1, 1, 1), 0.5).attributes.normal);
});

test('ribbonGeometry: two vertices per point, mitre neighbours, distance along and per-line colour', () => {
  const g = ribbonGeometry([[[0, 0, 0], [1, 0, 0], [1, 2, 0]], [[0, 0, 1], [0, 3, 1]]], { colors: [0xff0000, 0x00ff00], taper: [1, 0.5] });
  assert.equal(g.attributes.position.count, 10); assert.equal(g.index.count, 18);
  const line = g.attributes.aLine;
  assert.deepEqual([line.getX(0), line.getX(1)], [-1, 1]);
  near(line.getY(4), 3, 1e-6, 'length along'); near(line.getZ(4), 1, 1e-6); near(line.getW(4), 0.5, 1e-6, 'taper');
  near(line.getZ(2), 1 / 3, 1e-6, 'u at the corner');
  // Ends continue straight on; the corner knows both neighbours.
  assert.deepEqual(g.attributes.aPrev.array.slice(0, 3).join(), '-1,0,0');
  assert.deepEqual(g.attributes.aPrev.array.slice(6, 9).join(), '0,0,0');
  assert.deepEqual(g.attributes.aNext.array.slice(6, 9).join(), '1,2,0');
  near(g.attributes.color.getX(0), 1, 1e-6); near(g.attributes.color.getY(9), 1, 1e-6);
  const loop = ribbonGeometry([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], { closed: true });
  assert.equal(loop.attributes.position.count, 10);
  near(loop.attributes.aLine.getY(8), 4, 1e-6, 'closed length');
});

// ------------------------------------------------------------------ mouth

const cavityOptions = (extra = {}) => ({
  rows: 10, cols: 8, sides: 4, bulge: 0.03, material: null,
  roof: (u, t, o) => { o.x = u * 0.4 * (0.3 + 0.7 * t); o.y = 0.1 * (1 - u * u); o.z = t; },
  floor: (u, t, o) => { o.x = u * 0.4 * (0.3 + 0.7 * t); o.y = -0.1 * (1 - u * u) - 0.05; o.z = t; },
  ...extra,
});

test('MouthCavity: rim / surface follow the moving lining, with normals into the cavity', () => {
  const cav = new MouthCavity(cavityOptions());
  const jaw = new THREE.Matrix4().makeRotationX(0.4).setPosition(0, -0.02, 0);
  cav.update(jaw);
  const p = cav.mesh.geometry.attributes.position.array, out = new THREE.Vector3(), n = new THREE.Vector3();
  // u = +1 is the first roof vertex of the lip row, and the last floor vertex of it.
  const row = cav.rows * cav.stride;
  cav.rim(1, false, out); near(out.x, p[row * 3], 1e-9); near(out.y, p[row * 3 + 1], 1e-9);
  const fl = row + cav.cols + cav.sides + cav.cols;
  cav.rim(1, true, out); near(out.x, p[fl * 3], 1e-9); near(out.y, p[fl * 3 + 1], 1e-9); near(out.z, p[fl * 3 + 2], 1e-9);
  // The lower lip follows the jaw: with the jaw rotated open it sits below its closed position.
  cav.rim(0, true, out, n);
  const expect = new THREE.Vector3(0, -0.15, 1).applyMatrix4(jaw);
  near(out.y, expect.y, 1e-6); near(out.z, expect.z, 1e-6);
  assert.ok(n.y > 0.5, `floor normal points up into the cavity (${n.y.toFixed(2)})`);
  cav.surface(0, 0.6, false, out, n);
  near(out.z, 0.6, 1e-6); near(out.y, 0.1, 1e-6);
  assert.ok(n.y < -0.5, `roof normal points down (${n.y.toFixed(2)})`);
});

test('MouthCavity: gape opens the cheek walls in front and leaves a web; cheek curve pouches them', () => {
  const sealed = new MouthCavity(cavityOptions()), open = new MouthCavity(cavityOptions({ gape: { from: 0.3, full: 0.6 } }));
  assert.equal(sealed.mesh.geometry.attributes.position.count, open.mesh.geometry.attributes.position.count);
  const quads = (c) => c.mesh.geometry.index.count / 6;
  assert.equal(quads(sealed), sealed.rows * (sealed.stride - 1));
  // Rows 4..6 lose one wall quad per side, rows 7..10 all four.
  assert.equal(quads(sealed) - quads(open), 2 * (3 * 1 + 4 * 4));
  // Behind `from` the wall is untouched.
  const a = sealed.mesh.geometry.attributes.position.array, b = open.mesh.geometry.attributes.position.array;
  for (let i = 0; i < 3 * sealed.stride * 3; i++) assert.equal(a[i], b[i]);
  // In front of `full` the wall points have gathered onto the roof and floor edges.
  const k = 9, base = k * open.stride, edge = base + open.cols, first = edge + 1;
  near(b[first * 3 + 1], b[edge * 3 + 1], 1e-9, 'wall point on the roof edge');
  const pouch = new MouthCavity(cavityOptions({ cheek: { curve: 0.3 } }));
  const c = pouch.mesh.geometry.attributes.position.array, mid = (5 * sealed.stride + sealed.cols + 2) * 3;
  assert.ok(c[mid] < a[mid] - 0.01, 'the -x wall bows further out');
  // Smooth normals on request.
  const lit = new MouthCavity(cavityOptions({ normals: true }));
  const nrm = lit.mesh.geometry.attributes.normal.array, mr = (6 * lit.stride + 4) * 3;
  assert.ok(nrm[mr + 1] < -0.7, 'roof normal faces down into the cavity');
});

// ------------------------------------------------------------------ skin

test('skinMaterial keeps an existing onBeforeCompile, runs extend last, and keys the program by both', () => {
  const calls = [];
  const mat = new THREE.MeshStandardMaterial();
  mat.onBeforeCompile = (shader) => { calls.push('scene'); shader.fragmentShader = `// scene edit\n${shader.fragmentShader}`; };
  skinMaterial(mat, { relief: 'plates', extend: (shader, u) => { calls.push('extend'); assert.ok(u.glow && shader.fragmentShader.includes('uSkinScale')); }, key: 'mine' });
  const shader = { uniforms: {}, vertexShader: THREE.ShaderLib.physical.vertexShader, fragmentShader: THREE.ShaderLib.physical.fragmentShader };
  mat.onBeforeCompile(shader);
  assert.deepEqual(calls, ['scene', 'extend']);
  assert.ok(shader.fragmentShader.startsWith('// scene edit'));
  assert.ok(mat.customProgramCacheKey().includes('skin|plates') && mat.customProgramCacheKey().includes('extend:mine'));
  // Skinning the same material again replaces the skin, it does not stack two.
  skinMaterial(mat, { relief: 'smooth' });
  const again = { uniforms: {}, vertexShader: THREE.ShaderLib.physical.vertexShader, fragmentShader: THREE.ShaderLib.physical.fragmentShader };
  mat.onBeforeCompile(again);
  assert.equal(again.fragmentShader.split('vec3 skinHash3(vec3 p) {').length, 2);
  // A different option set is a different program.
  const keys = new Set([{}, { cavity: {} }, { specularAA: true }, { relief: 'panels' }, { pool: {}, ramp: {} }, { pulse: {} }, { rim: { color2: 0xff0000 } }, { rim: { color2: 0xff0000, split: [1, 0, 0] } }]
    .map((o) => skinMaterial(new THREE.MeshStandardMaterial(), o).customProgramCacheKey()));
  assert.equal(keys.size, 8);
});

test('skinMaterial: every opt-in term declares what it uses (balanced GLSL, uniforms bound)', () => {
  const all = {
    relief: 'panels', stretch: [1, 2, 1], reliefAttribute: 'aRelief', curvatureAttribute: 'aCurv', cavity: {}, variation: {}, edgeWear: {},
    ao: {}, pool: {}, ramp: {}, rim: { color: 0x00ffff, color2: 0xff00ff, power: 2, split: [1, 0, 0] }, translucency: {}, pulse: {}, sparkle: {}, specularAA: 0.8, cracks: {},
  };
  for (const opts of [all, { ...all, relief: 'scales' }, { ...all, relief: 'skinNoise(vSkinPos * 4.0)' }, { ...all, relief: { glsl: 'skinH = 0.5; skinG = vec3(0.0);' } }]) {
    const mat = skinMaterial(new THREE.MeshPhysicalMaterial(), opts);
    const shader = { uniforms: {}, vertexShader: THREE.ShaderLib.physical.vertexShader, fragmentShader: THREE.ShaderLib.physical.fragmentShader };
    mat.onBeforeCompile(shader);
    const f = shader.fragmentShader;
    for (const [open, close] of ['{}', '()']) assert.equal(f.split(open).length, f.split(close).length, `unbalanced ${open}${close}`);
    // Every uSkin uniform the shader text uses is declared in it and bound on the shader.
    for (const name of new Set(f.match(/uSkin[A-Za-z0-9]+/g))) {
      assert.ok(new RegExp(`uniform [a-z0-9]+ ${name};`).test(f), `${name} is not declared`);
      assert.ok(shader.uniforms[name], `${name} is not bound`);
    }
    for (const v of ['vSkinRelief', 'vSkinCurv', 'vSkinAO', 'vSkinThin', 'vSkinDist']) {
      assert.ok(shader.vertexShader.includes(`varying float ${v};`) && f.includes(`varying float ${v};`), v);
    }
    assert.ok(shader.vertexShader.includes('vSkinPos = position;'), 'scenes patch this line');
  }
});

// ------------------------------------------------------------------ sdf

test('polygonize: relax keeps every vertex on the surface and removes sliver triangles', () => {
  const head = sphere(0, 0, 0, 0.5), nose = sphere(0, 0, 0.5, 0.18);
  const sdf = (x, y, z) => Math.min(head(x, y, z), nose(x, y, z)) + 0.01 * Math.sin(x * 20) * Math.sin(y * 17);
  const quality = (g) => {
    const p = g.attributes.position.array, ix = g.index.array;
    let err = 0, slivers = 0;
    for (let i = 0; i < p.length; i += 3) err = Math.max(err, Math.abs(sdf(p[i], p[i + 1], p[i + 2])));
    for (let i = 0; i < ix.length; i += 3) {
      let min = 9;
      for (let e = 0; e < 3; e++) {
        const a = ix[i + e] * 3, b = ix[i + ((e + 1) % 3)] * 3, c = ix[i + ((e + 2) % 3)] * 3;
        const u = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]], w = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]];
        min = Math.min(min, Math.acos(Math.max(-1, Math.min(1, (u[0] * w[0] + u[1] * w[1] + u[2] * w[2]) / (Math.hypot(...u) * Math.hypot(...w) || 1)))));
      }
      if (min < 0.26) slivers++;
    }
    return { err, slivers: slivers / (ix.length / 3) };
  };
  const box = { min: [-0.7, -0.7, -0.7], max: [0.7, 0.7, 0.9], cell: 0.04 };
  const plain = polygonize(sdf, box), relaxed = polygonize(sdf, { ...box, relax: 2 });
  assert.equal(plain.attributes.position.count, relaxed.attributes.position.count);
  assert.deepEqual(Array.from(plain.index.array), Array.from(relaxed.index.array));
  const a = quality(plain), b = quality(relaxed);
  assert.ok(b.err <= a.err, `surface error ${b.err} vs ${a.err}`);
  assert.ok(b.slivers <= a.slivers * 0.5 + 1e-9, `slivers ${b.slivers} vs ${a.slivers}`);
});

test('polygonize bakes AO, curvature and thinness as separate attributes; chain.along; chamferBox', () => {
  const horn = chain([[0, 0, 0], [0, 0.6, 0.1], [0, 1.1, 0.4]], [0.2, 0.12, 0.03]);
  const fin = roundBox(0.5, 0.4, 0, 0.3, 0.3, 0.012, 0.01);
  const sdf = (x, y, z) => Math.min(horn(x, y, z), fin(x, y, z));
  const g = polygonize(sdf, {
    min: [-0.4, -0.4, -0.4], max: [1, 1.4, 0.7], cell: 0.03,
    ao: { dist: 0.1, attribute: 'aAO' }, curvature: { radius: 0.05 }, thickness: { dist: 0.15 },
    attributes: { aDist: (x, y, z) => horn.along(x, y, z) },
  });
  assert.deepEqual(Object.keys(g.attributes).sort(), ['aAO', 'aCurv', 'aDist', 'aThin', 'normal', 'position']);
  const p = g.attributes.position, thin = g.attributes.aThin, curv = g.attributes.aCurv, dist = g.attributes.aDist, ao = g.attributes.aAO;
  let finThin = 0, finN = 0, baseThin = 0, baseN = 0, tipCurv = -1;
  for (let i = 0; i < p.count; i++) {
    assert.ok(ao.getX(i) >= 0.2 && ao.getX(i) <= 1 && curv.getX(i) >= -1 && curv.getX(i) <= 1 && dist.getX(i) >= 0 && dist.getX(i) <= 1);
    if (p.getX(i) > 0.45 && Math.abs(p.getY(i) - 0.4) < 0.15) { finThin += thin.getX(i); finN++; }
    if (p.getY(i) < 0.1 && p.getX(i) < 0.15) { baseThin += thin.getX(i); baseN++; }
    if (p.getY(i) > 1.05) tipCurv = Math.max(tipCurv, curv.getX(i));
  }
  assert.ok(finThin / finN > 0.8, `the fin is thin (${(finThin / finN).toFixed(2)})`);
  assert.ok(baseThin / baseN < 0.35, `the horn base is thick (${(baseThin / baseN).toFixed(2)})`);
  assert.ok(tipCurv > 0.9, `the tip is sharply convex (${tipCurv.toFixed(2)})`);
  near(horn.along(0, 0, 0), 0, 1e-6); near(horn.along(0, 1.1, 0.4), 1, 1e-6); assert.ok(horn.curveLength > 1.1 && horn.curveLength < 1.4);
  near(curvature(sphere(0, 0, 0, 0.5), 0.5, 0, 0, 0.06), 0.12, 2e-3, 'curvature = radius / R');
  near(thinness(sphere(0, 0, 0, 0.5), 0.5, 0, 0, 1, 0, 0, 0.2), 0, 1e-9);
  assert.equal(visibility(sphere(0, 0, 0, 0.5), -2, 0, 0, 2, 0, 0), 0); assert.equal(visibility(sphere(0, 0, 0, 0.5), 2, 0, 0, 2, 2, 0), 1);
  const cb = chamferBox(0, 0, 0, 0.5, 0.3, 0.2, 0.05);
  near(cb(0.5, 0, 0), 0, 1e-12, 'face'); near(cb(0.45, 0.3, 0), 0, 1e-12, 'chamfer'); assert.ok(cb(0.5, 0.3, 0) > 0.03, 'the edge is cut away');
  near(cellSize(0.02, { name: 'battery' }), 0.03, 1e-12); near(cellSize(0.02, { name: 'high' }), 0.02, 1e-12); near(cellSize(0.02), 0.02, 1e-12);
});

// ------------------------------------------------------------------ palette, textures

test('palette: resolvePalette as before, resolveColor forms, emissive scaling', () => {
  const p = resolvePalette({ primary: '#00eaff', secondary: '#ff1f6d', accent: '#ffd000' });
  near(p.glow, 1, 1e-9, 'the reference palette');
  assert.equal(resolvePalette({ primary: '#00ff00', secondary: '#ffff00' }).glow, 0.55);
  assert.equal(resolvePalette({ primary: '#00ff00', secondary: '#ffff00', glow: 0.9 }).glow, 0.9);
  assert.equal(resolveColor('accent', p).getHexString(), 'ffd000');
  assert.equal(resolveColor(0x102030).getHexString(), '102030');
  assert.equal(resolveColor('#abcdef', p).getHexString(), 'abcdef');
  assert.deepEqual(resolveColor([2, 0.5, 0.25]).toArray(), [2, 0.5, 0.25]);
  const e = emissive('primary', { ...p, glow: 0.5 }, 2), base = new THREE.Color('#00eaff');
  near(e.g, base.g, 1e-9); near(e.b, base.b, 1e-9);
});

test('noiseTexture tiles: its wrap-around step is no bigger than its interior steps', () => {
  const size = 64, t = noiseTexture({ size, cells: 4, octaves: 3 }), d = t.image.data;
  let inner = 0, seam = 0, lo = 255, hi = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size - 1; x++) inner = Math.max(inner, Math.abs(d[(y * size + x) * 4] - d[(y * size + x + 1) * 4]));
    seam = Math.max(seam, Math.abs(d[(y * size + size - 1) * 4] - d[y * size * 4]));
    for (let x = 0; x < size; x++) { lo = Math.min(lo, d[(y * size + x) * 4]); hi = Math.max(hi, d[(y * size + x) * 4]); }
  }
  assert.ok(seam <= inner, `seam ${seam} vs interior ${inner}`);
  assert.ok(hi - lo > 100, 'uses its range');
});

console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
