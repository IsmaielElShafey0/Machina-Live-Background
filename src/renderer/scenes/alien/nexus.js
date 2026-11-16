import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { NOISE, backdrop } from '../../core/backdrop.js';
import { GlowField, KICK_GLSL } from '../../core/glow.js';
import { skinMaterial } from '../../core/skin.js';
import { ribbon } from '../../core/ribbon.js';
import { tube, rand, smooth, GLYPHS, TAU } from './organic.js';

// The resonance chamber as a living cathedral. Five bays of bundled bone ribs rise from the deck
// and close overhead in pointed arches, each locked by a hanging keystone organ; every kick sends
// light up the ribs from the floor to the apex, bay after bay. Haze hangs between the bays, so the
// nave recedes in layers; crystals grow from the deck at the walls; the first arch carries the
// envoy's script; beyond the far arches a shaft of light, a nebula and a ringed giant.
// Wide screens open side aisles; tall ones see the vault close above the envoy.

export const FLOOR_Y = -1.2;
export const BAYS = [0, 1, 2, 3, 4].map((i) => ({ index: i, z: -4.6 - i * 2.35 - i * i * 0.18, x0: 4.4 + i * 0.95, top: 6.1 + i * 0.8 + i * i * 0.08 }));
// Pod pillars (biome.js) stand here; the deck darkens round their feet.
export const PILLARS = [];
for (const side of [-1, 1]) for (let c = 0; c < 3; c++) PILLARS.push({ side, c, x: side * (3.25 + c * 0.55), z: -2.2 - c * 1.1 });
for (const side of [-1, 1]) for (let c = 0; c < 2; c++) PILLARS.push({ side, c, x: side * (9.2 + c * 0.7), z: -3.4 - c * 1.3 });
const CLUSTERS = [
  { x: -5.3, z: -3.7, n: 7, h: 1.7 }, { x: 5.9, z: -5.4, n: 5, h: 1.15 }, { x: -9.8, z: -6.4, n: 5, h: 1.3 },
  { x: 10.6, z: -4.6, n: 7, h: 1.8 }, { x: -14.5, z: -8, n: 6, h: 1.6 }, { x: 15.4, z: -7.6, n: 5, h: 1.4 },
];

const COMMON = /* glsl */ `
uniform float uTime, uDim, uFlash;
uniform vec3 uPri, uSec, uAcc;
uniform vec2 uShape;   // x: how wide the screen is (0 at 16:9 … 1 at 4:1), y: how tall (0 … 1 at 9:16)
varying vec3 vL;
${NOISE}`;

// Far wall: a tall shaft of light, the receding arches of the far nave, and deep space beyond the
// vault: a nebula and a ringed giant with a lit crescent. Everything answers the kick.
const BACK = /* glsl */ `${COMMON}
float archEdge(vec2 p, float w, float h){
  // distance to the outline of a pointed arch of half-width w and apex height h (springing at 0)
  float spring = h - w * 1.73;
  vec2 q = vec2(abs(p.x), p.y);
  return q.y < spring ? abs(q.x - w) : abs(length(q - vec2(-w, spring)) - 2. * w);
}
void main(){
  vec2 p = vL.xy;
  vec3 col = mix(vec3(.002, .006, .008), uPri * .014 + vec3(.002, .006, .008), smoothstep(-2., 16., p.y));
  // Nebula: in the upper corners at 16:9, across the whole upper field on wide and tall screens.
  vec2 np = p * vec2(.05, .065) + vec2(uTime * .002, 0.);
  float neb = fbm(np + fbm3(np * 1.7 + 3.1) * .9);
  float field = mix(smoothstep(3., 15., abs(p.x)), 1., uShape.y * .7) * smoothstep(1., 10., p.y);
  col += mix(uPri, uSec, smoothstep(.35, .75, fbm3(np * 2.3 + 7.))) * pow(max(0., neb - .32), 1.5) * (.55 + uShape.x * .4 + uShape.y * .3) * field * (1. + uFlash * .6);
  vec2 sg = p * 3., si = floor(sg);
  float sk = h21(si);
  col += uAcc * step(.985, sk) * smoothstep(.3, 0., length(fract(sg) - .5 - (vec2(h21(si + 3.), h21(si + 7.)) - .5) * .5))
    * field * (.5 + .5 * sin(uTime * (1. + sk * 3.) + sk * 40.)) * .8;
  // Ringed giant: upper left at 16:9, high in the middle of a tall screen.
  vec2 gp = p - mix(vec2(-15.5, 11.5), vec2(-4., 15.5), uShape.y);
  float gR = 5.6, gr = length(gp);
  if (gr < gR * 2.2) {
    float body = smoothstep(gR, gR - .1, gr);
    vec3 gn = vec3(gp / gR, sqrt(max(0., 1. - gr * gr / (gR * gR))));
    vec3 L = normalize(vec3(.75, .35, .45));
    float lit = max(dot(gn, L), 0.);
    float bands = .55 + .45 * sin(gp.y * 2.6 + fbm3(gp * vec2(.25, .8)) * 4.);
    col = mix(col, mix(uSec, uAcc, .25) * bands * (.008 + .32 * pow(lit, 1.3)) * (1. + uFlash * .4), body);
    col += mix(uPri, uAcc, .4) * exp(-abs(gr - gR) * 3.5) * (.03 + .3 * smoothstep(-.3, .9, dot(gp / max(gr, 1e-3), L.xy))) * (1. + uFlash * .5);
    vec2 rp = vec2(gp.x * .94 + gp.y * .34, (-gp.x * .34 + gp.y * .94) * 4.4);
    float rr = length(rp) / gR;
    float ring = smoothstep(1.32, 1.4, rr) * smoothstep(1.95, 1.8, rr) * (.6 + .4 * sin(rr * 60.));
    col += mix(uAcc, uPri, .4) * ring * .13 * max(step(rp.y, 0.), 1. - body) * (1. + uFlash * .4);
  }
  // Light shaft behind the envoy.
  float shaft = exp(-pow(p.x / (1.1 + max(p.y, 0.) * .06), 2.)) * smoothstep(-3., 2., p.y) * (.35 + .65 * smoothstep(24., 7., p.y));
  col += uPri * .16 * shaft * (.7 + .3 * vnoise(vec2(p.x * 3., p.y * .3 - uTime * .3))) * (1. + uFlash * .7) * (1. - .5 * uShape.y);
  col += uPri * .045 * exp(-abs(p.x) * .2) * (1. - .6 * uShape.y);
  // Receding arches of the far nave, each smaller and dimmer; a tall screen sees them rise higher.
  for (int i = 0; i < 4; i++) {
    float k = float(i);
    float e = archEdge(vec2(p.x, p.y + 1.5), 10.5 - k * 1.7, (20. - k * 2.6) * (1. + uShape.y * .35));
    col += mix(uPri, uSec, step(1.5, k) * .5) * smoothstep(.16 + k * .03, 0., e) * (.07 - k * .012) * (1. + uFlash * .8 * step(k, 1.5));
    col += uPri * .01 * smoothstep(1.2, 0., e);
  }
  col += (uPri * .035 + vec3(.004, .01, .012)) * exp(-abs(p.y + .6) * .5);
  gl_FragColor = vec4(col * uDim * (1. - .3 * uShape.y), 1.);
}`;

// Wet black deck: concentric light rings, the travelling kick rings, living veins, the shaft's
// reflection, pools of light under the crystals and shadow round the feet of ribs and pillars.
const FLOOR = /* glsl */ `${COMMON}
#define RINGS 10
uniform vec2 uRings[RINGS];    // travelling kick rings: x radius, y strength (each lives on its own)
uniform vec2 uBays[5];         // z and half-span of each rib bay
uniform vec3 uClusters[6];     // crystal clusters: x, z, height
uniform vec3 uPillars[10];     // pod pillars: x, z, 1
uniform vec4 uKick;
${KICK_GLSL}
void main(){
  float x = vL.x, z = -vL.y;
  vec2 c = vec2(x, z + 3.2);
  float r = length(c);
  vec3 col = vec3(.004, .01, .012);
  // Static rings, slowly breathing; each kick runs out through them.
  for (int i = 0; i < 5; i++) {
    float k = float(i), R = 2.1 + k * 1.45 + sin(uTime * .4 + k) * .04;
    float ring = smoothstep(.025 + k * .006, 0., abs(r - R));
    float dash = .55 + .45 * step(.4, fract(atan(c.y, c.x) * (6. + k * 3.) / 6.2832 + uTime * .02 * (mod(k, 2.) - .5)));
    col += mix(uPri, uSec, mod(k, 2.) * .7) * ring * dash * (.5 - k * .06) * (1. + kickFlash(uKick, .05 + k * .09, 4.) * 1.6);
  }
  // Kick rings: every kick launches its own ring, and earlier rings keep travelling outward, so
  // a run of beats leaves a train of concentric waves instead of restarting one ring.
  for (int i = 0; i < RINGS; i++) {
    vec2 k = uRings[i];
    if (k.y <= 0.001) continue;
    float dr = r - k.x, w = .045 + k.x * .006;
    col += mix(uPri, uAcc, .2) * smoothstep(w, 0., abs(dr)) * k.y * 1.3;
    col += mix(uPri, uSec, .5) * smoothstep(w * 5., 0., abs(dr + w * 3.)) * k.y * .22;
  }
  // Living veins run through the deck and pulse outward with each kick.
  float vein = smoothstep(.07, .0, cellEdge(vec2(x, z) * .55 + vec2(3.7, 1.3)));
  float reach = smoothstep(2.0, 3.0, r) * smoothstep(26., 9., r);
  col += mix(uPri, uSec, .35) * vein * reach * (.04 + .1 * (.5 + .5 * sin(r * 1.3 - uTime * 2.2)) * (.4 + uFlash));
  // The shaft of light, smeared toward the viewer on the wet deck.
  col += uPri * .1 * exp(-x * x * .5) * (.5 + .5 * clamp((-z - 2.) / 14., 0., 1.)) * (1. + uFlash * .5);
  // Crystals pool their light on the deck.
  for (int i = 0; i < 6; i++) {
    vec2 d = vec2(x, z) - uClusters[i].xy;
    col += mix(uPri, uAcc, .3) * exp(-dot(d, d) * .55) * .09 * uClusters[i].z * (1. + kickFlash(uKick, .05, 4.) * 1.5);
  }
  // Contact shadow round the feet of the ribs and the pillars, so nothing floats on the rings.
  float occ = 1.;
  for (int i = 0; i < 5; i++) {
    vec2 d = vec2(abs(x) - uBays[i].y - .25, z - uBays[i].x);
    occ *= 1. - .75 * exp(-d.x * d.x * 1.2 - d.y * d.y * 3.2);
  }
  for (int i = 0; i < 10; i++) {
    vec2 d = vec2(x, z) - uPillars[i].xy;
    occ *= 1. - .7 * uPillars[i].z * exp(-dot(d, d) * 9.);
  }
  col *= occ;
  // Haze on the deck, thicker far away.
  col = mix(col, uPri * .035 + vec3(.004, .011, .013), smoothstep(6., 26., -z) * .9);
  col += uPri * .03 * (vnoise(vec2(x * .4 + uTime * .05, z * .5)) - .3) * smoothstep(3., 12., -z);
  gl_FragColor = vec4(col * uDim, 1.);
}`;

// Haze between the bays: slow luminous fog pooled over the deck and round the shaft.
const HAZE = /* glsl */ `${COMMON}
uniform vec4 uKick;
uniform vec3 uLayer;   // seed, drift speed, kick delay
${KICK_GLSL}
void main(){
  vec2 p = vL.xy;
  float n = fbm3(p * vec2(.16, .3) + vec2(uTime * .02 * uLayer.y, uLayer.x * 7.));
  float low = exp(-max(p.y + 1.2, 0.) * .3);
  float shaft = exp(-pow(p.x / (2.2 + max(p.y, 0.) * .06), 2.)) * exp(-max(p.y - 2.5, 0.) * .16);
  float a = (low * (.3 + .7 * n) + shaft * .4 * n) * smoothstep(-1.5, -.7, p.y);
  gl_FragColor = vec4(uPri * a * (.02 + .03 * kickFlash(uKick, uLayer.z, 3.)) * uDim * (1. - .5 * uShape.y), 1.);
}`;

// Foreground, drawn over the frame: dark fronds curling up out of the lower corners, out of focus,
// with a faint rim of the chamber's light.
const FRONDS_VERT = /* glsl */ `
varying vec2 vP;
void main(){ vP = position.xy; gl_Position = vec4(position.xy, 0., 1.); }`;
const FRONDS_FRAG = /* glsl */ `
uniform vec3 uPri;
uniform vec4 uView;    // aspect, time, dim, kick flash
uniform vec2 uShift;
varying vec2 vP;
void main(){
  vec2 p = vec2(vP.x * uView.x, vP.y) + uShift;
  float s = sign(p.x), k = min(1., uView.x / 1.2) * (s > 0. ? .86 : 1.);
  vec2 q = vec2(uView.x - abs(p.x), p.y + 1.) / k;      // corner frame: the origin is the bottom corner
  float d = 1e3;
  for (int i = 0; i < 7; i++) {
    float t = float(i) / 6.;
    vec2 c = vec2(.03 + .27 * sin(t * 2.3 + sin(uView.y * .3 + s) * .12 * t), .66 * t);
    d = min(d, length(q - c) - .17 * (1. - .72 * t));
    vec2 c2 = vec2(.34 + .1 * sin(t * 2.6 + 1. + s), .3 * t - .05);
    d = min(d, length(q - c2) - .1 * (1. - .6 * t));
  }
  float a = smoothstep(.07, -.04, d);
  if (a < .004) discard;
  vec3 rim = uPri * exp(-abs(d + .02) * 20.) * (.03 + .06 * uView.w) * uView.z;
  gl_FragColor = vec4(rim, a * .96);
}`;

// One strand of a rib bundle: from the deck at the wall up to the apex over the nave's axis. It is
// still climbing where it meets its mirror image, so the two make a pointed arch.
export function strandPoints(bay, side, s) {
  const x0 = side * (bay.x0 + s * 0.26), z0 = bay.z - s * 0.15, top = bay.top - s * 0.14 + 0.25;
  const pts = [];
  for (let j = 0; j <= 18; j++) {
    const t = j / 18;
    const rise = Math.sin(t * 1.35) / Math.sin(1.35);
    const x = x0 * (1 - Math.pow(t, 2.1)) + side * Math.sin(t * Math.PI) * (0.22 + s * 0.06);
    const y = FLOOR_Y - 0.25 + (top - FLOOR_Y + 0.25) * rise * (1 - 0.05 * Math.sin(t * Math.PI * 3 + s));
    pts.push(new THREE.Vector3(x, y, z0 + Math.sin(t * 5 + s * 2 + bay.index) * 0.1 * (1 - t)));
  }
  return pts;
}
const strandRadius = (bay, s) => {
  const r0 = 0.13 - s * 0.02 + (bay.index === 0 ? 0.02 : 0);
  // Thick at the root, slender at the apex, knuckled like a spine.
  return (t) => r0 * (0.5 + 0.5 * (1 - t)) * (1 + 0.55 * Math.exp(-t * 16)) * (1 + 0.13 * Math.pow(0.5 + 0.5 * Math.cos(t * TAU * 14), 3));
};
function strand(bay, side, s, segments = 72, sides = 7) {
  const inward = new THREE.Vector3(-side * 0.72, -0.15, 0.68).normalize();
  const length = bay.top + bay.x0;
  return tube(strandPoints(bay, side, s), {
    radius: strandRadius(bay, s), segments, sides, seed: bay.index,
    extra: {
      // A vein runs up the side that faces the nave; the kick's front climbs along aDist.
      aGlow: (t, n) => Math.pow(Math.max(0, n.dot(inward)), 3) * smooth(0, 0.06, t),
      aDist: (t) => bay.index * 1.5 + t * length,
    },
  });
}
// Give a plain geometry the attributes the rib material reads, so it can merge with the ribs.
function asRib(geo, dist) {
  const n = geo.attributes.position.count;
  geo.deleteAttribute('uv');
  geo.setAttribute('aTube', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
  geo.setAttribute('aGlow', new THREE.BufferAttribute(new Float32Array(n), 1));
  geo.setAttribute('aDist', new THREE.BufferAttribute(new Float32Array(n).fill(dist), 1));
  return geo;
}

function bokehTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d'), grad = g.createRadialGradient(64, 64, 0, 64, 64, 62);
  grad.addColorStop(0, 'rgba(255,255,255,.5)'); grad.addColorStop(0.78, 'rgba(255,255,255,.55)');
  grad.addColorStop(0.9, 'rgba(255,255,255,.95)'); grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = '#000'; g.fillRect(0, 0, 128, 128);
  g.fillStyle = grad; g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}

export class Nexus {
  constructor(scene, quality = {}, kick) {
    this.kick = kick;
    this.fx = quality.fx ?? 2;
    this.group = new THREE.Group();
    scene.add(this.group);
    const c = () => ({ value: new THREE.Color() });
    this.u = { uTime: { value: 0 }, uDim: { value: 1 }, uFlash: { value: 0 }, uPri: c(), uSec: c(), uAcc: c(), uShape: { value: new THREE.Vector2() } };
    // Backdrop and floor are sized for 4:1 ultrawide and tall portrait screens.
    this.back = backdrop(BACK, this.u, { size: [120, 64], center: [0, 12], z: -36, order: -100, transparent: false });
    this.rings = Array.from({ length: 10 }, () => new THREE.Vector2(0, 0));
    this.floorU = {
      ...this.u, uKick: kick.uniform, uRings: { value: this.rings },
      uBays: { value: BAYS.map((b) => new THREE.Vector2(b.z, b.x0)) },
      uClusters: { value: CLUSTERS.map((k) => new THREE.Vector3(k.x, k.z, k.h)) },
      uPillars: { value: PILLARS.map((p) => new THREE.Vector3(p.x, p.z, 1)) },
    };
    this.floor = backdrop(FLOOR, this.floorU, { size: [110, 38], center: [0, 17], y: FLOOR_Y, ground: true, order: -90, transparent: false, depthWrite: true });
    this.group.add(this.back, this.floor);
    this._lastKick = -1;
    this._ribs();
    this._runes();
    this._crystals();
    this._lights();
    if (this.fx >= 1) this._haze();
    if (this.fx >= 2) this._foreground();
  }

  _ribs() {
    // Dark bone with a fine grain: the key and the back light shape it, a rim in the chamber's
    // colour outlines it against the haze, and the vein on its inner side carries the kick.
    this.ribMat = skinMaterial(new THREE.MeshStandardMaterial({ color: 0x1b2528, roughness: 0.5, metalness: 0.25 }), {
      relief: 'bone', scale: 9, bump: 0.004,
      cracks: { width: 0.06, scale: 2.6, coverage: 0.4, flow: 0.03 }, glowAttribute: true,
      pool: { strength: 0.2, power: 2, cavity: 0 },
      pulse: { attribute: 'aDist', speed: 9, width: 1.4, strength: 1.1, decay: 1.2, reveal: 0.5, kick: this.kick },
      rim: { color: 0xffffff, strength: 0.5, power: 2.2 },
      key: 'nexus-rib',
    });
    const geos = [];
    for (const bay of BAYS) {
      const strands = bay.index < 2 ? 4 : 3, segments = bay.index < 3 ? 72 : 56;
      for (const side of [-1, 1]) for (let s = 0; s < strands; s++) geos.push(strand(bay, side, s, segments));
      // Keystone organ: a pod hanging where the two halves of the arch lock together.
      const k = 1 + bay.index * 0.14;
      const pod = new THREE.LatheGeometry([[0.001, 0.3], [0.22, 0.24], [0.38, 0], [0.31, -0.3], [0.17, -0.62], [0.07, -0.9], [0.001, -1]].map(([r, y]) => new THREE.Vector2(r * k, y * k)), 12);
      pod.translate(0, bay.top + 0.35, bay.z - 0.2);
      geos.push(asRib(pod, bay.index * 1.5 + bay.top + bay.x0));
    }
    this.ribs = new THREE.Mesh(mergeGeometries(geos), this.ribMat);
    for (const g of geos) g.dispose();
    this.group.add(this.ribs);
    // Side aisles for wide screens: smaller arches standing off to both sides, one draw call.
    const aisle = { index: 0, z: 0, x0: 2.5, top: 5.6 };
    const arch = mergeGeometries([-1, 1].flatMap((side) => [0, 1, 2].map((s) => strand(aisle, side, s, 40, 6))));
    this.aisles = new THREE.InstancedMesh(arch, this.ribMat, 8);
    const d = new THREE.Object3D();
    for (let i = 0; i < 8; i++) {
      const side = i % 2 ? 1 : -1, k = i >> 1;
      d.position.set(side * (11.6 + k * 4.1), 0, -6.5 - k * 2.6);
      d.rotation.y = -side * 0.12;
      d.scale.setScalar(1 + k * 0.1);
      d.updateMatrix();
      this.aisles.setMatrixAt(i, d.matrix);
    }
    this.aisles.visible = false;
    this.group.add(this.aisles);
  }

  // The first arch is the gate: the envoy's script climbs its ribs, and each kick runs up the
  // inscription from the deck. Ribbons, so the strokes keep their weight at any resolution.
  _runes() {
    const lines = [], along = [];
    const out = new THREE.Vector3(0, 0, 1), X = new THREE.Vector3();
    for (const side of [-1, 1]) {
      const curve = new THREE.CatmullRomCurve3(strandPoints(BAYS[0], side, 0)), radius = strandRadius(BAYS[0], 0);
      for (let k = 0; k < 22; k++) {
        const t = 0.1 + k * 0.036, p = curve.getPointAt(t), T = curve.getTangentAt(t);
        X.crossVectors(T, out).normalize();
        p.addScaledVector(out, radius(t) + 0.03);
        const strokes = GLYPHS[(k * 7 + (side > 0 ? 2 : 0)) % GLYPHS.length], size = 1.05;
        for (let i = 0; i < strokes.length; i += 2) {
          const [ax, ay] = strokes[i], [bx, by] = strokes[i + 1];
          lines.push([p.clone().addScaledVector(X, ax * size).addScaledVector(T, ay * size), p.clone().addScaledVector(X, bx * size).addScaledVector(T, by * size)]);
          along.push((t - 0.1) / 0.8);
        }
      }
    }
    this.runes = ribbon(lines, { width: 0.02, minPixels: 1.2, intensity: 0.25, soft: 0.3, kick: this.kick, flash: 1.1, kickDelay: 0.9, decay: 3 });
    // The kick's delay follows each glyph's height on the arch, not its own two ends.
    const line = this.runes.geometry.attributes.aLine;
    for (let i = 0; i < lines.length; i++) for (let v = 0; v < 4; v++) line.setZ(i * 4 + v, along[i]);
    this.group.add(this.runes);
  }

  // Clusters of hexagonal prisms growing out of the deck, unequal left and right. The light sits in
  // their cores: facets that face the viewer glow, facet edges stay dark, so the shape survives a flare.
  _crystals() {
    const r = rand(41), geos = [];
    for (const c of CLUSTERS) {
      for (let i = 0; i < c.n; i++) {
        const h = c.h * (i ? 0.35 + r() * 0.5 : 1), rad = h * (0.085 + r() * 0.03), turn = r() * TAU;
        const g = mergeGeometries([
          new THREE.CylinderGeometry(rad, rad * 0.9, h, 6, 1).translate(0, h / 2, 0),
          new THREE.ConeGeometry(rad, rad * 1.7, 6, 1).translate(0, h + rad * 0.85, 0),
        ]);
        g.rotateZ(i ? 0.2 + r() * 0.5 : 0.08);
        g.rotateY(turn);
        g.translate(c.x + (i ? Math.cos(turn) * 0.16 : 0), FLOOR_Y - 0.06, c.z + (i ? Math.sin(turn) * 0.16 : 0));
        geos.push(g);
      }
    }
    const geo = mergeGeometries(geos).toNonIndexed();
    geo.computeVertexNormals();
    this.crystalMat = new THREE.MeshPhysicalMaterial({ color: 0x2aa79c, roughness: 0.14, metalness: 0.2, clearcoat: 1, clearcoatRoughness: 0.1, emissive: 0xffffff, envMapIntensity: 2 });
    this.crystalMat.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        totalEmissiveRadiance *= 0.1 + 1.5 * pow(clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0), 2.5);`);
    };
    this.crystals = new THREE.Mesh(geo, this.crystalMat);
    this.group.add(this.crystals);
  }

  // Soft lights, one draw call: the seeds in the keystones and the glow at the heart of each crystal cluster.
  _lights() {
    this.lights = new GlowField(BAYS.length + CLUSTERS.length, { size: 1, flash: 0.9, swell: 0.15, kick: this.kick });
    this.group.add(this.lights);
  }

  _haze() {
    this.haze = [];
    const depths = this.fx >= 2 ? [-5.9, -8.7, -12] : [-8.7];
    depths.forEach((z, i) => {
      const u = { ...this.u, uKick: this.kick.uniform, uLayer: { value: new THREE.Vector3(i * 1.7 + 0.4, 1 - i * 0.25, 0.06 + i * 0.07) } };
      const m = backdrop(HAZE, u, { size: [100, 26], center: [0, 10], z, order: -50 + i, blending: THREE.AdditiveBlending });
      this.group.add(m);
      this.haze.push(m);
    });
  }

  _foreground() {
    this.frondU = { uPri: this.u.uPri, uView: { value: new THREE.Vector4(16 / 9, 0, 1, 0) }, uShift: { value: new THREE.Vector2() } };
    this.fronds = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      vertexShader: FRONDS_VERT, fragmentShader: FRONDS_FRAG, uniforms: this.frondU, transparent: true, depthTest: false, depthWrite: false,
    }));
    this.fronds.frustumCulled = false;
    this.fronds.renderOrder = 60;
    this.group.add(this.fronds);
    // Spores close to the lens: large faint discs toward the edges of the frame.
    this.bokeh = new GlowField(10, { size: 1, map: bokehTexture(), flash: 0.5, swell: 0, flicker: 0.3, kick: this.kick, depthTest: false, renderOrder: 55 });
    this.group.add(this.bokeh);
    this._seed = rand(7);
    this._spores = Array.from({ length: 10 }, (_, i) => ({ side: i % 2 ? 1 : -1, u: 0.5 + this._seed() * 0.55, v: this._seed() * 1.9 - 0.95, z: 4.6 + this._seed() * 2.2, size: 0.07 + this._seed() * 0.1, tint: this._seed() }));
  }

  setPalette(p) {
    const g = p.glow ?? 1, u = this.u;
    this.palette = p;
    u.uPri.value.set(p.primary).multiplyScalar(g);
    u.uSec.value.set(p.secondary).multiplyScalar(g);
    u.uAcc.value.set(p.accent).multiplyScalar(g);
    const s = this.ribMat.userData.skin;
    this.ribMat.color.set(p.shell ?? '#142c31').multiplyScalar(1.6).addScalar(0.02);
    s.glowColor.value.copy(u.uPri.value).lerp(u.uAcc.value, 0.2);
    s.rimColor.value.copy(u.uPri.value);
    this.crystalMat.color.copy(u.uPri.value).multiplyScalar(0.5);
    this.crystalMat.emissive.copy(u.uPri.value).lerp(u.uAcc.value, 0.25);
    this.runes.material.uniforms.uColor.value.copy(u.uSec.value).lerp(u.uAcc.value, 0.3);
    BAYS.forEach((b, i) => this.lights.set(i, [0, b.top - 0.4 - i * 0.12, b.z - 0.1], u.uSec.value, { size: 1.5 + i * 0.25, delay: 0.25 + i * 0.16, level: 0.22 }));
    CLUSTERS.forEach((k, i) => this.lights.set(BAYS.length + i, [k.x, FLOOR_Y + k.h * 0.55, k.z + 0.3], u.uPri.value, { size: 2.2 + k.h, delay: 0.05 + i * 0.03, level: 0.1 }));
    if (this.bokeh) this._placeSpores();
  }

  // Spores are placed against the frame: toward its sides, wherever the screen shape puts them.
  _placeSpores() {
    const cam = this._camera, u = this.u;
    if (!cam) return;
    const tan = Math.tan(THREE.MathUtils.degToRad(cam.fov / 2));
    this._spores.forEach((s, i) => {
      const dist = Math.max(1.5, cam.position.z - s.z), hh = dist * tan, hw = hh * cam.aspect;
      const color = s.tint > 0.6 ? u.uAcc.value : u.uPri.value;
      this.bokeh.set(i, [cam.position.x + s.side * s.u * hw, cam.position.y - 0.13 * dist / 9.6 + s.v * hh, s.z], color, { size: s.size * dist / 4, delay: s.tint * 0.2, level: 0.02 + s.tint * 0.025 });
    });
  }

  setView(view) {
    const a = view.aspect;
    this.u.uShape.value.set(smooth(1.9, 3.4, a), smooth(1.3, 0.62, a));
    this.aisles.visible = a > 2.05;
    this._camera = view.camera;
    if (this.fronds) { this.frondU.uView.value.x = a; this._placeSpores(); }
  }

  // Every ring is its own: a new one takes a free slot of the pool (or, at a tempo that outruns
  // the pool, the ring that has all but faded), never one that is still travelling in view.
  _ring(strength, radius) {
    let ring = this.rings[0];
    for (let i = 0; i < this.rings.length; i++) {
      const r = this.rings[i];
      if (r.y <= 0.001) { ring = r; break; }
      if (r.y < ring.y) ring = r;
    }
    ring.set(radius, strength);
  }

  update(dt, t, audio, perf, kick) {
    const dim = perf.dim, u = this.u;
    u.uTime.value = t; u.uDim.value = dim; u.uFlash.value = kick.flash + audio.drop * 0.5;
    // A new ring per kick, and a second one as each phrase turns over.
    const kt = kick._t[0];
    if (kt !== this._lastKick && t - kt < 0.1 && perf.sleep < 0.5) this._ring(Math.min(1.3, kick._a[0]) * (0.6 + audio.bass * 0.5), 1.4);
    if (perf.phrase && perf.sleep < 0.5) this._ring(1.1, 0.5);
    this._lastKick = kt;
    for (let i = 0; i < this.rings.length; i++) {
      const ring = this.rings[i];
      if (ring.y <= 0.001) continue;
      ring.x += dt * (4.6 + ring.x * 0.2);
      ring.y *= Math.exp(-dt * 1.5);
      if (ring.x > 34 || ring.y < 0.01) ring.y = 0;
    }
    const s = this.ribMat.userData.skin;
    s.time.value = t;
    s.glow.value = (0.12 + audio.mid * 0.12 + kick.flash * 0.12 + perf.wake * 0.5) * dim;
    s.rim.value = (0.22 + audio.bass * 0.2 + kick.flash * 0.25) * dim;
    this.crystalMat.emissiveIntensity = (0.16 + audio.high * 0.16 + kick.at(t, 0.05) * 0.75) * dim;
    this.lights.update(t, dim);
    this.runes.material.uniforms.uOpacity.value = dim;
    this.back.position.x = -perf.look.x * 0.5;
    if (this.fronds) {
      const v = this.frondU.uView.value;
      v.y = t; v.z = dim; v.w = kick.flash;
      this.frondU.uShift.value.set(perf.look.x * 0.03, -perf.look.y * 0.012);
      this.bokeh.update(t, dim);
      this.bokeh.position.set(Math.sin(t * 0.07) * 0.2 - perf.look.x * 0.12, Math.cos(t * 0.05) * 0.12, 0);
    }
  }
}
