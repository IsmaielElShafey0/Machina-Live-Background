import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { FLOOR_Y } from './nexus.js';

// Living inhabitants of the resonance chamber, all procedural and cheap (a handful of draw calls):
//   - void jellies drifting high in the nave: translucent bells with radial canals and trailing
//     tentacles; they contract and flare on kicks, in a ripple from the nearest to the farthest;
//   - pod pillars: glossy black organic columns studded with luminous egg pods that light up from
//     the floor to the top on each kick and breathe with the bass;
//   - lure tendrils hanging from the vault with glowing bulbs, swaying slowly;
//   - two holographic glyph columns that scroll with the music.

const TAU = Math.PI * 2;
const rand = (seed) => { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296); };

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
    float rim = smoothstep(0.2, 0.0, vPos.y) * 0.8;
    float gonad = exp(-pow(length(vec2(vPos.x, vPos.z)) - 0.35, 2.0) * 60.0) * smoothstep(0.3, 0.8, vPos.y);
    vec3 hue = mix(uA, uB, vJelly.w);
    vec3 c = hue * (fres * 0.55 + canal * 0.45 + rim * 0.5) + mix(hue, uC, 0.5) * gonad * 0.6;
    c *= 0.35 + vJelly.z * 1.6;
    float alpha = clamp(fres * 0.7 + canal * 0.4 + rim * 0.4 + gonad * 0.5, 0.0, 1.0);
    gl_FragColor = vec4(c * uDim * alpha, 1.0);
  }
`;
const TENTACLE_VERT = /* glsl */ `
  attribute vec3 aRoot;           // jelly-local root offset
  attribute float aT;             // 0 at the bell, 1 at the tip
  attribute float aJelly;         // which jelly
  uniform float uTime;
  uniform vec4 uJellies[6];       // xyz position, w size
  uniform float uFlash[6];
  varying float vT;
  varying float vFlash;
  void main() {
    int j = int(aJelly + 0.5);
    vec4 J = uJellies[j];
    float t = aT;
    vec3 p = J.xyz + aRoot * J.w;
    float ph = aJelly * 1.7 + aRoot.x * 9.0 + aRoot.z * 7.0;
    p.y -= t * 1.6 * J.w;
    p.x += sin(uTime * 0.9 + t * 5.0 + ph) * 0.12 * t * J.w;
    p.z += cos(uTime * 0.7 + t * 4.0 + ph) * 0.08 * t * J.w;
    vT = t;
    vFlash = uFlash[j];
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  }
`;
const TENTACLE_FRAG = /* glsl */ `
  uniform vec3 uA, uB;
  uniform float uDim;
  varying float vT;
  varying float vFlash;
  void main() {
    vec3 c = mix(uA, uB, vT) * (1.0 - vT) * (0.22 + vFlash * 1.1);
    gl_FragColor = vec4(c * uDim, 1.0);
  }
`;

// Egg pods: a soft translucent skin with a bright core, lit from inside.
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
    vec3 shell = vec3(0.006, 0.014, 0.016);
    vec3 c = shell + mix(mix(uB, uA, 0.6), uA, core) * (core * 0.6 + membrane * 0.3 + vein * 0.25) * vPod;
    gl_FragColor = vec4(c, 1.0);
  }
`;

const GLYPH_FRAG = /* glsl */ `
  uniform vec3 uA, uB;
  uniform float uTime, uDim, uFlash, uLevel;
  varying vec2 vUv;
  float h21(vec2 p){ vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
  void main() {
    vec2 g = vec2(vUv.x * 4.0, vUv.y * 46.0 + uTime * 1.6);
    vec2 cell = floor(g), f = fract(g);
    float k = h21(cell);
    // Each cell is a small glyph made of strokes picked by its hash.
    float stroke = 0.0;
    stroke = max(stroke, step(0.5, fract(k * 7.0)) * smoothstep(0.09, 0.0, abs(f.x - 0.5)) * step(0.15, f.y) * step(f.y, 0.85));
    stroke = max(stroke, step(0.4, fract(k * 13.0)) * smoothstep(0.09, 0.0, abs(f.y - 0.3)) * step(0.2, f.x) * step(f.x, 0.8));
    stroke = max(stroke, step(0.6, fract(k * 29.0)) * smoothstep(0.09, 0.0, abs(f.y - f.x * 0.6 - 0.35)) * step(0.2, f.x) * step(f.x, 0.8));
    float on = step(0.35, h21(cell + floor(uTime * 2.0 + k * 3.0) * 0.37));
    float col = smoothstep(0.0, 0.08, vUv.x) * smoothstep(1.0, 0.92, vUv.x);
    float fade = smoothstep(0.0, 0.25, vUv.y) * smoothstep(1.0, 0.7, vUv.y);
    float scan = 0.6 + 0.4 * sin(vUv.y * 600.0);
    float rise = smoothstep(uLevel + 0.05, uLevel - 0.05, vUv.y) * 0.6;
    vec3 c = mix(uA, uB, step(0.8, k)) * stroke * on * col * fade * scan * (0.2 + uFlash * 0.7 + rise * 0.7);
    c += uA * exp(-pow((vUv.x - 0.5) * 7.0, 2.0)) * 0.025 * fade;
    gl_FragColor = vec4(c * uDim, 1.0);
  }
`;

export class Biome {
  constructor(scene, quality = {}) {
    this.group = new THREE.Group();
    scene.add(this.group);
    this.pal = { a: new THREE.Color(), b: new THREE.Color(), c: new THREE.Color() };
    this._jellies(quality);
    this._pillars();
    this._tendrils();
    this._glyphs();
    this._color = new THREE.Color();
  }

  _jellies() {
    const r = rand(91);
    const count = 6;
    this.jellies = [];
    for (let i = 0; i < count; i++) {
      const side = i % 2 ? 1 : -1;
      this.jellies.push({
        base: new THREE.Vector3(side * (3.1 + r() * 3.2), 3.2 + r() * 2.4, -5.5 - r() * 7),
        size: 0.32 + r() * 0.3, phase: r() * TAU, drift: 0.1 + r() * 0.12, hue: r(), delay: 0,
      });
    }
    this.jellies.forEach((j) => { j.delay = 0.05 + Math.abs(j.base.x) * 0.02 + (-j.base.z - 5) * 0.025; });
    // Bell: a dome open at the bottom (y 0 rim → 1 crown).
    const pts = [];
    for (let i = 0; i <= 14; i++) {
      const t = i / 14, a = t * Math.PI * 0.5;
      pts.push(new THREE.Vector2(Math.cos(a) * (1 - 0.15 * Math.sin(t * Math.PI)), Math.sin(a) * 0.8 + (t < 0.08 ? -0.05 : 0)));
    }
    pts.reverse();
    const bell = new THREE.LatheGeometry(pts.map((p) => new THREE.Vector2(Math.max(0.001, p.x), p.y)), 40);
    this.bellU = {
      uTime: { value: 0 }, uDim: { value: 1 },
      uA: { value: this.pal.a }, uB: { value: this.pal.b }, uC: { value: this.pal.c },
    };
    this.bellAttr = new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4);
    bell.setAttribute('aJelly', this.bellAttr);
    this.bells = new THREE.InstancedMesh(bell, new THREE.ShaderMaterial({
      vertexShader: BELL_VERT, fragmentShader: BELL_FRAG, uniforms: this.bellU,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, toneMapped: false,
    }), count);
    this.bells.frustumCulled = false;
    this.group.add(this.bells);
    // Tentacles: 8 per jelly, each a polyline of 14 segments, drawn as line segments.
    const roots = [], ts = [], ids = [], pos = [];
    for (let j = 0; j < count; j++) for (let k = 0; k < 8; k++) {
      const a = k / 8 * TAU + j, rr = 0.55 + (k % 2) * 0.3;
      for (let s = 0; s < 14; s++) for (const e of [s, s + 1]) {
        roots.push(Math.cos(a) * rr, 0.02, Math.sin(a) * rr); ts.push(e / 14 * (0.7 + (k % 3) * 0.2)); ids.push(j); pos.push(0, 0, 0);
      }
    }
    // Two long central oral arms per jelly.
    for (let j = 0; j < count; j++) for (let k = 0; k < 2; k++) {
      for (let s = 0; s < 20; s++) for (const e of [s, s + 1]) {
        roots.push((k - 0.5) * 0.18, 0.1, 0); ts.push(e / 20 * 1.6); ids.push(j); pos.push(0, 0, 0);
      }
    }
    const tg = new THREE.BufferGeometry();
    tg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    tg.setAttribute('aRoot', new THREE.Float32BufferAttribute(roots, 3));
    tg.setAttribute('aT', new THREE.Float32BufferAttribute(ts, 1));
    tg.setAttribute('aJelly', new THREE.Float32BufferAttribute(ids, 1));
    this.jellyU = Array.from({ length: 6 }, () => new THREE.Vector4());
    this.jellyFlash = new Array(6).fill(0);
    this.tentU = {
      uTime: this.bellU.uTime, uDim: this.bellU.uDim, uA: this.bellU.uA, uB: this.bellU.uB,
      uJellies: { value: this.jellyU }, uFlash: { value: this.jellyFlash },
    };
    this.tentacles = new THREE.LineSegments(tg, new THREE.ShaderMaterial({
      vertexShader: TENTACLE_VERT, fragmentShader: TENTACLE_FRAG, uniforms: this.tentU,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
    }));
    this.tentacles.frustumCulled = false;
    this.group.add(this.tentacles);
    this._dummy = new THREE.Object3D();
  }

  _pillars() {
    // Two clusters of organic columns at the edges of the nave, each studded with egg pods.
    this.pillarMat = new THREE.MeshPhysicalMaterial({ color: 0x040a0c, roughness: 0.3, metalness: 0.35, clearcoat: 1, clearcoatRoughness: 0.22, envMapIntensity: 1.1 });
    const geos = [], pods = [];
    const r = rand(17);
    for (const side of [-1, 1]) {
      for (let c = 0; c < 3; c++) {
        const x0 = side * (3.25 + c * 0.55), z0 = -2.2 - c * 1.1;
        const h = 3.2 + r() * 1.6 - c * 0.3;
        const pts = [];
        for (let i = 0; i <= 10; i++) {
          const t = i / 10;
          pts.push(new THREE.Vector3(x0 + side * Math.sin(t * 3.0 + c) * 0.18 - side * t * t * 0.35, FLOOR_Y + t * h, z0 + Math.cos(t * 2.3 + c) * 0.12));
        }
        const curve = new THREE.CatmullRomCurve3(pts);
        const tube = new THREE.TubeGeometry(curve, 40, 0.13 - c * 0.02, 10, false);
        // Taper toward the top and bulge at the root.
        const p = tube.attributes.position;
        for (let i = 0; i < p.count; i++) {
          const t = Math.floor(i / 11) / 40, q = curve.getPointAt(Math.min(1, t));
          const k = (1.25 - 0.85 * t) * (1 + 0.6 * Math.exp(-t * 14));
          p.setXYZ(i, q.x + (p.getX(i) - q.x) * k, p.getY(i), q.z + (p.getZ(i) - q.z) * k);
        }
        tube.computeVertexNormals();
        geos.push(tube);
        // Pods cluster on the upper half, on the side facing the centre of the nave.
        const n = 6 + Math.floor(r() * 4);
        for (let k = 0; k < n; k++) {
          const t = 0.25 + r() * 0.7, q = curve.getPointAt(t), rad = (0.13 - c * 0.02) * (1.25 - 0.85 * t);
          const a = (side > 0 ? Math.PI : 0) + (r() - 0.5) * 2.2;
          const s = 0.05 + r() * 0.06;
          pods.push({ pos: new THREE.Vector3(q.x + Math.cos(a) * (rad + s * 0.6), q.y, q.z + Math.sin(a) * (rad + s * 0.6) + 0.05), s, t, side });
        }
      }
    }
    this.pillars = new THREE.Mesh(mergeGeometries(geos), this.pillarMat);
    for (const g of geos) g.dispose();
    this.group.add(this.pillars);
    const podGeo = new THREE.SphereGeometry(1, 16, 12);
    this.podAttr = new THREE.InstancedBufferAttribute(new Float32Array(pods.length), 1);
    podGeo.setAttribute('aPod', this.podAttr);
    this.podU = { uA: { value: this.pal.a }, uB: { value: this.pal.b } };
    this.pods = new THREE.InstancedMesh(podGeo, new THREE.ShaderMaterial({ vertexShader: POD_VERT, fragmentShader: POD_FRAG, uniforms: this.podU, toneMapped: false }), pods.length);
    const d = new THREE.Object3D();
    pods.forEach((p, i) => {
      d.position.copy(p.pos); d.scale.set(p.s, p.s * 1.35, p.s); d.rotation.set(0, 0, (r() - 0.5) * 0.8); d.updateMatrix();
      this.pods.setMatrixAt(i, d.matrix);
    });
    this.podData = pods;
    this.group.add(this.pods);
  }

  _tendrils() {
    // Lure tendrils hang from the vault; a vertex shader sways them from their roots.
    const r = rand(5);
    const geos = [], bulbs = [];
    const anchors = [[-2.6, -3.4], [-1.7, -5.2], [-3.4, -6.5], [2.4, -3.8], [1.6, -5.6], [3.1, -6.9], [-0.9, -7.6], [0.8, -8.4]];
    for (const [x, z] of anchors) {
      const len = 2.2 + r() * 1.8, top = 7.5;
      const pts = [];
      for (let i = 0; i <= 8; i++) {
        const t = i / 8;
        pts.push(new THREE.Vector3(x + Math.sin(t * 2.5 + x) * 0.15, top - t * len, z + Math.cos(t * 2 + z) * 0.1));
      }
      const tube = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 24, 0.022, 5, false);
      geos.push(tube);
      bulbs.push({ pos: pts[8].clone(), top, len, s: 0.06 + r() * 0.04 });
    }
    this.swayU = { uTime: { value: 0 } };
    this.tendrilMat = new THREE.MeshPhysicalMaterial({ color: 0x050c0e, roughness: 0.35, metalness: 0.3, clearcoat: 1, envMapIntensity: 0.9 });
    this.tendrilMat.onBeforeCompile = (shader) => {
      shader.uniforms.uSway = this.swayU.uTime;
      shader.vertexShader = 'uniform float uSway;\n' + shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
        float hang = max(0.0, 7.5 - transformed.y);
        transformed.x += sin(uSway * 0.6 + transformed.z * 0.8) * 0.018 * hang * hang;
        transformed.z += cos(uSway * 0.45 + transformed.x * 0.9) * 0.012 * hang * hang;`);
    };
    this.tendrils = new THREE.Mesh(mergeGeometries(geos), this.tendrilMat);
    for (const g of geos) g.dispose();
    this.tendrils.frustumCulled = false;
    this.group.add(this.tendrils);
    this.bulbMat = new THREE.MeshBasicMaterial({ toneMapped: false });
    this.bulbs = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 14, 10), this.bulbMat, bulbs.length);
    this.bulbs.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(bulbs.length * 3), 3);
    this.bulbData = bulbs;
    this.group.add(this.bulbs);
  }

  _glyphs() {
    this.glyphU = { uTime: { value: 0 }, uDim: { value: 1 }, uFlash: { value: 0 }, uLevel: { value: 0 }, uA: { value: this.pal.a }, uB: { value: this.pal.b } };
    const mat = new THREE.ShaderMaterial({
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: GLYPH_FRAG, uniforms: this.glyphU, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
    });
    this.glyphCols = [];
    for (const side of [-1, 1]) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(0.42, 5.2), mat);
      m.position.set(side * 3.45, 1.9, -4.6);
      m.rotation.y = -side * 0.45;
      this.group.add(m);
      this.glyphCols.push(m);
    }
  }

  setPalette(p) {
    const g = p.glow ?? 1;
    this.pal.a.set(p.primary).multiplyScalar(g);
    this.pal.b.set(p.secondary).multiplyScalar(g);
    this.pal.c.set(p.accent).multiplyScalar(g);
    this.pillarMat.color.set(p.shell ?? '#142c31').multiplyScalar(0.35);
  }

  update(dt, t, audio, perf, kick) {
    const dim = perf.dim;
    this.bellU.uTime.value = t; this.bellU.uDim.value = dim;
    const d = this._dummy;
    for (let i = 0; i < this.jellies.length; i++) {
      const j = this.jellies[i];
      const f = kick.at(t, j.delay);
      const x = j.base.x + Math.sin(t * j.drift + j.phase) * 0.6;
      const y = j.base.y + Math.sin(t * j.drift * 1.7 + j.phase * 2) * 0.35 + Math.sin(t * 1.3 + j.phase * 6) * 0.04;
      const z = j.base.z + Math.cos(t * j.drift * 0.8 + j.phase) * 0.4;
      d.position.set(x, y, z);
      d.rotation.set(Math.sin(t * 0.3 + j.phase) * 0.15, t * 0.1 + j.phase, Math.cos(t * 0.27 + j.phase) * 0.15);
      d.scale.setScalar(j.size);
      d.updateMatrix();
      this.bells.setMatrixAt(i, d.matrix);
      this.bellAttr.setXYZW(i, j.phase, j.size, (0.35 + f * 0.9 + audio.mid * 0.15) * (0.3 + 0.7 * perf.awake), j.hue);
      this.jellyU[i].set(x, y, z, j.size);
      this.jellyFlash[i] = (0.3 + f * 0.9) * (0.3 + 0.7 * perf.awake);
    }
    this.bells.instanceMatrix.needsUpdate = true;
    this.bellAttr.needsUpdate = true;
    // Pods light from the floor upward on each kick; bass keeps them breathing.
    for (let i = 0; i < this.podData.length; i++) {
      const p = this.podData[i];
      const f = kick.at(t, 0.03 + p.t * 0.22);
      this.podAttr.setX(i, (0.28 + audio.bass * 0.35 + f * 1.25 + 0.06 * Math.sin(t * 2 + i)) * dim);
    }
    this.podAttr.needsUpdate = true;
    // Lure bulbs sway with their tendrils and flash with the kick.
    this.swayU.uTime.value = t;
    for (let i = 0; i < this.bulbData.length; i++) {
      const b = this.bulbData[i], hang = b.top - b.pos.y;
      d.position.set(b.pos.x + Math.sin(t * 0.6 + b.pos.z * 0.8) * 0.018 * hang * hang, b.pos.y, b.pos.z + Math.cos(t * 0.45 + b.pos.x * 0.9) * 0.012 * hang * hang);
      d.rotation.set(0, 0, 0);
      d.scale.setScalar(b.s * (1 + audio.bass * 0.15));
      d.updateMatrix();
      this.bulbs.setMatrixAt(i, d.matrix);
      const f = kick.at(t, 0.08 + i * 0.03);
      this._color.copy(i % 2 ? this.pal.a : this.pal.c).multiplyScalar((0.35 + f * 1.3 + audio.high * 0.2) * dim);
      this.bulbs.setColorAt(i, this._color);
    }
    this.bulbs.instanceMatrix.needsUpdate = true;
    this.bulbs.instanceColor.needsUpdate = true;
    const gu = this.glyphU;
    gu.uTime.value = t; gu.uDim.value = dim; gu.uFlash.value = kick.at(t, 0.06); gu.uLevel.value = audio.level;
  }

  debug(flags) {
    if (flags.has('nodust')) this.bells.visible = this.tentacles.visible = false;
  }
}
