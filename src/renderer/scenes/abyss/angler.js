import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { polygonize, surfacePoint, ellipsoid, roundCone, sphere, smin, smax, noise3, cellSize } from '../../core/sdf.js';
import { skinMaterial } from '../../core/skin.js';
import { KICK_GLSL, Spring, glowSprite, GlowField } from '../../core/glow.js';
import { mouthMaterial, MouthCavity } from '../../core/mouth.js';
import { ribbon } from '../../core/ribbon.js';

// THE LURE, a hadal anglerfish sculpted from signed-distance fields and lit by its own lantern:
// a head that is mostly mouth, an underbite of glass fangs, small tapetum eyes under arched brow
// crests, gill slits, rows of photophores, a chin barbel, and a jointed fishing rod whose bulb is
// the key light of the whole scene (a shadow-casting spot that swings with it).
// Hierarchy: group (hover) → body → head (yaw / pitch / roll) → jawPivot → jaw, and head → lure → bulb.
// Head-local frame: origin at the head centre, +z forward, +y up. The jaw's frame is the head's
// while the mouth is shut.

const TAU = Math.PI * 2;
const GLOW_GAIN = 0.5;
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const sstep = (a, b, v) => { const t = clamp01((v - a) / (b - a)); return t * t * (3 - 2 * t); };
const ease = (t) => t * t * (3 - 2 * t);

const HEAD_POS = new THREE.Vector3(0, 1.25, 0.05);
const BASE_YAW = -0.2;              // the fish hovers slightly turned, for depth, but still faces the viewer;
                                    // its eyes turn back by the same angle (see uLook) so it looks at you
const JAW_PIVOT = [0, -0.22, -0.72];
const JAW_SWING = 0.5;              // radians at perf.mouth.open = 1 (the Performer caps open at 0.85)
const EYE = [0.6, 0.7, 0.8], EYE_R = 0.125;
const LURE_PATH = [[0.06, 0.95, 0.45], [0.09, 1.42, 0.5], [0.11, 1.78, 0.9], [0.13, 1.86, 1.42], [0.13, 1.66, 1.84], [0.13, 1.36, 1.96]];
const BULB = [0.13, 1.26, 1.97];    // where the bulb hangs at rest (head space)

// ------------------------------------------------------------------ the mouth, as one piece of anatomy
// Mouth line: the corners droop (a permanent scowl); seen from above the upper lip is a half
// ellipse in front of the corners and runs straight back behind them.
const LIP_W = 1.3, LIP_D = 0.92, LIP_Z = 0.25;
const lipY = (x) => -0.1 - 0.24 * Math.min(1, (x / LIP_W) ** 2);
const LIP_YC = lipY(LIP_W);
// Distance from that outline in the xz plane (negative inside the mouth).
function lipOutline(x, z) {
  const ax = Math.abs(x);
  if (z < LIP_Z) return ax - LIP_W;
  const dz = z - LIP_Z, k0 = Math.hypot(ax / LIP_W, dz / LIP_D);
  if (k0 < 1e-6) return -LIP_D;
  return (k0 * (k0 - 1)) / Math.hypot(ax / (LIP_W * LIP_W), dz / (LIP_D * LIP_D));
}
// Point of the outline at angle a (0 = front centre, ±π/2 = the corners), pushed `out` along its normal.
function lipPoint(a, out, o) {
  let nx = Math.sin(a) / LIP_W, nz = Math.cos(a) / LIP_D;
  const l = Math.hypot(nx, nz);
  nx /= l; nz /= l;
  o.x = LIP_W * Math.sin(a) + nx * out; o.z = LIP_Z + LIP_D * Math.cos(a) + nz * out; o.nx = nx; o.nz = nz;
  return o;
}

// The lining is a funnel: rays fan out from the gullet to a rim that lies 0.09 inside the lip
// outline (so the rim is buried in the lips). Head and jaw are hollowed along the same surfaces
// with a clearance, which is what keeps skin from ever poking through the lining.
const THROAT = [0, -0.27, -0.36];
const RIM_A = LIP_W - 0.09, RIM_B = LIP_D - 0.09;
const PHI_MAX = Math.atan2(RIM_A, LIP_Z - THROAT[2]);   // direction of a mouth corner, seen from the gullet
const S0 = 0.06;                    // the gullet ring, as a share of the way to the lips
const VOID = 0.965, GAP = 0.035;    // the hollow stops short of the rim; its clearance round the lining
function rimDist(phi) {
  const sx = Math.sin(phi) / RIM_A, cz = Math.cos(phi) / RIM_B, oz = (THROAT[2] - LIP_Z) / RIM_B;
  const A = sx * sx + cz * cz, B = oz * cz, C = oz * oz - 1;
  return (-B + Math.sqrt(Math.max(0, B * B - A * C))) / A;
}
// Heights of the palate and of the tongue bed at angle phi, share s of the way out.
function roofY(phi, s) {
  const k = phi / PHI_MAX, g = clamp01((s - S0) / (1 - S0)), yRim = lipY(Math.sin(phi) * rimDist(phi)) + 0.015;
  return THROAT[1] + 0.05 + (yRim - THROAT[1] - 0.05) * ease(g) + 0.2 * Math.sin(Math.PI * Math.pow(g, 0.85)) * (1 - 0.55 * k * k);
}
function floorY(phi, s) {
  const k = phi / PHI_MAX, g = clamp01((s - S0) / (1 - S0)), yRim = lipY(Math.sin(phi) * rimDist(phi)) - 0.04;
  return THROAT[1] - 0.05 + (yRim - THROAT[1] + 0.05) * ease(g) - 0.3 * Math.sin(Math.PI * Math.pow(g, 0.9)) * (1 - 0.5 * k * k);
}
// Footprint of the hollow at (x, z): its polar coordinates and a distance to its edge (negative inside).
const _h = { phi: 0, s: 0, d: 0 };
function hollow(x, z) {
  const dz = z - THROAT[2], rho = Math.hypot(x, dz), a = Math.atan2(x, dz);
  const phi = clamp(a, -PHI_MAX, PHI_MAX), R = rimDist(phi);
  _h.phi = phi; _h.s = Math.min(1, rho / R);
  _h.d = Math.max(rho - R * VOID, (Math.abs(a) - PHI_MAX) * rho - GAP);
  return _h;
}
// Mouth-corner webs hang from the lip line behind each corner into slots of the jaw: this is how far.
const webDrop = (z) => 0.1 + 0.5 * clamp01(z + 0.72);

// ------------------------------------------------------------------ shaders

// Imbricated scales for core/skin.js: every cell of the jittered lattice is a plate that rises
// towards the tail and drops into a groove before the next one, so the scales overlap along the
// body like shingles. Exact gradients, as the built-in reliefs.
const SCALES = /* glsl */ `
  vec3 scR1, scR2; vec2 scC = skinCellsVI(q, scR1, scR2, skinId);
  vec3 scG1 = -scR1 / max(scC.x, 1e-4), scG2 = -scR2 / max(scC.y, 1e-4);
  vec2 scE = skinStep(0.0, 0.13 + skinFw, scC.y - scC.x);
  vec3 scN = normalize(vSkinNrm), scF = vSkinPos - uSnout;
  scF -= scN * dot(scF, scN);
  scF /= max(length(scF), 1e-3);
  float scT = 0.5 - dot(scR1, scF) * 1.15, scRamp = 0.3 + 0.7 * clamp(scT, 0.0, 1.0);
  vec4 scFine = skinNoiseD(q * 4.3);
  skinH = scE.x * scRamp * 0.9 + scFine.x * 0.1;
  skinG = scE.y * (scG2 - scG1) * scRamp * 0.9 + scF * (scE.x * 0.72 * step(0.0, scT) * step(scT, 1.0)) + scFine.yzw * 0.43;`;
const SKIN_PARS = /* glsl */ `
  uniform vec3 uLure, uLureCol, uOrgan, uGill, uLipCol, uWebCol, uBellyCol, uSnout;
  uniform vec3 uGlowLvl;    // photophore glow in the flesh: resting level, kick flash; z: how far the lantern soaks into thin flesh
  uniform vec4 uKick;
  varying float vLip, vOrgan;
  ${KICK_GLSL}
  float gillMask(vec3 p) {
    float m = 0.0;
    for (int i = 0; i < 3; i++) {
      float fi = float(i);
      vec3 g = (vec3(abs(p.x), p.yz) - vec3(1.42 - fi * 0.03, 0.04 - fi * 0.02, -0.34 - fi * 0.17)) / vec3(0.3, 0.38, 0.055);
      m += exp(-dot(g, g) * 1.6);
    }
    return m;
  }`;
// Zoned albedo and wetness: broad mottling, a paler belly, dusky wet lips and gums.
const SKIN_SURFACE = /* glsl */ `
  {
    float mott = skinNoise(vSkinPos * 2.3) * 0.6 + skinNoise(vSkinPos * 6.1 + 4.0) * 0.4;
    float belly = smoothstep(-0.15, -0.8, normalize(vSkinNrm).y);
    diffuseColor.rgb *= mix(0.5, 1.25, mott);
    diffuseColor.rgb = mix(diffuseColor.rgb, uBellyCol, belly * 0.55);
    diffuseColor.rgb = mix(diffuseColor.rgb, uLipCol, min(vLip, 1.0) * 0.85);
    diffuseColor.rgb = mix(diffuseColor.rgb, uWebCol, clamp(vLip - 1.0, 0.0, 1.0));     // the mouth-corner webs are bare flesh
    roughnessFactor = clamp(mix(roughnessFactor, 0.32, min(vLip, 1.0) * 0.8) + (mott - 0.5) * 0.3, 0.08, 1.0);
  }`;
const SKIN_GLOW = /* glsl */ `
  {
    // Photophores light the flesh round them, and a kick runs through them from the lure outwards;
    // the lantern soaks into thin flesh (lips, crests, webs); the gill slits glow from inside.
    float lureD = length(uLure - vSkinPos);
    totalEmissiveRadiance += uOrgan * vOrgan * (uGlowLvl.x + uGlowLvl.y * kickFlash(uKick, lureD * 0.11, 3.6));
    totalEmissiveRadiance += uLureCol * (diffuseColor.rgb * 6.0 + 0.02) * vSkinThin * uGlowLvl.z / (1.0 + lureD * lureD * 1.4);
    totalEmissiveRadiance += uGill * gillMask(vSkinPos);
  }`;

const EYE_VERT = /* glsl */ `
  varying vec3 vPos, vEye;
  void main() {
    vPos = position;
    vEye = (inverse(modelMatrix) * vec4(cameraPosition, 1.0)).xyz;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }`;
// A deep-sea eye: the iris is a disc set back inside the globe and seen through the cornea's
// refraction, so it has real depth; the pupil dilates, and the tapetum behind it shines back at
// whoever looks straight in. Catchlights come from the cornea mesh in front of it.
const EYE_FRAG = /* glsl */ `
  uniform vec3 uIris, uShine;
  uniform vec2 uLook;       // gaze, radians (yaw, pitch)
  uniform vec3 uState;      // pupil radius (share of the iris), tapetum level, overall level
  varying vec3 vPos, vEye;
  float eh(vec2 p) { vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
  float en(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
    return mix(mix(eh(i), eh(i + vec2(1, 0)), f.x), mix(eh(i + vec2(0, 1)), eh(i + vec2(1, 1)), f.x), f.y); }
  vec3 turn(vec3 v) {
    float cy = cos(uLook.x), sy = sin(uLook.x), cx = cos(uLook.y), sx = sin(uLook.y);
    v.xz = vec2(v.x * cy - v.z * sy, v.x * sy + v.z * cy);
    v.yz = vec2(v.y * cx - v.z * sx, v.y * sx + v.z * cx);
    return v;
  }
  void main() {
    vec3 p = turn(normalize(vPos)), d = turn(normalize(vPos - vEye));
    vec3 r = refract(d, p, 0.75);
    vec3 col = vec3(0.006, 0.009, 0.012) * (0.4 + 0.6 * p.z);
    const float PLANE = 0.6, IRIS = 0.62;
    if (p.z > PLANE && r.z < -0.02) {
      vec2 q = p.xy + r.xy * ((PLANE - p.z) / r.z);
      float rr = length(q) / IRIS;
      if (rr < 1.0) {
        float a = atan(q.y, q.x), pr = uState.x;
        float fib = en(vec2(a * 9.0, rr * 2.5)) * 0.55 + en(vec2(a * 26.0, rr * 7.0)) * 0.45;
        float open = smoothstep(pr, pr + 0.05, rr);
        vec3 iris = uIris * (0.2 + fib) * (0.35 + 0.65 * smoothstep(pr, pr + 0.4, rr));
        iris += uIris * 1.1 * exp(-pow((rr - pr - 0.07) * 10.0, 2.0));          // collarette round the pupil
        col = iris * open * (1.0 - smoothstep(0.78, 1.0, rr)) * uState.z;        // dark limbal ring
        col += uShine * (1.0 - open) * (0.12 + 0.88 * pow(max(-d.z, 0.0), 4.0)) * uState.y;
      }
    }
    gl_FragColor = vec4(col, 1.0);
  }`;

const ESCA_VERT = /* glsl */ `
  varying vec3 vN, vV, vP;
  void main() {
    vP = position;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vN = normalMatrix * normal; vV = -mv.xyz;
    gl_Position = projectionMatrix * mv;
  }`;
// The bulb's membrane: a translucent skin with veins and drifting specks round the hot core.
const ESCA_FRAG = /* glsl */ `
  uniform vec3 uColor;
  uniform float uPower, uTime;
  varying vec3 vN, vV, vP;
  void main() {
    vec3 n = normalize(vP);
    float facing = clamp(dot(normalize(vN), normalize(vV)), 0.0, 1.0), shell = pow(1.0 - facing, 2.0);
    float veins = pow(0.5 + 0.5 * sin(n.y * 17.0 + sin(n.x * 9.0 + uTime * 0.7) * 1.8 + n.z * 6.0), 5.0);
    float specks = pow(0.5 + 0.5 * sin(n.x * 31.0 + uTime) * sin(n.y * 27.0 - uTime * 0.6) * sin(n.z * 29.0), 10.0);
    vec3 col = uColor * (0.16 + shell * 0.8 + veins * 0.3 + pow(facing, 2.5) * 1.5) + vec3(specks * 0.4);
    gl_FragColor = vec4(col * uPower, 0.45 + shell * 0.45);
  }`;

// Photophores: lens organs lying flush in the skin (bright core, dark collar, thin bright rim).
const ORGAN_VERT = /* glsl */ `
  attribute vec4 aInfo;     // kick delay (s), colour (0 primary … 1 secondary, 2 accent), resting level, seed (+1: a lip organ, follows the voice)
  uniform vec4 uKick;
  uniform vec3 uPri, uSec, uAcc, uLevel;   // uLevel: time, power, voice
  varying vec2 vUv;
  varying vec3 vColor;
  ${KICK_GLSL}
  void main() {
    vUv = uv * 2.0 - 1.0;
    float seed = fract(aInfo.w);
    float tw = 0.7 + 0.3 * sin(uLevel.x * (1.1 + seed * 2.3) + seed * 40.0);
    vec3 c = aInfo.y > 1.5 ? uAcc : mix(uPri, uSec, aInfo.y);
    vColor = c * (aInfo.z * tw + kickFlash(uKick, aInfo.x, 3.6) * 1.5 + step(1.0, aInfo.w) * uLevel.z * 1.1) * uLevel.y;
    gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
  }`;
const ORGAN_FRAG = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vColor;
  void main() {
    float r = length(vUv);
    float collar = smoothstep(0.5, 0.66, r) * (1.0 - smoothstep(0.8, 0.9, r));
    float rim = smoothstep(0.8, 0.88, r) * (1.0 - smoothstep(0.9, 1.0, r));
    vec3 col = vColor * ((0.3 + 1.5 * exp(-r * r * 4.5)) * (1.0 - 0.75 * collar) + rim * 0.9);
    gl_FragColor = vec4(col, 1.0 - smoothstep(0.86, 1.0, r));
  }`;

// A tapering tube along a curve, with the distance along it (0..1) baked as aS.
function tubeGeometry(points, radius, tubular = 48, radial = 7) {
  const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)));
  const geo = new THREE.TubeGeometry(curve, tubular, 1, radial, false);
  const pos = geo.attributes.position, along = new Float32Array(pos.count), c = new THREE.Vector3();
  for (let i = 0; i <= tubular; i++) {
    const u = i / tubular, r = radius(u);
    curve.getPointAt(u, c);
    for (let j = 0; j <= radial; j++) {
      const k = i * (radial + 1) + j;
      pos.setXYZ(k, c.x + (pos.getX(k) - c.x) * r, c.y + (pos.getY(k) - c.y) * r, c.z + (pos.getZ(k) - c.z) * r);
      along[k] = u;
    }
  }
  geo.setAttribute('aS', new THREE.BufferAttribute(along, 1));
  return geo;
}

const _m = new THREE.Matrix4();
const _x = new THREE.Vector3(), _y = new THREE.Vector3(), _z = new THREE.Vector3(), _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _c = new THREE.Color();

export class Angler {
  constructor(ctx, kick) {
    this.quality = ctx.quality;
    this.camera = ctx.camera;
    this.kick = kick;
    this.group = new THREE.Group();
    this.body = new THREE.Group();
    this.group.add(this.body);
    this.group.rotation.y = BASE_YAW;
    this.fx = new THREE.Group();      // world-space glow sprites of the bulb (the scene adds it)
    this.palette = { primary: new THREE.Color(), secondary: new THREE.Color(), accent: new THREE.Color() };
    // What the rest of the scene needs of the lantern: where it is, how bright, and where the gills vent.
    this.lantern = { world: new THREE.Vector3(0, 2.5, 2), level: 1 };
    this.gills = [new THREE.Vector3(), new THREE.Vector3()];
    this.springs = {
      bob: new Spring({ stiffness: 90, damping: 9 }),
      rodX: new Spring({ stiffness: 38, damping: 5 }), rodZ: new Spring({ stiffness: 38, damping: 5 }),
      bulbX: new Spring({ stiffness: 20, damping: 2.6 }), bulbZ: new Spring({ stiffness: 20, damping: 2.6 }),
      barbX: new Spring({ stiffness: 26, damping: 3.5 }), barbZ: new Spring({ stiffness: 26, damping: 3.5 }),
    };
    this._pose = { yaw: 0, pitch: 0, pupil: 0.3 };
    this._col = new THREE.Color();
    this._jawMatrix = new THREE.Matrix4();
    this._jawInverse = new THREE.Matrix4();
    this._lure = new THREE.Vector3();

    this._materials();
    this._sculpt();
    this._mouth();
    this._teeth();
    this._eyes();
    this._lureRig();
    this._photophores();
    this._barbel();
  }

  // ------------------------------------------------------------------ materials

  _materials() {
    const color = () => ({ value: new THREE.Color() });
    // One skin program, three sets of uniforms: the lantern and the snout sit elsewhere in each mesh's own space.
    const skin = (snout) => {
      const U = {
        uLure: { value: new THREE.Vector3(...BULB) }, uLureCol: color(), uOrgan: color(), uGill: color(), uLipCol: color(), uWebCol: color(), uBellyCol: color(),
        uSnout: { value: new THREE.Vector3(...snout) }, uGlowLvl: { value: new THREE.Vector3(0.3, 1, 0.3) }, uKick: this.kick.uniform,
      };
      const mat = skinMaterial(new THREE.MeshPhysicalMaterial({
        color: 0x26343a, roughness: 0.6, metalness: 0, clearcoat: 0.24, clearcoatRoughness: 0.45, envMapIntensity: 0.28,
      }), {
        relief: { glsl: SCALES, pars: SKIN_PARS, key: 'abyss-scales' }, scale: 18, bump: 0.3, stretch: [1, 1, 0.78],
        reliefAttribute: 'aZone', cavity: { depth: 0.42, tint: 0x0a0f12, width: 0.35, roughness: 0.25 },
        variation: { color: 0.14, roughness: 0.12, scale: 1.4 }, ao: { attribute: 'aAO', strength: 1, direct: 0.45 },
        rim: { strength: 0.1, power: 2.6, color2: 0xffffff, split: [1, 0.25, 0], smooth: true },
        translucency: { strength: 0.9, power: 3, distortion: 0.4, ambient: 0, attribute: 'aThin', light: [0.25, 0.6, -1] },
        specularAA: true, key: 'abyss-skin',
        extend: (shader) => {
          Object.assign(shader.uniforms, U);
          shader.vertexShader = shader.vertexShader
            .replace('#include <common>', '#include <common>\nattribute float aLip;\nattribute float aOrgan;\nvarying float vLip;\nvarying float vOrgan;')
            .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLip = aLip; vOrgan = aOrgan;');
          shader.fragmentShader = shader.fragmentShader
            .replace('#include <clearcoat_normal_fragment_begin>', `${SKIN_SURFACE}\n#include <clearcoat_normal_fragment_begin>`)
            .replace('#include <lights_physical_fragment>', `${SKIN_GLOW}\n#include <lights_physical_fragment>`);
        },
      });
      mat.userData.abyss = U;
      return mat;
    };
    const lit = (mat, key, U, edit) => {
      mat.onBeforeCompile = (shader) => { Object.assign(shader.uniforms, U); edit(shader); };
      mat.customProgramCacheKey = () => key;
      return mat;
    };
    this.toothU = { uToothGlow: color() };
    this.rodU = { uBend: { value: new THREE.Vector3() }, uLureCol: color(), uKick: this.kick.uniform };
    this.barbU = { uSwing: { value: new THREE.Vector3() }, uTip: color(), uTime: { value: 0 } };
    this.mat = {
      head: skin([0, 0.1, 1.2]),
      jaw: skin([0, 0.1, 1.2]),
      body: skin([0, 0.1 + HEAD_POS.y, 1.2 + HEAD_POS.z]),
      lid: skinMaterial(new THREE.MeshPhysicalMaterial({ color: 0x26343a, roughness: 0.85, envMapIntensity: 0.05 }), { relief: 'smooth', scale: 30, bump: 0.1 }),
      tongue: skinMaterial(new THREE.MeshPhysicalMaterial({ color: 0x4a1f2b, roughness: 0.5, clearcoat: 0.3, clearcoatRoughness: 0.3, envMapIntensity: 0.08 }), { relief: 'smooth', scale: 40, bump: 0.02 }),
      // Glass fangs: a stained root, a pale tip, and edges that carry the light inside the tooth.
      tooth: lit(new THREE.MeshPhysicalMaterial({ color: 0xa9bcbc, roughness: 0.1, clearcoat: 1, clearcoatRoughness: 0.05, envMapIntensity: 1.3 }), 'abyss-tooth', this.toothU, (shader) => {
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', '#include <common>\nvarying float vTooth;')
          .replace('#include <begin_vertex>', '#include <begin_vertex>\nvTooth = position.y;');
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>\nuniform vec3 uToothGlow;\nvarying float vTooth;')
          .replace('#include <color_fragment>', `#include <color_fragment>
            float toothFacing = clamp(dot(normalize(vViewPosition), normalize(vNormal)), 0.0, 1.0);
            diffuseColor.rgb *= mix(vec3(0.5, 0.42, 0.34), vec3(1.0), smoothstep(0.0, 0.5, vTooth)) * (1.0 - 0.6 * toothFacing * toothFacing);`)
          .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
            float toothEdge = pow(1.0 - clamp(dot(normalize(vViewPosition), normal), 0.0, 1.0), 2.0);
            totalEmissiveRadiance += uToothGlow * (0.15 + toothEdge) * smoothstep(0.0, 0.3, vTooth);`);
      }),
      // The rod bends on a spring; light bleeds down it from the bulb and every kick sends a band along it.
      rod: lit(new THREE.MeshPhysicalMaterial({ color: 0x35474b, roughness: 0.6, clearcoat: 0.3, clearcoatRoughness: 0.4, envMapIntensity: 0.25 }), 'abyss-rod', this.rodU, (shader) => {
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', '#include <common>\nattribute float aS;\nuniform vec3 uBend;\nvarying float vS;')
          .replace('#include <begin_vertex>', '#include <begin_vertex>\nvS = aS;\ntransformed += uBend * aS * aS;');
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', `#include <common>\nuniform vec3 uLureCol;\nuniform vec4 uKick;\nvarying float vS;\n${KICK_GLSL}`)
          .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
            totalEmissiveRadiance += uLureCol * (pow(smoothstep(0.6, 1.0, vS), 2.0) * 0.6 + kickFlash(uKick, (1.0 - vS) * 0.35, 7.0) * 0.5 * smoothstep(0.0, 0.3, vS));`);
      }),
      // The chin barbel sways from its root; its tips glow with the voice.
      barbel: lit(new THREE.MeshPhysicalMaterial({ color: 0x35474b, roughness: 0.5, clearcoat: 0.4, clearcoatRoughness: 0.35, envMapIntensity: 0.3 }), 'abyss-barbel', this.barbU, (shader) => {
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', '#include <common>\nattribute float aS;\nuniform vec3 uSwing;\nuniform float uTime;\nvarying float vS;')
          .replace('#include <begin_vertex>', `#include <begin_vertex>
            vS = aS;
            float hang = clamp((-0.95 - position.y) / 0.9, 0.0, 1.0);
            transformed.xz += (uSwing.xz + vec2(sin(uTime * 1.3 + position.y * 4.0 + position.x * 3.0), cos(uTime * 1.1 + position.y * 3.0)) * 0.05) * hang * hang;`);
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>\nuniform vec3 uTip;\nvarying float vS;')
          .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += uTip * pow(smoothstep(0.55, 1.0, vS), 2.0);');
      }),
      shadow: new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false }),
    };
    this.skins = [this.mat.head, this.mat.jaw, this.mat.body];
    this.eyeMat = new THREE.ShaderMaterial({
      vertexShader: EYE_VERT, fragmentShader: EYE_FRAG,
      uniforms: { uIris: color(), uShine: color(), uLook: { value: new THREE.Vector2() }, uState: { value: new THREE.Vector3(0.3, 1, 1) } },
    });
    // Additive and black: only what the wet surface reflects (the lantern, the rims, the water above).
    this.corneaMat = new THREE.MeshPhysicalMaterial({
      color: 0x000000, roughness: 0.1, specularIntensity: 0.3, clearcoat: 0.35, clearcoatRoughness: 0.05, envMapIntensity: 0.2,
      transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
    });
    this.escaMat = new THREE.ShaderMaterial({
      vertexShader: ESCA_VERT, fragmentShader: ESCA_FRAG, transparent: true, depthWrite: false,
      uniforms: { uColor: color(), uPower: { value: 1 }, uTime: { value: 0 } },
    });
    this.organMat = new THREE.ShaderMaterial({
      vertexShader: ORGAN_VERT, fragmentShader: ORGAN_FRAG, transparent: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
      uniforms: { uKick: this.kick.uniform, uPri: color(), uSec: color(), uAcc: color(), uLevel: { value: new THREE.Vector3(0, 1, 0) } },
    });
    // The lining: wet flesh with small bioluminescent dots and ribbed gullet arches, lit by the lantern.
    this.mouthMat = mouthMaterial({ cavity: true, wet: 0.5, lit: true });
    const mu = this.mouthMat.uniforms;
    mu.uDots.value.set(64, 26, 230, 0.9);
    mu.uRibs.value = 46; mu.uRibGain.value = 0.4; mu.uRibRound.value = 0.65;
    mu.uGlowFocus.value = 16; mu.uCloseFade.value = 1; mu.uGapShade.value = 1; mu.uPalateLight.value = 0.3;
    mu.uLightRange.value = 1.0;
    mu.uKeyDir.value.set(0.1, 0.75, 0.65).normalize();
  }

  mesh(parent, geo, mat, pos = null) {
    const m = new THREE.Mesh(geo, mat);
    if (pos) m.position.set(...pos);
    parent.add(m);
    return m;
  }

  // ------------------------------------------------------------------ sculpt: body, head, jaw, dorsal sail

  _sculpt() {
    const shadows = this.quality.shadows;
    const cell = (base) => cellSize(base, this.quality);

    // ---- head
    const skull = ellipsoid(0, 0.18, -0.4, 1.28, 0.9, 1.25);
    const hump = ellipsoid(0, 0.62, -0.42, 0.82, 0.56, 0.9);
    const crown = ellipsoid(0, 0.5, 0.18, 0.84, 0.52, 0.86);
    const muzzle = ellipsoid(0, 0.04, 0.5, 1.3, 0.42, 0.74);
    const snout = ellipsoid(0, 0.34, 0.74, 0.5, 0.26, 0.42);
    const cheek = ellipsoid(1.12, -0.06, -0.24, 0.46, 0.56, 0.8);
    const opercle = ellipsoid(1.3, 0.02, -0.14, 0.3, 0.5, 0.12);
    const orbit = ellipsoid(EYE[0], EYE[1] - 0.01, EYE[2] - 0.2, 0.27, 0.24, 0.27);
    const socket = ellipsoid(EYE[0], EYE[1], EYE[2] + 0.05, 0.165, 0.145, 0.13);
    const bag = ellipsoid(0.6, 0.52, 0.83, 0.18, 0.06, 0.1);
    const brow = [roundCone(0.2, 0.8, 0.9, 0.48, 0.94, 0.84, 0.05, 0.09), roundCone(0.48, 0.94, 0.84, 0.82, 0.92, 0.66, 0.09, 0.075), roundCone(0.82, 0.92, 0.66, 1.04, 0.8, 0.34, 0.075, 0.03)];
    const slits = [0, 1, 2].map((i) => ellipsoid(1.42 - i * 0.03, 0.04 - i * 0.02, -0.34 - i * 0.17, 0.3, 0.38 - i * 0.03, 0.05));
    const nostril = ellipsoid(0.21, 0.36, 1.08, 0.045, 0.03, 0.06);
    const scar = roundCone(0.74, 0.5, 0.88, 1.12, 0.14, 0.5, 0.03, 0.02);
    // Mouth-corner webs: skin curtains from the lip line into the jaw's slots. They stretch into view
    // as the jaw drops and stand between the lining's cheek walls and anyone looking in from the side;
    // a pillar at each corner holds the lining's front edge.
    const web = (ax, y, z) => {
      const top = y - (LIP_YC + 0.08), bottom = LIP_YC - webDrop(z) - y;
      return smin(
        // (the web bows outwards and hangs in folds)
        Math.max(Math.abs(ax - 1.3 - 0.05 * Math.sin(Math.PI * clamp01((LIP_YC - y) / webDrop(z))) - 0.032 * Math.sin(z * 15 + y * 5)) - 0.03, z - 0.3, -0.78 - z, top, bottom),
        Math.max(Math.hypot(ax - 1.27, z - 0.25) - 0.09, top, bottom), 0.05);
    };
    this.headSdf = (x, y, z) => {
      const ax = Math.abs(x), ly = lipY(x), dU = lipOutline(x, z);
      let d = smin(skull(x, y, z), hump(x, y, z), 0.35);
      d = smin(d, crown(x, y, z), 0.3);
      d = smin(d, muzzle(x, y, z), 0.25);
      d = smin(d, snout(x, y, z), 0.22);
      d = smin(d, cheek(ax, y, z), 0.3);
      d = smin(d, opercle(ax, y, z), 0.1);
      d = smin(d, orbit(ax, y, z), 0.16);
      d = smin(d, bag(ax, y, z), 0.06);
      d = smin(d, smin(smin(brow[0](ax, y, z), brow[1](ax, y, z), 0.05), brow[2](ax, y, z), 0.05), 0.13);
      // a rolled upper lip, thinning out behind the corners
      d = smin(d, Math.hypot(dU + 0.03, y - (ly + 0.06)) - 0.078 + Math.max(0, -0.1 - z) * 0.12, 0.08);
      d += noise3(x * 1.4 + 3.1, y * 1.4, z * 1.4) * 0.022;       // nothing alive is mirrored
      d = smax(d, -socket(ax, y, z), 0.045);
      d = smax(d, -nostril(ax, y, z), 0.02);
      d = smax(d, -scar(x, y, z), 0.02);
      for (const s of slits) d = smax(d, -s(ax, y, z), 0.025);
      // the cheeks tuck in to the lip line, so the jaw's rim can close over it
      d = smax(d, (dU - 0.05 - 0.6 * (y - ly)) * 0.8, 0.06);
      // everything below the lip line belongs to the jaw
      d = smax(d, Math.min(ly - y, z + 0.66), 0.04);
      if (ax < 1.5 && z > -0.7 && y < 0.5) {
        const h = hollow(x, z);
        if (h.d < 0.12) d = smax(d, -Math.max(h.d, y - roofY(h.phi, h.s) - GAP), 0.04);
      }
      return smin(d, web(ax, y, z), 0.03);
    };

    // ---- jaw: a scoop wider than the head all round (the underbite), with a fleshy lower lip
    const bowl = ellipsoid(0, -0.44, 0.1, 1.6, 0.74, 1.32);
    const chin = ellipsoid(0, -0.52, 1.02, 1.02, 0.5, 0.52);
    const jowl = ellipsoid(1.3, -0.66, -0.05, 0.46, 0.66, 0.85);
    this.jawSdf = (x, y, z) => {
      const ax = Math.abs(x), ly = lipY(x), dU = lipOutline(x, z);
      let d = smin(bowl(x, y, z), chin(x, y, z), 0.3);
      d = smin(d, jowl(ax, y, z), 0.3);
      d = smin(d, Math.hypot(dU - 0.17, y - (ly - 0.04)) - 0.095, 0.08);
      if (y < -0.5) {
        // throat pleats run down from the lip and under the chin
        const a = Math.atan2(x, z + 0.2);
        d += 0.016 * Math.cos(a * 26) * sstep(-0.52, -0.85, y) * sstep(1.5, 1.1, Math.abs(a));
      }
      d += noise3(x * 1.4 + 7.7, y * 1.4, z * 1.4) * 0.02;
      // Top: under the upper lip the jaw stops just short of it; outside, its rim rises in front of
      // the lip (no gap to look through when the mouth is shut) and rolls off outwards.
      d = smax(d, y - (ly - 0.006 + 0.041 * sstep(0.035, 0.07, dU) - 0.45 * Math.max(0, dU - 0.16)), 0.035);
      if (ax < 1.5 && z > -0.7 && y > -0.75) {
        const h = hollow(x, z);
        if (h.d < 0.12) d = smax(d, -Math.max(h.d, floorY(h.phi, h.s) - GAP - y), 0.04);
      }
      // slots the mouth-corner webs slide in
      return smax(d, -Math.max(Math.abs(ax - 1.29) - 0.16, z - 0.36, -0.82 - z, LIP_YC - webDrop(z) - 0.07 - y), 0.02);
    };

    // ---- body (its own frame: the head sits at HEAD_POS): globular trunk, pleated throat pouch, tail
    const belly = ellipsoid(0, -0.1, -1.25, 1.36, 1.2, 1.5);
    const pouch = ellipsoid(0, -0.66, -0.15, 1.12, 0.7, 0.92);
    const flank = ellipsoid(1.0, 0.0, -1.3, 0.56, 0.86, 1.1);
    const dorsum = ellipsoid(0, 0.95, -1.55, 0.72, 0.6, 1.2);
    const tail = roundCone(0, 0.3, -1.9, 0, 0.55, -3.4, 0.85, 0.24);
    const lobe = ellipsoid(1.4, 0.32, -0.5, 0.3, 0.3, 0.42);       // fleshy roots of the pectoral fins
    // the body keeps clear of the mouth, of the jaw's slots, and of everything the hollow of the dropping jaw sweeps through
    const mouthRoom = ellipsoid(HEAD_POS.x, HEAD_POS.y - 0.3, HEAD_POS.z + 0.15, 1.7, 0.5, 1.45);
    const jawRoom = ellipsoid(HEAD_POS.x, HEAD_POS.y - 0.55, HEAD_POS.z + 0.3, 1.5, 0.58, 1.32);
    this.bodySdf = (x, y, z) => {
      const ax = Math.abs(x);
      let d = smin(belly(x, y, z), pouch(x, y, z), 0.3);
      d = smin(d, flank(ax, y, z), 0.4);
      d = smin(d, dorsum(x, y, z), 0.4);
      d = smin(d, tail(x, y, z), 0.5);
      d = smin(d, lobe(ax, y, z), 0.22);
      if (y < 0.2 && z > -1.7) {
        const a = Math.atan2(x, 0.35 - y);
        d += 0.02 * Math.cos(a * 18) * sstep(1.25, 0.8, Math.abs(a)) * sstep(-1.7, -0.9, z);
      }
      d += noise3(x * 1.2 + 1.3, y * 1.2, z * 1.2) * 0.025;
      return smax(smax(d, -mouthRoom(x, y, z), 0.08), -jawRoom(x, y, z), 0.06);
    };

    // ---- dorsal sail: five raked rays webbed with a thin membrane (the rims shine through it)
    const rays = [];
    for (let i = 0; i < 5; i++) {
      const z = -0.22 - i * 0.27, y = 1.1 - i * 0.065, h = 0.62 - i * 0.085;
      rays.push(roundCone(0, y - 0.14, z, 0, y + h * 0.6, z - 0.14, 0.05, 0.028), roundCone(0, y + h * 0.6, z - 0.14, 0, y + h, z - 0.34, 0.028, 0.007));
    }
    const tear = sphere(0, 1.34, -1.02, 0.075);
    const sailSdf = (x, y, z) => {
      let d = Infinity;
      for (const r of rays) d = Math.min(d, r(x, y, z));
      const f = (-0.22 - (z + 0.34 * clamp01((y - 0.95) / 0.62))) / 0.27;    // which rays a point lies between
      const top = 1.72 - 0.15 * f - 0.11 * Math.sin(Math.PI * (f - Math.floor(f)));
      const web = Math.max(Math.abs(x) - 0.014, y - top, 0.8 - y, Math.max(-f, f - 4) * 0.27);
      return smin(d, smax(web, -tear(x, y, z), 0.01), 0.02);
    };

    // Photophores are placed on the fields before meshing, so each mesh can bake the glow they
    // shed on the flesh round them.
    this._spots();
    const glowOf = (spots) => (x, y, z) => {
      let g = 0;
      for (let i = 0; i < spots.length; i++) {
        const s = spots[i], r2 = s[6] * s[6] * 5, dx = x - s[0], dy = y - s[1], dz = z - s[2], d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < r2 * 6) g += Math.exp(-d2 / r2);
      }
      return Math.min(1, g);
    };
    const eyeGap = (ax, y, z) => sstep(0.2, 0.34, Math.hypot(ax - EYE[0], y - EYE[1], z - EYE[2] - 0.04));
    const bake = (attributes) => ({ ao: { dist: 0.22, strength: 1.15, attribute: 'aAO' }, thickness: { attribute: 'aThin', dist: 0.14 }, relax: 1, attributes, key: 'abyss-3' });

    const head = (this.head = new THREE.Group());
    head.position.copy(HEAD_POS);
    this.body.add(head);
    const pivot = (this.jawPivot = new THREE.Group());
    pivot.position.set(...JAW_PIVOT);
    head.add(pivot);
    const jaw = (this.jaw = new THREE.Group());
    jaw.position.set(-JAW_PIVOT[0], -JAW_PIVOT[1], -JAW_PIVOT[2]);
    pivot.add(jaw);

    // Zones: aLip marks lips, gums and webs (dusky, wet, no scales); aZone is where scales grow
    // (crown, cheeks, flanks), fading out round the eyes, on the snout tip, the belly and the pleats.
    const headLip = (x, y, z) => Math.max(sstep(0.2, 0.04, y - lipY(x)), 2 * sstep(LIP_YC + 0.02, LIP_YC - 0.1, y));     // 2: the webs
    this.headMesh = this.mesh(head, polygonize(this.headSdf, {
      min: [-1.75, -1.02, -1.72], max: [1.75, 1.42, 1.38], cell: cell(0.032), ...bake({
        aLip: headLip,
        aZone: (x, y, z, nx, ny) => clamp01(sstep(0.12, 0.34, y - lipY(x)) * eyeGap(Math.abs(x), y, z) * sstep(-0.5, -0.1, ny) * sstep(0.1, 0.3, Math.hypot(x, y - 0.12, z - 1.2))),
        aOrgan: glowOf(this.spots.head),
      }),
    }), this.mat.head);
    const jawTop = (x, z) => lipY(x) + 0.035;
    this.jawMesh = this.mesh(jaw, polygonize(this.jawSdf, {
      min: [-1.85, -1.4, -1.02], max: [1.85, -0.02, 1.64], cell: cell(0.038), ...bake({
        aLip: (x, y, z) => sstep(0.2, 0.05, jawTop(x, z) - y),
        aZone: (x, y, z, nx, ny) => clamp01(sstep(0.16, 0.4, jawTop(x, z) - y) * sstep(-0.75, -0.2, ny) * (1 - 0.7 * sstep(-0.6, -0.9, y))),
        aOrgan: glowOf(this.spots.jaw),
      }),
    }), this.mat.jaw);
    this.trunk = this.mesh(this.body, polygonize(this.bodySdf, {
      min: [-1.8, -1.45, -3.75], max: [1.8, 1.7, 0.95], cell: cell(0.07), ...bake({
        aLip: () => 0,
        aZone: (x, y, z, nx, ny) => clamp01(sstep(-0.6, -0.1, ny)),
        aOrgan: glowOf(this.spots.body),
      }),
    }), this.mat.body);
    this.sail = this.mesh(head, polygonize(sailSdf, {
      min: [-0.12, 0.76, -1.82], max: [0.12, 1.82, -0.04], cell: cell(0.024), ...bake({ aLip: () => 0.35, aZone: () => 0, aOrgan: () => 0 }),
    }), this.mat.head);
    for (const m of [this.headMesh, this.jawMesh, this.trunk, this.sail]) m.receiveShadow = shadows;
    if (shadows) {
      // Coarse stand-ins cast the lantern's shadows: the shadow pass never redraws the fine meshes.
      const proxy = (parent, sdf, min, max) => {
        const m = this.mesh(parent, polygonize((x, y, z) => sdf(x, y, z) + 0.02, { min, max, cell: 0.085, key: 'abyss-proxy' }), this.mat.shadow);
        m.castShadow = true;
      };
      proxy(head, this.headSdf, [-1.75, -1.02, -1.72], [1.75, 1.42, 1.38]);
      proxy(jaw, this.jawSdf, [-1.85, -1.4, -1.02], [1.85, -0.02, 1.64]);
    }

    this.mouthAnchor = new THREE.Object3D();
    this.mouthAnchor.position.set(0, -0.3, 1.1);
    head.add(this.mouthAnchor);
    const tris = (m) => Math.round(m.geometry.index.count / 3000);
    this.stats = `head ${tris(this.headMesh)}k, jaw ${tris(this.jawMesh)}k, body ${tris(this.trunk)}k, sail ${tris(this.sail)}k triangles`;
  }

  // Anatomical rows of photophores, as [x, y, z, nx, ny, nz, size, colour, level, lip] in each mesh's frame.
  _spots() {
    const spots = (this.spots = { head: [], jaw: [], body: [] });
    const o = {};
    const add = (list, sdf, x, y, z, size, colour, level = 0.6, lip = 0) => {
      const p = surfacePoint(sdf, x, y, z, 8);
      if (p) list.push([p.x, p.y, p.z, p.nx, p.ny, p.nz, size, colour, level, lip]);
    };
    // both lips: they draw the mouth in the dark and swell with the voice
    for (let i = 0; i < 27; i++) {
      lipPoint(-1.42 + (2.84 * i) / 26, 0.07, o);
      add(spots.head, this.headSdf, o.x, lipY(o.x) + 0.15 + 0.025 * Math.sin(i * 1.9), o.z, i % 3 === 1 ? 0.019 : 0.012, Math.abs(i - 13) / 13, 0.5, 1);
    }
    for (let i = 0; i < 29; i++) {
      lipPoint(-1.48 + (2.96 * i) / 28, 0.3, o);
      add(spots.jaw, this.jawSdf, o.x, lipY(o.x) - 0.17 - 0.03 * Math.sin(i * 2.4), o.z, i % 2 ? 0.011 : 0.017, Math.abs(i - 14) / 14, 0.5, 1);
    }
    for (const side of [-1, 1]) {
      // a ring round each orbit, a line along the brow crest, an arc sweeping back over the cheek
      for (let i = 0; i < 10; i++) {
        const a = (i / 10) * TAU + 0.3;
        add(spots.head, this.headSdf, side * (EYE[0] + Math.cos(a) * 0.26), EYE[1] + Math.sin(a) * 0.23, 0.9, 0.012, 0.2, 0.45);
      }
      for (let i = 0; i < 6; i++) add(spots.head, this.headSdf, side * (0.3 + i * 0.14), 1.05 - Math.abs(i - 2) * 0.03, 0.9 - i * 0.1, 0.018, 0.6, 0.55);
      for (let i = 0; i < 7; i++) {
        const t = i / 6;
        add(spots.head, this.headSdf, side * (0.98 + 0.5 * t), 0.42 - 0.45 * t * t, 0.95 - 0.95 * t, 0.026 - 0.008 * t, 0.3 + 0.6 * t, 0.6);
      }
      // the lateral line, along the flank to the tail
      for (let i = 0; i < 11; i++) {
        const t = i / 10;
        add(spots.body, this.bodySdf, side * (1.55 - 0.6 * t), 0.35 + 0.25 * t, -0.35 - 2.6 * t, 0.034 - 0.014 * t, 0.2 + 0.8 * t, 0.6);
      }
    }
    // rows down the throat pleats and across the pouch
    for (let i = 0; i < 5; i++) for (let j = 0; j < 4; j++) {
      const a = (i - 2) * 0.42;
      add(spots.jaw, this.jawSdf, Math.sin(a) * 1.5, -0.66 - j * 0.13, -0.2 + Math.cos(a) * 1.75 - j * 0.1, 0.022 - j * 0.003, j / 3, 0.5);
    }
    for (let i = 0; i < 14; i++) {
      const a = (i - 6.5) * 0.19, j = i % 3;
      add(spots.body, this.bodySdf, Math.sin(a) * 1.25, -0.7 - j * 0.22, 0.75 - Math.abs(a) * 0.5, 0.026, 0.5 + 0.5 * Math.sin(i * 2.1), 0.5);
    }
  }

  // ------------------------------------------------------------------ mouth interior

  // Sealed lining (core/mouth.js) built on the same funnel the head and jaw were hollowed along:
  // it floats GAP clear of both, its rim is buried in the lips, its cheek walls end inside the
  // corner pillars, and its gullet closes inside the head. A tongue rides the jaw.
  _mouth() {
    const at = (u, t, o, height) => {
      const phi = u * PHI_MAX, s = S0 + (1 - S0) * t, r = rimDist(phi) * s;
      o.x = Math.sin(phi) * r; o.z = THROAT[2] + Math.cos(phi) * r; o.y = height(phi, s);
    };
    this.cavity = new MouthCavity({
      rows: 20, cols: 30, sides: 6, material: this.mouthMat,
      roof: (u, t, o) => at(u, t, o, roofY),
      floor: (u, t, o) => at(u, t, o, floorY),
      // The gullet belongs to the head; everything in front of it goes with the jaw.
      follow: (t) => ease(clamp01((t - 0.06) / 0.24)),
    });
    this.head.add(this.cavity.mesh);

    // The tongue: a grooved mound draped on the tongue bed, its edge tucked under the lining.
    const geo = new THREE.SphereGeometry(1, 30, 12, 0, TAU, 0, Math.PI / 2);
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const sx = pos.getX(i), sy = pos.getY(i), sz = pos.getZ(i);
      const z = 0.47 + 0.4 * sz, x = sx * 0.46 * (1 - 0.3 * Math.max(0, sz) ** 2);
      const h = hollow(x, z);
      const groove = 0.04 * Math.exp(-((x / 0.09) ** 2)) * sstep(-0.9, 0.2, sz);
      pos.setXYZ(i, x, floorY(h.phi, h.s) + 0.4 + sy * (0.13 - groove) + Math.max(0, sy - 0.3) * Math.max(0, sz) * 0.03, z - 0.1);
    }
    geo.computeVertexNormals();
    this.tongue = new THREE.Group();
    this.tongue.position.set(0, -0.42, 0.1);      // hinged at its root
    this.jaw.add(this.tongue);
    this.mesh(this.tongue, geo, this.mat.tongue);     // no shadow: it is lit like the lining it lies on
  }

  // Glass fangs in two rows per jaw, irregular like the real thing. The lower outer row stands on
  // the jaw's rim in front of the upper lip (the underbite shows them with the mouth shut); the
  // others come through the gums of the lining.
  _teeth() {
    const profile = [];
    for (let k = 0; k <= 7; k++) { const y = k / 7; profile.push(new THREE.Vector2(Math.max(0.001, (1 - Math.pow(y, 1.6)) * (1 + 0.25 * Math.sin(Math.PI * y))), y)); }
    const geo = new THREE.LatheGeometry(profile, 10);
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) { const y = pos.getY(i); pos.setZ(i, pos.getZ(i) - y * y * 3); }   // curved back, in radii
    geo.computeVertexNormals();
    let seed = 11;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const o = {};
    const row = (parent, n, span, offset, up, rootY, length, lean) => {
      const mesh = new THREE.InstancedMesh(geo, this.mat.tooth, n);
      for (let i = 0; i < n; i++) {
        const a = -span + (2 * span * (i + (rnd() - 0.5) * 0.5)) / (n - 1);
        lipPoint(clamp(a, -span, span), offset, o);
        const len = length(i, a, rnd()), rad = 0.012 + len * 0.042;
        _y.set(-o.nx * lean + o.nz * (rnd() - 0.5) * 0.25, up, -o.nz * lean - o.nx * (rnd() - 0.5) * 0.25).normalize();
        _z.set(o.nx, 0, o.nz).addScaledVector(_y, -_y.x * o.nx - _y.z * o.nz).normalize();
        _x.crossVectors(_y, _z);
        _m.makeBasis(_x.multiplyScalar(rad), _y.multiplyScalar(len), _z.multiplyScalar(rad)).setPosition(o.x, rootY(o.x, o.z), o.z);
        mesh.setMatrixAt(i, _m);
      }
      mesh.castShadow = mesh.receiveShadow = this.quality.shadows;
      parent.add(mesh);
    };
    const lining = (height, sink) => (x, z) => { const h = hollow(x, z); return height(h.phi, h.s) + sink; };
    // long-short rhythm with two hero fangs either side of the centre
    row(this.jaw, 19, 1.32, 0.12, 1, (x) => lipY(x) + 0.005, (i, a, r) => (i === 7 || i === 11 ? 0.5 : 0.15 + 0.24 * r * r + 0.14 * Math.cos(a) * (i % 2)), 0.06);
    row(this.jaw, 13, 1.1, -0.21, 1, lining(floorY, -0.03), (i, a, r) => 0.08 + 0.06 * r, 0.3);
    row(this.head, 19, 1.3, -0.165, -1, lining(roofY, 0.03), (i, a, r) => 0.14 + 0.2 * r * Math.cos(a * 0.8) + (i === 8 || i === 10 ? 0.1 : 0), 0.12);
    row(this.head, 11, 1.05, -0.3, -1, lining(roofY, 0.03), (i, a, r) => 0.07 + 0.04 * r, 0.25);
  }

  // ------------------------------------------------------------------ eyes

  _eyes() {
    this.eyes = [];
    const lidGeo = new THREE.SphereGeometry(EYE_R * 1.07, 28, 14, 0, TAU, 0, Math.PI / 2);
    const ball = new THREE.SphereGeometry(EYE_R, 36, 24), cornea = new THREE.SphereGeometry(EYE_R * 1.035, 36, 24);
    for (const side of [-1, 1]) {
      const e = new THREE.Group();
      e.position.set(side * EYE[0], EYE[1], EYE[2]);
      e.rotation.set(0.05, side * 0.38, 0);
      this.head.add(e);
      this.mesh(e, ball, this.eyeMat);
      this.mesh(e, cornea, this.corneaMat).renderOrder = 2;
      const upper = new THREE.Group(), lower = new THREE.Group();
      e.add(upper, lower);
      this.mesh(upper, lidGeo, this.mat.lid).receiveShadow = this.quality.shadows;
      const low = this.mesh(lower, lidGeo, this.mat.lid);
      low.rotation.x = Math.PI;
      low.receiveShadow = this.quality.shadows;
      this.eyes.push({ upper, lower, side });
    }
  }

  // ------------------------------------------------------------------ lure (illicium + esca)

  _lureRig() {
    const lure = (this.lure = new THREE.Group());
    this.head.add(lure);
    // slender and jointed: a nodule every tenth of its length
    this.mesh(lure, tubeGeometry(LURE_PATH, (u) => (0.036 - 0.026 * u) * (1 + 0.55 * Math.pow(0.5 + 0.5 * Math.cos(u * TAU * 10), 5)), 140, 8), this.mat.rod).receiveShadow = this.quality.shadows;
    const bulb = (this.bulb = new THREE.Group());
    bulb.position.set(...BULB);
    lure.add(bulb);
    this.core = this.mesh(bulb, new THREE.SphereGeometry(0.048, 20, 14), new THREE.MeshBasicMaterial({ toneMapped: false }));
    this.membrane = this.mesh(bulb, new THREE.SphereGeometry(0.105, 32, 20), this.escaMat);
    this.membrane.renderOrder = 3;
    // Living filaments under the bulb: glowing strands (a kick runs down each) ending in beads.
    const lines = [], tips = [];
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * TAU + 0.4, len = 0.26 + 0.2 * ((i * 0.618) % 1), c = Math.cos(a), s = Math.sin(a), pts = [];
      for (let k = 0; k <= 5; k++) { const t = k / 5, out = 0.045 + 0.07 * Math.sin(t * 2.2); pts.push([c * out, -0.07 - len * t, s * out]); }
      lines.push(pts); tips.push(pts[5]);
    }
    this.filaments = ribbon(lines, { width: 0.013, minPixels: 1.3, taper: [1, 0.35], soft: 0.5, intensity: 1, kick: this.kick, flash: 1.4, kickDelay: 0.22 });
    bulb.add(this.filaments);
    this.beads = new GlowField(tips.length, { size: 0.085, flash: 1.2, swell: 0.3, flicker: 0.25, kick: this.kick });
    tips.forEach((p, i) => this.beads.set(i, p, 0xffffff, { delay: 0.22, level: 0.7 }));
    bulb.add(this.beads);
    // The scene's key light: a wide warm spot that rides the bulb, so brow, lip and fang shadows
    // swing with the music; a small point light fills what the cone misses (rod, crown, fins).
    this.spot = new THREE.SpotLight(0xffffff, 0, 9, 1.15, 1, 1.6);     // a gentle falloff: no hot spot under the bulb
    this.spotTarget = new THREE.Object3D();
    this.spotTarget.position.set(0, 0, 0.7);
    this.head.add(this.spotTarget);
    this.spot.target = this.spotTarget;
    if (this.quality.shadows) {
      const sh = this.spot.shadow;
      this.spot.castShadow = true;
      sh.mapSize.set(this.quality.shadowSize || 1024, this.quality.shadowSize || 1024);
      sh.camera.near = 0.2; sh.camera.far = 6;
      sh.bias = -0.003; sh.normalBias = 0.035; sh.radius = 2.5;
    }
    this.fill = new THREE.PointLight(0xffffff, 0, 6, 2);
    bulb.add(this.spot, this.fill);
    // Soft light round the bulb: a tight glow and a wide haze, facing the camera.
    this.glowCore = glowSprite(1.0, 6);
    this.glowHaze = glowSprite(4.4, 5);
    this.fx.add(this.glowCore, this.glowHaze);
  }

  // ------------------------------------------------------------------ photophores

  _photophores() {
    const build = (parent, spots, toHead) => {
      const geo = new THREE.CircleGeometry(1, 14);
      const mesh = new THREE.InstancedMesh(geo, this.organMat, spots.length);
      const info = new Float32Array(spots.length * 4);
      spots.forEach((s, i) => {
        _q.setFromUnitVectors(_z.set(0, 0, 1), _y.set(s[3], s[4], s[5]));
        mesh.setMatrixAt(i, _m.compose(_p.set(s[0] + s[3] * 0.004, s[1] + s[4] * 0.004, s[2] + s[5] * 0.004), _q, _x.setScalar(s[6])));
        // the kick reaches each organ as a wave leaving the lure
        const d = Math.hypot(s[0] + toHead.x - BULB[0], s[1] + toHead.y - BULB[1], s[2] + toHead.z - BULB[2]);
        info.set([d * 0.11, s[7], s[8], ((i * 0.618034) % 1) * 0.98 + s[9]], i * 4);
      });
      geo.setAttribute('aInfo', new THREE.InstancedBufferAttribute(info, 4));
      mesh.frustumCulled = false;
      parent.add(mesh);
    };
    const zero = new THREE.Vector3();
    build(this.head, this.spots.head, zero);
    build(this.jaw, this.spots.jaw, zero);
    build(this.body, this.spots.body, _p.copy(HEAD_POS).negate().clone());
  }

  // ------------------------------------------------------------------ chin barbel

  _barbel() {
    let seed = 5;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const trunk = [[0, -0.95, 1.2], [0.02, -1.2, 1.3], [0, -1.5, 1.28]];
    const parts = [tubeGeometry(trunk, (u) => 0.04 - 0.018 * u, 16, 7)];
    parts[0].attributes.aS.array.fill(0);     // only the branches glow
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * TAU + 0.5, t = 0.45 + 0.55 * rnd(), len = 0.34 + 0.3 * rnd();
      const b = [0.02 * t, -0.95 - 0.55 * t, 1.2 + 0.1 * t], c = Math.cos(a), s = Math.sin(a) * 0.6;
      parts.push(tubeGeometry([b, [b[0] + c * 0.16, b[1] - len * 0.35, b[2] + s * 0.16 + 0.03], [b[0] + c * 0.26, b[1] - len * 0.72, b[2] + s * 0.24], [b[0] + c * 0.3, b[1] - len, b[2] + s * 0.28]],
        (u) => 0.02 * (1 - u) + 0.004 + 0.016 * Math.exp(-(((u - 0.95) / 0.04) ** 2)), 14, 5));
    }
    const m = this.mesh(this.jaw, mergeGeometries(parts), this.mat.barbel);
    m.frustumCulled = false;
    m.receiveShadow = this.quality.shadows;
    for (const g of parts) g.dispose();
  }

  // ------------------------------------------------------------------ palette + animation

  setPalette(p) {
    const glow = p.glow ?? 1, P = this.palette;
    for (const k of ['primary', 'secondary', 'accent']) P[k].set(p[k]).multiplyScalar(glow);
    const skin = this._col.set(p.skin);
    for (const m of this.skins) m.color.copy(skin);
    this.mat.lid.color.copy(skin).multiplyScalar(0.75);
    this.mat.rod.color.set(p.skin).multiplyScalar(0.7);
    this.mat.barbel.color.set(p.lip);
    for (const m of this.skins) {
      const U = m.userData.abyss, s = m.userData.skin;
      U.uLipCol.value.set(p.lip).lerp(_c.setRGB(0.11, 0.035, 0.05), 0.4);
      U.uBellyCol.value.set(p.skin).lerp(_c.setRGB(0.22, 0.24, 0.24), 0.45);
      U.uWebCol.value.set(p.lip).lerp(_c.setRGB(0.26, 0.085, 0.12), 0.7);
      s.rimColor.value.copy(P.secondary);
      s.rimColor2.value.copy(P.primary);
    }
    const mu = this.mouthMat.uniforms;
    mu.uGlow.value.copy(P.primary);
    mu.uLip.value.set(p.lip).lerp(_c.setRGB(0.3, 0.1, 0.14), 0.65);
    mu.uFlesh.value.set(p.lip).lerp(_c.setRGB(0.16, 0.055, 0.085), 0.65);
    mu.uPalate.value.copy(mu.uLip.value);
    mu.uDeep.value.setRGB(0.004, 0.003, 0.006);
    this.mat.tongue.color.set(p.lip).lerp(_c.setRGB(0.4, 0.13, 0.17), 0.75);
    this.eyeMat.uniforms.uIris.value.copy(P.primary).lerp(P.secondary, 0.25);
    this.eyeMat.uniforms.uShine.value.copy(P.accent).lerp(P.primary, 0.35);
    this.escaMat.uniforms.uColor.value.copy(P.accent);
    const o = this.organMat.uniforms;
    o.uPri.value.copy(P.primary); o.uSec.value.copy(P.secondary); o.uAcc.value.copy(P.accent);
    this.spot.color.copy(P.accent);
    this.fill.color.copy(P.accent);
    this.filaments.material.uniforms.uColor.value.copy(P.accent);
  }

  update(dt, t, audio, perf) {
    const kick = this.kick, flare = kick.flash, dim = perf.dim, awake = 1 - perf.sleep, sp = this.springs, P = this.palette;

    // Hover: a slow three-quarter drift; every kick knocks the fish down a little and whips its tackle.
    if (perf.beatHit && awake > 0.5) {
      sp.bob.kick(-0.6); sp.rodZ.kick(-0.9); sp.bulbZ.kick(1.6); sp.barbZ.kick(0.5); sp.barbX.kick(kick.count % 2 ? 0.35 : -0.35);
    }
    const bob = sp.bob.update(dt), live = 0.4 + 0.6 * awake, g = this.group;
    g.position.set((Math.sin(t * 0.31) * 0.07 + Math.sin(t * 0.83) * 0.03) * live,
      Math.sin(t * 0.43 + 1) * 0.05 * live + perf.breathe * 0.03 + bob * 0.07 - perf.sleep * 0.12, 0);
    g.rotation.set(Math.sin(t * 0.36 + 0.5) * 0.015 * live + perf.sleep * 0.05, BASE_YAW + Math.sin(t * 0.27) * 0.05 * live, Math.sin(t * 0.38 + 2) * 0.02 * live);
    // the throat pouch swells with the sub and the breath
    this.trunk.scale.set(1 + audio.sub * 0.035, 1 + audio.sub * 0.02 + perf.breath * 0.012, 1 + audio.sub * 0.02);
    const head = this.head;
    head.rotation.set(perf.pitch * 0.8 + perf.nod * 0.1 + perf.effort * 0.04, perf.yaw * 0.7, perf.roll * 0.8, 'YXZ');

    // Jaw: drops with each syllable; "ee" spreads it a little, "oo" narrows it and pushes it out.
    const open = clamp01(perf.mouth.open);
    this.jawPivot.rotation.x = open * JAW_SWING;
    this.jaw.scale.x = 1 + perf.mouth.wide * 0.035 - perf.mouth.round * 0.05;
    this.jaw.position.z = -JAW_PIVOT[2] + perf.mouth.round * 0.03;
    this.jaw.updateMatrix();
    this.jawPivot.updateMatrix();
    this.cavity.update(this._jawMatrix.multiplyMatrices(this.jawPivot.matrix, this.jaw.matrix));
    this.tongue.rotation.x = -(perf.mouth.wide * 0.1 + open * 0.07);
    this.tongue.scale.set(1 - perf.mouth.round * 0.1, 1 + perf.mouth.round * 0.22 + audio.voice * 0.06, 1 - perf.mouth.round * 0.08);

    // Lure: the rod lags behind the head on a spring and whips on the kick; the bulb swings under it.
    const pose = this._pose, rate = 1 / Math.max(dt, 1 / 240);
    const yawV = (head.rotation.y - pose.yaw) * rate, pitchV = (head.rotation.x - pose.pitch) * rate;
    pose.yaw = head.rotation.y; pose.pitch = head.rotation.x;
    const bx = sp.rodX.update(dt, clamp(-yawV * 0.12, -0.5, 0.5) + Math.sin(t * 0.7) * 0.05 * live);
    const bz = sp.rodZ.update(dt, clamp(pitchV * 0.12, -0.5, 0.5) + Math.sin(t * 0.9 + 1) * 0.04 * live);
    const bend = this.rodU.uBend.value.set(bx * 0.5, -Math.abs(bx) * 0.1 - perf.sleep * 0.3 + bz * 0.12, bz * 0.5 + perf.sleep * 0.12);
    this.bulb.position.set(BULB[0] + bend.x, BULB[1] + bend.y, BULB[2] + bend.z);
    this.bulb.rotation.set(sp.bulbZ.update(dt, bz * 1.3), 0, sp.bulbX.update(dt, -bx * 1.3));

    // The lantern swells with the voice, flares on kicks and waking, and sinks to an ember asleep.
    const L = (0.7 + audio.voice * 0.7 + audio.bass * 0.2 + flare * 0.7 + perf.wake * 1.6) * (1 - perf.sleep * 0.88);
    this.lantern.level = L;
    this.core.material.color.copy(P.accent).multiplyScalar(1.5 + L * 1.7);
    this.core.scale.setScalar(1 + audio.sub * 0.25 + flare * 0.12);
    this.membrane.scale.set(1 + flare * 0.08 - bob * 0.05, 1 - flare * 0.06 + bob * 0.08, 1 + flare * 0.08 - bob * 0.05);
    this.escaMat.uniforms.uPower.value = 0.45 + L * 0.8;
    this.escaMat.uniforms.uTime.value = t;
    this.spot.intensity = L * 26;
    this.fill.intensity = L * 1.8;
    this.filaments.material.uniforms.uIntensity.value = (0.25 + L * 0.55) * GLOW_GAIN * 2;
    this.beads.update(t, L, P.accent);

    // Eyes: lids (blink, sleep, a squeeze under effort), brows, a lifted lower lid when happy; the
    // pupil narrows for loud passages and waking and opens wide in the dark; the tapetum flashes.
    const lid = clamp01(perf.eyeOpen);
    for (let i = 0; i < this.eyes.length; i++) {
      const e = this.eyes[i];
      e.upper.rotation.set(0.55 - 1.45 * lid + perf.effort * 0.1 - perf.brow * 0.1, 0, e.side * (perf.brow * 0.22 - perf.effort * 0.12 - audio.drop * 0.15));
      e.lower.rotation.x = 0.4 + 0.3 * lid - (perf.happy * 0.26 + perf.smile * 0.1 + perf.effort * 0.06);
    }
    pose.pupil += ((0.34 - audio.level * 0.12 - perf.wake * 0.16 - flare * 0.05 + perf.sleep * 0.1) - pose.pupil) * (1 - Math.exp(-dt * 6));
    const eu = this.eyeMat.uniforms;
    // The gaze is measured from the viewer, not from the turned body: without this the fish stares past you.
    eu.uLook.value.set(clamp(perf.eye.x * 0.5 - BASE_YAW, -0.62, 0.62), -perf.eye.y * 0.34);
    eu.uState.value.set(pose.pupil, (0.12 + flare * 0.35 + perf.wake * 1.6) * dim, (0.75 + flare * 0.5 + perf.wake) * (1 - perf.sleep * 0.6));

    // Where the lantern is, in the world and in each skin's own space.
    g.updateMatrixWorld(true);
    this.bulb.getWorldPosition(this.lantern.world);
    const inHead = this._lure.copy(this.bulb.position).applyMatrix4(this.lure.matrix);
    this._jawInverse.copy(this._jawMatrix).invert();
    this.mat.head.userData.abyss.uLure.value.copy(inHead);
    this.mat.jaw.userData.abyss.uLure.value.copy(inHead).applyMatrix4(this._jawInverse);
    this.mat.body.userData.abyss.uLure.value.copy(inHead).applyMatrix4(head.matrix);
    for (let i = 0; i < this.skins.length; i++) {
      const U = this.skins[i].userData.abyss, s = this.skins[i].userData.skin;
      U.uLureCol.value.copy(P.accent).multiplyScalar(L);
      U.uOrgan.value.copy(P.primary).lerp(P.secondary, 0.35).multiplyScalar(GLOW_GAIN);
      U.uGlowLvl.value.set(0.1 * dim, 0.55, 0.3);
      s.rim.value = (0.03 + audio.mid * 0.05 + flare * 0.1) * dim;
      s.backColor.value.copy(P.primary).lerp(P.secondary, 0.5).multiplyScalar((0.1 + flare * 0.15) * dim);
    }
    // gill slits pump with the sub
    this.mat.head.userData.abyss.uGill.value.copy(P.primary).multiplyScalar((0.12 + audio.sub * 0.7 + flare * 0.45) * dim * GLOW_GAIN);
    this.organMat.uniforms.uLevel.value.set(t, dim * GLOW_GAIN * 1.7, kick.vox);

    // The mouth: the lantern shines in between the lips; dots and the throat glow answer the kick.
    const mu = this.mouthMat.uniforms;
    mu.uOpen.value = open;
    mu.uTime.value = t;
    mu.uPower.value = (0.8 + open * 0.3) * dim;
    mu.uGlowPower.value = (0.03 + open * 0.06 + flare * 0.22) * dim;
    mu.uSpots.value = (0.5 + flare * 1.3) * dim;
    mu.uKey.value.copy(P.accent).multiplyScalar(L * 0.1);
    mu.uLight.value.copy(P.accent).multiplyScalar(L * 0.4);
    mu.uLightPos.value.copy(inHead);
    this.toothU.uToothGlow.value.copy(P.accent).multiplyScalar(L * 0.05).add(_c.copy(P.primary).lerp(P.secondary, 0.3).multiplyScalar((0.1 + flare * 0.22) * dim));
    this.rodU.uLureCol.value.copy(P.accent).multiplyScalar(L * 0.45);

    // Barbel: swings behind the jaw; its tips glow with the voice.
    this.barbU.uTime.value = t;
    this.barbU.uSwing.value.set(sp.barbX.update(dt, -yawV * 0.08) * 0.35, 0, sp.barbZ.update(dt, -open * 0.5) * 0.35);
    this.barbU.uTip.value.copy(P.primary).lerp(P.accent, 0.3).multiplyScalar((0.35 + kick.vox * 2.4 + flare * 0.8) * dim);

    // Glow round the bulb (world space, facing the camera), and where the gills vent their bubbles.
    this.glowCore.position.copy(this.lantern.world);
    this.glowHaze.position.copy(this.lantern.world);
    this.glowCore.quaternion.copy(this.camera.quaternion);
    this.glowHaze.quaternion.copy(this.camera.quaternion);
    this.glowCore.material.color.copy(P.accent).multiplyScalar(L * 0.55);
    this.glowHaze.material.color.copy(P.accent).multiplyScalar(L * 0.04);
    for (let i = 0; i < 2; i++) this.gills[i].set(i ? 1.52 : -1.52, 0.05, -0.5).applyMatrix4(head.matrixWorld);
  }
}
