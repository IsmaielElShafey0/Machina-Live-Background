import * as THREE from 'three';
import { NOISE, backdrop } from '../../core/backdrop.js';
import { glowSprite } from '../../core/glow.js';
import { mergeStatic } from '../../core/geometry.js';

// A candlelit courtyard for the Day of the Dead: a stone arcade wrapped in marigold garlands and
// bougainvillea, candle-filled recesses, pierced tin lanterns, a field of candles on the
// flagstones, talavera jars of cempasúchil and a petal-strewn floor.
// Kick response: every flame swells (rippling outward from the singer), the lanterns flare,
// the recesses brighten.

const FLOOR_Y = -1.4;
const COMMON = /* glsl */ `
uniform float uTime, uDim, uFlash;
uniform vec3 uPri, uSec, uAcc;
varying vec3 vL;
${NOISE}`;

const WALL = /* glsl */ `${COMMON}
uniform float uGlow;
// Signed distance to a round arch opening (negative inside), springing at y = s.
float archD(vec2 p, float w, float s){ return p.y < s ? abs(p.x) - w : length(p - vec2(0., s)) - w; }
vec3 flower(vec2 p, float scale, float seed, vec3 a, vec3 b, out float cov){
  vec2 g = p / scale, gi = floor(g), gf = fract(g) - .5;
  vec2 o = (vec2(h21(gi + seed), h21(gi + seed + 7.)) - .5) * .35;
  float r = length(gf - o), ang = atan(gf.y - o.y, gf.x - o.x);
  float rad = .36 + .06 * sin(ang * 9. + h21(gi) * 6.) + .04 * h21(gi + 3.);
  cov = smoothstep(rad + .04, rad - .04, r);
  float shade = .55 + .45 * smoothstep(.35, -.2, (gf.y - o.y) - (gf.x - o.x) * .4);
  vec3 c = mix(a, b, h21(gi + 11.)) * shade;
  c *= .6 + .4 * smoothstep(0., .25, r);                      // darker heart
  return c;
}
void main(){
  vec2 p = vL.xy;
  // Warm stone, lit from below by the candles.
  vec2 b = vec2(p.x / .9 + .5 * step(1., mod(floor(p.y / .42), 2.)), p.y / .42);
  vec2 bi = floor(b), bf = fract(b);
  float mortar = smoothstep(0., .07, min(min(bf.x, 1. - bf.x) * .9, min(bf.y, 1. - bf.y) * .42));
  vec3 stone = vec3(.16, .085, .045) * (.6 + .5 * h21(bi)) * (.55 + .45 * mortar) * (.75 + .35 * vnoise(p * 1.7));
  float light = .25 + .85 * exp(-(p.y + 1.4) * .32);
  vec3 col = stone * light * uGlow;
  // Three round arches: centre (behind the singer) and two sides.
  float cov = 1.;
  vec3 recess = vec3(0.);
  float inArch = 0.;
  for (int k = 0; k < 3; k++) {
    float cx = k == 0 ? 0. : (k == 1 ? -5.1 : 5.1);
    float w = k == 0 ? 2.3 : 1.75, s = k == 0 ? 1.7 : 2.05;
    vec2 q = p - vec2(cx, 0.);
    float d = archD(q, w, s);
    if (d < 0.) {
      inArch = 1.;
      // Recess: a darker inner arch further back, candles burning along its floor.
      float d2 = archD(q * vec2(1.35, 1.12) + vec2(0., .25), w, s);
      vec3 r = d2 < 0. ? vec3(.07, .03, .015) : vec3(.11, .05, .025);
      r *= .5 + .8 * exp(-(p.y + 1.2) * .5);
      for (int i = 0; i < 9; i++) {
        float fx = cx + (float(i) - 4.) * w * .19 + (h11(float(i) + cx) - .5) * .12;
        float fy = -1.05 + h11(float(i) * 3. + cx) * .45;
        vec2 fp = p - vec2(fx, fy);
        float flame = exp(-dot(fp * vec2(1., .55), fp * vec2(1., .55)) / .0012);
        r += vec3(1., .55, .18) * (flame * 1.6 + exp(-dot(fp, fp) / .09) * .12) * (1. + uFlash * 1.1);
      }
      r += vec3(.55, .28, .1) * .08 * exp(-dot(q - vec2(0., -1.), q - vec2(0., -1.)) * .2) * (1. + uFlash);
      // A simple cross on the back wall of the centre recess.
      if (k == 0) { float cr = step(abs(q.x), .07) * step(abs(q.y - 1.1), .55) + step(abs(q.y - 1.35), .07) * step(abs(q.x), .3);
        r = mix(r, vec3(.32, .2, .12), clamp(cr, 0., 1.)); }
      recess = r;
    }
    // Marigold garland along the arch molding, just outside the opening.
    float band = smoothstep(.0, .05, d) * smoothstep(.62, .5, d);
    if (band > 0.) {
      float fc; vec3 f = flower(p, .3, 3., uPri * .75 + vec3(.12, .02, 0.), vec3(.95, .5, .05), fc);
      float fc2; vec3 f2 = flower(p + .13, .24, 9., uSec * .7, uSec, fc2);
      float pick = smoothstep(.62, .7, vnoise(p * 1.3 + 5.));
      vec3 g = mix(f, f2, fc2 * pick);
      col = mix(col, g * (.45 + .5 * light), max(fc, fc2 * pick) * band);
    }
  }
  if (inArch > 0.) col = recess;
  // Hanging garland strands on the piers between the arches.
  for (int k = 0; k < 4; k++) {
    float px = k == 0 ? -2.95 : (k == 1 ? 2.95 : (k == 2 ? -7.25 : 7.25));
    float sway = sin(p.y * .9 + float(k)) * .06;
    if (abs(p.x - px - sway) < .3 && p.y > -1.2) {
      float fc; vec3 f = flower(vec2(p.x - sway, p.y), .26, 17. + float(k), uPri * .75 + vec3(.12, .02, 0.), vec3(.95, .5, .05), fc);
      fc *= smoothstep(.3, .18, abs(p.x - px - sway));
      col = mix(col, f * (.45 + .5 * light), fc);
    }
  }
  // Bougainvillea spilling down the outer walls and over the top.
  float bou = smoothstep(.5, .66, fbm3(p * .45 + 4.)) * (smoothstep(6.4, 8.5, abs(p.x)) + smoothstep(4.2, 6., p.y));
  if (bou > .05) {
    float lc; vec3 leaf = flower(p, .2, 21., vec3(.015, .04, .015), vec3(.03, .07, .025), lc);
    float fc; vec3 bl = flower(p + .07, .16, 27., uSec * .45, uSec * .85, fc);
    float pick = smoothstep(.45, .6, vnoise(p * 1.6 + 2.));
    vec3 c = mix(leaf, bl * (.55 + .5 * light), fc * pick);
    col = mix(col, c, clamp(bou, 0., 1.) * max(lc, fc * pick));
  }
  gl_FragColor = vec4(col * uDim, 1.);
}`;

// Flagstones with candlelight pools, glints of flame and scattered petals.
const FLOOR = /* glsl */ `${COMMON}
uniform float uGlow;
void main(){
  float x = vL.x, z = -vL.y;
  vec2 q = vec2(x, z) * vec2(1.1, 1.4);
  float e = cellEdge(q);
  vec3 col = vec3(.15, .08, .04) * (.55 + .6 * h21(floor(q * 1.3))) * (.35 + .65 * smoothstep(0., .08, e));
  col *= .7 + .4 * vnoise(vec2(x, z) * 2.);
  float pool = exp(-pow((abs(x) - 4.2) / 2.4, 2.)) * smoothstep(-12., -2., z) + .25;
  col *= (.35 + 1.1 * pool) * uGlow * (1. + uFlash * .35);
  // Candle reflections smeared toward the viewer.
  float refl = pow(vnoise(vec2(x * 5., 1.)), 6.) * smoothstep(1.5, 3., abs(x)) * smoothstep(-10., -3., z);
  col += vec3(1., .55, .2) * refl * .4 * (1. + uFlash);
  // Petals.
  vec2 g = vec2(x, z) * 3.2, gi = floor(g), gf = fract(g) - .5;
  float k = h21(gi);
  if (k > .78 && abs(x) > 1.4) {
    float a = h21(gi + 5.) * 6.28, c = cos(a), s = sin(a);
    vec2 r = mat2(c, -s, s, c) * (gf - (vec2(h21(gi + 1.), h21(gi + 2.)) - .5) * .5);
    float petal = smoothstep(1., .8, length(r / vec2(.17, .09)));
    col = mix(col, mix(uPri, vec3(1., .75, .2), h21(gi + 9.)) * (.4 + .5 * pool), petal * .9);
  }
  col = mix(col, vec3(.05, .025, .015), smoothstep(9., 13., -z));
  gl_FragColor = vec4(col * uDim, 1.);
}`;

const FLAME_VERT = /* glsl */ `
attribute float aPhase, aBucket;
uniform float uTime;
uniform vec4 uKick;
varying vec2 vUv; varying float vKick, vFlick;
void main(){
  vUv = uv;
  float kick = aBucket < .5 ? uKick.x : aBucket < 1.5 ? uKick.y : aBucket < 2.5 ? uKick.z : uKick.w;
  float flick = .9 + .08 * sin(uTime * 11. + aPhase) + .05 * sin(uTime * 17.3 + aPhase * 2.);
  vKick = kick; vFlick = flick;
  vec3 p = position;
  p.y *= flick * (1. + kick * .35);
  p.x *= (1. + kick * .2) / flick;
  p.x += sin(uTime * 3.1 + aPhase) * .08 * p.y;
  gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(p, 1.);
}`;
const FLAME_FRAG = /* glsl */ `
uniform float uDim; uniform vec3 uColor;
varying vec2 vUv; varying float vKick, vFlick;
void main(){
  vec2 p = vUv - vec2(.5, .3);
  float flame = smoothstep(.5, .0, length(p * vec2(2.4, p.y > 0. ? 1.15 : 2.2)));
  float halo = exp(-dot(p, p) * 9.) * .25;
  vec3 c = mix(uColor, vec3(1., .95, .7), smoothstep(.3, .8, flame));
  gl_FragColor = vec4(c * (flame * 1.6 + halo) * (1. + vKick * 1.4) * vFlick * uDim, 1.);
}`;

function lanternTexture() {
  const c = document.createElement('canvas'); c.width = 128; c.height = 192;
  const g = c.getContext('2d');
  g.fillStyle = '#000'; g.fillRect(0, 0, 128, 192);
  g.fillStyle = '#fff';
  const star = (x, y, r) => { g.beginPath(); for (let i = 0; i < 16; i++) { const a = i / 16 * Math.PI * 2, rr = i % 2 ? r * .45 : r; g[i ? 'lineTo' : 'moveTo'](x + Math.cos(a) * rr, y + Math.sin(a) * rr); } g.fill(); };
  star(64, 80, 34);
  for (const [x, y] of [[24, 24], [104, 24], [24, 150], [104, 150], [64, 160], [64, 20]]) star(x, y, 9);
  for (let i = 0; i < 18; i++) { g.beginPath(); g.arc(10 + (i % 6) * 21.6, 120 + Math.floor(i / 6) * 10, 2.5, 0, Math.PI * 2); g.fill(); }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}

function talaveraTexture() {
  const c = document.createElement('canvas'); c.width = 512; c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#efe6d2'; g.fillRect(0, 0, 512, 256);
  g.strokeStyle = '#1f3d9a'; g.fillStyle = '#1f3d9a';
  for (const y of [18, 34, 210, 228]) { g.lineWidth = y % 2 ? 3 : 6; g.beginPath(); g.moveTo(0, y); g.lineTo(512, y); g.stroke(); }
  for (let i = 0; i < 8; i++) {
    const x = 32 + i * 64, y = 122;
    for (let k = 0; k < 8; k++) { const a = k / 8 * Math.PI * 2; g.beginPath(); g.ellipse(x + Math.cos(a) * 18, y + Math.sin(a) * 18, 11, 6, a, 0, Math.PI * 2); g.fill(); }
    g.fillStyle = '#e8a23a'; g.beginPath(); g.arc(x, y, 8, 0, Math.PI * 2); g.fill(); g.fillStyle = '#1f3d9a';
    g.beginPath(); g.arc(x + 32, 70, 6, 0, Math.PI * 2); g.fill(); g.beginPath(); g.arc(x + 32, 176, 6, 0, Math.PI * 2); g.fill();
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = THREE.RepeatWrapping; return t;
}

export class Courtyard {
  constructor(scene) {
    this.group = new THREE.Group(); scene.add(this.group);
    const c = () => ({ value: new THREE.Color() });
    this.u = { uTime: { value: 0 }, uDim: { value: 1 }, uFlash: { value: 0 }, uGlow: { value: 1 }, uPri: c(), uSec: c(), uAcc: c() };
    // Wall and floor are sized for 4:1 ultrawide and tall portrait screens.
    this.wall = backdrop(WALL, { ...this.u }, { size: [56, 24], center: [0, 5.5], z: -11, order: -100, transparent: false });
    this.floor = backdrop(FLOOR, { ...this.u }, { size: [56, 14], center: [0, 6], y: FLOOR_Y, ground: true, order: -90, transparent: false, depthWrite: true });
    this.group.add(this.wall, this.floor);
    this._candles();
    this._lanterns();
    this._jars();
  }

  _candles() {
    // A field of candles on the flagstones, both sides, receding to the arcade.
    let seed = 7741; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    const spots = [];
    for (const side of [-1, 1]) {
      for (let i = 0; i < 34; i++) {
        const z = -1.4 - rnd() * 8.5, x = side * (2.7 + rnd() * 4.6 + (-z) * 0.12);
        if (side > 0 && z > -2.5 && x < 4) continue;          // keep the HUD corner and the singer's shoulder clear
        spots.push([x, z, 0.12 + rnd() * 0.75 * (0.5 + rnd()), 0.05 + rnd() * 0.06]);
      }
    }
    const n = spots.length, tmp = new THREE.Object3D();
    this.waxMat = new THREE.MeshStandardMaterial({ color: 0xead2ad, roughness: 0.75, emissive: 0x7a3108, emissiveIntensity: 0.25 });
    const wax = new THREE.InstancedMesh(new THREE.CylinderGeometry(1, 1, 1, 14), this.waxMat, n);
    const flameGeo = new THREE.PlaneGeometry(1, 1).translate(0, 0.3, 0);
    const phase = new Float32Array(n), bucket = new Float32Array(n);
    this.flameU = { uTime: { value: 0 }, uDim: { value: 1 }, uKick: { value: new THREE.Vector4() }, uColor: { value: new THREE.Color(1, .45, .1) } };
    const flames = new THREE.InstancedMesh(flameGeo, new THREE.ShaderMaterial({
      vertexShader: FLAME_VERT, fragmentShader: FLAME_FRAG, uniforms: this.flameU,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    }), n);
    spots.forEach(([x, z, h, r], i) => {
      tmp.position.set(x, FLOOR_Y + h / 2, z); tmp.scale.set(r, h, r); tmp.rotation.set(0, 0, 0); tmp.updateMatrix(); wax.setMatrixAt(i, tmp.matrix);
      tmp.position.set(x, FLOOR_Y + h + 0.02, z + r); tmp.scale.setScalar(0.16 + r * 1.2); tmp.updateMatrix(); flames.setMatrixAt(i, tmp.matrix);
      phase[i] = rnd() * 40; bucket[i] = Math.min(3, Math.floor((Math.abs(x) - 2.5) / 1.6));
    });
    flameGeo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(phase, 1));
    flameGeo.setAttribute('aBucket', new THREE.InstancedBufferAttribute(bucket, 1));
    flames.frustumCulled = wax.frustumCulled = false;
    this.group.add(wax, flames);
    this.lights = [];
    for (const x of [-4.8, 4.8]) { const l = new THREE.PointLight(0xffa04a, 2.2, 7, 2); l.position.set(x, -0.6, -4); this.group.add(l); this.lights.push(l); }
  }

  _lanterns() {
    const metal = new THREE.MeshStandardMaterial({ color: 0x3a2a1c, roughness: 0.45, metalness: 0.8 });
    this.lanternMat = new THREE.MeshBasicMaterial({ map: lanternTexture(), toneMapped: false });
    this.lanterns = [];
    for (const [x, y, z, ph] of [[-6.1, 2.9, -4.6, 0], [6.2, 2.7, -4.6, 1.7]]) {
      const g = new THREE.Group(); g.position.set(x, y, z); g.scale.setScalar(1.25); this.group.add(g);
      const body = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.24, 0.56, 6, 1, true), this.lanternMat); g.add(body);
      const cap = new THREE.Mesh(new THREE.ConeGeometry(0.31, 0.26, 6), metal); cap.position.y = 0.41; g.add(cap);
      const fin = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 6), metal); fin.position.y = 0.57; g.add(fin);
      const base = new THREE.Mesh(new THREE.ConeGeometry(0.26, 0.2, 6), metal); base.position.y = -0.38; base.rotation.x = Math.PI; g.add(base);
      for (let k = 0; k < 6; k++) { const a = k / 6 * Math.PI * 2 + Math.PI / 6; const rib = new THREE.Mesh(new THREE.BoxGeometry(0.025, 0.58, 0.025), metal); rib.position.set(Math.cos(a) * 0.245, 0, Math.sin(a) * 0.245); g.add(rib); }
      const chain = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 3, 4), metal); chain.position.y = 2.1; g.add(chain);
      const halo = glowSprite(2.6, 5); halo.position.z = 0.3; g.add(halo);
      const light = new THREE.PointLight(0xffb060, 1.6, 6, 2); g.add(light);
      mergeStatic(g, [], new Set([halo]));
      this.lanterns.push({ group: g, halo, light, ph });
    }
  }

  _jars() {
    // Talavera jars with bouquets of cempasúchil (ruffled orange pompoms).
    const prof = [[0, 0], [0.32, 0], [0.42, 0.12], [0.5, 0.42], [0.46, 0.7], [0.3, 0.92], [0.24, 1.02], [0.3, 1.1], [0.27, 1.12]].map(([r, y]) => new THREE.Vector2(r, y));
    const jarGeo = new THREE.LatheGeometry(prof, 28);
    const jarMat = new THREE.MeshStandardMaterial({ map: talaveraTexture(), roughness: 0.3, metalness: 0.05 });
    const bloomGeo = new THREE.IcosahedronGeometry(1, 1);
    const bp = bloomGeo.attributes.position;
    for (let i = 0; i < bp.count; i++) { const v = new THREE.Vector3().fromBufferAttribute(bp, i); v.multiplyScalar(1 + 0.12 * Math.sin(v.x * 9) * Math.sin(v.y * 11) * Math.sin(v.z * 7)); bp.setXYZ(i, v.x, v.y, v.z); }
    bloomGeo.computeVertexNormals();
    this.bloomMat = new THREE.MeshStandardMaterial({ color: 0xff8a12, roughness: 0.85, emissive: 0x6a2200, emissiveIntensity: 0.35 });
    const jars = [[-5.2, -2.0, 0.95], [-3.6, -3.1, 0.75], [-6.6, -4.4, 0.85], [5.3, -2.6, 0.85], [6.9, -3.8, 0.9]];
    const blooms = new THREE.InstancedMesh(bloomGeo, this.bloomMat, jars.length * 13);
    const jarMesh = new THREE.InstancedMesh(jarGeo, jarMat, jars.length);
    const tmp = new THREE.Object3D(), col = new THREE.Color();
    let k = 0, seed = 991; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    for (const [x, z, s] of jars) {
      tmp.position.set(x, FLOOR_Y, z); tmp.scale.setScalar(s); tmp.rotation.set(0, rnd() * 6, 0); tmp.updateMatrix(); jarMesh.setMatrixAt(jars.indexOf(jars.find((j) => j[0] === x)), tmp.matrix);
      for (let i = 0; i < 13; i++) {
        const a = rnd() * Math.PI * 2, r = rnd() * 0.42 * s;
        tmp.position.set(x + Math.cos(a) * r, FLOOR_Y + 1.12 * s + 0.12 * s + rnd() * 0.32 * s, z + Math.sin(a) * r * 0.7);
        tmp.scale.setScalar((0.11 + rnd() * 0.06) * s); tmp.rotation.set(rnd() * 3, rnd() * 3, 0); tmp.updateMatrix();
        blooms.setMatrixAt(k, tmp.matrix);
        col.setRGB(1, 0.42 + rnd() * 0.3, 0.05 + rnd() * 0.05); if (rnd() > 0.8) col.setRGB(0.9, 0.1, 0.35);
        blooms.setColorAt(k++, col);
      }
    }
    this.group.add(blooms, jarMesh);
  }

  setPalette(p) {
    const g = p.glow ?? 1;
    this.u.uPri.value.set(p.primary).multiplyScalar(g);
    this.u.uSec.value.set(p.secondary).multiplyScalar(g);
    this.u.uAcc.value.set(p.accent).multiplyScalar(g);
    this.flameU.uColor.value.set(p.primary).lerp(new THREE.Color(1, .45, .1), .6);
  }

  update(dt, t, audio, perf, kick) {
    const dim = perf.dim, f = kick.flash;
    this.u.uTime.value = t; this.u.uDim.value = dim; this.u.uFlash.value = f;
    this.u.uGlow.value = 1 + audio.bass * 0.12;
    this.flameU.uTime.value = t; this.flameU.uDim.value = 0.55 + dim * 0.45;
    this.flameU.uKick.value.set(kick.at(t, 0), kick.at(t, 0.05), kick.at(t, 0.1), kick.at(t, 0.15));
    this.waxMat.emissiveIntensity = (0.22 + f * 0.25) * dim;
    for (const l of this.lights) l.intensity = (2.2 + f * 2.2) * (0.5 + dim * 0.5);
    const e = kick.at(t, 0.12);
    this.lanternMat.color.setRGB(2.6, 1.5, 0.6).multiplyScalar((1 + e * 1.3) * (0.5 + dim * 0.5));
    for (const L of this.lanterns) {
      L.group.rotation.z = Math.sin(t * 0.6 + L.ph) * 0.04;
      L.halo.material.color.setRGB(1, 0.6, 0.25).multiplyScalar((0.3 + e * 0.6) * dim);
      L.light.intensity = (1.6 + e * 2.2) * dim;
    }
  }
}
