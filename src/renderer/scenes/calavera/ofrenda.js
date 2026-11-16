import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { NOISE } from '../../core/backdrop.js';
import { KICK_GLSL, GlowField } from '../../core/glow.js';
import { SpriteField } from './flora.js';
import { CandleField } from './candles.js';
import { papelPicado, talavera, flowerSprites } from './icing.js';

// The ofrenda round the singer: tiled altar steps with poured candles, strings of papel picado at
// three depths, drifting cempasúchil petals (a burst on every kick), copal smoke, and what lies
// out of focus between the lens and the singer: lens discs of candlelight and blurred blooms.

const TAU = Math.PI * 2;
const lcg = (seed) => () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);

const PAPER_VERT = /* glsl */ `
attribute vec4 aPaper;    // atlas cell (x, y), flutter phase, colour index
attribute float aLevel;
uniform float uTime;
uniform vec4 uKick;
varying vec2 vUv, vSheet;
varying float vFold, vIndex, vLevel;
${KICK_GLSL}
void main() {
  vec3 p = position;
  float loose = -p.y;                                        // 0 on the string, 1 at the free edge
  vec4 at = instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
  float gust = 0.5 + 0.5 * sin(uTime * 0.9 + at.x * 0.5);    // a gust travels along the string
  float k = kickFlash(uKick, abs(at.x) * 0.035, 5.0);
  float ripple = p.x * 6.0 + uTime * 1.6 + aPaper.z + p.y * 3.0;
  p.z += sin(ripple) * loose * (0.05 + 0.07 * gust + 0.05 * k) + loose * loose * (0.12 * gust + 0.06 * k);
  p.x += sin(uTime * 0.87 + aPaper.z + p.y * 2.2) * loose * 0.02;
  vFold = cos(ripple) * loose;
  vUv = (aPaper.xy + uv) * 0.5; vSheet = uv; vIndex = aPaper.w; vLevel = aLevel * (1.0 + 0.9 * k);
  gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(p, 1.0);
}`;
const PAPER_FRAG = /* glsl */ `
uniform sampler2D map;
uniform vec3 uPaper[4];
uniform float uDim;
varying vec2 vUv, vSheet;
varying float vFold, vIndex, vLevel;
void main() {
  if (texture2D(map, vUv).r < 0.5) discard;
  // Tissue: light comes through it, brighter towards the bottom, shaded across its folds.
  vec3 c = uPaper[int(vIndex + 0.5)] * (0.62 + 0.38 * (1.0 - vSheet.y)) * (1.0 + 0.45 * vFold);
  gl_FragColor = vec4(c * vLevel * uDim, 1.0);
}`;

const SMOKE_VERT = /* glsl */ `
attribute float aSeed;
varying vec2 vUv; varying float vSeed;
void main() { vUv = uv; vSeed = aSeed; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const SMOKE_FRAG = /* glsl */ `
uniform float uTime, uLevel;
varying vec2 vUv; varying float vSeed;
${NOISE}
void main() {
  float rise = vUv.y;
  float sway = (fbm3(vec2(rise * 1.6 - uTime * 0.12 + vSeed, vSeed)) - 0.5) * (0.25 + 0.5 * rise);
  float x = (vUv.x - 0.5 - sway) / (0.05 + 0.22 * rise);
  float wisp = exp(-x * x) * fbm(vec2(vUv.x * 5.0 + vSeed, rise * 3.0 - uTime * 0.35));
  gl_FragColor = vec4(vec3(0.55, 0.5, 0.48) * wisp * smoothstep(0.0, 0.08, rise) * smoothstep(1.0, 0.45, rise) * uLevel, 1.0);
}`;

function petalGeometry() {
  const s = new THREE.Shape();
  s.moveTo(0, -0.5);
  s.bezierCurveTo(-0.43, -0.2, -0.47, 0.29, -0.08, 0.5);
  s.quadraticCurveTo(0.02, 0.39, 0.13, 0.5);
  s.bezierCurveTo(0.47, 0.24, 0.34, -0.25, 0, -0.5);
  const geometry = new THREE.ShapeGeometry(s, 4), p = geometry.attributes.position;
  for (let i = 0; i < p.count; i++) p.setZ(i, 0.2 * (p.getY(i) * p.getY(i)) + 0.16 * p.getX(i));
  geometry.computeVertexNormals();
  return geometry;
}

// A box whose faces repeat a tile of the given size.
function tiledBox(w, h, d, tile, x, y, z) {
  const geo = new THREE.BoxGeometry(w, h, d), uv = geo.attributes.uv, span = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
  for (let f = 0; f < 6; f++) for (let v = f * 4; v < f * 4 + 4; v++) uv.setXY(v, (uv.getX(v) * span[f][0]) / tile, (uv.getY(v) * span[f][1]) / tile);
  return geo.translate(x, y, z);
}

// Out-of-focus things near the lens, placed by screen position so they frame every screen shape:
// [x, y] in the frame (-1..1), distance from the camera, size as a share of the frame's half height.
// The bottom-right corner is left clear for the status readout.
const DISCS = [[-0.95, -0.8, 5.2, 0.36], [-0.76, -0.98, 4.6, 0.28], [-1.0, -0.4, 5.6, 0.24], [-0.88, 0.92, 5.0, 0.32], [-0.62, 1.0, 5.8, 0.22],
  [0.92, 0.9, 5.2, 0.32], [1.0, 0.5, 5.6, 0.24], [0.7, 1.0, 4.8, 0.24], [0.98, -0.15, 6.0, 0.2], [-1.0, 0.25, 6.0, 0.2], [-0.45, -1.02, 4.4, 0.24], [0.3, 1.02, 5.4, 0.24]];
const BLOOMS = [[-0.96, -1.0, 4.2, 0.5], [-1.08, -0.62, 4.8, 0.42], [0.99, 1.04, 4.5, 0.45]];

export class Ofrenda {
  constructor(scene, quality, kick) {
    this.group = new THREE.Group(); this.group.name = 'calavera-ofrenda'; scene.add(this.group);
    this.palette = { primary: new THREE.Color(), secondary: new THREE.Color(), accent: new THREE.Color() };
    this.fx = quality.fx ?? 2;
    this.rand = lcg(30721);
    this.dummy = new THREE.Object3D();
    this.warm = new THREE.Color('#ffab37');
    this.lastWake = 0; this.lastBeatCount = -1; this.burstCursor = 0;
    this._altar(kick);
    this._paper(quality, kick);
    this._petals(quality);
    this._lens(quality, kick);
    if (this.fx >= 1) this._smoke();
  }

  // Two tiled steps either side of the singer, the right one small so the corner under the status readout stays dark.
  _altar(kick) {
    const tile = talavera(true), boxes = [], spots = [], ivory = new THREE.Color(0.95, 0.86, 0.7), honey = new THREE.Color(1, 0.72, 0.36);
    for (const right of [false, true]) {
      boxes.push(tiledBox(right ? 0.8 : 3.12, 0.25, 0.9, 0.42, right ? 2.42 : -3.17, -1.27, -0.3), tiledBox(right ? 0.7 : 2.9, 0.28, 0.62, 0.42, right ? 2.52 : -3.15, -1.02, -1.06));
      for (let row = 0; row < 2; row++) for (let i = 0; i < (right ? 2 : 5); i++) {
        const x = right ? 2.2 + i * 0.3 + row * 0.16 : -(1.95 + i * 0.53 + row * 0.15);
        const h = (0.28 + this.rand() * 0.49 + ((i + row) % 3 === 0 ? 0.14 : 0)) * (right ? 0.7 : 1), r = (0.075 + this.rand() * 0.037) * (right ? 0.76 : 1);
        spots.push({ x, y: row ? -0.88 : -1.145, z: row ? -1.05 : -0.2, h, r, tint: this.rand() < 0.3 ? honey : ivory, delay: Math.abs(x) * 0.02, out: this.rand() * 0.45 });
      }
    }
    this.plinthMat = new THREE.MeshStandardMaterial({ map: tile, color: 0x7c7c7c, roughness: 0.36, metalness: 0.04, emissiveMap: tile, emissive: 0xffc890, emissiveIntensity: 0.05 });
    this.group.add(new THREE.Mesh(mergeGeometries(boxes), this.plinthMat));
    this.candles = new CandleField(spots, { kick, radial: 14, drips: true, halo: 3.6, gain: 1.6 });
    this.group.add(this.candles.group);
    // Embers rise from a few of the flames (the Stage's sparks).
    this.emitters = [0, 3, 6, 9, 11].map((i) => this.candles.tops[i]);
  }

  // Papel picado: a canopy from above the singer out to both sides, a dimmer string further back,
  // and one high across the yard for tall screens. One instanced draw call.
  _paper(quality, kick) {
    const sheets = [], ropes = [];
    const string = (points, z) => ropes.push(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points.map(([x, y]) => new THREE.Vector3(x, y, z))), 40, 0.008, 4, false));
    for (const s of [-1, 1]) {
      const near = (ax) => 3.95 + 0.9 * ((ax - 7) / 5.85) ** 2, far = (ax) => 5.55 + 0.6 * ((ax - 11) / 8) ** 2;
      for (let i = 0; i < 9; i++) { const ax = 2.0 + i * 1.25; sheets.push({ x: s * ax, y: near(ax), z: -1.9, w: 0.9, h: 1.0, level: 0.34 }); }
      for (let i = 0; i < 11; i++) { const ax = 3.9 + i * 1.5; sheets.push({ x: s * ax, y: far(ax), z: -6, w: 1.0, h: 1.1, level: 0.2 }); }
      string([1.15, 4, 7, 10, 13].map((ax) => [s * ax, near(ax)]), -1.9);
      string([3, 7, 11, 15, 20].map((ax) => [s * ax, far(ax)]), -6);
    }
    for (let i = 0; i < 13; i++) { const x = -5.4 + i * 0.9; sheets.push({ x, y: 7.4 + 0.5 * (x / 5.6) ** 2, z: -4, w: 0.8, h: 0.9, level: 0.3 }); }
    string([-6, -3, 0, 3, 6].map((x) => [x, 7.4 + 0.5 * (x / 5.6) ** 2]), -4);
    const n = sheets.length, geo = new THREE.PlaneGeometry(1, 1, 6, 6).translate(0, -0.5, 0), tmp = this.dummy;
    const paper = new Float32Array(n * 4), level = new Float32Array(n);
    this.paperU = { map: { value: papelPicado(quality) }, uTime: { value: 0 }, uDim: { value: 1 }, uKick: kick.uniform, uPaper: { value: [new THREE.Color(), new THREE.Color(), new THREE.Color(), new THREE.Color()] } };
    const mesh = new THREE.InstancedMesh(geo, new THREE.ShaderMaterial({ vertexShader: PAPER_VERT, fragmentShader: PAPER_FRAG, uniforms: this.paperU, side: THREE.DoubleSide }), n);
    sheets.forEach((b, i) => {
      tmp.position.set(b.x, b.y, b.z); tmp.rotation.set(0, 0, Math.sin(i * 2.3) * 0.03); tmp.scale.set(b.w, b.h, 1); tmp.updateMatrix();
      mesh.setMatrixAt(i, tmp.matrix);
      paper.set([i % 2, (i >> 1) % 2, i * 0.8, (i * 3 + (i >> 2)) % 4], i * 4); level[i] = b.level;
    });
    geo.setAttribute('aPaper', new THREE.InstancedBufferAttribute(paper, 4));
    geo.setAttribute('aLevel', new THREE.InstancedBufferAttribute(level, 1));
    mesh.frustumCulled = false;
    this.group.add(mesh, new THREE.Mesh(mergeGeometries(ropes), new THREE.MeshBasicMaterial({ color: 0x120c08 })));
  }

  _petals(quality) {
    const budget = Math.max(0, Math.min(150, Math.round((quality.dust ?? 2000) * 0.065)));
    const n = this.petalCount = Math.round(budget * 0.77);
    const burstCount = this.burstCount = budget ? Math.min(80, Math.max(24, Math.round(budget * 0.55))) : 0;
    const geometry = petalGeometry();
    this.petalMat = new THREE.MeshBasicMaterial({ color: 0xffa02d, side: THREE.DoubleSide, toneMapped: false });
    this.drift = new THREE.InstancedMesh(geometry, this.petalMat, n);
    this.bursts = new THREE.InstancedMesh(geometry, this.petalMat, burstCount);
    this.drift.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.bursts.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.drift.frustumCulled = this.bursts.frustumCulled = false;
    this.group.add(this.drift, this.bursts);
    this.petalData = new Float32Array(n * 8);
    this.burstData = new Float32Array(burstCount * 10);
    for (let i = 0; i < n; i++) {
      const j = i * 8;
      this.petalData[j] = (this.rand() - 0.5) * 12;
      this.petalData[j + 1] = this.rand() * 7;
      this.petalData[j + 2] = -3.6 + this.rand() * 4.5;
      if (Math.abs(this.petalData[j]) < 1.5) this.petalData[j + 2] = -2.6 - this.rand();   // none across the face
      this.petalData[j + 3] = this.rand() * TAU;
      this.petalData[j + 4] = 0.09 + this.rand() * 0.22;
      this.petalData[j + 5] = 0.038 + this.rand() * 0.065;
      this.petalData[j + 6] = this.rand() * TAU;
      this.petalData[j + 7] = 0.3 + this.rand() * 1.2;
    }
    // Offerings scattered on the altar steps, one static draw.
    const offerings = new THREE.InstancedMesh(geometry, this.petalMat, 76), d = this.dummy;
    for (let i = 0; i < 76; i++) {
      const right = i % 2 === 1;
      d.position.set(right ? 2.05 + this.rand() * 0.7 : -(1.8 + this.rand() * 2.75), right ? -1.14 : -1.14, -0.67 + this.rand() * 0.7);
      d.rotation.set(-Math.PI * 0.5 + this.rand() * 0.16, this.rand() * 0.2, this.rand() * TAU);
      d.scale.setScalar(0.055 + this.rand() * 0.055);
      d.updateMatrix();
      offerings.setMatrixAt(i, d.matrix);
    }
    this.group.add(offerings);
  }

  _lens(quality, kick) {
    this.discs = new GlowField(DISCS.length, { size: 1, core: 0.82, flash: 0.5, swell: 0.08, flicker: 0.14, kick, renderOrder: 20 });
    this.blooms = new SpriteField(BLOOMS.length, flowerSprites(quality), { kick, flash: 0.3, renderOrder: 19 });
    DISCS.forEach((_, i) => this.discs.set(i, [0, 0, 0], 0xffffff, { size: 0, delay: i * 0.03, level: 0.045 }));
    BLOOMS.forEach((_, i) => this.blooms.set(i, 0, 0, 0, 0, [1, 0], i, 0.05));
    this.lens = new THREE.Group(); this.lens.add(this.blooms, this.discs);
    if (this.fx >= 1) this.group.add(this.lens);
  }

  _smoke() {
    const parts = [[-2.55, 1.15, -0.75, 1.3, 4.6, 1.7], [2.35, 0.9, -0.85, 1.1, 4.0, 5.3]].map(([x, y, z, w, h, seed]) => {
      const g = new THREE.PlaneGeometry(w, h).translate(x, y, z);
      g.setAttribute('aSeed', new THREE.BufferAttribute(new Float32Array(4).fill(seed), 1));
      return g;
    });
    this.smokeU = { uTime: { value: 0 }, uLevel: { value: 0.1 } };
    this.smoke = new THREE.Mesh(mergeGeometries(parts), new THREE.ShaderMaterial({
      vertexShader: SMOKE_VERT, fragmentShader: SMOKE_FRAG, uniforms: this.smokeU, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    this.smoke.renderOrder = 4;
    this.group.add(this.smoke);
  }

  setPalette(p) {
    const gain = p.glow ?? 1, { primary, secondary, accent } = this.palette, c = new THREE.Color();
    primary.set(p.primary).multiplyScalar(gain); secondary.set(p.secondary).multiplyScalar(gain); accent.set(p.accent).multiplyScalar(gain);
    const paper = this.paperU.uPaper.value;
    paper[0].copy(primary); paper[1].copy(secondary).multiplyScalar(1.15); paper[2].copy(accent).multiplyScalar(0.9); paper[3].copy(primary).lerp(new THREE.Color(1, 0.85, 0.3), 0.6);
    const tints = [new THREE.Color(1, 0.5, 0.16), primary, secondary, accent];
    DISCS.forEach((_, i) => this.discs.setColorAt(i, c.copy(tints[i % 4 === 3 ? 3 : i % 3 === 2 ? 2 : i % 2])));
    this.discs.instanceColor.needsUpdate = true;
    BLOOMS.forEach((_, i) => this.blooms.tint(i, c.copy(primary).lerp(new THREE.Color(1, 0.6, 0.15), 0.5), i % 2 ? 0.24 : 0.3));
    this.candles.setPalette(p);
  }

  // Lay the lens discs and blurred blooms out against the edges of the frame, whatever its shape.
  setView(view) {
    const cam = view.camera, tan = Math.tan(THREE.MathUtils.degToRad(cam.fov / 2));
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(cam.quaternion), up = new THREE.Vector3(0, 1, 0).applyQuaternion(cam.quaternion), fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion);
    // On a narrow screen the singer fills the width: smaller discs, and no blooms across the shoulders.
    const p = new THREE.Vector3(), narrow = Math.min(1, view.aspect / 1.6);
    this.blooms.visible = view.aspect > 1.2;
    const place = (x, y, depth) => p.copy(cam.position).addScaledVector(fwd, depth).addScaledVector(right, x * depth * tan * view.aspect).addScaledVector(up, y * depth * tan);
    DISCS.forEach(([x, y, depth, size], i) => { place(x, y, depth); this.discs.move(i, p.x, p.y, p.z, size * depth * tan * (0.35 + 0.65 * narrow)); });
    BLOOMS.forEach(([x, y, depth, size], i) => { place(x, y, depth); this.blooms.move(i, p.x, p.y, p.z, size * depth * tan * 2); });
  }

  setPixelScale(h) { this.candles.setPixelScale(h); }

  _burst(count, wake = false) {
    if (!this.burstCount) return;
    const data = this.burstData;
    for (let i = 0; i < count; i++) {
      const j = this.burstCursor * 10;
      this.burstCursor = (this.burstCursor + 1) % this.burstCount;
      const side = this.rand() > 0.5 ? 1 : -1;
      data[j] = side * (wake ? 0.6 + this.rand() * 0.5 : 1.7 + this.rand() * 0.7);
      data[j + 1] = wake ? 3.05 : -0.52;
      data[j + 2] = wake ? 0.3 : -0.1;
      data[j + 3] = side * (0.13 + this.rand() * (wake ? 1.0 : 0.45));
      data[j + 4] = (wake ? 0.8 : 0.9) + this.rand() * 1.0;
      data[j + 5] = -0.15 - this.rand() * 0.3;
      data[j + 6] = 1;
      data[j + 7] = 0.25 + this.rand() * 0.22;
      data[j + 8] = this.rand() * TAU;
      data[j + 9] = 0.055 + this.rand() * 0.055;
    }
  }

  update(dt, t, audio, perf) {
    const dim = perf.dim, f = perf.kick ? perf.kick.flash : audio.beat, d = this.dummy;
    this.candles.update(t, perf.awake, dim);
    this.plinthMat.emissiveIntensity = (0.05 + f * 0.08) * dim;
    this.paperU.uTime.value = t; this.paperU.uDim.value = dim;
    this.discs.update(t, dim); this.blooms.update(t, 0.4 + 0.6 * dim);
    if (this.smokeU) { this.smokeU.uTime.value = t; this.smokeU.uLevel.value = (0.08 + f * 0.05) * dim; }
    this.petalMat.color.copy(this.warm).lerp(this.palette.primary, 0.32).multiplyScalar((0.5 + f * 0.3) * dim);
    const p = this.petalData;
    for (let i = 0; i < this.petalCount; i++) {
      const j = i * 8, phase = p[j + 3], speed = p[j + 4], size = p[j + 5];
      d.position.set(p[j] + Math.sin(t * 0.3 + phase) * 0.25, ((p[j + 1] - t * speed) % 7 + 7) % 7 - 1.6, p[j + 2] + Math.cos(t * 0.18 + phase) * 0.13);
      d.rotation.set(Math.sin(t * speed + phase) * 0.8, t * p[j + 7] + phase, p[j + 6] + t * 0.21);
      d.scale.set(size * 0.75, size, size);
      d.updateMatrix();
      this.drift.setMatrixAt(i, d.matrix);
    }
    this.drift.instanceMatrix.needsUpdate = true;
    // Kicks are counted (beatCount), so none is missed on slow frames; the wreath sheds petals on waking.
    const count = audio.beatCount || 0;
    if (this.lastBeatCount !== -1 && count !== this.lastBeatCount && perf.awake > 0.5) this._burst(5);
    this.lastBeatCount = count;
    if (perf.wake > 0.4 && this.lastWake <= 0.4) this._burst(34, true);
    this.lastWake = perf.wake;
    const b = this.burstData;
    for (let i = 0; i < this.burstCount; i++) {
      const j = i * 10;
      if (b[j + 6] > 0) {
        b[j + 6] = Math.max(0, b[j + 6] - dt * b[j + 7]);
        b[j] += dt * b[j + 3]; b[j + 1] += dt * b[j + 4]; b[j + 2] += dt * b[j + 5];
        b[j + 4] -= dt * 0.44;
        d.position.set(b[j], b[j + 1], b[j + 2]);
        d.rotation.set(t * 1.2 + b[j + 8], t * 2.5 + b[j + 8], t * 0.65 + b[j + 8]);
        const size = b[j + 9] * Math.min(1, b[j + 6] * 3);
        d.scale.set(size * 0.75, size, size);
      } else {
        d.position.set(0, -20, 0);
        d.scale.setScalar(0);
      }
      d.updateMatrix();
      this.bursts.setMatrixAt(i, d.matrix);
    }
    this.bursts.instanceMatrix.needsUpdate = true;
  }

  debug(flags) {
    const visible = !flags.has('nodust');
    this.drift.visible = this.bursts.visible = this.lens.visible = visible;
    if (this.smoke && flags.has('nobeams')) this.smoke.visible = false;
  }
}
