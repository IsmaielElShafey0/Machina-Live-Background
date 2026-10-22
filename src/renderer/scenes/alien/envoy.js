import * as THREE from 'three';
import { polygonize, surfacePoint, ellipsoid, roundCone, chain, smin, smax } from '../../core/sdf.js';
import { skinMaterial } from '../../core/skin.js';
import { MouthCavity, mouthMaterial } from '../../core/mouth.js';

// VOX-9's head, sculpted from signed-distance fields: a tall cranium sweeping back over a sagittal
// crest, huge glossy almond lenses that fill their sockets, high sharp cheekbones over soft hollows,
// a small refined muzzle and a narrow chin. A neural net glows through the skin of the cranium and
// bioluminescent markings run along the brows and cheekbones.
//
// The mouth is a real mandible: every vertex of the sculpt below the lip line, forward of the
// hinge in front of the ear, is skinned to the jaw with a smooth weight. The chin swings down and
// slightly back around the hinge, the lower lip parts cleanly from the upper lip along the slit, and
// the cheeks stretch between the mouth corners and the hinge, the way a real jaw opens.
// Head-local frame: origin at the face centre (world y ≈ 1.97), +z forward, +y up.

const GLOW_GAIN = 0.5;
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const damp = (a, b, lambda, dt) => a + (b - a) * (1 - Math.exp(-lambda * dt));
const smooth = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };

// Mouth slit and jaw hinge (head frame).
const LIP_Y = -0.352;
const SLIT_H = 0.011;
const SLIT_W = 0.2;
const HINGE = [-0.075, -0.07];   // y, z: just in front of the ear, level with the nose base
const CORNER_Z = 0.44;           // depth of the mouth corners; behind it the jaw line rises to the hinge
const JAW_MAX = 0.27;            // radians at full lip-sync opening
// Soft lips: the centre of the lower lip rides the jaw fully, the corners stay close to the upper
// lip, so the opening is an almond rather than a box. Also used for the cavity's floor rim.
const cornerFollow = (ax) => 1 - 0.88 * Math.pow(smooth(0.0, SLIT_W + 0.035, ax), 1.6);

// Rotate (y, z) about the x axis; used to tilt the cranium back.
const tilt = (fn, angle, cy, cz) => {
  const c = Math.cos(angle), s = Math.sin(angle);
  return (x, y, z) => {
    const dy = y - cy, dz = z - cz;
    return fn(x, cy + dy * c - dz * s, cz + dy * s + dz * c);
  };
};
// A field placed at `centre` with Euler rotation `euler` (the same transform as a mesh), evaluated
// in its local frame. Used so the eye sockets and the lens meshes share one exact orientation.
const oriented = (fn, centre, euler) => {
  const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(...euler)).invert().elements;
  const [cx, cy, cz] = centre;
  return (x, y, z) => {
    const dx = x - cx, dy = y - cy, dz = z - cz;
    return fn(m[0] * dx + m[4] * dy + m[8] * dz, m[1] * dx + m[5] * dy + m[9] * dz, m[2] * dx + m[6] * dy + m[10] * dz);
  };
};

// Eye socket and lens (+x side; the -x side mirrors it).
const EYE_C = [0.262, 0.135, 0.488];
const EYE_E = [0.05, 0.36, 0.42];
const EYE_R = [0.252, 0.118, 0.15];
const LENS_R = [0.238, 0.107, 0.118];

const BASIC_VERT = /* glsl */ `
  varying vec3 vPos;
  varying vec3 vNormalV;
  varying vec3 vViewV;
  void main() {
    vPos = position;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vNormalV = normalize(normalMatrix * normal);
    vViewV = -mv.xyz;
    gl_Position = projectionMatrix * mv;
  }
`;

// Almond lens: deep glossy black with a slow nebula iris whose bright limbal ring and pupil track
// the gaze, studio reflections that stay put while the iris moves, a palette fresnel rim, a lower
// lid that rises when happy, and paired nictitating membranes that close from the corners.
const EYE_FRAG = /* glsl */ `
  uniform vec3 uA;
  uniform vec3 uB;
  uniform vec3 uC;
  uniform vec2 uLook;
  uniform float uTime;
  uniform float uOpen;
  uniform float uHappy;
  uniform float uPower;
  uniform float uSide;
  varying vec3 vPos;
  varying vec3 vNormalV;
  varying vec3 vViewV;
  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
  }
  void main() {
    vec2 p = vPos.xy;
    // The lens is 2.2x wider than tall: work in a frame where the iris is round on the face.
    vec2 q = (p - uLook * vec2(0.34, 0.42)) * vec2(2.2, 1.0);
    float r = length(q), a = atan(q.y, q.x);
    float swirl = a + r * 2.6 - uTime * 0.12;
    float neb = noise(vec2(swirl * 2.2, r * 6.0 - uTime * 0.2)) * 0.6 + noise(vec2(a * 5.0, r * 14.0 + uTime * 0.15)) * 0.4;
    vec3 c = vec3(0.002, 0.004, 0.009);
    // Nebula iris, darkest at its heart; a crisp limbal ring and fine radial fibres.
    float irisR = 0.62;
    float iris = 1.0 - smoothstep(irisR - 0.04, irisR + 0.02, r);
    vec3 nebCol = mix(uA, uB, smoothstep(0.25, 0.85, neb));
    c += nebCol * iris * (0.06 + 0.32 * neb * neb) * smoothstep(0.08, 0.5, r);
    c += uA * iris * pow(0.5 + 0.5 * sin(a * 38.0 + neb * 4.0), 6.0) * smoothstep(0.25, 0.58, r) * 0.18;
    float limbus = exp(-pow((r - irisR) * 22.0, 2.0));
    c += mix(uA, uC, 0.25) * limbus * 0.95;
    // Vertical slit pupil with a faint inner glow.
    float pupil = 1.0 - smoothstep(0.85, 1.05, length(q / vec2(0.07, 0.36)));
    c = mix(c, vec3(0.0, 0.0, 0.002), pupil * 0.96);
    c += uA * exp(-pow(length(q / vec2(0.09, 0.42)) - 1.0, 2.0) * 60.0) * 0.12;
    // Star dust drifting inside the lens.
    vec2 sp = floor((q + 3.0) * 28.0);
    c += uC * step(0.992, hash(sp)) * (0.5 + 0.5 * sin(uTime * 2.0 + hash(sp + 3.0) * 30.0)) * 0.7;
    // Happy: the iris brightens and a soft upward crescent of light rides its top.
    c += mix(uA, uC, 0.4) * exp(-pow((r - irisR - 0.07) * 18.0, 2.0)) * smoothstep(-0.1, 0.4, q.y) * uHappy * 0.9;
    c *= 1.0 + uHappy * 0.35;
    // Gloss: studio reflections fixed on the lens (they do not travel with the iris).
    vec3 n = normalize(vNormalV), v = normalize(vViewV);
    float fres = pow(1.0 - clamp(dot(n, v), 0.0, 1.0), 3.0);
    c += mix(uA, uC, 0.5) * fres * 0.28;
    c += vec3(0.05, 0.065, 0.08) * smoothstep(0.15, 0.95, p.y) * (1.0 - smoothstep(0.6, 1.0, abs(p.x)));
    vec2 h = (p - vec2(-0.42 * uSide, 0.42)) * vec2(1.0, 2.2);
    c += vec3(0.9, 0.97, 1.0) * exp(-dot(h, h) * 55.0) * 1.3;
    vec2 h2 = (p - vec2(0.18 * uSide, -0.42)) * vec2(1.0, 2.0);
    c += mix(uA, uC, 0.6) * exp(-dot(h2, h2) * 90.0) * 0.35;
    // Rim of the lens falls into the socket shadow.
    c *= 0.35 + 0.65 * smoothstep(1.0, 0.72, length(p * vec2(1.0, 1.06)));
    // Lower lid of light rises when happy.
    float lid = -1.05 + uHappy * 0.55 + 0.25 * p.x * p.x * uHappy;
    float under = smoothstep(lid + 0.04, lid - 0.02, p.y);
    vec3 skin = mix(uA, uB, 0.25) * 0.025;
    c = mix(c, skin + uA * exp(-abs(p.y - lid) * 60.0) * 0.4, under * step(0.01, uHappy));
    // Nictitating membranes slide in from the outer and inner corners.
    float aperture = mix(0.0, 1.12, clamp(uOpen, 0.0, 1.0));
    float m = smoothstep(aperture - 0.06, aperture + 0.01, abs(p.x));
    vec3 membrane = mix(uA, uB, 0.3) * 0.035 + vec3(0.01, 0.015, 0.02) * fres;
    membrane += uA * exp(-abs(abs(p.x) - aperture) * 70.0) * 0.35;
    c = mix(c, membrane, m);
    gl_FragColor = vec4(c * uPower, 1.0);
  }
`;

export class Envoy {
  constructor({ shadows = true } = {}) {
    this.group = new THREE.Group();
    this.group.position.y = 1.97;
    this.group.scale.setScalar(1.12);
    this.palette = { primary: new THREE.Color(), secondary: new THREE.Color(), accent: new THREE.Color() };
    this.anim = { flare: 0 };
    this._materials();
    this._head();
    this._jaw();
    this._mouth();
    this._eyes();
    this._markings();
    this.group.traverse((o) => {
      if (o.isMesh && !o.userData.noShadow && !o.material.isShaderMaterial && !o.material.isMeshBasicMaterial) {
        o.castShadow = shadows;
        o.receiveShadow = shadows;
      }
    });
  }

  _materials() {
    this.mat = {
      skin: skinMaterial(new THREE.MeshPhysicalMaterial({
        color: 0x527b79, roughness: 0.36, metalness: 0.04, clearcoat: 0.32, clearcoatRoughness: 0.38,
        sheen: 0.6, sheenRoughness: 0.45, sheenColor: 0x88ffee, vertexColors: true, envMapIntensity: 0.32,
        iridescence: 0.18, iridescenceIOR: 1.3, iridescenceThicknessRange: [180, 420],
      }), { relief: 'smooth', scale: 30, bump: 0.0012, cracks: { width: 0.06, scale: 5.5, coverage: 0.55, flow: 0.12 }, glowAttribute: true, rim: { strength: 0.15 } }),
    };
    this.eyeMats = [];
    // Mouth interior: violet flesh lit from the throat (core/mouth.js), a glossy tongue, pearl teeth.
    this.mouthMat = mouthMaterial({ cavity: true });
    this.mat.tongue = new THREE.MeshPhysicalMaterial({ color: 0x5a1846, roughness: 0.34, clearcoat: 0.9, clearcoatRoughness: 0.2, envMapIntensity: 0.4 });
    this.mat.teeth = new THREE.MeshPhysicalMaterial({ color: 0xcfe6e2, roughness: 0.22, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.1, iridescence: 0.6, envMapIntensity: 0.6, emissive: 0x000000 });
    this.mat.gem = new THREE.MeshBasicMaterial({ toneMapped: false });
    this.mat.dots = new THREE.MeshBasicMaterial({ toneMapped: false });
  }

  mesh(parent, geo, mat, pos = [0, 0, 0], rot = [0, 0, 0], scale = null) {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(...pos);
    m.rotation.set(...rot);
    if (scale) m.scale.set(...scale);
    parent.add(m);
    return m;
  }

  _head() {
    const cranium = tilt(ellipsoid(0, 0.6, -0.22, 0.585, 0.77, 0.84), -0.48, 0.6, -0.22);
    const occiput = ellipsoid(0, 0.98, -0.8, 0.44, 0.48, 0.5);
    // A low sagittal crest runs from the brow over the dome to the occiput.
    const crest = chain([[0, 0.7, 0.47], [0, 1.12, 0.24], [0, 1.4, -0.18], [0, 1.48, -0.72], [0, 1.28, -1.18]], [0.03, 0.06, 0.07, 0.06, 0.03], 16);
    // Swept temporal lobes behind the eyes.
    const lobe = tilt(ellipsoid(0.36, 0.46, -0.12, 0.17, 0.3, 0.42), -0.5, 0.46, -0.12);
    const face = ellipsoid(0, 0.04, 0.2, 0.455, 0.54, 0.42);
    const jawTaper = roundCone(0, -0.02, 0.24, 0, -0.41, 0.35, 0.36, 0.12);
    const muzzle = ellipsoid(0, -0.29, 0.39, 0.2, 0.14, 0.16);
    const cheekbone = roundCone(0.16, -0.015, 0.52, 0.44, 0.07, 0.2, 0.05, 0.05);
    const cheekHollow = ellipsoid(0.31, -0.2, 0.4, 0.07, 0.075, 0.05);
    const brow = roundCone(0.05, 0.305, 0.585, 0.41, 0.36, 0.4, 0.024, 0.04);
    const socket = oriented(ellipsoid(0, 0, 0, ...EYE_R), EYE_C, EYE_E);
    const noseRidge = roundCone(0, 0.08, 0.6, 0, -0.165, 0.646, 0.016, 0.03);
    const nostril = ellipsoid(0.038, -0.175, 0.648, 0.01, 0.03, 0.028);
    const upperLip = ellipsoid(0, -0.325, 0.528, 0.165, 0.034, 0.05);
    const lowerLip = ellipsoid(0, -0.383, 0.52, 0.145, 0.036, 0.05);
    const philtrum = roundCone(0, -0.2, 0.62, 0, -0.29, 0.585, 0.012, 0.016);
    const chin = ellipsoid(0, -0.49, 0.39, 0.14, 0.11, 0.15);
    const ear = ellipsoid(0.395, -0.03, -0.02, 0.012, 0.075, 0.035);
    // The mouth slit, from the lips back into the muzzle.
    // It opens up behind the lips into a taller chamber for the palate and the tongue.
    const slit = (x, y, z) => {
      const h = SLIT_H + Math.max(0, 0.48 - z) * 0.4;
      return Math.max((Math.hypot(x / (SLIT_W + Math.max(0, 0.52 - z) * 0.08), (y - LIP_Y) / h) - 1) * Math.min(h, SLIT_H * 2), 0.3 - z);
    };
    this.headSdf = (x, y, z) => {
      const ax = Math.abs(x);
      let d = smin(cranium(x, y, z), occiput(x, y, z), 0.3);
      d = smin(d, crest(x, y, z), 0.05);
      d = smin(d, lobe(ax, y, z), 0.14);
      d = smin(d, face(x, y, z), 0.25);
      d = smin(d, jawTaper(x, y, z), 0.12);
      d = smin(d, muzzle(x, y, z), 0.1);
      d = smin(d, cheekbone(ax, y, z), 0.07);
      d = smax(d, -cheekHollow(ax, y, z), 0.12);
      d = smin(d, brow(ax, y, z), 0.05);
      d = smin(d, noseRidge(x, y, z), 0.05);
      d = smin(d, philtrum(x, y, z), 0.03);
      d = smin(d, upperLip(x, y, z), 0.035);
      d = smin(d, lowerLip(x, y, z), 0.03);
      d = smin(d, chin(x, y, z), 0.07);
      d = smax(d, -socket(ax, y, z), 0.03);
      d = smax(d, -nostril(ax, y, z), 0.012);
      d = smax(d, -ear(ax, y, z), 0.02);
      d = smax(d, -slit(x, y, z), 0.008);
      return d;
    };
    const geo = polygonize(this.headSdf, {
      min: [-0.72, -0.72, -1.36], max: [0.72, 1.62, 0.78], cell: 0.0165, ao: { dist: 0.1, strength: 1.2 },
      // The neural net glows over the cranium and fades out over the face.
      attributes: { aGlow: (x, y, z) => Math.min(1, Math.max(0, (y - 0.3) * 1.6) + Math.max(0, -z - 0.2) * 0.8) },
    });
    this.headMesh = this.mesh(this.group, geo, this.mat.skin);
    this.headMesh.frustumCulled = false;
    const rest = geo.attributes.position.array;
    this._headRest = rest.slice();
    this._headNormals = geo.attributes.normal.array.slice();
    // Jaw skin weights: below the lip line and forward of the hinge. Across the slit the split is
    // sharp (the lips part cleanly); toward the corners and along the jaw line it widens, so the
    // cheeks stretch between the mouth corners and the hinge instead of tearing.
    const moving = [], weights = [];
    const [hy, hz] = HINGE;
    for (let i = 0; i < rest.length / 3; i++) {
      const x = rest[i * 3], y = rest[i * 3 + 1], z = rest[i * 3 + 2], ax = Math.abs(x);
      const back = clamp01((CORNER_Z - z) / (CORNER_Z - hz));
      const line = LIP_Y + (hy - LIP_Y) * back * back * (3 - 2 * back);
      const inSlit = (1 - smooth(SLIT_W - 0.04, SLIT_W + 0.06, ax)) * smooth(0.28, 0.36, z);
      const width = 0.006 + (1 - inSlit) * 0.075;
      let w = 1 - smooth(-width, width, y - line);
      w *= smooth(hz - 0.14, hz + 0.08, z);
      // Near the lip line the lower lip is soft tissue, pinned at the corners; the chin is rigid.
      const lipZone = 1 - smooth(0.025, 0.14, LIP_Y - y);
      w *= 1 + (cornerFollow(ax) - 1) * lipZone;
      if (w > 0.001) { moving.push(i); weights.push(w); }
    }
    this._headMoving = new Uint32Array(moving);
    this._headWeight = new Float32Array(weights);
    geo.attributes.position.setUsage(THREE.DynamicDrawUsage);
    geo.attributes.normal.setUsage(THREE.DynamicDrawUsage);
  }

  _jaw() {
    const pivot = (this.jawPivot = new THREE.Group());
    pivot.position.set(0, HINGE[0], HINGE[1]);
    this.group.add(pivot);
    const jaw = (this.jaw = new THREE.Group());
    jaw.position.set(0, -HINGE[0], -HINGE[1]);
    pivot.add(jaw);
    // Tongue resting on the floor of the mouth, with a shallow central groove and soft lobes.
    const tongue = new THREE.SphereGeometry(1, 32, 16);
    const tp = tongue.attributes.position;
    for (let i = 0; i < tp.count; i++) {
      const x = tp.getX(i), y = tp.getY(i), z = tp.getZ(i);
      tp.setY(i, y - Math.exp(-x * x * 90) * Math.max(0, y) * (0.12 + z * 0.025));
    }
    tongue.computeVertexNormals();
    this.mesh(jaw, tongue, this.mat.tongue, [0, LIP_Y - 0.045, 0.39], [0.1, 0, 0], [0.12, 0.026, 0.12]).userData.noShadow = true;
    // Lower teeth: a row of small pearl teeth just inside the lower lip.
    this.lowerTeeth = this.mesh(jaw, this._teethRow(-1), this.mat.teeth);
    this.lowerTeeth.userData.noShadow = true;
  }

  // A curved row of small, slightly pointed pearl teeth following the inside of a lip.
  // dir = +1 hangs from the palate (upper row), -1 stands on the jaw (lower row).
  _teethRow(dir) {
    const parts = [], n = 10;
    for (let i = 0; i < n; i++) {
      const u = ((i + 0.5) / n * 2 - 1) * 0.8, x = u * 0.15, z = 0.47 - 0.33 * x * x - 0.005;
      const h = 0.02 * (1 - 0.35 * u * u);
      const g = new THREE.CapsuleGeometry(0.0085 * (1 - 0.25 * u * u), h * 0.6, 3, 8);
      g.scale(1, 1, 0.75);
      g.rotateY(-u * 0.7);
      const base = LIP_Y + dir * 0.0095;
      g.translate(x, base - dir * h * 0.5, z);
      parts.push(g);
    }
    const merged = mergeParts(parts);
    for (const p of parts) p.dispose();
    return merged;
  }

  // The roof is anchored to the head; the floor and lower lip ride the mandible. Cheek walls
  // bridge the two, so no gap shows at the corners at any opening or head turn.
  _mouth() {
    this._jawMatrix = new THREE.Matrix4();
    this._roofMatrix = new THREE.Matrix4();
    const half = (t) => 0.06 + t * (SLIT_W + 0.006 - 0.06);
    const front = (x) => 0.505 - 0.42 * x * x;
    this.cavity = new MouthCavity({
      rows: 18, cols: 24, sides: 8, bulge: 0.01,
      followUV: (u, t) => (0.2 + 0.8 * t * t * (3 - 2 * t)) * (1 + (cornerFollow(Math.abs(u) * half(t)) - 1) * Math.pow(t, 3)),
      material: this.mouthMat,
      roof: (u, t, out) => {
        const x = u * half(t);
        out.x = x;
        out.z = 0.31 + t * (front(x) - 0.31);
        out.y = LIP_Y + SLIT_H * 0.5 + 0.8 * Math.max(0, 0.48 - out.z) * 0.4 * (1 - 0.5 * u * u);
      },
      floor: (u, t, out) => {
        const x = u * half(t);
        out.x = x;
        out.z = 0.31 + t * (front(x) - 0.31);
        out.y = LIP_Y - SLIT_H * 0.5 - 0.5 * Math.max(0, 0.48 - out.z) * 0.4 * (1 - u * u);
      },
    });
    this.group.add(this.cavity.mesh);
    // Upper teeth hang from the palate just behind the upper lip.
    this.upperTeeth = this.mesh(this.group, this._teethRow(1), this.mat.teeth);
    this.upperTeeth.userData.noShadow = true;
    this._updateMouth();
  }

  _updateMouth() {
    this.jawPivot.updateMatrix(); this.jaw.updateMatrix();
    this._jawMatrix.multiplyMatrices(this.jawPivot.matrix, this.jaw.matrix);
    this.cavity.update(this._jawMatrix, this._roofMatrix);
    const e = this._jawMatrix.elements;
    const p = this.headMesh.geometry.attributes.position.array;
    const n = this.headMesh.geometry.attributes.normal.array;
    const R = this._headRest, N = this._headNormals, W = this._headWeight, M = this._headMoving;
    for (let j = 0; j < M.length; j++) {
      const i = M[j], w = W[j], k = i * 3;
      const x = R[k], y = R[k + 1], z = R[k + 2];
      p[k] = x + w * (e[0] * x + e[4] * y + e[8] * z + e[12] - x);
      p[k + 1] = y + w * (e[1] * x + e[5] * y + e[9] * z + e[13] - y);
      p[k + 2] = z + w * (e[2] * x + e[6] * y + e[10] * z + e[14] - z);
      // Normals turn with the jaw, blended by the same weight.
      const nx = N[k], ny = N[k + 1], nz = N[k + 2];
      const qx = nx + w * (e[0] * nx + e[4] * ny + e[8] * nz - nx);
      const qy = ny + w * (e[1] * nx + e[5] * ny + e[9] * nz - ny);
      const qz = nz + w * (e[2] * nx + e[6] * ny + e[10] * nz - nz);
      const inv = 1 / Math.max(1e-8, Math.hypot(qx, qy, qz));
      n[k] = qx * inv; n[k + 1] = qy * inv; n[k + 2] = qz * inv;
    }
    this.headMesh.geometry.attributes.position.needsUpdate = true;
    this.headMesh.geometry.attributes.normal.needsUpdate = true;
  }

  _eyes() {
    this.eyes = [];
    for (const side of [-1, 1]) {
      const mat = new THREE.ShaderMaterial({
        vertexShader: BASIC_VERT, fragmentShader: EYE_FRAG,
        uniforms: {
          uA: { value: this.palette.primary }, uB: { value: this.palette.secondary }, uC: { value: this.palette.accent },
          uLook: { value: new THREE.Vector2() },
          uTime: { value: 0 }, uOpen: { value: 1 }, uHappy: { value: 0 }, uPower: { value: 1 }, uSide: { value: side },
        },
      });
      // The lens shares the socket's exact orientation and sits just inside its opening.
      const rot = [EYE_E[0], side * EYE_E[1], side * EYE_E[2]];
      const off = new THREE.Vector3(0, 0, 0.022).applyEuler(new THREE.Euler(...rot));
      const e = this.mesh(this.group, new THREE.SphereGeometry(1, 56, 28), mat,
        [side * EYE_C[0] + off.x, EYE_C[1] + off.y, EYE_C[2] + off.z], rot, LENS_R);
      e.userData.noShadow = true;
      this.eyes.push({ mesh: e, mat, side });
    }
  }

  // Bioluminescent markings: a brow-centre gem and rows of dots along the brows, cheekbones and
  // temples, seated on the sculpted skin. They ripple outward from the gem on every kick.
  _markings() {
    const sdf = this.headSdf;
    const spots = [];
    const add = (x, y, z, s, ring) => {
      const p = surfacePoint(sdf, x, y, z);
      if (p) spots.push({ p, s, ring });
    };
    for (const side of [-1, 1]) {
      for (let k = 0; k < 5; k++) add(side * (0.15 + k * 0.07), 0.39 + k * 0.022, 0.6 - k * 0.05, 0.011 - k * 0.0012, 1 + k * 0.25);
      for (let k = 0; k < 6; k++) add(side * (0.43 + k * 0.012), 0.02 - k * 0.075, 0.42 - k * 0.07, 0.012 - k * 0.0011, 1.5 + k * 0.3);
      for (let k = 0; k < 4; k++) add(side * (0.47 - k * 0.01), 0.3 + k * 0.1, 0.18 - k * 0.07, 0.01 - k * 0.0012, 2 + k * 0.3);
    }
    const geo = new THREE.SphereGeometry(1, 10, 6);
    this.dots = new THREE.InstancedMesh(geo, this.mat.dots, spots.length);
    this.dots.userData.noShadow = true;
    const d = new THREE.Object3D();
    spots.forEach(({ p, s }, i) => {
      d.position.set(p.x, p.y, p.z);
      d.scale.set(s, s, s * 0.5);
      d.lookAt(p.x + p.nx, p.y + p.ny, p.z + p.nz);
      d.updateMatrix();
      this.dots.setMatrixAt(i, d.matrix);
    });
    this._dotRings = spots.map((s) => s.ring);
    this.dots.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(spots.length * 3), 3);
    this.group.add(this.dots);
    const g = surfacePoint(sdf, 0, 0.36, 0.7);
    this.gem = this.mesh(this.group, new THREE.OctahedronGeometry(1, 0), this.mat.gem, [g.x, g.y, g.z + 0.006], [0, 0, 0], [0.022, 0.04, 0.012]);
    this.gem.userData.noShadow = true;
    this._dotColor = new THREE.Color();
  }

  setPalette(p) {
    const glow = p.glow ?? 1;
    for (const k of ['primary', 'secondary', 'accent']) this.palette[k].set(p[k]).multiplyScalar(glow);
    const m = this.mat.skin;
    m.color.set(p.skin);
    m.sheenColor.copy(this.palette.primary).multiplyScalar(0.6);
    m.userData.skin.glowColor.value.copy(this.palette.secondary).lerp(this.palette.primary, 0.35);
    m.userData.skin.rimColor.value.copy(this.palette.primary).multiplyScalar(0.6);
    const mu = this.mouthMat.uniforms;
    mu.uGlow.value.copy(this.palette.secondary);
    mu.uLip.value.setRGB(0.09, 0.03, 0.065); mu.uFlesh.value.setRGB(0.075, 0.022, 0.05); mu.uDeep.value.setRGB(0.004, 0.0015, 0.005);
    mu.uGlowFocus.value = 14; mu.uSpots.value = 0.02;
    this.mat.tongue.color.setRGB(0.26, 0.065, 0.17).lerp(this.palette.secondary, 0.06);
    this.mat.teeth.color.set('#9fb9b4').lerp(this.palette.accent, 0.15);
    this.mat.teeth.emissive.copy(this.palette.primary).multiplyScalar(0.02);
  }

  update(dt, t, audio, perf) {
    const a = this.anim;
    const dim = perf.dim;
    const kick = this.kick;
    a.flare = kick ? kick.flash : damp(a.flare, audio.beat, 14, dt);
    this.group.rotation.set(perf.pitch + perf.nod * 0.14, perf.yaw, perf.roll, 'YXZ');
    this.group.position.y = 1.97 - audio.beat * 0.016 * perf.awake;

    // Mandible: rotates down about the hinge and glides a little forward, as a condyle does.
    const open = clamp01(perf.mouth.open);
    const angle = Math.pow(open, 0.9) * JAW_MAX;
    this.jawPivot.rotation.x = angle;
    this.jawPivot.position.set(0, HINGE[0] - open * 0.008, HINGE[1] + open * 0.014);
    this.jaw.scale.x = 1 + perf.mouth.wide * 0.1 - perf.mouth.round * 0.14;
    this._updateMouth();
    this.upperTeeth.visible = this.lowerTeeth.visible = open > 0.07;
    this.mouthMat.uniforms.uPower.value = (0.85 + open * 0.3) * dim;
    this.mouthMat.uniforms.uGlowPower.value = (0.01 + open * 0.025 + a.flare * 0.05) * dim;
    this.mouthMat.uniforms.uTime.value = t;

    for (const e of this.eyes) {
      const u = e.mat.uniforms;
      u.uTime.value = t;
      u.uOpen.value = perf.sleep > 0.1 ? Math.max(0.1, perf.eyeOpen) : perf.eyeOpen;
      u.uHappy.value = perf.happy;
      u.uLook.value.set(perf.look.x, -perf.look.y);
      u.uPower.value = (1 + a.flare * 0.8 + (kick?.vox ?? 0) * 0.3 + perf.wake * 2) * (1 - perf.sleep * 0.6) * GLOW_GAIN * 2;
    }
    // Neural net: pulses with bass and beats, flares on waking.
    const net = (0.3 + audio.bass * 0.7 + a.flare * 1.4 + perf.wake * 2) * dim * GLOW_GAIN;
    const s = this.mat.skin.userData.skin;
    s.glow.value = net;
    s.time.value = t;
    s.rim.value = (0.1 + audio.mid * 0.12 + a.flare * 0.1) * dim;
    // Markings ripple outward from the brow gem; the gem answers the voice too.
    const vox = kick?.vox ?? 0;
    this.mat.gem.color.copy(this.palette.accent).lerp(this.palette.primary, 0.4).multiplyScalar((0.5 + a.flare * 1.6 + vox * 1.2 + perf.wake * 2) * dim);
    for (let i = 0; i < this._dotRings.length; i++) {
      const f = kick ? kick.at(t, this._dotRings[i] * 0.06) : a.flare;
      this._dotColor.copy(i % 3 ? this.palette.primary : this.palette.secondary).multiplyScalar((0.22 + f * 1.4 + audio.high * 0.15 + perf.wake) * dim);
      this.dots.setColorAt(i, this._dotColor);
    }
    this.dots.instanceColor.needsUpdate = true;
  }
}

function mergeParts(parts) {
  let count = 0, icount = 0;
  for (const g of parts) { count += g.attributes.position.count; icount += g.index ? g.index.count : g.attributes.position.count; }
  const pos = new Float32Array(count * 3), nrm = new Float32Array(count * 3), idx = [];
  let o = 0;
  for (const g of parts) {
    pos.set(g.attributes.position.array, o * 3);
    nrm.set(g.attributes.normal.array, o * 3);
    if (g.index) for (let i = 0; i < g.index.count; i++) idx.push(g.index.array[i] + o);
    else for (let i = 0; i < g.attributes.position.count; i++) idx.push(i + o);
    o += g.attributes.position.count;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  geo.setIndex(idx);
  return geo;
}
