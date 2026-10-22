import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { glowTexture } from '../../core/glow.js';

// Distant pagodas [x, z, scale], built in world.js; the outer pairs only show on wider screens.
export const PAGODAS = [[-5.6, -8.5, 1.1], [6.2, -9.5, 1.25], [-2.8, -11, 0.9], [3.4, -12, 0.8], [-12.5, -12.5, 1.25], [13.2, -13.5, 1.35], [-19.5, -15, 1.45], [20, -16, 1.5]];

// The wider shrine precinct, all instanced (a handful of draw calls):
//   - senbon torii: two tunnels of vermilion gates receding behind the great torii; on every kick a
//     wave of light runs down each tunnel, gate by gate, into the distance;
//   - a small paper lantern hangs under every tunnel gate, and stone path lanterns line the tunnels;
//   - dark bamboo groves crowd the far edges of the precinct;
//   - hitodama: pale spirit flames with trailing wisps drift through the shrine and flare on beats.

const GROUND = -1.71;
const rand = (seed) => { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296); };

// Per-instance emissive gain, so each gate in a tunnel can light up on its own.
function instanceGlow(material, attribute = 'aGlow') {
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nattribute float ${attribute};\nvarying float vInstGlow;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\nvInstGlow = ${attribute};`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vInstGlow;')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance *= vInstGlow;');
  };
  material.customProgramCacheKey = () => `oni-instance-glow-${attribute}`;
  return material;
}

function box(w, h, d, x, y, z) { return new THREE.BoxGeometry(w, h, d).translate(x, y, z); }
function cyl(rt, rb, h, x, y, z, seg = 10) { return new THREE.CylinderGeometry(rt, rb, h, seg).translate(x, y, z); }

const WISP_VERT = /* glsl */ `
  attribute float aSize;
  attribute float aHeat;
  uniform float uScale;
  varying float vHeat;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = uScale * aSize / max(1.0, -mv.z);
    vHeat = aHeat;
  }
`;
const WISP_FRAG = /* glsl */ `
  uniform vec3 uCore, uEdge;
  varying float vHeat;
  void main() {
    vec2 p = gl_PointCoord - 0.5;
    p.y *= 0.8;
    float d = length(p);
    float core = exp(-d * d * 60.0);
    float halo = exp(-d * 7.0) * 0.35;
    float edge = 1.0 - smoothstep(0.35, 0.5, d);
    vec3 c = (mix(uEdge, uCore, core) * (core + halo)) * vHeat * edge;
    gl_FragColor = vec4(c, 1.0);
  }
`;

export class Precinct {
  constructor(parent, quality = {}) {
    this.group = new THREE.Group();
    parent.add(this.group);
    this.color = new THREE.Color();
    this.warm = new THREE.Color(0xeeb06b);
    this.spirit = new THREE.Color(0x58eee7);
    this.spiritEdge = new THREE.Color(0x2a6cff);
    this._tunnels();
    this._lanterns();
    this._bamboo();
    this._wisps(quality.dust ?? 700);
    this._skyLanterns();
    this._eaves();
  }

  // Sky lanterns drift up from the far precinct into the night, swaying as they climb. They
  // spread wide enough to fill ultrawide screens.
  _skyLanterns() {
    const r = rand(4242), n = 72;
    this.sky = Array.from({ length: n }, (_, i) => ({
      x: (r() - 0.5) * (i < 46 ? 30 : 60), z: -9 - r() * 14, y0: r() * 12, sp: 0.12 + r() * 0.14, sway: r() * 6.28, s: 0.7 + r() * 0.6, delay: 0.1 + r() * 0.4,
    }));
    const geo = new THREE.CylinderGeometry(0.11, 0.085, 0.2, 8, 1);
    this.skyMat = new THREE.MeshBasicMaterial({ toneMapped: false, fog: false });
    this.skyMesh = new THREE.InstancedMesh(geo, this.skyMat, n);
    this.skyMesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3);
    this.skyHalo = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), this.haloMat, n);
    this.skyHalo.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3);
    this.skyHalo.renderOrder = 3;
    this.skyMesh.frustumCulled = this.skyHalo.frustumCulled = false;
    this.group.add(this.skyMesh, this.skyHalo);
  }

  // Small lanterns hang under the corners of every pagoda tier (pagodas are built in world.js).
  _eaves() {
    const spots = [];
    for (const [px, pz, ps] of PAGODAS) {
      for (let i = 0; i < 4; i++) {
        const y = 0.6 + i * 1.05, w = 1.5 - i * 0.22, c = 0.52 * w;
        for (const [cx, cz] of [[-1, 1], [1, 1], [-1, -1], [1, -1]]) {
          if (cz < 0 && Math.abs(px) < 4) continue;
          spots.push({ x: px + cx * c * ps, y: -1.7 + (y + 0.36) * ps, z: pz + cz * c * ps, s: 0.07 * ps, k: i });
        }
      }
    }
    this.eaveData = spots;
    this.eaves = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 10, 8).scale(1, 1.3, 1), new THREE.MeshBasicMaterial({ toneMapped: false }), spots.length);
    this.eaves.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(spots.length * 3), 3);
    const d = new THREE.Object3D();
    spots.forEach((p, i) => { d.position.set(p.x, p.y, p.z); d.scale.setScalar(p.s); d.updateMatrix(); this.eaves.setMatrixAt(i, d.matrix); });
    this.group.add(this.eaves);
  }

  _tunnels() {
    // One gate, merged once: two tapered pillars, a black kasagi with upturned ends, the nuki
    // beam and the gakuzuka strut. The gates are instanced along two receding paths.
    const red = [], black = [];
    for (const x of [-0.95, 0.95]) {
      red.push(cyl(0.1, 0.13, 4.0, x, 1.95, 0, 12));
      black.push(cyl(0.15, 0.17, 0.24, x, 0.02, 0, 12));
    }
    red.push(box(2.6, 0.13, 0.22, 0, 3.42, 0));
    red.push(box(2.66, 0.12, 0.24, 0, 3.78, 0));
    red.push(box(0.16, 0.36, 0.14, 0, 3.6, 0));
    const kasagi = new THREE.BoxGeometry(3.05, 0.17, 0.3, 12, 1, 1);
    const kp = kasagi.attributes.position;
    for (let i = 0; i < kp.count; i++) { const x = kp.getX(i) / 1.525; kp.setY(i, kp.getY(i) + 0.12 * x * x * x * x); }
    kasagi.computeVertexNormals();
    black.push(kasagi.translate(0, 3.98, 0));
    const redGeo = mergeGeometries(red), blackGeo = mergeGeometries(black);
    red.concat(black).forEach((g) => g.dispose());

    this.gates = [];
    const perSide = 14;
    for (const side of [-1, 1]) for (let k = 0; k < perSide; k++) {
      // The path leaves the great torii and bends outward, so the tunnel sweeps toward the
      // edges of the frame instead of hiding behind the first gate.
      const z = -4.75 - k * 0.8, x = side * (3.78 + 0.06 * k + 0.034 * k * k);
      this.gates.push({ x, z, side, k, ry: Math.atan2(-side * (0.06 + 0.068 * k), 0.8) });
    }
    const n = this.gates.length;
    this.gateGlow = new THREE.InstancedBufferAttribute(new Float32Array(n).fill(1), 1);
    redGeo.setAttribute('aGlow', this.gateGlow);
    blackGeo.setAttribute('aGlow', this.gateGlow);
    this.redMat = instanceGlow(new THREE.MeshStandardMaterial({ color: 0x8a1418, emissive: 0x6a0c0e, emissiveIntensity: 1, roughness: 0.45, metalness: 0.08 }));
    this.blackMat = instanceGlow(new THREE.MeshStandardMaterial({ color: 0x120a0b, emissive: 0x240808, emissiveIntensity: 1, roughness: 0.4, metalness: 0.2 }));
    this.redGates = new THREE.InstancedMesh(redGeo, this.redMat, n);
    this.blackGates = new THREE.InstancedMesh(blackGeo, this.blackMat, n);
    const d = new THREE.Object3D();
    this.gates.forEach((g, i) => {
      d.position.set(g.x, GROUND + 0.05, g.z); d.rotation.set(0, g.ry, 0); d.scale.setScalar(1 - g.k * 0.012); d.updateMatrix();
      this.redGates.setMatrixAt(i, d.matrix); this.blackGates.setMatrixAt(i, d.matrix);
    });
    this.group.add(this.redGates, this.blackGates);
  }

  _lanterns() {
    const d = new THREE.Object3D();
    // A small hanging paper lantern under the nuki of every tunnel gate.
    const paper = new THREE.SphereGeometry(0.16, 14, 10).scale(1, 1.35, 1);
    this.paperMat = new THREE.MeshBasicMaterial({ toneMapped: false });
    this.hanging = new THREE.InstancedMesh(paper, this.paperMat, this.gates.length);
    this.hanging.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(this.gates.length * 3), 3);
    this.gates.forEach((g, i) => {
      d.position.set(g.x, GROUND + 2.85, g.z); d.rotation.set(0, g.ry, 0); d.scale.setScalar(1); d.updateMatrix();
      this.hanging.setMatrixAt(i, d.matrix);
    });
    this.group.add(this.hanging);
    // Their soft halos, one instanced additive sprite each.
    this.haloMat = new THREE.MeshBasicMaterial({ map: glowTexture(), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false, fog: false });
    this.halos = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), this.haloMat, this.gates.length * 2);
    this.halos.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(this.gates.length * 6), 3);
    this.halos.renderOrder = 3;
    // Stone path lanterns stand inside the tunnels, every other gate, on alternating sides.
    const stone = [
      box(0.34, 0.07, 0.34, 0, 0.035, 0), cyl(0.07, 0.1, 0.5, 0, 0.32, 0, 8), box(0.3, 0.06, 0.3, 0, 0.6, 0),
      box(0.04, 0.2, 0.04, -0.11, 0.73, -0.11), box(0.04, 0.2, 0.04, 0.11, 0.73, -0.11), box(0.04, 0.2, 0.04, -0.11, 0.73, 0.11), box(0.04, 0.2, 0.04, 0.11, 0.73, 0.11),
      cyl(0.06, 0.27, 0.16, 0, 0.91, 0, 4).rotateY(Math.PI / 4), cyl(0, 0.05, 0.09, 0, 1.03, 0, 6),
    ];
    const stoneGeo = mergeGeometries(stone);
    stone.forEach((g) => g.dispose());
    this.stoneMat = new THREE.MeshStandardMaterial({ color: 0x1b242b, roughness: 0.93, metalness: 0.03 });
    this.paths = this.gates.filter((g) => g.k % 2 === 0).map((g, i) => ({ g, x: g.x - g.side * (i % 2 ? 0.62 : -0.62) + g.side * 0.0, z: g.z - 0.39 }));
    this.stones = new THREE.InstancedMesh(stoneGeo, this.stoneMat, this.paths.length);
    this.windowMat = new THREE.MeshBasicMaterial({ toneMapped: false });
    this.windows = new THREE.InstancedMesh(new THREE.BoxGeometry(0.17, 0.15, 0.17), this.windowMat, this.paths.length);
    this.windows.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(this.paths.length * 3), 3);
    this.paths.forEach((p, i) => {
      d.position.set(p.x, GROUND, p.z); d.rotation.set(0, p.g.ry, 0); d.scale.setScalar(1.15); d.updateMatrix();
      this.stones.setMatrixAt(i, d.matrix);
      d.position.y = GROUND + 0.73 * 1.15; d.updateMatrix();
      this.windows.setMatrixAt(i, d.matrix);
    });
    this.group.add(this.stones, this.windows, this.halos);
  }

  _bamboo() {
    // Dark bamboo crowding the far edges: segmented culms with a few leaf sprays.
    const r = rand(311);
    const culms = [], leaves = [];
    for (const side of [-1, 1]) for (let i = 0; i < 26; i++) {
      const x = side * (6.2 + r() * 4.5), z = -6 - r() * 9, h = 7 + r() * 5, rad = 0.05 + r() * 0.05;
      const lean = (r() - 0.5) * 0.12 - side * 0.04;
      culms.push({ x, z, h, rad, lean });
      for (let k = 0; k < 4; k++) leaves.push({ x: x + lean * h * (0.55 + k * 0.12) + (r() - 0.5) * 0.6, y: GROUND + h * (0.55 + k * 0.12), z: z + (r() - 0.5) * 0.4, s: 0.5 + r() * 0.5, a: r() * Math.PI * 2 });
    }
    // The grove carries on past the edges of a 16:9 frame, for wider screens.
    for (const side of [-1, 1]) for (let i = 0; i < 34; i++) {
      const x = side * (10.7 + r() * 14), z = -7 - r() * 10, h = 8 + r() * 6, rad = 0.05 + r() * 0.06;
      const lean = (r() - 0.5) * 0.12 - side * 0.04;
      culms.push({ x, z, h, rad, lean });
      for (let k = 0; k < 4; k++) leaves.push({ x: x + lean * h * (0.55 + k * 0.12) + (r() - 0.5) * 0.6, y: GROUND + h * (0.55 + k * 0.12), z: z + (r() - 0.5) * 0.4, s: 0.5 + r() * 0.5, a: r() * Math.PI * 2 });
    }
    const seg = new THREE.CylinderGeometry(1, 1, 1, 6, 6);
    const p = seg.attributes.position;
    for (let i = 0; i < p.count; i++) {
      // Nodes: a slight swelling every sixth of the culm.
      const y = p.getY(i) + 0.5, node = Math.abs(y * 6 - Math.round(y * 6)) < 0.04 ? 1.18 : 1;
      p.setX(i, p.getX(i) * node); p.setZ(i, p.getZ(i) * node);
    }
    seg.translate(0, 0.5, 0);
    this.bambooMat = new THREE.MeshStandardMaterial({ color: 0x0f1a14, roughness: 0.6, metalness: 0.05 });
    this.culms = new THREE.InstancedMesh(seg, this.bambooMat, culms.length);
    const d = new THREE.Object3D();
    culms.forEach((c, i) => {
      d.position.set(c.x, GROUND, c.z); d.rotation.set(0, 0, c.lean); d.scale.set(c.rad, c.h, c.rad); d.updateMatrix();
      this.culms.setMatrixAt(i, d.matrix);
    });
    // Leaf sprays: a fan of narrow blades in one geometry.
    const blades = [];
    for (let k = 0; k < 7; k++) {
      const b = new THREE.PlaneGeometry(0.06, 0.55).translate(0, 0.27, 0);
      b.rotateZ(-1.1 + k * 0.36 + (k % 2) * 0.1); b.rotateY(k * 0.5);
      blades.push(b);
    }
    const spray = mergeGeometries(blades);
    blades.forEach((g) => g.dispose());
    this.leafMat = new THREE.MeshStandardMaterial({ color: 0x0c1610, roughness: 0.8, side: THREE.DoubleSide });
    this.sprays = new THREE.InstancedMesh(spray, this.leafMat, leaves.length);
    leaves.forEach((l, i) => {
      d.position.set(l.x, l.y, l.z); d.rotation.set(0, l.a, 0.3); d.scale.setScalar(l.s); d.updateMatrix();
      this.sprays.setMatrixAt(i, d.matrix);
    });
    this.group.add(this.culms, this.sprays);
  }

  _wisps(budget) {
    const count = budget > 300 ? 16 : 8, trail = 9;
    const r = rand(77);
    this.wispData = Array.from({ length: count }, (_, i) => ({
      cx: (i % 2 ? 1 : -1) * (1.6 + r() * 3.2), cy: 0.2 + r() * 2.6, cz: -1.6 - r() * 5.5,
      rx: 0.4 + r() * 0.7, ry: 0.25 + r() * 0.4, sp: 0.18 + r() * 0.22, ph: r() * Math.PI * 2, size: 0.8 + r() * 0.6, delay: r() * 0.25,
    }));
    this.trail = trail;
    const n = count * trail;
    this.wispPos = new Float32Array(n * 3);
    this.wispSize = new Float32Array(n);
    this.wispHeat = new Float32Array(n);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.wispPos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aSize', new THREE.BufferAttribute(this.wispSize, 1));
    geo.setAttribute('aHeat', new THREE.BufferAttribute(this.wispHeat, 1).setUsage(THREE.DynamicDrawUsage));
    for (let i = 0; i < count; i++) for (let k = 0; k < trail; k++) this.wispSize[i * trail + k] = this.wispData[i].size * (1 - k / trail * 0.75);
    this.wispU = { uScale: { value: 160 }, uCore: { value: new THREE.Color() }, uEdge: { value: new THREE.Color() } };
    this.wisps = new THREE.Points(geo, new THREE.ShaderMaterial({
      vertexShader: WISP_VERT, fragmentShader: WISP_FRAG, uniforms: this.wispU,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
    }));
    this.wisps.frustumCulled = false;
    this.group.add(this.wisps);
  }

  setPalette(p) {
    const g = p.glow ?? 1;
    this.warm.set(p.lantern || '#eeb06b').multiplyScalar(0.8 * g);
    this.spirit.set(p.primary).multiplyScalar(g);
    this.spiritEdge.set(p.primary).lerp(new THREE.Color(p.secondary), 0.5).multiplyScalar(0.6 * g);
    this.wispU.uCore.value.copy(this.spirit).lerp(new THREE.Color(1, 1, 1), 0.35);
    this.wispU.uEdge.value.copy(this.spiritEdge);
    this.redMat.color.set(p.torii || '#64121a');
    this.redMat.emissive.set(p.torii || '#64121a').multiplyScalar(0.4);
  }

  setPixelScale(h) { this.wispU.uScale.value = 160 * h / 1080; }

  update(dt, t, audio, perf, kick, camera) {
    const dim = perf.dim, w = this.warm, d = this._d ??= new THREE.Object3D();
    // A light wave runs down each tunnel on every kick: gate k lights k × 55 ms after the first.
    for (let i = 0; i < this.gates.length; i++) {
      const g = this.gates[i], f = kick.at(t, 0.04 + g.k * 0.055);
      const fade = 1 - g.k * 0.045;
      this.gateGlow.setX(i, (0.35 + f * 1.6 + audio.bass * 0.15) * dim * fade);
      this.color.copy(w).multiplyScalar((0.5 + f * 1.5 + audio.bass * 0.1) * dim * fade);
      this.hanging.setColorAt(i, this.color);
    }
    this.gateGlow.needsUpdate = true;
    this.hanging.instanceColor.needsUpdate = true;
    // Halos face the camera: one at each hanging lantern, one at each path lantern.
    const q = camera ? camera.quaternion : null;
    for (let i = 0; i < this.gates.length; i++) {
      const g = this.gates[i], f = kick.at(t, 0.04 + g.k * 0.055), fade = 1 - g.k * 0.045;
      d.position.set(g.x, GROUND + 2.85, g.z + 0.05); if (q) d.quaternion.copy(q); d.scale.setScalar(0.95 + f * 0.35); d.updateMatrix();
      this.halos.setMatrixAt(i, d.matrix);
      this.color.copy(w).multiplyScalar((0.12 + f * 0.45) * dim * fade);
      this.halos.setColorAt(i, this.color);
    }
    for (let i = 0; i < this.paths.length; i++) {
      const p = this.paths[i], f = kick.at(t, 0.06 + p.g.k * 0.055), fade = 1 - p.g.k * 0.045;
      this.color.copy(w).multiplyScalar((0.45 + f * 1.4 + 0.05 * Math.sin(t * 9 + i)) * dim * fade);
      this.windows.setColorAt(i, this.color);
      const j = this.gates.length + i;
      d.position.set(p.x, GROUND + 0.84, p.z + 0.1); if (q) d.quaternion.copy(q); d.scale.setScalar(0.8 + f * 0.3); d.updateMatrix();
      this.halos.setMatrixAt(j, d.matrix);
      this.color.copy(w).multiplyScalar((0.1 + f * 0.4) * dim * fade);
      this.halos.setColorAt(j, this.color);
    }
    for (let j = this.gates.length + this.paths.length; j < this.halos.count; j++) { d.scale.setScalar(0); d.updateMatrix(); this.halos.setMatrixAt(j, d.matrix); }
    this.windows.instanceColor.needsUpdate = true;
    this.halos.instanceMatrix.needsUpdate = true;
    this.halos.instanceColor.needsUpdate = true;
    // Hitodama: each spirit flame loops on its own slow figure-eight; its trail is its own past path.
    const P = this.wispPos, H = this.wispHeat, T = this.trail;
    for (let i = 0; i < this.wispData.length; i++) {
      const s = this.wispData[i], f = kick.at(t, s.delay);
      const heat = (0.32 + f * 0.9 + audio.high * 0.15 + perf.wake * 0.8) * dim;
      for (let k = 0; k < T; k++) {
        const tt = (t - k * 0.07) * s.sp + s.ph, o = (i * T + k) * 3;
        P[o] = s.cx + Math.sin(tt) * s.rx;
        P[o + 1] = s.cy + Math.sin(tt * 2) * s.ry + Math.sin(t * 2.3 + s.ph) * 0.03 + k * 0.035;
        P[o + 2] = s.cz + Math.cos(tt) * s.rx * 0.6;
        H[i * T + k] = heat * (1 - k / T) * (1 - k / T);
      }
    }
    this.wisps.geometry.attributes.position.needsUpdate = true;
    this.wisps.geometry.attributes.aHeat.needsUpdate = true;
    // Sky lanterns rise and wrap; each flickers and answers the kick a little after the precinct.
    for (let i = 0; i < this.sky.length; i++) {
      const l = this.sky[i];
      const y = -0.5 + ((l.y0 + t * l.sp) % 12);
      const fadeIn = Math.min(1, (y + 0.5) / 1.5) * Math.min(1, (11.5 - y) / 2.5);
      d.position.set(l.x + Math.sin(t * 0.3 + l.sway) * 0.4, y, l.z); d.quaternion.identity(); d.rotation.set(0, 0, Math.sin(t * 0.5 + l.sway) * 0.08); d.scale.setScalar(l.s); d.updateMatrix();
      this.skyMesh.setMatrixAt(i, d.matrix);
      const f = kick.at(t, l.delay), b = (0.55 + f * 0.9 + 0.12 * Math.sin(t * 7 + i * 3)) * dim * fadeIn;
      this.color.copy(w).multiplyScalar(b);
      this.skyMesh.setColorAt(i, this.color);
      if (q) d.quaternion.copy(q); d.scale.setScalar(l.s * (1.1 + f * 0.3)); d.updateMatrix();
      this.skyHalo.setMatrixAt(i, d.matrix);
      this.color.copy(w).multiplyScalar(b * 0.22);
      this.skyHalo.setColorAt(i, this.color);
    }
    this.skyMesh.instanceMatrix.needsUpdate = this.skyMesh.instanceColor.needsUpdate = true;
    this.skyHalo.instanceMatrix.needsUpdate = this.skyHalo.instanceColor.needsUpdate = true;
    for (let i = 0; i < this.eaveData.length; i++) {
      const e = this.eaveData[i], f = kick.at(t, 0.18 + e.k * 0.05);
      this.color.copy(w).multiplyScalar((0.55 + f * 1.2) * dim);
      this.eaves.setColorAt(i, this.color);
    }
    this.eaves.instanceColor.needsUpdate = true;
  }

  debug(flags) {
    if (flags.has('nodust')) this.wisps.visible = false;
  }
}
