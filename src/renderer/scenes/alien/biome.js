import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { GlowField } from '../../core/glow.js';
import { ribbon, ribbonMaterial } from '../../core/ribbon.js';
import { FLOOR_Y, BAYS, PILLARS, strandPoints } from './nexus.js';
import { tube, rand, smooth, TAU } from './organic.js';

// Living inhabitants of the resonance chamber, all procedural and cheap:
//   - void jellies drifting in the nave: translucent bells with radial canals, a lit heart and
//     trailing tentacles (ribbons, so they keep their weight at any resolution); they contract and
//     flare on kicks, in a ripple from the nearest to the farthest, and rise with a build. One
//     swims close to the lens;
//   - pod pillars: organic columns studded with luminous egg pods, each with a dark embryo inside,
//     that light from the deck to the top on each kick and breathe with the bass;
//   - lure tendrils hanging from the arches of the vault with glowing bulbs, swaying slowly.

const BELL_VERT = /* glsl */ `
  attribute vec4 aJelly;          // x phase, y size, z flash, w hue mix
  uniform float uTime;
  varying vec3 vPos;
  varying vec3 vN;
  varying vec3 vV;
  varying vec4 vJelly;
  void main() {
    vec3 p = position;
    float pulse = 0.5 + 0.5 * sin(uTime * 1.3 + aJelly.x * 6.0);
    // The bell swims: it squeezes and widens rhythmically, and contracts harder on a kick.
    float squeeze = pulse * 0.12 + aJelly.z * 0.18;
    p.xz *= 1.0 - squeeze * (1.0 - p.y);
    p.y *= 1.0 + squeeze * 0.6;
    vPos = position;
    vJelly = aJelly;
    vec4 mv = modelViewMatrix * instanceMatrix * vec4(p, 1.0);
    vN = normalize(normalMatrix * mat3(instanceMatrix) * normal);
    vV = -mv.xyz;
    gl_Position = projectionMatrix * mv;
  }
`;
const BELL_FRAG = /* glsl */ `
  uniform vec3 uA, uB, uC;
  uniform float uTime, uDim;
  varying vec3 vPos;
  varying vec3 vN;
  varying vec3 vV;
  varying vec4 vJelly;
  void main() {
    vec3 n = normalize(vN), v = normalize(vV);
    float fres = pow(1.0 - abs(dot(n, v)), 2.2);
    float a = atan(vPos.z, vPos.x);
    float canal = pow(0.5 + 0.5 * cos(a * 8.0), 18.0) * smoothstep(0.05, 0.9, 1.0 - vPos.y);
    // A thick scalloped margin and four gonads round the crown.
    float rim = smoothstep(0.26, 0.0, vPos.y) * (0.7 + 0.3 * cos(a * 16.0));
    float gonad = exp(-pow(length(vec2(vPos.x, vPos.z)) - 0.35, 2.0) * 60.0) * smoothstep(0.3, 0.8, vPos.y) * (0.6 + 0.4 * cos(a * 4.0));
    vec3 hue = mix(uA, uB, vJelly.w);
    vec3 c = hue * (fres * 0.55 + canal * 0.45 + rim * 0.6) + mix(hue, uC, 0.5) * gonad * 0.7;
    c *= 0.35 + vJelly.z * 1.6;
    float alpha = clamp(fres * 0.7 + canal * 0.4 + rim * 0.5 + gonad * 0.5, 0.0, 1.0);
    gl_FragColor = vec4(c * uDim * alpha, 1.0);
  }
`;

// Egg pods: a soft translucent skin lit from inside, with a dark embryo curled in the light.
const POD_VERT = /* glsl */ `
  attribute float aPod;           // per-pod brightness
  varying vec3 vN;
  varying vec3 vV;
  varying float vPod;
  varying vec3 vLocal;
  void main() {
    vLocal = position;
    vPod = aPod;
    vec4 mv = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
    vN = normalize(normalMatrix * mat3(instanceMatrix) * normal);
    vV = -mv.xyz;
    gl_Position = projectionMatrix * mv;
  }
`;
const POD_FRAG = /* glsl */ `
  uniform vec3 uA, uB;
  varying vec3 vN;
  varying vec3 vV;
  varying float vPod;
  varying vec3 vLocal;
  void main() {
    vec3 n = normalize(vN), v = normalize(vV);
    float facing = abs(dot(n, v));
    float core = pow(facing, 3.0);
    float membrane = pow(1.0 - facing, 2.5);
    float vein = pow(0.5 + 0.5 * sin(atan(vLocal.z, vLocal.x) * 5.0 + vLocal.y * 7.0), 12.0) * (1.0 - core);
    vec2 e = vLocal.xy * vec2(1.5, 1.15) - vec2(0.06, -0.12);
    float embryo = smoothstep(0.5, 0.22, length(e)) * smoothstep(0.08, 0.26, length(e - vec2(0.2, 0.16)));
    vec3 shell = vec3(0.006, 0.014, 0.016);
    vec3 c = shell + mix(mix(uB, uA, 0.6), uA, core) * (core * 0.6 * (1.0 - 0.8 * embryo) + membrane * 0.3 + vein * 0.25) * vPod;
    gl_FragColor = vec4(c, 1.0);
  }
`;

export class Biome {
  constructor(scene, quality = {}, kick) {
    this.kick = kick;
    this.fx = quality.fx ?? 2;
    this.group = new THREE.Group();
    scene.add(this.group);
    this.pal = { a: new THREE.Color(), b: new THREE.Color(), c: new THREE.Color() };
    this._spread = 1;
    this._lift = 0;
    this._color = new THREE.Color();
    this._dummy = new THREE.Object3D();
    this._jellies();
    this._pillars();
    this._tendrils();
  }

  _jellies() {
    const r = rand(91);
    const count = this.fx >= 2 ? 8 : this.fx >= 1 ? 6 : 4;
    this.jellies = [];
    for (let i = 0; i < count; i++) {
      const side = i % 2 ? 1 : -1;
      // The first swims close to the lens, to one side; the rest hang back in the nave.
      const base = i === 0 ? new THREE.Vector3(-3.75, 3.5, -3.3) : new THREE.Vector3(side * (3.3 + r() * 3.4), 3.3 + r() * 2.6, -6 - r() * 8);
      this.jellies.push({ base, size: i === 0 ? 0.58 : 0.3 + r() * 0.3, phase: r() * TAU, drift: 0.1 + r() * 0.12, hue: r(), wide: 0.5 + r(), rise: r(), delay: 0 });
    }
    this.jellies.forEach((j) => { j.delay = 0.05 + Math.abs(j.base.x) * 0.02 + (-j.base.z - 3) * 0.025; });
    // Bell: a dome open at the bottom (y 0 rim → 1 crown).
    const pts = [];
    for (let i = 0; i <= 14; i++) {
      const t = i / 14, a = t * Math.PI * 0.5;
      pts.push(new THREE.Vector2(Math.max(0.001, Math.cos(a) * (1 - 0.15 * Math.sin(t * Math.PI))), Math.sin(a) * 0.8 + (t < 0.08 ? -0.05 : 0)));
    }
    pts.reverse();
    const bell = new THREE.LatheGeometry(pts, 40);
    this.bellU = {
      uTime: { value: 0 }, uDim: { value: 1 },
      uA: { value: this.pal.a }, uB: { value: this.pal.b }, uC: { value: this.pal.c },
    };
    this.bellAttr = new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4);
    bell.setAttribute('aJelly', this.bellAttr);
    this.bells = new THREE.InstancedMesh(bell, new THREE.ShaderMaterial({
      vertexShader: BELL_VERT, fragmentShader: BELL_FRAG, uniforms: this.bellU,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    }), count);
    this.bells.frustumCulled = false;
    this.group.add(this.bells);
    // Tentacles: eight round the margin and two long oral arms per jelly, as ribbons that share one
    // material. Each kick's light runs down them from the bell to the tips.
    this.tentacleMat = ribbonMaterial({ width: 0.036, minPixels: 1.2, intensity: 0.4, soft: 0.5, kick: this.kick, flash: 1.1, kickDelay: 0.55 });
    this.trails = this.jellies.map((j, n) => {
      const lines = [];
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * TAU + n, rr = 0.55 + (k % 2) * 0.3, len = 0.7 + (k % 3) * 0.2, line = [];
        for (let s = 0; s <= 12; s++) {
          const t = (s / 12) * len;
          line.push([Math.cos(a) * rr + Math.sin(t * 5 + k) * 0.12 * t, 0.02 - t * 1.6, Math.sin(a) * rr + Math.cos(t * 4 + k) * 0.08 * t]);
        }
        lines.push(line);
      }
      for (let k = 0; k < 2; k++) {
        const line = [];
        for (let s = 0; s <= 16; s++) {
          const t = (s / 16) * 1.6;
          line.push([(k - 0.5) * 0.18 + Math.sin(t * 3 + k * 2) * 0.07 * t, 0.1 - t * 1.6, Math.cos(t * 2.5 + k) * 0.05 * t]);
        }
        lines.push(line);
      }
      const mesh = ribbon(lines, { material: this.tentacleMat, taper: [1, 0.25] });
      mesh.frustumCulled = false;
      this.group.add(mesh);
      return mesh;
    });
    // The lit heart of each bell.
    this.hearts = new GlowField(count, { size: 1, flash: 0.9, swell: 0.2, kick: this.kick });
    this.group.add(this.hearts);
  }

  _pillars() {
    // Clusters of organic columns at the edges of the nave (two more out in the side aisles of a
    // wide screen), each studded with egg pods.
    this.pillarMat = new THREE.MeshPhysicalMaterial({ color: 0x040a0c, roughness: 0.3, metalness: 0.35, clearcoat: 1, clearcoatRoughness: 0.22, envMapIntensity: 1.1 });
    const geos = [], pods = [];
    const r = rand(17);
    for (const { side, c, x: x0, z: z0 } of PILLARS) {
      const h = 3.2 + r() * 1.6 - c * 0.3, girth = 0.13 - c * 0.02;
      const pts = [];
      for (let i = 0; i <= 10; i++) {
        const t = i / 10;
        pts.push([x0 + side * Math.sin(t * 3.0 + c) * 0.18 - side * t * t * 0.35, FLOOR_Y - 0.05 + t * h, z0 + Math.cos(t * 2.3 + c) * 0.12]);
      }
      // Tapered toward the top, flared at the root.
      const radius = (t) => girth * (1.25 - 0.85 * t) * (1 + 0.6 * Math.exp(-t * 14));
      const column = tube(pts, { radius, segments: 40, sides: 10 });
      column.deleteAttribute('aTube');
      geos.push(column);
      const curve = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p)));
      // Pods cluster on the upper part, on the side facing the centre of the nave.
      const n = 6 + Math.floor(r() * 4);
      for (let k = 0; k < n; k++) {
        const t = 0.25 + r() * 0.7, q = curve.getPointAt(t), rad = radius(t);
        const a = (side > 0 ? Math.PI : 0) + (r() - 0.5) * 2.2;
        const s = 0.05 + r() * 0.06;
        pods.push({ pos: new THREE.Vector3(q.x + Math.cos(a) * (rad + s * 0.6), q.y, q.z + Math.sin(a) * (rad + s * 0.6) + 0.05), s, t, tilt: (r() - 0.5) * 0.8 });
      }
    }
    this.pillars = new THREE.Mesh(mergeGeometries(geos), this.pillarMat);
    for (const g of geos) g.dispose();
    this.group.add(this.pillars);
    const podGeo = new THREE.SphereGeometry(1, 16, 12);
    this.podAttr = new THREE.InstancedBufferAttribute(new Float32Array(pods.length), 1);
    podGeo.setAttribute('aPod', this.podAttr);
    this.podU = { uA: { value: this.pal.a }, uB: { value: this.pal.b } };
    this.pods = new THREE.InstancedMesh(podGeo, new THREE.ShaderMaterial({ vertexShader: POD_VERT, fragmentShader: POD_FRAG, uniforms: this.podU }), pods.length);
    const d = this._dummy;
    pods.forEach((p, i) => {
      d.position.copy(p.pos); d.scale.set(p.s, p.s * 1.35, p.s); d.rotation.set(0, 0, p.tilt); d.updateMatrix();
      this.pods.setMatrixAt(i, d.matrix);
    });
    this.podData = pods;
    this.group.add(this.pods);
  }

  _tendrils() {
    // Lure tendrils hang from the arches near their apexes; a vertex shader sways them from their roots.
    const r = rand(5);
    const geos = [], bulbs = [];
    for (const bay of BAYS.slice(0, 4)) {
      for (const side of [-1, 1]) {
        const arch = new THREE.CatmullRomCurve3(strandPoints(bay, side, 0));
        for (const at of [0.78, 0.9]) {
          const root = arch.getPointAt(at + (r() - 0.5) * 0.06), len = 1.1 + r() * 1.5 + bay.index * 0.5, seed = r() * TAU;
          const pts = [];
          for (let i = 0; i <= 8; i++) {
            const t = i / 8;
            pts.push([root.x + Math.sin(t * 2.5 + seed) * 0.12 * t, root.y - 0.1 - t * len, root.z + 0.15 + Math.cos(t * 2 + seed) * 0.08 * t]);
          }
          geos.push(tube(pts, { radius: (t) => 0.026 * (1 - 0.5 * t), segments: 20, sides: 5, seed }));
          bulbs.push({ pos: new THREE.Vector3(...pts[8]), len, seed, s: 0.06 + r() * 0.04 });
        }
      }
    }
    this.swayU = { uSway: { value: 0 } };
    this.tendrilMat = new THREE.MeshPhysicalMaterial({ color: 0x050c0e, roughness: 0.35, metalness: 0.3, clearcoat: 1, envMapIntensity: 0.9 });
    this.tendrilMat.onBeforeCompile = (shader) => {
      shader.uniforms.uSway = this.swayU.uSway;
      shader.vertexShader = 'attribute vec3 aTube;\nuniform float uSway;\n' + shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
        transformed.x += sin(uSway * 0.6 + aTube.z) * 0.16 * aTube.x * aTube.x;
        transformed.z += cos(uSway * 0.45 + aTube.z * 1.7) * 0.1 * aTube.x * aTube.x;`);
    };
    this.tendrils = new THREE.Mesh(mergeGeometries(geos), this.tendrilMat);
    for (const g of geos) g.dispose();
    this.tendrils.frustumCulled = false;
    this.group.add(this.tendrils);
    this.bulbs = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 14, 10), new THREE.MeshBasicMaterial({ toneMapped: false }), bulbs.length);
    this.bulbs.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(bulbs.length * 3), 3);
    this.bulbs.frustumCulled = false;
    this.bulbData = bulbs;
    this.group.add(this.bulbs);
  }

  setPalette(p) {
    const g = p.glow ?? 1;
    this.pal.a.set(p.primary).multiplyScalar(g);
    this.pal.b.set(p.secondary).multiplyScalar(g);
    this.pal.c.set(p.accent).multiplyScalar(g);
    this.pillarMat.color.set(p.shell ?? '#142c31').multiplyScalar(0.35);
    this.tentacleMat.uniforms.uColor.value.copy(this.pal.a).lerp(this.pal.b, 0.25);
    this.jellies.forEach((j, i) => this.hearts.set(i, j.base, this._color.copy(this.pal.a).lerp(this.pal.b, j.hue), { size: j.size * 2.6, delay: j.delay, level: 0.16 }));
  }

  // Wide screens spread the jellies out toward the side aisles; tall ones lift them up the nave.
  setView(view) {
    this._spread = 1 + smooth(1.9, 3.6, view.aspect) * 1.5;
    this._lift = smooth(1.3, 0.62, view.aspect);
  }

  update(dt, t, audio, perf, kick) {
    const dim = perf.dim, d = this._dummy;
    this.bellU.uTime.value = t; this.bellU.uDim.value = dim;
    for (let i = 0; i < this.jellies.length; i++) {
      const j = this.jellies[i];
      const f = kick.at(t, j.delay);
      const x = j.base.x * (1 + (this._spread - 1) * j.wide) + Math.sin(t * j.drift + j.phase) * 0.6;
      const y = j.base.y + this._lift * (1.5 + j.rise * 4) + audio.build * 0.5 + Math.sin(t * j.drift * 1.7 + j.phase * 2) * 0.35 + Math.sin(t * 1.3 + j.phase * 6) * 0.04;
      const z = j.base.z + Math.cos(t * j.drift * 0.8 + j.phase) * 0.4;
      const rx = Math.sin(t * 0.3 + j.phase) * 0.15, rz = Math.cos(t * 0.27 + j.phase) * 0.15;
      d.position.set(x, y, z);
      d.rotation.set(rx, t * 0.1 + j.phase, rz);
      d.scale.setScalar(j.size);
      d.updateMatrix();
      this.bells.setMatrixAt(i, d.matrix);
      this.bellAttr.setXYZW(i, j.phase, j.size, (0.35 + f * 0.9 + audio.mid * 0.15) * (0.3 + 0.7 * perf.awake), j.hue);
      // The tentacles trail the bell: they swing behind its tilt and stretch as it contracts.
      const trail = this.trails[i], swim = 0.5 + 0.5 * Math.sin(t * 1.3 + j.phase * 6);
      trail.position.set(x, y, z);
      trail.rotation.set(rx * 1.6 + Math.sin(t * 0.7 + j.phase) * 0.08, t * 0.1 + j.phase, rz * 1.6);
      trail.scale.set(j.size * (1 - swim * 0.1), j.size * (1 + swim * 0.14 + f * 0.1), j.size * (1 - swim * 0.1));
      this.hearts.move(i, x, y + j.size * 0.35, z);
    }
    this.bells.instanceMatrix.needsUpdate = true;
    this.bellAttr.needsUpdate = true;
    this.hearts.update(t, dim * (0.3 + 0.7 * perf.awake));
    this.tentacleMat.uniforms.uOpacity.value = dim * (0.3 + 0.7 * perf.awake);
    // Pods light from the floor upward on each kick; bass keeps them breathing.
    for (let i = 0; i < this.podData.length; i++) {
      const p = this.podData[i];
      const f = kick.at(t, 0.03 + p.t * 0.22);
      this.podAttr.setX(i, (0.28 + audio.bass * 0.35 + f * 1.25 + 0.06 * Math.sin(t * 2 + i)) * dim);
    }
    this.podAttr.needsUpdate = true;
    // Lure bulbs sway with their tendrils and flash with the kick, the near arches first.
    this.swayU.uSway.value = t;
    for (let i = 0; i < this.bulbData.length; i++) {
      const b = this.bulbData[i];
      d.position.set(b.pos.x + Math.sin(t * 0.6 + b.seed) * 0.16, b.pos.y, b.pos.z + Math.cos(t * 0.45 + b.seed * 1.7) * 0.1);
      d.rotation.set(0, 0, 0);
      d.scale.setScalar(b.s * (1 + audio.bass * 0.15));
      d.updateMatrix();
      this.bulbs.setMatrixAt(i, d.matrix);
      const f = kick.at(t, 0.12 + i * 0.035);
      this._color.copy(i % 2 ? this.pal.a : this.pal.c).multiplyScalar((0.35 + f * 1.3 + audio.high * 0.2) * dim);
      this.bulbs.setColorAt(i, this._color);
    }
    this.bulbs.instanceMatrix.needsUpdate = true;
    this.bulbs.instanceColor.needsUpdate = true;
  }

  debug(flags) {
    if (!flags.has('nodust')) return;
    this.bells.visible = this.hearts.visible = false;
    for (const trail of this.trails) trail.visible = false;
  }
}
