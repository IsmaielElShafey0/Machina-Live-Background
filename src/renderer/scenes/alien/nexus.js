import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { NOISE, backdrop } from '../../core/backdrop.js';
import { glowSprite } from '../../core/glow.js';

// The resonance chamber as a biomechanical cathedral: bundled organic ribs arching overhead,
// a shaft of light behind the envoy, crystals hanging at the walls, mist, and a black mirror
// floor marked with glowing rings. Kick response: vein lines along the ribs light up layer by
// layer (front to back), crystals flare, a ring of light runs out across the floor.

export const FLOOR_Y = -1.2;

const COMMON = /* glsl */ `
uniform float uTime, uDim, uFlash;
uniform vec3 uPri, uSec, uAcc;
varying vec3 vL;
${NOISE}`;

// Far wall: dark gradient, a tall light shaft, distant receding pointed arches and specks.
const BACK = /* glsl */ `${COMMON}
float archEdge(vec2 p, float w, float h){
  // distance to the outline of a pointed arch of half-width w and apex height h (springing at 0)
  float spring = h - w * 1.73;
  vec2 q = vec2(abs(p.x), p.y);
  float side = q.y < spring ? abs(q.x - w) : abs(length(q - vec2(-w, spring)) - 2. * w);
  return side;
}
void main(){
  vec2 p = vL.xy;
  vec3 col = mix(vec3(.002, .008, .01), vec3(.004, .016, .02), smoothstep(-2., 10., p.y));
  // Deep space beyond the vault: a slow nebula in the upper corners, away from the envoy's head.
  vec2 np = p * vec2(.07, .09) + vec2(uTime * .002, 0.);
  float neb = fbm(np + fbm(np * 1.7 + 3.1) * .8);
  float side = smoothstep(4., 16., abs(p.x)) * smoothstep(2., 11., p.y);
  col += mix(uPri, uSec, smoothstep(.35, .75, fbm(np * 2.3 + 7.))) * pow(max(0., neb - .35), 1.6) * .55 * side;
  col += uAcc * step(.997, h21(floor(p * 9.))) * side * .6;
  // A ringed gas giant hangs in the upper left, mostly in shadow.
  vec2 gp = p - vec2(-13.5, 10.5);
  float gr = length(gp);
  float body = smoothstep(5.2, 5.1, gr);
  float lit = clamp(dot(normalize(vec3(gp, sqrt(max(0., 27. - gr * gr)))), normalize(vec3(.8, -.3, .5))), 0., 1.);
  float bands = .6 + .4 * sin(gp.y * 3.1 + fbm(gp * .6) * 3.);
  col = mix(col, mix(uSec, uPri, .45) * (.012 + .34 * pow(lit, 1.5) * bands), body);
  col += mix(uPri, uAcc, .4) * exp(-abs(gr - 5.15) * 4.) * (.03 + .14 * smoothstep(-.2, .8, gp.x / 5.2 - gp.y / 9.));
  vec2 rp = vec2(gp.x * .94 + gp.y * .34, (-gp.x * .34 + gp.y * .94) * 4.2);
  float ringR = length(rp);
  float ring = smoothstep(.25, 0., abs(ringR - 7.6)) * .5 + smoothstep(.4, 0., abs(ringR - 8.6)) * .3;
  float front = step(0., rp.y) + (1. - body);
  col += mix(uAcc, uPri, .5) * ring * .09 * min(1., front);
  // Light shaft behind the envoy.
  float shaft = exp(-pow(p.x / (.9 + max(p.y, 0.) * .05), 2.)) * smoothstep(-3., 2., p.y);
  col += uPri * .18 * shaft * (.75 + .25 * vnoise(vec2(p.x * 3., p.y * .3 - uTime * .3))) * (1. + uFlash * .6);
  col += uPri * .05 * exp(-abs(p.x) * .25);
  // Receding arches of the far nave, each a little smaller and dimmer.
  for (int i = 0; i < 5; i++) {
    float k = float(i);
    float w = 9.5 - k * 1.5, h = 15. - k * 1.9;
    float e = archEdge(vec2(p.x, p.y + 1.5), w, h);
    float line = smoothstep(.09 + k * .02, 0., e) * (.5 - k * .08);
    vec3 c = mix(uPri, uSec, step(2.5, k) * .8);
    col += c * line * .1 * (1. + uFlash * .8 * step(k, 1.5));
    col += uPri * .012 * smoothstep(.9, 0., e);
  }
  // Mist pooled on the floor line, matching the floor's far fog.
  col += (uPri * .03 + vec3(.004, .01, .012)) * exp(-abs(p.y + .6) * .55);
  float speck = step(.993, h21(floor(p * 5.))) * smoothstep(.15, 0., length(fract(p * 5.) - .5));
  col += uAcc * speck * .5;
  gl_FragColor = vec4(col * uDim, 1.);
}`;

// Black mirror floor with concentric light rings and a kick ring that runs outward.
const FLOOR = /* glsl */ `${COMMON}
#define RINGS 10
uniform vec2 uRings[RINGS];  // travelling kick rings: x radius, y strength (each lives on its own)
uniform vec2 uCrystal;   // x positions of the wall crystals (mirrored)
void main(){
  float x = vL.x, z = -vL.y;
  vec2 c = vec2(x, (z + 3.2) * 1.0);
  float r = length(c);
  vec3 col = vec3(.004, .01, .012);
  // Static rings, slowly breathing, brighter near the envoy.
  for (int i = 0; i < 5; i++) {
    float k = float(i), R = 2.1 + k * 1.45 + sin(uTime * .4 + k) * .04;
    float w = .025 + k * .006;
    float ring = smoothstep(w, 0., abs(r - R));
    float dash = .55 + .45 * step(.4, fract(atan(c.y, c.x) * (6. + k * 3.) / 6.2832 + uTime * .02 * (mod(k, 2.) - .5)));
    col += mix(uPri, uSec, mod(k, 2.) * .7) * ring * dash * (.9 - k * .12);
  }
  // Kick rings: every kick launches its own ring, and earlier rings keep travelling outward, so
  // a run of beats leaves a train of concentric waves instead of restarting one ring.
  for (int i = 0; i < RINGS; i++) {
    vec2 k = uRings[i];
    if (k.y <= 0.001) continue;
    float dr = r - k.x;
    float w = .07 + k.x * .012;
    col += mix(uPri, uAcc, .3) * smoothstep(w, 0., abs(dr)) * k.y * 1.5;
    col += mix(uPri, uSec, .5) * smoothstep(w * 3.5, 0., abs(dr + w * 2.2)) * k.y * .35;
    col += uPri * smoothstep(1.4, 0., abs(dr)) * k.y * .05;
  }
  // Living veins run through the deck and pulse outward with each kick.
  float vein = smoothstep(.07, .0, cellEdge(vec2(x, z) * .55 + vec2(3.7, 1.3)));
  float reach = smoothstep(2.0, 3.0, r) * smoothstep(26., 9., r);
  float travel = .5 + .5 * sin(r * 1.3 - uTime * 2.2);
  col += mix(uPri, uSec, .35) * vein * reach * (.05 + .1 * travel * (.4 + uFlash));
  // Mirror reflections: the light shaft and the wall crystals, smeared toward the viewer.
  float depth = clamp((-z - 2.) / 14., 0., 1.);
  col += uPri * .12 * exp(-x * x * .5) * (.5 + .5 * depth);
  for (int k = 0; k < 2; k++) {
    float cx = k == 0 ? -uCrystal.x : uCrystal.x;
    col += mix(uPri, vec3(.7, 1., 1.), .3) * .22 * exp(-pow((x - cx) * 2.2, 2.)) * smoothstep(-8., -3.5, z) * smoothstep(-1., -3.5, z) * (1. + uFlash * 1.5);
  }
  // Fog on the floor, thicker far away.
  col = mix(col, uPri * .03 + vec3(.004, .011, .013), smoothstep(6., 24., -z) * .9);
  col += uPri * .03 * (vnoise(vec2(x * .4 + uTime * .05, z * .5)) - .3) * smoothstep(3., 12., -z);
  gl_FragColor = vec4(col * uDim, 1.);
}`;

function bundleCurve(side, layer, strand) {
  // An organic rib rising from the floor at the wall and sweeping overhead into a pointed arch.
  const x0 = side * (4.4 + layer * 0.8 + strand * 0.22);
  const z = -4.6 - layer * 2.2 - strand * 0.12;
  const top = 6.1 + layer * 0.55;
  const pts = [];
  for (let j = 0; j <= 16; j++) {
    const t = j / 16;
    const x = x0 * (1 - Math.pow(t, 2.2)) + side * (0.25 + strand * 0.05) * Math.pow(t, 2.2);
    const y = FLOOR_Y + (top - FLOOR_Y) * Math.sin(t * Math.PI / 2) * (1 - 0.08 * Math.sin(t * Math.PI * 3 + strand));
    const bulge = Math.sin(t * Math.PI) * (0.35 + strand * 0.08);
    pts.push(new THREE.Vector3(x + side * bulge * 0.5, y, z + Math.sin(t * 5 + strand * 2 + layer) * 0.12));
  }
  return new THREE.CatmullRomCurve3(pts);
}

export class Nexus {
  constructor(scene) {
    this.group = new THREE.Group(); scene.add(this.group);
    const c = () => ({ value: new THREE.Color() });
    this.u = { uTime: { value: 0 }, uDim: { value: 1 }, uFlash: { value: 0 }, uPri: c(), uSec: c(), uAcc: c() };
    // Backdrop and floor are sized for 4:1 ultrawide and tall portrait screens.
    this.back = backdrop(BACK, { ...this.u }, { size: [106, 54], center: [0, 9], z: -34, order: -100, transparent: false });
    this.rings = Array.from({ length: 10 }, () => new THREE.Vector2(0, 0));
    this.floorU = { ...this.u, uRings: { value: this.rings }, uCrystal: { value: new THREE.Vector2(5.6, 0) } };
    this.floor = backdrop(FLOOR, this.floorU, { size: [100, 34], center: [0, 15], y: FLOOR_Y, ground: true, order: -90, transparent: false, depthWrite: true });
    this.group.add(this.back, this.floor);
    this._ribs();
    this._crystals();
    this._ringCursor = 0;
    this._lastKick = -1;
  }

  _ribs() {
    // Glossy black organic ribs, bundled in threes and fours, with a thin vein inlaid on each.
    this.ribMat = new THREE.MeshPhysicalMaterial({ color: 0x050b0d, roughness: 0.32, metalness: 0.35, clearcoat: 1, clearcoatRoughness: 0.25, envMapIntensity: 0.9 });
    this.veins = [];
    const ribGeos = [];
    for (let layer = 0; layer < 4; layer++) {
      const veinGeos = [];
      for (const side of [-1, 1]) {
        const strands = layer < 2 ? 4 : 3;
        for (let s = 0; s < strands; s++) {
          const curve = bundleCurve(side, layer, s);
          ribGeos.push(new THREE.TubeGeometry(curve, 56, 0.12 - s * 0.018 + (layer === 0 ? 0.02 : 0), 8, false));
          if (s === 1 || s === 3) {
            const vein = new THREE.CatmullRomCurve3(curve.getPoints(40).map((p) => new THREE.Vector3(p.x - side * 0.02, p.y, p.z + 0.11)));
            veinGeos.push(new THREE.TubeGeometry(vein, 56, 0.012, 4, false));
          }
        }
      }
      const mat = new THREE.MeshBasicMaterial({ toneMapped: false });
      const mesh = new THREE.Mesh(mergeGeometries(veinGeos), mat);
      this.group.add(mesh);
      this.veins.push({ mesh, mat, delay: layer * 0.07, role: layer % 2 ? 'secondary' : 'primary' });
    }
    this.ribs = new THREE.Mesh(mergeGeometries(ribGeos), this.ribMat);
    this.group.add(this.ribs);
  }

  _crystals() {
    this.crystalMat = new THREE.MeshPhysicalMaterial({ color: 0x2aa79c, roughness: 0.06, metalness: 0.35, clearcoat: 1, iridescence: 0.6, emissive: 0x2ee6d6, emissiveIntensity: 0.1, flatShading: true, envMapIntensity: 2.6 });
    this.crystals = [];
    const stalkMat = new THREE.MeshPhysicalMaterial({ color: 0x050b0d, roughness: 0.35, metalness: 0.4, clearcoat: 1 });
    for (const side of [-1, 1]) {
      const g = new THREE.Group(); g.position.set(side * 5.6, 2.1, -4.2); this.group.add(g);
      const main = new THREE.Mesh(new THREE.OctahedronGeometry(0.22, 0), this.crystalMat); main.scale.set(1, 3.2, 1); g.add(main);
      for (const [dx, dy, s] of [[-0.18, 0.32, 0.45], [0.16, 0.38, 0.38], [0.02, -0.55, 0.32]]) {
        const m = new THREE.Mesh(new THREE.OctahedronGeometry(0.22, 0), this.crystalMat); m.position.set(dx, dy, 0.05); m.scale.set(s, s * 2.6, s); m.rotation.z = dx * 1.5; g.add(m);
      }
      const stalk = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.03, 3.4, 6), stalkMat); stalk.position.y = 2.35; g.add(stalk);
      const halo = glowSprite(2.4, 5); halo.scale.y = 1.5; halo.position.z = 0.2; g.add(halo);
      const rake = new THREE.PointLight(0xbffaff, 3, 3.5, 2); rake.position.set(-side * 0.8, 0.8, 1.2); g.add(rake);
      this.crystals.push({ group: g, halo, side });
    }
  }

  setPalette(p) {
    const g = p.glow ?? 1;
    this.palette = p;
    this.u.uPri.value.set(p.primary).multiplyScalar(g);
    this.u.uSec.value.set(p.secondary).multiplyScalar(g);
    this.u.uAcc.value.set(p.accent).multiplyScalar(g);
    this.crystalMat.emissive.set(p.primary);
  }

  update(dt, t, audio, perf, kick) {
    const dim = perf.dim, u = this.u;
    u.uTime.value = t; u.uDim.value = dim; u.uFlash.value = kick.flash;
    // A new ring per kick; the pool is large enough that a ring fades out before it is reused.
    const kt = kick._t[0];
    if (kt !== this._lastKick && t - kt < 0.1 && perf.sleep < 0.5) {
      const ring = this.rings[this._ringCursor++ % this.rings.length];
      ring.set(1.4, Math.min(1.3, kick._a[0]) * (0.6 + audio.bass * 0.5));
    }
    this._lastKick = kt;
    for (const ring of this.rings) {
      if (ring.y <= 0.001) continue;
      ring.x += dt * (4.2 + ring.x * 0.18);
      ring.y *= Math.exp(-dt * 0.55);
      if (ring.x > 34 || ring.y < 0.01) ring.y = 0;
    }
    this.floorU.uDim.value = dim;
    for (const v of this.veins) v.mat.color.copy(u[v.role === 'primary' ? 'uPri' : 'uSec'].value).multiplyScalar((0.18 + audio.mid * 0.12 + kick.at(t, v.delay) * 1.4) * dim);
    this.crystalMat.emissiveIntensity = (0.08 + audio.high * 0.12 + kick.at(t, 0.04) * 0.65) * dim;
    for (const c of this.crystals) {
      c.group.rotation.z = Math.sin(t * 0.5 + c.side) * 0.03;
      c.halo.material.color.copy(u.uPri.value).multiplyScalar((0.07 + kick.at(t, 0.04) * 0.32) * dim);
    }
    this.back.position.x = -perf.look.x * 0.5;
  }
}
