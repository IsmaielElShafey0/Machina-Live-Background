import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { polygonize, segmentHit, ellipsoid, roundCone, chain, sphere, roundBox, smin, smax } from '../../core/sdf.js';
import { skinMaterial } from '../../core/skin.js';
import { KickEnvelope } from '../../core/glow.js';
import { mouthMaterial, MouthCavity } from '../../core/mouth.js';

// DRACO, an obsidian wyrm sculpted from signed-distance fields. Units match Machina (≈ meters).
// Hierarchy: group → body (breathing: chest, neck, wings, heart) → head (yaw/pitch/roll) → jawPivot.
// Head-local frame: origin at the skull base, +z toward the snout, +y up.

const TAU = Math.PI * 2;
const GLOW_GAIN = 0.5;
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const damp = (a, b, lambda, dt) => a + (b - a) * (1 - Math.exp(-lambda * dt));
const smooth = (e0, e1, x) => { const t = clamp01((x - e0) / (e1 - e0)); return t * t * (3 - 2 * t); };

const HEAD_POS = new THREE.Vector3(0, 2.22, 0.12);
const JAW_PIVOT = [0, -0.07, -0.14];
const UPPER_LIP = -0.075;

const BASIC_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vPos;
  varying vec3 vNrm;
  void main() {
    vUv = uv;
    vPos = position;
    vNrm = normal;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

// Molten surface: churning lava cells with a white-hot center (heart orb and throat).
const LAVA_FRAG = /* glsl */ `
  uniform vec3 uHot;
  uniform vec3 uDeep;
  uniform float uTime;
  uniform float uPower;
  varying vec3 vPos;
  varying vec3 vNrm;
  float h(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
  float n3(vec3 p) {
    vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(h(i), h(i + vec3(1,0,0)), f.x), mix(h(i + vec3(0,1,0)), h(i + vec3(1,1,0)), f.x), f.y),
               mix(mix(h(i + vec3(0,0,1)), h(i + vec3(1,0,1)), f.x), mix(h(i + vec3(0,1,1)), h(i + vec3(1,1,1)), f.x), f.y), f.z);
  }
  void main() {
    vec3 p = normalize(vPos) * 3.0;
    float t = uTime * 0.35;
    float n = n3(p + vec3(0.0, -t, t * 0.5)) * 0.6 + n3(p * 2.3 + vec3(t, 0.0, -t)) * 0.4;
    float veins = smoothstep(0.42, 0.5, n) * (1.0 - smoothstep(0.5, 0.6, n));
    float facing = clamp(vNrm.z, 0.0, 1.0);
    vec3 col = mix(uDeep * 0.35, uHot, smoothstep(0.3, 0.75, n)) + mix(uHot, vec3(1.0), 0.5) * veins * 1.4;
    col += mix(uHot, vec3(1.0, 0.95, 0.8), 0.6) * pow(facing, 3.0) * 0.9;
    gl_FragColor = vec4(col * uPower, 1.0);
  }
`;

// Dragon eye: a glowing amber iris with radial fibres, a vertical slit pupil that follows the gaze
// and dilates, and a dark limbal ring. The eyeball faces +z in its own frame.
const EYE_FRAG = /* glsl */ `
  uniform vec3 uIris;
  uniform vec3 uHot;
  uniform vec2 uLook;
  uniform float uDilate;
  uniform float uPower;
  varying vec3 vPos;
  void main() {
    vec3 n = normalize(vPos);
    vec2 p = n.xy - uLook * vec2(0.32, 0.22);
    float r = length(p);
    float a = atan(p.y, p.x);
    float fibres = 0.75 + 0.25 * sin(a * 23.0) * sin(a * 7.0 + r * 30.0);
    vec3 col = mix(uHot * 1.1, uIris, smoothstep(0.05, 0.5, r)) * fibres;
    col *= 1.0 - smoothstep(0.62, 0.8, r) * 0.85;
    float slitW = 0.08 + uDilate * 0.14;
    float slit = (p.x * p.x) / (slitW * slitW) + (p.y * p.y) / 0.42;
    col *= smoothstep(0.75, 1.15, slit);
    col += uHot * 0.35 * smoothstep(1.4, 1.0, slit) * smoothstep(0.7, 1.0, slit);
    col *= step(0.0, n.z + 0.2);
    // wet highlight
    col += vec3(1.0) * smoothstep(0.055, 0.0, length(n.xy - vec2(-0.32, 0.36))) * 1.5;
    gl_FragColor = vec4(col * uPower, 1.0);
  }
`;

// Inside of the mouth: dark ribbed flesh that brightens toward the throat.
// Wing membrane edges are built from bone polylines, so they have real UVs for the veins.
function membraneGeometry(edgeA, edgeB, { segU = 14, segV = 18, sag = 0.28, billow = 0.16 } = {}) {
  const ca = new THREE.CatmullRomCurve3(edgeA.map((p) => new THREE.Vector3(...p)));
  const cb = new THREE.CatmullRomCurve3(edgeB.map((p) => new THREE.Vector3(...p)));
  const pos = [], uv = [], index = [];
  const a = new THREE.Vector3(), b = new THREE.Vector3(), root = ca.getPointAt(0);
  for (let j = 0; j <= segV; j++) {
    const v = j / segV;
    ca.getPointAt(v, a);
    cb.getPointAt(v, b);
    for (let i = 0; i <= segU; i++) {
      const u = i / segU;
      const p = a.clone().lerp(b, u);
      // Scalloped trailing edge: the free edge sags back toward the wrist between the bones.
      const s = Math.sin(Math.PI * u) * sag * Math.pow(v, 3);
      p.lerp(root, s);
      p.z -= billow * Math.sin(Math.PI * u) * Math.sin(Math.PI * v * 0.9);
      pos.push(p.x, p.y, p.z);
      uv.push(u, v);
      if (i && j) {
        const k = j * (segU + 1) + i;
        index.push(k - segU - 2, k - segU - 1, k, k - segU - 2, k, k - 1);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

export class Wyrm {
  constructor({ shadows = true } = {}) {
    this.shadows = shadows;
    this.group = new THREE.Group();
    this.body = new THREE.Group();
    this.group.add(this.body);
    this.palette = { primary: new THREE.Color(), secondary: new THREE.Color(), accent: new THREE.Color() };
    this.glows = [];
    this.nostrils = [];
    this.anim = { coreSpin: 0, flare: 0, lastBeat: -1, wingFlex: 0, jaw: 0, lift: 0 };

    this._materials();
    this._body();
    this._wings();
    this._head();
    this._jaw();
    this._teeth();
    this._mouth();
    this._eyes();
    this._heart();

    this.group.traverse((o) => {
      if (o.isMesh && !o.userData.noShadow && !o.material.isShaderMaterial && !o.material.isMeshBasicMaterial) {
        o.castShadow = shadows;
        o.receiveShadow = shadows;
      }
    });
  }

  // ------------------------------------------------------------------ materials

  _materials() {
    this.mat = {
      scales: skinMaterial(new THREE.MeshPhysicalMaterial({
        color: 0x2a1c22, roughness: 0.64, metalness: 0.08, clearcoat: 0.15, clearcoatRoughness: 0.55, vertexColors: true, envMapIntensity: 0.25,
      }), { relief: 'plates', scale: 11, bump: 0.22, cracks: { width: 0.11, scale: 4.5, coverage: 0.42, flow: 0.06 }, glowAttribute: true }),
      head: skinMaterial(new THREE.MeshPhysicalMaterial({
        color: 0x2a1c22, roughness: 0.66, metalness: 0.08, clearcoat: 0.12, clearcoatRoughness: 0.55, vertexColors: true, envMapIntensity: 0.25,
      }), { relief: 'plates', scale: 19, bump: 0.16, cracks: { width: 0.1, scale: 7, coverage: 0.4, flow: 0.08 }, glowAttribute: true }),
      horn: skinMaterial(new THREE.MeshStandardMaterial({ color: 0xb8a684, roughness: 0.6, metalness: 0.05, vertexColors: true, envMapIntensity: 0.35 }),
        { relief: 'skin', scale: 9, bump: 0.3 }),
      lid: skinMaterial(new THREE.MeshPhysicalMaterial({ color: 0x2a1c22, roughness: 0.55, metalness: 0.1, clearcoat: 0.3, envMapIntensity: 0.3 }),
        { relief: 'scales', scale: 40, bump: 0.8 }),
      fang: new THREE.MeshPhysicalMaterial({ color: 0xd8ccb0, roughness: 0.4, metalness: 0.0, clearcoat: 0.4, envMapIntensity: 0.4 }),
      tongue: skinMaterial(new THREE.MeshPhysicalMaterial({
        color: 0x7a1a26, roughness: 0.62, clearcoat: 0.28, clearcoatRoughness: 0.48, envMapIntensity: 0.18,
      }), { relief: 'smooth', scale: 85, bump: 0.00075 }),
      membrane: skinMaterial(new THREE.MeshPhysicalMaterial({
        color: 0x2a0d16, roughness: 0.85, metalness: 0.0, side: THREE.DoubleSide, envMapIntensity: 0.15,
      }), { relief: 'skin', scale: 5, bump: 0.3, cracks: { width: 0.09, scale: 2.2, coverage: 0.45, flow: 0.04 }, rim: { strength: 0.0 } }),
      cavity: new THREE.MeshBasicMaterial({ color: 0x050102, side: THREE.BackSide }),
    };
    const lava = () => new THREE.ShaderMaterial({
      vertexShader: BASIC_VERT, fragmentShader: LAVA_FRAG,
      uniforms: { uHot: { value: new THREE.Color() }, uDeep: { value: new THREE.Color() }, uTime: { value: 0 }, uPower: { value: 1 } },
    });
    this.heartMat = lava();
    // Mouth interior: wet red flesh from the lips back to a lava-lit throat (core/mouth.js).
    this.mouthMat = mouthMaterial({ cavity: true });
    this.eyeMat = new THREE.ShaderMaterial({
      vertexShader: BASIC_VERT, fragmentShader: EYE_FRAG,
      uniforms: {
        uIris: { value: new THREE.Color() }, uHot: { value: new THREE.Color() }, uLook: { value: new THREE.Vector2() },
        uDilate: { value: 0.3 }, uPower: { value: 1 },
      },
    });
  }

  glow(role, base, channel) {
    const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
    this.glows.push({ mat, role, base, channel });
    return mat;
  }

  mesh(parent, geo, mat, pos = [0, 0, 0], rot = [0, 0, 0], scale = null) {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(...pos);
    m.rotation.set(...rot);
    if (scale) m.scale.set(...scale);
    parent.add(m);
    return m;
  }

  // ------------------------------------------------------------------ body + neck

  _body() {
    const chest = ellipsoid(0, 0.02, -0.36, 1.12, 1.18, 0.72);
    const pec = ellipsoid(0.47, 0.4, 0.02, 0.58, 0.5, 0.45);
    const shoulder = ellipsoid(1.22, 0.7, -0.36, 0.52, 0.46, 0.52);
    const arm = roundCone(1.42, 0.5, -0.3, 1.66, -1.2, -0.08, 0.42, 0.33);
    const trap = roundCone(0.32, 1.25, -0.48, 1.12, 0.86, -0.42, 0.26, 0.36);
    const neck = chain([[0, 0.6, -0.48], [0, 1.3, -0.42], [0, 1.82, -0.22], [0, 2.2, 0.0]], [0.52, 0.42, 0.35, 0.3], 10);
    const heart = sphere(0, 0.3, 0.52, 0.2);
    const ridge = chain([[0, 1.0, -0.88], [0, 1.6, -0.72], [0, 2.1, -0.38]], [0.06, 0.05, 0.04], 6);
    // z of the neck front surface at height y (for the ventral plates).
    const neckZ = (y) => (y < 0.6 ? 0.05 : y < 1.3 ? -0.48 + (y - 0.6) * 0.09 + 0.52 : y < 1.82 ? -0.42 + (y - 1.3) * 0.38 + 0.42 : -0.22 + (y - 1.82) * 0.58 + 0.33);
    const plates = (x, y, z) => {
      const ax = Math.abs(x);
      const front = y < 0.75 ? smooth(-0.1, 0.25, z) : smooth(neckZ(y) - 0.2, neckZ(y) - 0.04, z);
      const band = smooth(0.34, 0.18, ax) * front * smooth(-0.9, -0.6, y) * smooth(2.25, 2.05, y);
      const f = (y / 0.15) % 1;
      return band * (f < 0 ? f + 1 : f) ** 2;
    };
    this.platesAt = plates;
    const sdf = (x, y, z) => {
      const ax = Math.abs(x);
      let d = smin(chest(x, y, z), pec(ax, y, z), 0.28);
      d = smin(d, shoulder(ax, y, z), 0.32);
      d = smin(d, arm(ax, y, z), 0.22);
      d = smin(d, trap(ax, y, z), 0.3);
      d = smin(d, neck(x, y, z), 0.32);
      d = smin(d, ridge(x, y, z), 0.12);
      d = smax(d, -heart(x, y, z), 0.05);
      d -= plates(x, y, z) * 0.028;
      return d;
    };
    const geo = polygonize(sdf, {
      min: [-2.15, -1.35, -1.2], max: [2.15, 2.3, 0.78], cell: 0.04, ao: { dist: 0.22, strength: 1.2 },
      color: (x, y, z, nx, ny, nz, c) => {
        // Ventral plates (throat and sternum) are tan, like weathered horn.
        const p = plates(x, y, z) > 0 || (Math.abs(x) < 0.26 && nz > 0.4) ? 1 : 0;
        c.r = 1.05 + p * 10; c.g = 1 + p * 6.8; c.b = 0.95 + p * 3;
      },
      attributes: {
        aGlow: (x, y, z) => {
          const dh = Math.hypot(x, (y - 0.3) * 0.8, z - 0.5);
          return Math.min(1, 0.04 + 1.2 * Math.exp(-dh * dh * 2.2)) * (plates(x, y, z) > 0 ? 0.25 : 1);
        },
      },
    });
    this.bodyMesh = this.mesh(this.body, geo, this.mat.scales);

    // Shoulder and spine spikes (bone).
    const dorsal = [1.2, 1.5, 1.78, 2.02].map((y, i) => chain([[0, y, -0.8 + i * 0.12], [0, y + 0.2, -0.98 + i * 0.13], [0, y + 0.3, -1.08 + i * 0.12]], [0.06, 0.035, 0.005], 6));
    const spikeSdf = (x, y, z) => {
      let d = 1e9;
      for (const s of dorsal) d = Math.min(d, s(x, y, z));
      return d;
    };
    const spikeGeo = polygonize(spikeSdf, { min: [-0.2, 1.1, -1.25], max: [0.2, 2.45, -0.55], cell: 0.018, ao: { dist: 0.1 } });
    this.mesh(this.body, spikeGeo, this.mat.horn);
  }

  // ------------------------------------------------------------------ wings

  _wings() {
    const W = [2.42, 2.72, -1.55];
    const elbow = [1.72, 1.86, -1.38];
    const root = [0.82, 1.02, -0.98];
    const tips = [
      [[3.0, 2.68, -1.72], [3.62, 2.32, -1.86]],
      [[3.05, 2.1, -1.8], [3.66, 1.24, -1.95]],
      [[2.85, 1.45, -1.82], [3.12, 0.16, -1.92]],
      [[2.5, 1.2, -1.72], [2.3, -0.62, -1.7]],
    ];
    const arm = chain([root, elbow, W], [0.18, 0.13, 0.09], 12, 0.04);
    const thumb = chain([W, [2.52, 3.02, -1.5], [2.45, 3.28, -1.4]], [0.075, 0.045, 0.006], 6);
    const fingers = tips.map(([mid, tip]) => chain([W, mid, tip], [0.07, 0.045, 0.012], 10));
    const knuckle = sphere(...W, 0.12);
    const sdf = (x, y, z) => {
      let d = smin(arm(x, y, z), knuckle(x, y, z), 0.06);
      d = Math.min(d, thumb(x, y, z));
      for (const f of fingers) d = smin(d, f(x, y, z), 0.05);
      return d;
    };
    const boneGeo = polygonize(sdf, { min: [0.55, -0.85, -2.15], max: [3.85, 3.42, -0.7], cell: 0.028, ao: { dist: 0.08 } });

    const panels = [
      membraneGeometry([W, elbow, root], [W, ...tips[3]], { sag: 0.18, billow: 0.12 }),
      ...tips.slice(0, 3).map((t, i) => membraneGeometry([W, ...tips[i]], [W, ...tips[i + 1]], { sag: 0.3, billow: 0.14 })),
    ];

    this.wings = [];
    for (const side of [1, -1]) {
      const wing = new THREE.Group();
      // Pivot at the wing root so beats and breathing flex the whole wing.
      wing.position.set(side * root[0], root[1], root[2]);
      this.body.add(wing);
      const inner = new THREE.Group();
      inner.position.set(-root[0], -root[1], -root[2]);
      inner.scale.x = 1;
      wing.add(inner);
      wing.scale.x = side;
      this.mesh(inner, boneGeo, this.mat.scales);
      for (const g of panels) {
        const m = this.mesh(inner, g, this.mat.membrane);
        m.userData.noShadow = true;
      }
      this.wings.push({ group: wing, side });
    }
    // The bone mesh shares the scales material, which reads aGlow; give the bones a faint mask.
    const n = boneGeo.attributes.position.count;
    boneGeo.setAttribute('aGlow', new THREE.BufferAttribute(new Float32Array(n).fill(0.12), 1));
  }

  // ------------------------------------------------------------------ head

  _head() {
    const head = (this.head = new THREE.Group());
    head.position.copy(HEAD_POS);
    head.scale.setScalar(1.3);
    this.body.add(head);

    const cranium = ellipsoid(0, 0.15, -0.14, 0.38, 0.33, 0.48);
    const crown = ellipsoid(0, 0.27, -0.3, 0.28, 0.24, 0.34);
    // Snout: a flattened cone that tapers to the nose, a raised nasal bridge and flared nostril rims.
    const snout = roundCone(0, 0.08, 0.16, 0, 0.0, 0.98, 0.26, 0.11);
    const bridge = roundCone(0, 0.19, 0.18, 0, 0.07, 0.92, 0.12, 0.055);
    const nostrilRim = ellipsoid(0.075, 0.07, 0.9, 0.065, 0.045, 0.085);
    const brow = roundCone(0.1, 0.3, 0.33, 0.4, 0.27, 0.08, 0.07, 0.095);
    const cheek = ellipsoid(0.32, 0.0, 0.04, 0.17, 0.15, 0.32);
    const socket = ellipsoid(0.27, 0.165, 0.33, 0.12, 0.093, 0.115);
    const nostril = ellipsoid(0.08, 0.085, 0.96, 0.028, 0.02, 0.06);
    const muzzleRidge = roundCone(0.12, 0.17, 0.35, 0.07, 0.13, 0.9, 0.045, 0.03);
    const under = roundBox(0, -0.42, 0.52, 0.44, 0.35, 0.72, 0.03);
    const sdf = (this.headSdf = (x, y, z) => {
      const ax = Math.abs(x);
      let d = smin(cranium(x, y, z), crown(x, y, z), 0.16);
      d = smin(d, snout(x, 0.05 + (y - 0.05) * 1.45, z) / 1.45, 0.14);
      d = smin(d, bridge(x, y, z), 0.1);
      d = smin(d, nostrilRim(ax, y, z), 0.05);
      d = smin(d, brow(ax, y, z), 0.08);
      d = smin(d, cheek(ax, y, z), 0.12);
      d = smin(d, muzzleRidge(ax, y, z), 0.05);
      d = smax(d, -socket(ax, y, z), 0.035);
      d = smax(d, -nostril(ax, y, z), 0.02);
      d = smax(d, -under(x, y, z), 0.035);
      return d;
    });
    const geo = polygonize(sdf, {
      min: [-0.62, -0.2, -0.72], max: [0.62, 0.62, 1.16], cell: 0.017, ao: { dist: 0.12, strength: 1.3 },
      color: (x, y, z, nx, ny, nz, c) => {
        // Darker palate under the snout, lighter brow and muzzle ridges.
        const palate = ny < -0.55 && y < 0.0 ? 0.35 : 1;
        const ridge = smooth(0.1, 0.3, y) * smooth(0.2, 0.6, nz) * 0.35;
        c.r = c.g = c.b = palate * (1 + ridge);
      },
      attributes: { aGlow: (x, y, z) => (y < 0.12 && z > 0.0 ? 0.55 : 0.12) },
    });
    this.mesh(head, geo, this.mat.head);

    // Horn crown: one main pair, a swept rear pair, small brow and jaw spikes.
    const main = chain([[0.26, 0.36, -0.3], [0.46, 0.62, -0.6], [0.74, 0.86, -0.84], [0.98, 1.14, -0.92], [1.08, 1.46, -0.84]], [0.13, 0.11, 0.08, 0.05, 0.012], 18);
    const rear = chain([[0.34, 0.18, -0.42], [0.64, 0.24, -0.74], [0.92, 0.18, -0.98], [1.08, 0.08, -1.1]], [0.085, 0.065, 0.035, 0.008], 12);
    const browSpike = chain([[0.36, 0.33, 0.1], [0.47, 0.44, -0.02], [0.52, 0.5, -0.14]], [0.045, 0.025, 0.004], 6);
    const cheekSpikes = [
      chain([[0.42, -0.04, -0.12], [0.62, -0.08, -0.32], [0.76, -0.14, -0.5]], [0.05, 0.03, 0.004], 6),
      chain([[0.4, 0.06, -0.3], [0.58, 0.06, -0.52], [0.68, 0.02, -0.7]], [0.045, 0.028, 0.004], 6),
    ];
    const crest = [0, 1, 2].map((i) => chain([[0, 0.48 - i * 0.03, -0.18 - i * 0.2], [0, 0.6 - i * 0.04, -0.3 - i * 0.2], [0, 0.66 - i * 0.05, -0.42 - i * 0.2]], [0.05, 0.03, 0.004], 6));
    const hornSdf = (x, y, z) => {
      const ax = Math.abs(x);
      let d = Math.min(main(ax, y, z), rear(ax, y, z), browSpike(ax, y, z));
      for (const s of cheekSpikes) d = Math.min(d, s(ax, y, z));
      for (const s of crest) d = Math.min(d, s(x, y, z));
      return d;
    };
    const hornGeo = polygonize(hornSdf, {
      min: [-1.22, -0.22, -1.25], max: [1.22, 1.6, 0.25], cell: 0.02, ao: { dist: 0.08, strength: 0.8 },
      color: (x, y, z, nx, ny, nz, c) => {
        // Horns darken toward the base where they grow from the scales.
        const r = Math.hypot(x, y - 0.2, z + 0.2);
        const k = 0.45 + 0.55 * smooth(0.35, 1.0, r);
        c.r = k; c.g = k * 0.97; c.b = k * 0.92;
      },
    });
    this.mesh(head, hornGeo, this.mat.horn);

    // Nostril anchors for smoke and embers.
    for (const side of [-1, 1]) {
      const n = new THREE.Object3D();
      n.position.set(side * 0.08, 0.09, 1.0);
      head.add(n);
      this.nostrils.push(n);
    }
    this.mouthOrigin = new THREE.Object3D();
    this.mouthOrigin.position.set(0, -0.12, 0.95);
    head.add(this.mouthOrigin);
  }

  _jaw() {
    const jawPivot = (this.jawPivot = new THREE.Group());
    jawPivot.position.set(...JAW_PIVOT);
    this.head.add(jawPivot);
    const jaw = (this.jaw = new THREE.Group());
    jaw.position.set(-JAW_PIVOT[0], -JAW_PIVOT[1], -JAW_PIVOT[2]);
    jawPivot.add(jaw);

    const body = roundCone(0, -0.15, -0.08, 0, -0.12, 0.94, 0.22, 0.09);
    const back = ellipsoid(0, -0.15, 0.0, 0.3, 0.12, 0.26);
    const chin = ellipsoid(0, -0.14, 0.9, 0.085, 0.065, 0.09);
    const trough = ellipsoid(0, -0.06, 0.42, 0.17, 0.07, 0.48);
    const barbs = [
      chain([[0.24, -0.24, 0.05], [0.4, -0.36, -0.12], [0.5, -0.46, -0.26]], [0.05, 0.03, 0.004], 6),
      chain([[0.14, -0.26, 0.5], [0.2, -0.38, 0.38], [0.24, -0.46, 0.26]], [0.035, 0.02, 0.003], 6),
    ];
    const sdf = (this.jawSdf = (x, y, z) => {
      const ax = Math.abs(x);
      let d = smin(body(x, -0.14 + (y + 0.14) * 1.7, z) / 1.7, back(x, y, z), 0.12);
      d = smin(d, chin(x, y, z), 0.06);
      d = smax(d, y - (UPPER_LIP - 0.008), 0.02);
      d = smax(d, -trough(x, y, z), 0.04);
      for (const b of barbs) d = smin(d, b(ax, y, z), 0.03);
      return d;
    });
    const geo = polygonize(sdf, {
      min: [-0.62, -0.55, -0.42], max: [0.62, -0.02, 1.0], cell: 0.017, ao: { dist: 0.1 },
      color: (x, y, z, nx, ny, nz, c) => { const k = ny > 0.5 && Math.abs(x) < 0.17 ? 0.3 : 1; c.r = c.g = c.b = k; },
      attributes: { aGlow: () => 0.25 },
    });
    this.mesh(jaw, geo, this.mat.head);

    // A forked tongue lying in the trough, low enough that the closed jaw hides it.
    const tongue = polygonize((x, y, z) => {
      const ax = Math.abs(x);
      const main = ellipsoid(0, -0.122, 0.3, 0.085, 0.026, 0.3)(x, y, z);
      const fork = roundCone(0.0, -0.118, 0.52, 0.04, -0.112, 0.64, 0.026, 0.009)(ax, y, z);
      return smin(main, fork, 0.05);
    }, { min: [-0.16, -0.16, -0.05], max: [0.16, -0.06, 0.96], cell: 0.015 });
    this.mesh(jaw, tongue, this.mat.tongue);
  }

  // Teeth set into the sculpt. Each tooth is dropped onto the real bone (the palate under the snout,
  // the rim of the jaw), moved in from the lip edge until the surface under its root is flat enough
  // to hold it, and sunk into it, so no root ever hangs in the air beside the snout. One mesh per row.
  _teeth() {
    const surface = (sdf, x, z, fromBelow) => {
      const y0 = fromBelow ? -0.34 : 0.06, y1 = fromBelow ? 0.14 : -0.4;
      const f = segmentHit(sdf, x, y0, z, x, y1, z);
      return f === null ? null : y0 + (y1 - y0) * f;
    };
    const seat = (sdf, x0, z, r, fromBelow) => {
      for (let x = x0; x > 0.03; x -= 0.003) {
        const a = surface(sdf, x - r, z, fromBelow), b = surface(sdf, x + r, z, fromBelow), y = surface(sdf, x, z, fromBelow);
        if (a !== null && b !== null && y !== null && Math.abs(b - a) < 1.4 * r) return { x, y };
      }
      return null;
    };
    // A fang hanging along -y from the bone surface at the origin: its root reaches `root` up into
    // the bone, its tip `len` below, curving back toward the throat.
    const fang = (r, len, root) => {
      const h = len + root;
      const g = new THREE.ConeGeometry(r, h, 8, 4).rotateX(Math.PI).translate(0, root - h / 2, 0);
      const p = g.attributes.position;
      for (let i = 0; i < p.count; i++) {
        const k = Math.max(0, -p.getY(i)) / len;
        p.setZ(i, p.getZ(i) - k * k * len * 0.28);
      }
      g.computeVertexNormals();
      return g;
    };
    const q = new THREE.Quaternion(), e = new THREE.Euler(), m = new THREE.Matrix4(), s = new THREE.Vector3(1, 1, 1), v = new THREE.Vector3();
    const row = (sdf, n, line, size, fromBelow) => {
      const parts = [], seats = [];
      for (const side of [-1, 1]) for (let i = 0; i < n; i++) {
        const t = i / (n - 1);
        const [x0, z] = line(t);
        const { r, len } = size(i, t);
        const hit = seat(sdf, x0, z, r, fromBelow);
        if (!hit) continue;
        if (side > 0) seats.push([z, hit.x]);
        // The root goes deeper than the bone surface can slope across the tooth's width.
        const g = fang(r, len, 0.012 + r * 0.9);
        // Upper fangs hang down, lower ones stand up (turned about z, so they too curve back);
        // both lean out a little over the lip.
        e.set(0, 0, fromBelow ? side * 0.1 : Math.PI - side * 0.1);
        q.setFromEuler(e);
        v.set(side * hit.x, hit.y, z);
        g.applyMatrix4(m.compose(v, q, s));
        parts.push(g);
      }
      return { geometry: mergeGeometries(parts), seats };
    };
    // Upper row: an overbite of fangs under the snout, long canines in the sixth socket.
    const upper = row(this.headSdf, 9, (t) => [0.23 - 0.14 * t, 0.04 + 0.86 * t],
      (i, t) => ({ r: i === 5 ? 0.03 : 0.018, len: i === 5 ? 0.16 : 0.05 + (1 - t) * 0.03 }), true);
    this.mesh(this.head, upper.geometry, this.mat.fang).userData.noShadow = true;
    // Lower row on the rim of the jaw, its canines in front of the upper ones.
    const lower = row(this.jawSdf, 8, (t) => [0.185 - 0.11 * t, 0.08 + 0.8 * t],
      (i, t) => ({ r: i === 6 ? 0.024 : 0.015, len: i === 6 ? 0.1 : 0.042 + (1 - t) * 0.02 }), false);
    this.mesh(this.jaw, lower.geometry, this.mat.fang).userData.noShadow = true;
    this.toothLines = { upper: upper.seats, lower: lower.seats };
  }

  // The palate and tongue bed follow the tooth rows, but a reptile's gape is open along those
  // rows. Only the rear commissures bridge the jaws: full-length tube walls become a solid
  // curtain across the mouth as soon as the head turns. The rear folds and throat stay sealed.
  _mouth() {
    const surface = (sdf, x, z, fromBelow) => {
      const y0 = fromBelow ? -0.34 : 0.06, y1 = fromBelow ? 0.14 : -0.4;
      const f = segmentHit(sdf, x, y0, z, x, y1, z);
      return f === null ? (fromBelow ? UPPER_LIP : UPPER_LIP - 0.01) : y0 + (y1 - y0) * f;
    };
    // Half-width of the cavity at depth z: just inside a tooth line, closing to a slit at the tip.
    const inside = (line, z) => {
      let x = line[0][1];
      for (let i = 1; i < line.length; i++) {
        if (z < line[i][0]) { const f = (z - line[i - 1][0]) / (line[i][0] - line[i - 1][0]); x = line[i - 1][1] + (line[i][1] - line[i - 1][1]) * Math.max(0, f); break; }
        x = line[i][1];
      }
      const zEnd = line[line.length - 1][0];
      if (z > zEnd) x *= 1 - 0.75 * Math.min(1, (z - zEnd) / (Z_TIP - zEnd));
      return Math.max(0.025, x - 0.028);
    };
    // The sculpted neck projects forward of the skull origin. Keep the closed gullet ahead
    // of that volume so looking up or sideways cannot expose neck scales inside the mouth.
    const Z_BACK = 0.18, Z_TIP = 0.97;
    const { upper, lower } = this.toothLines;
    this.cavity = new MouthCavity({
      rows: 18, cols: 14, sides: 4, material: this.mouthMat,
      follow: (t) => 0.35 + 0.65 * smooth(0, 0.38, t),
      roof: (u, t, o) => {
        const z = Z_BACK + (Z_TIP - Z_BACK) * t, x = u * inside(upper, z);
        o.x = x; o.y = surface(this.headSdf, x, z, true) - 0.004; o.z = z;
      },
      floor: (u, t, o) => {
        const z = Z_BACK + (Z_TIP - Z_BACK) * t, x = u * inside(lower, z);
        o.x = x; o.y = surface(this.jawSdf, x, z, false) + 0.004; o.z = z;
      },
    });
    // Keep the anatomical roof/floor, removing the tube's front cheek panels from the actual
    // topology. The free edges now coincide with the upper and lower tooth rows, like a real
    // long-snouted jaw; this is an opening, not a transparent or hidden mouth surface.
    const { rows, cols, sides, stride } = this.cavity;
    const index = [];
    const cheekRows = 5;
    for (let k = 1; k <= rows; k++) for (let j = 1; j < stride; j++) {
      const cheek = (j > cols && j <= cols + sides) || j > 2 * cols + sides;
      if (cheek && k > cheekRows) continue;
      const v = k * stride + j;
      index.push(v, v - stride, v - 1, v - 1, v - stride, v - stride - 1);
    }
    this.cavity.mesh.geometry.setIndex(index);
    this._cheekRows = cheekRows;
    this.bag = this.cavity.mesh;
    this.head.add(this.bag);
    this._jawMatrix = new THREE.Matrix4();
    // Throat: a molten disc at the back of the bag.
    this.throat = this.mesh(this.head, new THREE.CircleGeometry(0.16, 32), this.heartMat, [0, -0.13, -0.08]);
    this.throat.userData.noShadow = true;
    this.throat.visible = false;   // the throat light is part of the mouth shader now
    // A little molten light from deep in the throat, so the tongue is lit from inside, not flooded.
    this.mouthLight = new THREE.PointLight(0xff6020, 0, 1.2, 2);
    this.mouthLight.position.set(0, -0.1, 0.12);
    this.head.add(this.mouthLight);
  }

  // ------------------------------------------------------------------ eyes

  _eyes() {
    this.eyes = [];
    const lidGeo = new THREE.SphereGeometry(0.09, 28, 14, 0, TAU, 0, Math.PI / 2);
    for (const side of [-1, 1]) {
      const e = new THREE.Group();
      e.position.set(side * 0.275, 0.165, 0.335);
      e.rotation.set(0.05, side * 0.42, 0);
      this.head.add(e);
      const ball = this.mesh(e, new THREE.SphereGeometry(0.082, 32, 20), this.eyeMat);
      ball.userData.noShadow = true;
      // Upper and lower lids are scaled hemispheres that rotate over the ball.
      const upper = new THREE.Group();
      e.add(upper);
      this.mesh(upper, lidGeo, this.mat.lid, [0, 0, 0], [0, 0, 0], [1.02, 1, 1.05]);
      const lower = new THREE.Group();
      e.add(lower);
      this.mesh(lower, lidGeo, this.mat.lid, [0, 0, 0], [Math.PI, 0, 0], [1.0, 0.9, 1.03]);
      this.eyes.push({ group: e, upper, lower, side });
    }
  }

  // ------------------------------------------------------------------ heart (the "core")

  _heart() {
    const g = (this.heart = new THREE.Group());
    g.position.set(0, 0.3, 0.5);
    this.body.add(g);
    this.orb = this.mesh(g, new THREE.IcosahedronGeometry(0.15, 4), this.heartMat);
    this.orb.userData.noShadow = true;
    // A ring of bone talons gripping the molten heart.
    const claws = [];
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * TAU + Math.PI / 6;
      const ca = Math.cos(a), sa = Math.sin(a);
      claws.push(chain([[ca * 0.24, sa * 0.24, -0.05], [ca * 0.22, sa * 0.22, 0.08], [ca * 0.12, sa * 0.12, 0.15]], [0.045, 0.03, 0.006], 6));
    }
    const ring = polygonize((x, y, z) => {
      let d = 1e9;
      for (const c of claws) d = Math.min(d, c(x, y, z));
      return d;
    }, { min: [-0.32, -0.32, -0.12], max: [0.32, 0.32, 0.22], cell: 0.01, ao: { dist: 0.04 } });
    this.mesh(g, ring, this.mat.horn);
    this.heartHalo = this.mesh(g, new THREE.SphereGeometry(0.2, 24, 16), new THREE.MeshBasicMaterial({
      color: 0xffffff, transparent: true, opacity: 0.25, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
    }));
    this.heartHalo.userData.noShadow = true;
    this.heartLight = new THREE.PointLight(0xff6020, 2, 2.6, 2);
    this.heartLight.position.set(0, 0, 0.35);
    g.add(this.heartLight);
  }

  // ------------------------------------------------------------------ palette + animation

  setPalette(p) {
    const glow = p.glow ?? 1;
    for (const k of ['primary', 'secondary', 'accent']) this.palette[k].set(p[k]).multiplyScalar(glow);
    const armor = new THREE.Color(p.armor);
    // Obsidian: the palette armor tone, darkened; the lava seams carry the color.
    armor.multiplyScalar(0.55);
    this.mat.scales.color.copy(armor);
    this.mat.head.color.copy(armor);
    this.mat.lid.color.copy(armor);
    this.mat.horn.color.set(p.horn);
    this.mat.membrane.color.set(p.membrane).multiplyScalar(0.7);
    this.mat.tongue.color.set(p.secondary).multiplyScalar(0.14);
    for (const m of [this.mat.scales, this.mat.head]) m.userData.skin.glowColor.value.copy(this.palette.primary);
    this.mat.membrane.userData.skin.glowColor.value.copy(this.palette.secondary).lerp(this.palette.primary, 0.3);
    this.mat.membrane.userData.skin.rimColor.value.copy(this.palette.secondary).multiplyScalar(0.6);
    const mu = this.mouthMat.uniforms;
    mu.uGlow.value.copy(this.palette.primary);
    mu.uLip.value.setRGB(0.2, 0.028, 0.025); mu.uFlesh.value.setRGB(0.075, 0.012, 0.014); mu.uDeep.value.setRGB(0.009, 0.0015, 0.003);
    mu.uGlowFocus.value = 24;
    for (const m of [this.heartMat]) {
      m.uniforms.uHot.value.copy(this.palette.primary);
      m.uniforms.uDeep.value.copy(this.palette.secondary);
    }
    this.eyeMat.uniforms.uIris.value.copy(this.palette.primary);
    this.eyeMat.uniforms.uHot.value.copy(this.palette.accent);
    this.heartHalo.material.color.copy(this.palette.primary);
    this.heartLight.color.copy(this.palette.primary);
    this.mouthLight.color.copy(this.palette.primary);
  }

  update(dt, t, audio, perf) {
    const a = this.anim;
    const dim = perf.dim;
    const awake = perf.awake;

    // Body: breathing chest, beat bob, wings flex on beats and pump with the sub.
    this.body.position.y = perf.breathe * 0.02 - audio.beat * 0.018;
    this.body.scale.set(1 + perf.breathe * 0.004, 1 + perf.breathe * 0.006, 1);
    a.wingFlex = damp(a.wingFlex, audio.beat * 0.6 + audio.sub * 0.5, 9, dt);
    for (const w of this.wings) {
      w.group.rotation.set(-0.03 - a.wingFlex * 0.05, w.side * (0.05 + a.wingFlex * 0.06), w.side * (perf.breathe * 0.025 + a.wingFlex * 0.06 - perf.sleep * 0.12));
    }

    // Jaw: tracks every syllable of the voice (perf.mouth.open is already shaped per syllable), with
    // a snappy open and a slightly softer close; the curve lifts small openings so quick words read.
    const target = clamp01(perf.mouth.open);
    a.jaw = damp(a.jaw, target, target > a.jaw ? 45 : 30, dt);
    const open = a.jaw;
    // Head. A constant downward tilt: the wyrm looks down at the viewer, which shows the snout top.
    // While it sings it lifts its head with the phrase (a slow envelope, not every syllable), so the
    // open mouth faces the viewer instead of splitting down over the throat.
    a.lift = damp(a.lift, Math.min(1, open * 1.6), 3.5, dt);
    this.head.rotation.set(perf.pitch + perf.nod * 0.13 + 0.2 - a.lift * 0.2, perf.yaw * 0.9, perf.roll, 'YXZ');
    const angle = Math.pow(open, 0.8) * 0.52 * (1 - perf.mouth.round * 0.15);
    const width = 1 + perf.mouth.wide * 0.1 - perf.mouth.round * 0.08;
    this.jawPivot.rotation.x = angle;
    this.jaw.scale.x = width;
    this.jaw.updateMatrix();
    this.jawPivot.updateMatrix();
    this.cavity.update(this._jawMatrix.multiplyMatrices(this.jawPivot.matrix, this.jaw.matrix));
    // Draw the soft free edge of each rear cheek fold back toward the hinge. Its attachments
    // remain exactly on the palate and jaw, while the centre forms a curved commissure.
    const cavity = this.cavity, cp = cavity.mesh.geometry.attributes.position.array;
    for (let k = 1; k <= this._cheekRows; k++) {
      const inset = 0.12 * Math.pow(k / this._cheekRows, 2);
      for (let s = 1; s < cavity.sides; s++) {
        const fold = inset * Math.sin(Math.PI * s / cavity.sides);
        cp[(k * cavity.stride + cavity.cols + s) * 3 + 2] -= fold;
        cp[(k * cavity.stride + 2 * cavity.cols + cavity.sides + s) * 3 + 2] -= fold;
      }
    }
    this.mouthMat.uniforms.uPower.value = (0.8 + open * 0.35) * dim;
    // The gullet stays recessed. A broad bright throat washes the whole rear lining into
    // a flat colored panel, especially in the frost palette; keep its light concentrated.
    this.mouthMat.uniforms.uGlowPower.value = (0.018 + open * 0.055 + a.flare * 0.075) * dim;
    this.mouthMat.uniforms.uTime.value = t;
    this.mouthLight.intensity = (open * 0.2 + 0.02) * dim;
    this.mouthOrigin.position.set(0, -0.08 - Math.sin(angle) * 0.4, 0.92);

    // Eyes: lids from eyeOpen (blink, squint, sleep), happy lifts the lower lid, gaze + dilation.
    const lidOpen = clamp01(perf.eyeOpen);
    for (const e of this.eyes) {
      // Lid caps cover the half their pole points to: upper swings from front (shut) to back
      // (open), lower rises from below; a happy squint lifts the lower lid.
      e.upper.rotation.x = 0.55 - 1.45 * lidOpen;
      e.lower.rotation.x = 0.4 + 0.3 * lidOpen - perf.happy * 0.4;
    }
    const em = this.eyeMat.uniforms;
    em.uLook.value.set(perf.look.x, -perf.look.y);
    em.uDilate.value = damp(em.uDilate.value, 0.15 + audio.level * 0.35 + perf.wake * 0.6 + perf.happy * 0.3, 6, dt);
    em.uPower.value = (1.25 + (this.kick?.flash ?? 0) * 0.7 + (this.kick?.vox ?? 0) * 0.3 + perf.wake * 2.5) * (1 - perf.sleep * 0.6) * GLOW_GAIN * 2;

    // Lava: cracks breathe with the bass, flare on beats; the heart pumps with the sub.
    // Kick envelope (core/glow.js): long enough to read, so seams, veins, heart and eyes surge together.
    const kick = (this.kick ??= new KickEnvelope(3.6)).update(dt, t, audio, perf);
    a.flare = kick.flash;
    const crack = (0.35 + audio.bass * 0.7 + a.flare * 1.4 + perf.wake * 2) * dim * GLOW_GAIN;
    for (const m of [this.mat.scales, this.mat.head]) {
      m.userData.skin.glow.value = crack * (m === this.mat.head ? 0.8 : 1);
      m.userData.skin.time.value = t;
    }
    this.mat.membrane.userData.skin.glow.value = (0.16 + audio.mid * 0.3 + a.flare * 0.75) * dim * GLOW_GAIN;
    this.mat.membrane.userData.skin.rim.value = (0.1 + audio.bass * 0.12) * dim;
    this.mat.membrane.userData.skin.time.value = t;
    const pump = 1 + audio.sub * 0.16 + a.flare * 0.08;
    this.orb.scale.setScalar(pump);
    a.coreSpin += dt * (0.4 + audio.energy * 2);
    this.orb.rotation.set(a.coreSpin * 0.3, a.coreSpin, 0);
    this.heartMat.uniforms.uTime.value = t;
    this.heartMat.uniforms.uPower.value = (0.55 + audio.bass * 0.6 + a.flare * 1.1 + perf.wake * 2) * dim * GLOW_GAIN;
    this.heartHalo.scale.setScalar(1 + audio.bass * 0.45 + a.flare * 0.3);
    this.heartHalo.material.opacity = (0.04 + audio.bass * 0.08 + a.flare * 0.08) * dim;
    this.heartLight.intensity = (1.2 + audio.bass * 3 + a.flare * 2) * dim;
    this.throat.scale.setScalar(0.6 + open * 0.6);

    for (const g of this.glows) g.mat.color.copy(this.palette[g.role]).multiplyScalar(g.base * perf.glow[g.channel] * GLOW_GAIN);
    this.group.updateMatrixWorld(true);
    void awake;
  }

  anchors(out) {
    this.head.getWorldPosition(out.head);
    this.mouthOrigin.getWorldPosition(out.mouth);
    for (let i = 0; i < 2; i++) this.nostrils[i].getWorldPosition(out.nostrils[i]);
    out.direction.set(0, -0.35, 1).transformDirection(this.head.matrixWorld);
  }
}
