import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { polygonize, segmentHit, ellipsoid, roundCone, chain, roundBox, smin, smax, noise3, cellSize } from '../../core/sdf.js';
import { skinMaterial } from '../../core/skin.js';
import { Spring, glowSprite } from '../../core/glow.js';
import { mouthMaterial, MouthCavity } from '../../core/mouth.js';

// DRACO, an obsidian wyrm sculpted from signed-distance fields. Units match Machina (≈ meters).
// Hierarchy: group → perch (static ledge)
//                  → body (breathing: chest, neck, arms, hands, wings) → head (yaw/pitch/roll) → jawPivot.
// Head-local frame: origin at the skull base, +z toward the snout, +y up.

const TAU = Math.PI * 2;
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const damp = (a, b, lambda, dt) => a + (b - a) * (1 - Math.exp(-lambda * dt));
const smooth = (e0, e1, x) => { const t = clamp01((x - e0) / (e1 - e0)); return t * t * (3 - 2 * t); };
const tri = (v) => 1 - 2 * Math.abs(v - Math.floor(v) - 0.5);

const HEAD_POS = new THREE.Vector3(0, 2.22, 0.7);
const HEAD_SCALE = 1.7;
const HEAD_TILT = 0.2;                 // the wyrm looks down its snout at the viewer
const NECK_BASE = new THREE.Vector3(0, 1.25, -0.62);
const NECK_SHARE = 0.5;                // share of every head turn the neck takes
const JAW_PIVOT = [0, -0.07, -0.14];
const UPPER_LIP = -0.075;
const GAPE = 0.33;                     // jaw angle at perf.mouth.open = 1: the long jaw opens as far at the lips as
                                       // the old short one did at 0.52 (never raise it)
const LEDGE_TOP = 0.88;

// ------------------------------------------------------------------ shaders

// Scutes: one cell grid, each cell tilted up toward its free edge so neighbours overlap like
// shingles. vScute grades the cell size per vertex (fine on the face, broad on the shoulders);
// dragonSeam is the groove between scutes, where the lava shows.
const SCUTE_PARS = /* glsl */ `
  uniform vec3 uScuteFlow;
  varying float vScute;
  varying float vFurnace;
  float dragonSeam = 0.0;
  // The skin's cell grid with less scatter and every other row shifted half a cell: the scutes
  // fall into staggered rows across the flow, like laid shingles, instead of a random cobble.
  vec2 scuteCells(vec3 x, out vec3 r1, out vec3 r2, out float id) {
    vec3 p = floor(x), f = fract(x);
    float d1 = 8.0, d2 = 8.0;
    r1 = vec3(1.0); r2 = vec3(1.0); id = 0.5;
    for (int k = -1; k <= 1; k++) for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
      vec3 b = vec3(float(i), float(j), float(k));
      vec3 h = skinHash3(p + b), r = b - f + 0.22 + h * 0.56;
      r.x += 0.5 * mod(p.y + b.y, 2.0) - 0.25;
      float d = dot(r, r);
      if (d < d1) { d2 = d1; r2 = r1; d1 = d; r1 = r; id = fract(h.x * 7.31 + h.z * 3.17); } else if (d < d2) { d2 = d; r2 = r; }
    }
    return vec2(sqrt(d1), sqrt(d2));
  }
`;
const SCUTE_GLSL = /* glsl */ `
  q *= vScute; skinFw *= vScute;
  vec3 scR1, scR2;
  vec2 scC = scuteCells(q, scR1, scR2, skinId);
  vec3 scG1 = -scR1 / max(scC.x, 1e-4), scG2 = -scR2 / max(scC.y, 1e-4);
  vec2 scS = skinStep(0.0, 0.09 + skinFw * 1.5, scC.y - scC.x);
  float scT = 0.5 - dot(scR1, uScuteFlow) * 1.5;
  float scLift = 0.4 + 0.6 * clamp(scT, 0.0, 1.0);
  vec4 scN = skinNoiseD(q * 3.3);
  skinH = scS.x * scLift + scN.x * 0.06;
  skinG = (scS.y * scLift * (scG2 - scG1) + scS.x * 0.9 * uScuteFlow * step(0.0, scT) * step(scT, 1.0) + scN.yzw * 0.2) * vScute;
  dragonSeam = 1.0 - scS.x;
`;
// Lava in the seams: lit where the body is hot (aGlow), each kick sends a front out from the heart
// (aDist), and the furnace vents in the sternum (aFurnace) burn through. The colour runs up a
// deep → fire → hot ramp, so a kick gets hotter instead of whiter.
const SCUTE_EMISSIVE = /* glsl */ `
  {
    float dHeat = vSkinGlow;
    float dN = skinNoise(vSkinPos * 2.3 + vec3(0.0, -uSkinTime * 0.06, uSkinTime * 0.04));
    float dLit = smoothstep(0.55, 0.8, dN * 0.5 + dHeat * 0.72);
    vec2 dFront = (vSkinDist - uSkinKick.xz * uSkinPulse.x) / uSkinPulse.y;
    float dWave = min(1.0, dot(exp(-dFront * dFront), uSkinKick.yw * exp(-uSkinKick.xz * uSkinPulse.w)));
    dLit = max(dLit, dWave * uSkinPulseReveal);
    float dFlick = 0.75 + 0.25 * skinNoise(vSkinPos * 5.0 + uSkinTime * 0.8);
    float dE = dragonSeam * dragonSeam * dragonSeam * vSkinRelief * dLit * dFlick;
    dE += vFurnace * (0.34 + 0.34 * skinNoise(vSkinPos * 9.0 + vec3(0.0, -uSkinTime * 0.5, 0.0)));
    float dLevel = dE * (1.0 + dWave * uSkinPulse.z);
    totalEmissiveRadiance += skinRamp(dLevel * 0.85) * uSkinGlow * dLevel;
  }
`;
const NECK_BEND = (v) => /* glsl */ `
  { float nkT = uNeckRot.w * aNeck; vec3 nkK = uNeckRot.xyz; float nkC = cos(nkT), nkS = sin(nkT);
    ${v === 'transformed' ? 'vec3 nkV = transformed - uNeckBase; transformed = uNeckBase + ' : 'vec3 nkV = objectNormal; objectNormal = '}nkV * nkC + cross(nkK, nkV) * nkS + nkK * dot(nkK, nkV) * (1.0 - nkC); }
`;

function scuteMaterial(params, { scale, stretch, flow, bump, neck = false }) {
  const own = {
    flow: { value: new THREE.Vector3(...flow).normalize() },
    neckRot: { value: new THREE.Vector4(0, 1, 0, 0) },
    neckBase: { value: NECK_BASE.clone() },
  };
  const mat = skinMaterial(new THREE.MeshPhysicalMaterial(params), {
    relief: { key: 'draco-scutes', pars: SCUTE_PARS, glsl: SCUTE_GLSL },
    scale, bump, stretch, reliefAttribute: 'aRelief', glowAttribute: true,
    cavity: { depth: 0.8, tint: 0x080506, width: 0.45, roughness: 0.3 },
    variation: { color: 0.2, roughness: 0.2, scale: 1.3 },
    edgeWear: { color: 0x6a6670, strength: 0.45, roughness: -0.18, metalness: 0.1, noise: 5, gain: 0.1 },
    ao: { attribute: 'aAO', strength: 1, direct: 0.5 },
    ramp: { deep: 0x400800, hot: 0xffd9a0 },
    rim: { color: 0xff6a20, color2: 0x3fb6c8, strength: 0.3, power: 3, split: [0, -1, 0], smooth: true },
    pulse: { attribute: 'aDist', speed: 7, width: 0.5, strength: 0.8, decay: 3, reveal: 0.4 },
    specularAA: true,
    key: `draco-scutes:${neck}`,
    extend(shader) {
      Object.assign(shader.uniforms, { uScuteFlow: own.flow, uNeckRot: own.neckRot, uNeckBase: own.neckBase });
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>
          attribute float aScute; attribute float aFurnace; varying float vScute; varying float vFurnace;
          ${neck ? 'attribute float aNeck; uniform vec4 uNeckRot; uniform vec3 uNeckBase;' : ''}`)
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          vScute = aScute; vFurnace = aFurnace;${neck ? NECK_BEND('transformed') : ''}`);
      if (neck) shader.vertexShader = shader.vertexShader.replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>${NECK_BEND('objectNormal')}`);
      // The skin's own crack network runs on a second, unrelated grid: switch it off (its seams
      // would cut across the scutes) and light the scutes' own grooves instead.
      shader.fragmentShader = shader.fragmentShader
        .replace('vec2 crackC = skinCells(vSkinPos * uSkinCrackScale + 7.31);', 'vec2 crackC = vec2(0.0, 9.0);')
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>${SCUTE_EMISSIVE}`);
    },
  });
  mat.userData.scute = own;
  return mat;
}

const MEMBRANE_NOISE = /* glsl */ `
  float mh(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
  float mn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mh(i), mh(i + vec2(1.0, 0.0)), f.x), mix(mh(i + vec2(0.0, 1.0)), mh(i + vec2(1.0, 1.0)), f.x), f.y); }
  float mf(vec2 p) { return mn(p) * 0.6 + mn(p * 2.1 + 7.3) * 0.3 + mn(p * 4.3 + 1.7) * 0.1; }
`;

// Wing and frill skin: a thin leather sheet (uv.x between two bones, uv.y root → free edge) that
// lets the light behind it through, darker along the veins and near the bones, with a ragged
// trailing edge and a flutter that grows toward the free edge.
function membraneMaterial(params, { flutter = 1, torn = 1 } = {}) {
  const u = {
    uTime: { value: 0 }, uBack: { value: new THREE.Color() }, uBackLevel: { value: 0.2 },
    uFlutter: { value: flutter }, uBillow: { value: 0 }, uTorn: { value: torn },
  };
  const mat = new THREE.MeshStandardMaterial({ ...params, side: THREE.DoubleSide, alphaTest: 0.5, alphaToCoverage: true });
  mat.userData.u = u;
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, u);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        uniform float uTime, uFlutter, uBillow; varying vec2 vMuv; varying vec3 vMworld;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vMuv = uv;
        float mFree = sin(3.14159265 * uv.x) * uv.y;
        transformed += normal * (sin(uTime * 2.3 + uv.y * 6.0 + uv.x * 3.0 + position.y * 1.7) * 0.03
          + sin(uTime * 3.7 + uv.y * 11.0) * 0.012 + uBillow * 0.12) * mFree * uFlutter;
        vMworld = (modelMatrix * vec4(transformed, 1.0)).xyz;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform float uTime, uBackLevel, uTorn; uniform vec3 uBack; varying vec2 vMuv; varying vec3 vMworld;
        float mThin = 0.0, mVein = 0.0;
        ${MEMBRANE_NOISE}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        {
          vec2 vp = vec2(vMuv.x * 4.0, vMuv.y * 5.0);
          mVein = smoothstep(0.86, 0.98, 1.0 - abs(2.0 * mf(vp + 3.1) - 1.0))
            + 0.6 * smoothstep(0.9, 0.99, 1.0 - abs(2.0 * mf(vp * 2.3 + 11.0) - 1.0));
          mVein = min(mVein, 1.0);
          mThin = smoothstep(0.0, 0.16, min(vMuv.x, 1.0 - vMuv.x)) * smoothstep(0.02, 0.22, vMuv.y);
          diffuseColor.rgb *= mix(1.0, 0.5, mVein) * (0.75 + 0.5 * mf(vp * 6.0));
          float mEdge = vMuv.y + (mf(vec2(vMuv.x * 9.0, 2.7)) - 0.45) * 0.09 * uTorn;
          float mHole = mf(vMuv * vec2(5.0, 7.0) + 20.0) * smoothstep(0.35, 0.9, vMuv.y);
          diffuseColor.a = (1.0 - smoothstep(0.93, 0.97, mEdge)) * mix(1.0, 1.0 - smoothstep(0.8, 0.84, mHole), uTorn);
        }`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        {
          // Lit from behind and below: the lava field shows through the skin.
          float mLow = smoothstep(4.2, -0.4, vMworld.y);
          totalEmissiveRadiance += uBack * mThin * (1.0 - mVein * 0.8) * uBackLevel * (0.3 + 0.7 * mLow)
            * (0.8 + 0.4 * mf(vMuv * 3.0 + uTime * 0.05));
        }`);
  };
  mat.customProgramCacheKey = () => 'draco-membrane';
  return mat;
}

// Reptile eye: a fibrous iris behind a cornea (parallax), a slit pupil, a dark limbus and sclera,
// shaded like a ball under a brow, with catchlights reflected from the key and the lava below.
const EYE_VERT = /* glsl */ `
  varying vec3 vN, vV, vWN, vWV;
  void main() {
    vN = normalize(position);
    vec3 cam = (inverse(modelMatrix) * vec4(cameraPosition, 1.0)).xyz;
    vV = normalize(position - cam);
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWN = normalize(mat3(modelMatrix) * normal);
    vWV = normalize(wp.xyz - cameraPosition);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;
const EYE_FRAG = /* glsl */ `
  uniform vec3 uIris, uHot, uKeyDir, uLava;
  uniform vec2 uLook;
  uniform float uDilate, uPower, uKey;
  varying vec3 vN, vV, vWN, vWV;
  float eh(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
  float en(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(eh(i), eh(i + vec2(1.0, 0.0)), f.x), mix(eh(i + vec2(0.0, 1.0)), eh(i + vec2(1.0, 1.0)), f.x), f.y); }
  void main() {
    vec3 n = normalize(vN), v = normalize(vV);
    vec2 p = n.xy + v.xy * (0.2 / max(-v.z, 0.4)) * smoothstep(0.1, 0.8, n.z) - uLook * vec2(0.3, 0.2);
    float r = length(p);
    vec2 d = p / max(r, 1e-4);
    float fib = en(d * 7.0 + r * 1.5) * 0.6 + en(d * 19.0 - r * 3.0) * 0.4;
    vec3 iris = mix(uHot, uIris, smoothstep(0.08, 0.42, r)) * (0.45 + 0.8 * fib);
    float ring = (r - 0.2) * 14.0;
    iris += uHot * 0.35 * exp(-ring * ring);
    iris *= 1.0 - 0.85 * smoothstep(0.44, 0.56, r);
    vec3 sclera = vec3(0.012, 0.008, 0.008) + uIris * 0.03 * en(d * 5.0 + r * 9.0);
    vec3 col = mix(iris, sclera, smoothstep(0.52, 0.6, r));
    float sx = 0.035 + uDilate * 0.2;
    col *= smoothstep(0.7, 1.2, (p.x * p.x) / (sx * sx) + (p.y * p.y) / 0.2);
    vec3 wn = normalize(vWN), wv = normalize(vWV);
    float lit = 0.35 + 0.65 * clamp(dot(wn, uKeyDir) * 0.8 + 0.35, 0.0, 1.0);
    col *= lit * (1.0 - 0.6 * smoothstep(0.15, 0.85, n.y)) * uPower * step(0.0, n.z + 0.25);
    vec3 rf = reflect(wv, wn);
    float kd = dot(rf, uKeyDir);
    col += vec3(1.0, 0.96, 0.9) * (smoothstep(0.972, 0.99, kd) * 1.6 + smoothstep(0.9, 0.99, kd) * 0.12) * uKey;
    col += uLava * smoothstep(-0.2, -0.7, rf.y) * 0.18 * uKey;
    gl_FragColor = vec4(col, 1.0);
  }
`;

// ------------------------------------------------------------------ geometry helpers

// A tapering tube along a smooth curve (wing bones, frill spines, claws, spikes). Vertex colours
// run from tint[0] at the root to tint[1] at the tip.
function tube(points, radii, { segments = 12, radial = 7, tint = [1, 1] } = {}) {
  const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)));
  const geo = new THREE.TubeGeometry(curve, segments, 1, radial, false);
  const pos = geo.attributes.position, n = pos.count, c = new THREE.Vector3();
  const color = new Float32Array(n * 3);
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    curve.getPointAt(t, c);
    const f = t * (radii.length - 1), k = Math.min(radii.length - 2, Math.floor(f));
    const r = radii[k] + (radii[k + 1] - radii[k]) * (f - k);
    const shade = tint[0] + (tint[1] - tint[0]) * t;
    for (let j = 0; j <= radial; j++) {
      const v = i * (radial + 1) + j;
      pos.setXYZ(v, c.x + (pos.getX(v) - c.x) * r, c.y + (pos.getY(v) - c.y) * r, c.z + (pos.getZ(v) - c.z) * r);
      color[v * 3] = shade; color[v * 3 + 1] = shade * 0.97; color[v * 3 + 2] = shade * 0.92;
    }
  }
  geo.deleteAttribute('uv');
  geo.setAttribute('color', new THREE.BufferAttribute(color, 3));
  geo.setAttribute('aAO', new THREE.BufferAttribute(new Float32Array(n).fill(1), 1));
  return geo;
}

// A joint knuckle with the same attributes as tube().
function knob(p, r, shade) {
  const geo = new THREE.SphereGeometry(r, 10, 8).translate(...p);
  const n = geo.attributes.position.count;
  geo.deleteAttribute('uv');
  geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3).fill(shade), 3));
  geo.setAttribute('aAO', new THREE.BufferAttribute(new Float32Array(n).fill(1), 1));
  return geo;
}

// A membrane lofted between two bone polylines: uv.x runs from one bone to the other, uv.y from
// the shared root to the free edge, which sags back toward the root between the bones.
function membraneGeometry(edgeA, edgeB, { segU = 10, segV = 14, sag = 0.28, billow = 0.16 } = {}) {
  const ca = new THREE.CatmullRomCurve3(edgeA.map((p) => new THREE.Vector3(...p)));
  const cb = new THREE.CatmullRomCurve3(edgeB.map((p) => new THREE.Vector3(...p)));
  const pos = [], uv = [], index = [];
  const a = new THREE.Vector3(), b = new THREE.Vector3(), p = new THREE.Vector3(), root = ca.getPointAt(0);
  for (let j = 0; j <= segV; j++) {
    const v = j / segV;
    ca.getPointAt(v, a);
    cb.getPointAt(v, b);
    for (let i = 0; i <= segU; i++) {
      const u = i / segU;
      p.copy(a).lerp(b, u).lerp(root, Math.sin(Math.PI * u) * sag * Math.pow(v, 3));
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

const _e = new THREE.Euler(), _q = new THREE.Quaternion(), _axis = new THREE.Vector3(0, 1, 0);

export class Wyrm {
  constructor({ shadows = true, quality = {} } = {}) {
    this.shadows = shadows;
    this.quality = quality;
    this.fx = quality.fx ?? 2;
    this.group = new THREE.Group();
    this.body = new THREE.Group();
    this.group.add(this.body);
    this.fire = new THREE.Color();      // the wyrm's inner fire: seams, throat, vents, eyes
    this.fireGain = 1;
    this.lava = new THREE.Color();      // the world's lava (light from below)
    this.nostrils = [];
    this.view = { lift: 0, span: 1 };
    this.anim = {
      jaw: 0, lift: 0, wake: 0,
      wing: new Spring({ stiffness: 55, damping: 9 }),
      frill: new Spring({ stiffness: 90, damping: 11 }),
      toss: new Spring({ stiffness: 60, damping: 10 }),
      yaw: new Spring({ stiffness: 70, damping: 12 }),
      pitch: new Spring({ stiffness: 80, damping: 12 }),
    };

    this._materials();
    this._perch();
    this._body();
    this._hands();
    this._wings();
    this._head();
    this._frill();
    this._jaw();
    this._teeth();
    this._mouth();
    this._eyes();
    this._heart();

    this.triangles = 0;
    this.group.traverse((o) => {
      if (!o.isMesh) return;
      const g = o.geometry;
      this.triangles += (g.index ? g.index.count : g.attributes.position.count) / 3;
      const lit = !o.material.isShaderMaterial && !o.material.isMeshBasicMaterial;
      o.castShadow = shadows && !!o.userData.cast;
      o.receiveShadow = shadows && lit && !o.userData.noShadow;
    });
  }

  // ------------------------------------------------------------------ materials

  _materials() {
    const gloss = this.fx >= 2;
    const obsidian = (roughness) => ({
      color: 0x24232e, roughness, metalness: 0.1, clearcoat: gloss ? 0.3 : 0.15, clearcoatRoughness: 0.42,
      vertexColors: true, envMapIntensity: 0.3,
    });
    this.mat = {
      // Broad scutes down the body, free edges pointing down the torso.
      scutes: scuteMaterial(obsidian(0.56), { scale: 9.5, stretch: [1, 0.6, 1], flow: [0, -1, 0.15], bump: 0.42, neck: true }),
      // Finer ones on the face, free edges swept back from the snout.
      face: scuteMaterial(obsidian(0.54), { scale: 16, stretch: [1, 1, 0.62], flow: [0, 0.25, -1], bump: 0.36 }),
      horn: skinMaterial(new THREE.MeshPhysicalMaterial({ color: 0xb8a684, roughness: 0.6, metalness: 0, vertexColors: true, envMapIntensity: 0.15 }), {
        relief: 'bone', scale: 46, bump: 0.022, ao: { attribute: 'aAO', strength: 1, direct: 0.4 },
        rim: { color: 0xff6a20, strength: 0.22, power: 3, smooth: true }, specularAA: true,
      }),
      lid: skinMaterial(new THREE.MeshPhysicalMaterial({ color: 0x24232e, roughness: 0.72, metalness: 0.05, envMapIntensity: 0.2 }),
        { relief: 'scales', scale: 30, bump: 0.45, specularAA: true }),
      fang: new THREE.MeshPhysicalMaterial({ color: 0xb9a888, roughness: 0.34, clearcoat: 0.5, clearcoatRoughness: 0.2, vertexColors: true, envMapIntensity: 0.4 }),
      gum: new THREE.MeshPhysicalMaterial({ color: 0x7a2028, roughness: 0.38, clearcoat: 0.6, clearcoatRoughness: 0.25, envMapIntensity: 0.3 }),
      tongue: skinMaterial(new THREE.MeshPhysicalMaterial({ color: 0x7a1a26, roughness: 0.45, clearcoat: 0.55, clearcoatRoughness: 0.3, envMapIntensity: 0.25 }), {
        relief: 'smooth', scale: 40, bump: 0.004, key: 'draco-tongue',
        extend: (shader) => {
          shader.uniforms.uTongue = this.tongueU;
          shader.vertexShader = shader.vertexShader
            .replace('#include <common>', '#include <common>\n uniform vec3 uTongue;')
            .replace('#include <begin_vertex>', `#include <begin_vertex>
              float tgZ = max(position.z - 0.08, 0.0);
              transformed.y += uTongue.x * tgZ * tgZ;
              transformed.x += uTongue.y * tgZ * tgZ * sin(position.z * 4.0 + uTongue.z);`);
        },
      }),
      rock: skinMaterial(new THREE.MeshStandardMaterial({ color: 0x15141a, roughness: 0.82, metalness: 0, envMapIntensity: 0.2 }), {
        relief: 'skin', scale: 4.5, bump: 0.5, cracks: { width: 0.05, scale: 2.3, coverage: 0.26, flow: 0.03 }, glowAttribute: true,
        cavity: { depth: 0.6, width: 0.5, roughness: 0.25 }, variation: { color: 0.25, roughness: 0.2, scale: 0.8 },
        ramp: { deep: 0x400800, hot: 0xffd9a0 }, specularAA: true,
      }),
      membrane: membraneMaterial({ color: 0x2a0d16, roughness: 0.78, metalness: 0, envMapIntensity: 0.2 }),
      frill: membraneMaterial({ color: 0x2a0d16, roughness: 0.7, metalness: 0, envMapIntensity: 0.2 }, { flutter: 0.35, torn: 0.5 }),
    };
    this.tongueU = { value: new THREE.Vector3() };
    this.seamMats = [this.mat.scutes, this.mat.face];
    // Mouth interior: wet flesh from the lips back to a furnace in the throat (core/mouth.js).
    // Only its inside is ever drawn: a cheek wall seen from outside is simply not there, so a
    // look through the side of the gape lands on the far wall's lining, the tongue or the palate.
    this.mouthMat = mouthMaterial({ cavity: true, wet: 0.07, lit: true });
    this.mouthMat.side = THREE.FrontSide;
    this.eyeMat = new THREE.ShaderMaterial({
      vertexShader: EYE_VERT, fragmentShader: EYE_FRAG,
      uniforms: {
        uIris: { value: new THREE.Color() }, uHot: { value: new THREE.Color() }, uLava: { value: new THREE.Color() },
        uKeyDir: { value: new THREE.Vector3(-0.43, 0.53, 0.74).normalize() }, uLook: { value: new THREE.Vector2() },
        uDilate: { value: 0.3 }, uPower: { value: 1 }, uKey: { value: 1 },
      },
    });
  }

  mesh(parent, geo, mat, { cast = false, noShadow = false } = {}) {
    const m = new THREE.Mesh(geo, mat);
    m.userData.cast = cast;
    m.userData.noShadow = noShadow;
    parent.add(m);
    return m;
  }

  // ------------------------------------------------------------------ perch

  // The obsidian ledge the wyrm leans over: it grounds the bust, hides where the sculpt ends and
  // gives the furnace light something to fall on. A profile swept along x, broken up by noise.
  _perch() {
    const profile = [[0.72, 0.2], [0.76, 0.8], [0.95, 0.9], [1.3, LEDGE_TOP], [1.52, 0.83], [1.6, 0.6], [1.56, 0.3], [1.5, 0.0]];   // (z, y)
    const nx = 150, np = profile.length, W = 11;
    const pos = [], glow = [], index = [];
    for (let i = 0; i <= nx; i++) {
      const x = -W + (2 * W * i) / nx, ax = Math.abs(x);
      // The big swells mirror left to right, so both hands meet the same ledge; the fine breakup does not.
      const swell = noise3(ax * 0.55, 1.3, 0.2) * 0.16 * smooth(1.7, 3.0, ax) + noise3(x * 2.1, 0.4, 3) * 0.03 + Math.max(0, noise3(x * 3.7, 2.2, 1) - 0.35) * 0.22 * smooth(1.7, 2.4, ax);
      for (let j = 0; j < np; j++) {
        const [z, y] = profile[j], top = j >= 1 && j <= 4 ? 1 : 0.35;
        pos.push(x, y + swell * top + noise3(x * 1.3, j * 0.9, 5) * 0.02, z + noise3(x * 1.1, j * 0.8, 7) * 0.05 * (j >= 4 ? 1 : 0.4));
        glow.push(clamp01(0.45 + 0.55 * noise3(x * 0.8, j * 0.5, 9)));
        if (i && j) {
          const k = i * np + j;
          index.push(k - np - 1, k, k - 1, k - np - 1, k - np, k);
        }
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('aGlow', new THREE.Float32BufferAttribute(glow, 1));
    geo.setIndex(index);
    geo.computeVertexNormals();
    this.perch = this.mesh(this.group, geo, this.mat.rock);
  }

  // ------------------------------------------------------------------ body + neck + arms

  _body() {
    const chest = ellipsoid(0, 0.2, -0.5, 0.86, 1.02, 0.66);
    const pec = ellipsoid(0.36, 0.74, -0.1, 0.46, 0.4, 0.36);
    const keel = roundCone(0, 1.14, -0.04, 0, 0.5, 0.16, 0.1, 0.15);
    const clavicle = roundCone(0.1, 1.16, -0.1, 0.88, 1.04, -0.44, 0.085, 0.075);
    const shoulder = ellipsoid(0.98, 0.78, -0.5, 0.42, 0.4, 0.46);
    const pauldron = [ellipsoid(0.84, 1.13, -0.44, 0.3, 0.1, 0.3), ellipsoid(1.1, 1.0, -0.46, 0.27, 0.1, 0.3), ellipsoid(1.3, 0.82, -0.48, 0.23, 0.11, 0.28)];
    const trap = roundCone(0.26, 1.42, -0.62, 0.9, 1.02, -0.6, 0.24, 0.3);
    const upper = roundCone(1.05, 0.72, -0.42, 1.6, 0.6, 0.22, 0.3, 0.22);
    const fore = roundCone(1.6, 0.6, 0.22, 1.25, 0.95, 1.05, 0.21, 0.13);
    // An S-curved neck: back over the shoulders, then forward under the skull.
    const neck = chain([[0, 0.85, -0.6], [0, 1.45, -0.6], [0, 1.9, -0.2], [0, 2.22, 0.38]], [0.5, 0.4, 0.32, 0.29], 12, 0.1);
    const base = (x, y, z) => {
      const ax = Math.abs(x);
      let d = smin(chest(x, y, z), pec(ax, y, z), 0.26);
      d = smin(d, keel(x, y, z), 0.12);
      d = smin(d, shoulder(ax, y, z), 0.3);
      d = smin(d, trap(ax, y, z), 0.28);
      d = smin(d, clavicle(ax, y, z), 0.07);
      for (const p of pauldron) d = smin(d, p(ax, y, z), 0.04);
      d = smin(d, upper(ax, y, z), 0.2);
      d = smin(d, fore(ax, y, z), 0.12);
      return smin(d, neck(x, y, z), 0.3);
    };
    // The front of the throat and sternum at each height, for the ventral plates and the vents.
    const zs = [];
    for (let i = 0; i <= 44; i++) {
      const f = segmentHit(base, 0, 0.3 + i * 0.05, 1.6, 0, 0.3 + i * 0.05, -1.4, 140);
      zs.push(f === null ? -1.4 : 1.6 - 3 * f);
    }
    const frontZ = (y) => {
      const f = Math.min(43.999, Math.max(0, (y - 0.3) / 0.05)), i = Math.floor(f);
      return zs[i] + (zs[i + 1] - zs[i]) * (f - i);
    };
    // Ventral plates: a band down the throat and sternum, each plate thickest at its lower edge,
    // where it laps over the next one.
    const band = (x, y, z) => smooth(0.3, 0.14, Math.abs(x)) * smooth(frontZ(y) - 0.32, frontZ(y) - 0.1, z) * smooth(0.4, 0.55, y) * smooth(2.34, 2.14, y);
    const lap = (y) => { const f = y / 0.17 - Math.floor(y / 0.17); return (1 - f) * (1 - f); };
    // Furnace vents: slots under three sternum plates, the fire of the heart showing through.
    const vents = [0.68, 0.85, 1.02].map((y) => ellipsoid(0, y - 0.012, frontZ(y) + 0.03, 0.2 - (y - 0.68) * 0.12, 0.042, 0.13));
    const heart = [0, 0.86, frontZ(0.86)];
    this.heartPos = heart;
    const sdf = (x, y, z) => {
      let d = base(x, y, z) - band(x, y, z) * lap(y) * 0.05;
      for (const v of vents) d = smax(d, -v(x, y, z), 0.02);
      return d;
    };
    const geo = polygonize(sdf, {
      min: [-2.0, 0.02, -1.4], max: [2.0, 2.62, 1.3], cell: cellSize(0.036, this.quality), ao: { attribute: 'aAO', dist: 0.24, strength: 1.25 },
      color: (x, y, z, nx, ny, nz, c) => {
        // The plates are weathered horn: warmer and paler than the obsidian, with no hard border.
        const b = band(x, y, z);
        c.r = 1 + b * 2.6; c.g = 1 + b * 2.0; c.b = 1 + b * 1.3;
      },
      attributes: {
        aGlow: (x, y, z) => {
          const dx = x, dy = (y - heart[1]) * 0.8, dz = z - heart[2];
          return Math.min(1, 0.05 + 0.8 * Math.exp(-(dx * dx + dy * dy + dz * dz) * 3.2) + 0.1 * smooth(0.5, 0.1, Math.abs(x)) * smooth(1.2, 1.9, y));
        },
        aDist: (x, y, z) => Math.hypot(x, y - heart[1], z - heart[2]),
        aScute: (x, y) => 1 + 0.55 * smooth(1.2, 1.7, y) * smooth(0.7, 0.4, Math.abs(x)) + 0.35 * smooth(1.25, 1.6, Math.abs(x)) - 0.25 * smooth(0.6, 1.1, Math.abs(x)) * smooth(0.6, 1.0, y),
        aRelief: (x, y, z) => 1 - 0.92 * band(x, y, z),
        aFurnace: (x, y, z) => { let f = 0; for (const v of vents) f = Math.max(f, smooth(0.02, -0.012, v(x, y, z))); return f; },
        aNeck: (x, y) => smooth(1.2, 2.25, y) * smooth(0.85, 0.5, Math.abs(x)),
      },
    });
    this.bodyMesh = this.mesh(this.body, geo, this.mat.scutes, { cast: true });

    // Bone spikes on the shoulder plates.
    const spikes = [];
    for (const s of [1, -1]) {
      spikes.push(tube([[s * 0.98, 1.16, -0.5], [s * 1.1, 1.42, -0.62], [s * 1.18, 1.64, -0.8]], [0.075, 0.045, 0.004], { segments: 8, tint: [0.4, 1] }));
      spikes.push(tube([[s * 1.26, 0.98, -0.5], [s * 1.44, 1.2, -0.62], [s * 1.56, 1.36, -0.78]], [0.07, 0.04, 0.004], { segments: 8, tint: [0.4, 1] }));
    }
    this.mesh(this.body, mergeGeometries(spikes), this.mat.horn);
  }

  // Three-clawed hands gripping the front edge of the ledge (one sculpt, mirrored).
  _hands() {
    const palm = ellipsoid(1.25, 0.94, 1.12, 0.19, 0.075, 0.18);
    const wrist = roundCone(1.27, 0.94, 0.96, 1.25, 0.95, 1.1, 0.14, 0.13);
    const fingerX = [-1, 0, 1].map((k) => 1.25 + 0.17 * k);
    const fingers = [-1, 0, 1].map((k) => chain([[1.25 + 0.1 * k, 0.96, 1.2], [1.25 + 0.15 * k, 1.01, 1.4], [fingerX[k + 1], 0.94, 1.56]], [0.058, 0.052, 0.042], 6, 0.03));
    const thumb = chain([[1.1, 0.94, 1.06], [0.97, 0.97, 1.2], [0.92, 0.92, 1.34]], [0.055, 0.045, 0.038], 6, 0.03);
    const sdf = (x, y, z) => {
      let d = smin(palm(x, y, z), wrist(x, y, z), 0.06);
      for (const f of fingers) d = smin(d, f(x, y, z), 0.035);
      return smin(d, thumb(x, y, z), 0.04);
    };
    const geo = polygonize(sdf, {
      min: [0.78, 0.76, 0.84], max: [1.62, 1.14, 1.68], cell: cellSize(0.02, this.quality), ao: { attribute: 'aAO', dist: 0.1, strength: 1.1 },
      color: (x, y, z, nx, ny, nz, c) => { c.r = c.g = c.b = 1; },
      attributes: { aGlow: () => 0.1, aDist: () => 2.2, aScute: () => 2.1, aRelief: () => 1, aFurnace: () => 0, aNeck: () => 0 },
    });
    const claws = fingerX.map((x) => tube([[x, 0.94, 1.55], [x, 0.85, 1.68], [x, 0.63, 1.66]], [0.044, 0.032, 0.004], { segments: 8, tint: [0.18, 0.7] }));
    claws.push(tube([[0.92, 0.92, 1.33], [0.9, 0.84, 1.46], [0.9, 0.66, 1.46]], [0.04, 0.028, 0.004], { segments: 8, tint: [0.18, 0.7] }));
    const clawGeo = mergeGeometries(claws);
    for (const side of [1, -1]) {
      const hand = new THREE.Group();
      hand.scale.x = side;
      this.body.add(hand);
      this.mesh(hand, geo, this.mat.scutes, { cast: true });
      this.mesh(hand, clawGeo, this.mat.horn);
    }
  }

  // ------------------------------------------------------------------ wings

  // The signature silhouette: long thin fingers fanned to the edges of a 16:9 frame, in front of
  // the spectrum ring, with membranes the lava shows through.
  _wings() {
    const root = [0.72, 1.0, -0.82], elbow = [1.7, 2.05, -1.25], W = [2.85, 3.2, -1.18];
    const tips = [
      [[3.7, 3.32, -1.32], [4.55, 2.9, -1.5]],
      [[3.8, 2.6, -1.42], [4.65, 1.6, -1.6]],
      [[3.45, 1.95, -1.48], [4.05, 0.95, -1.62]],
      [[2.9, 1.7, -1.42], [2.8, 0.5, -1.46]],
    ];
    const dark = { tint: [0.07, 0.14] };
    const bones = [
      tube([root, elbow, W], [0.11, 0.085, 0.06], { segments: 14, ...dark }),
      ...tips.map(([mid, tip]) => tube([W, mid, tip], [0.05, 0.036, 0.008], { segments: 14, ...dark })),
      tube([W, [2.95, 3.55, -1.08], [2.86, 3.85, -0.98]], [0.05, 0.03, 0.004], { segments: 8, tint: [0.3, 0.9] }),   // thumb claw
      knob(W, 0.085, 0.1), knob(elbow, 0.1, 0.09),
      ...tips.map(([mid]) => knob(mid, 0.046, 0.11)),
    ];
    const panels = [
      membraneGeometry([W, elbow, root], [W, ...tips[3]], { sag: 0.2, billow: 0.14 }),
      ...tips.slice(0, 3).map((t, i) => membraneGeometry([W, ...tips[i]], [W, ...tips[i + 1]], { sag: 0.32, billow: 0.16 })),
    ];
    const boneGeo = mergeGeometries(bones), skinGeo = mergeGeometries(panels);
    this.wings = [];
    for (const side of [1, -1]) {
      // Pivot at the wing root, so beats and breathing swing the whole wing.
      const wing = new THREE.Group();
      wing.position.set(side * root[0], root[1], root[2]);
      wing.scale.x = side;
      this.body.add(wing);
      const inner = new THREE.Group();
      inner.position.set(-root[0], -root[1], -root[2]);
      wing.add(inner);
      this.mesh(inner, boneGeo, this.mat.horn, { noShadow: true });
      this.mesh(inner, skinGeo, this.mat.membrane, { noShadow: true });
      this.wings.push({ group: wing, side });
    }
  }

  // ------------------------------------------------------------------ head

  _head() {
    const head = (this.head = new THREE.Group());
    head.position.copy(HEAD_POS);
    head.scale.setScalar(HEAD_SCALE);
    this.body.add(head);

    // A long predatory wedge: narrow skull, heavy brows over small deep-set eyes, cheekbones
    // running back to the jaw hinge, a scalloped lip ridge that carries the teeth.
    const cranium = ellipsoid(0, 0.14, -0.16, 0.33, 0.29, 0.45);
    const crown = ellipsoid(0, 0.25, -0.34, 0.25, 0.2, 0.3);
    const snout = roundCone(0, 0.075, 0.14, 0, 0.0, 1.2, 0.265, 0.088);
    const bridge = roundCone(0, 0.2, 0.2, 0, 0.075, 1.12, 0.105, 0.05);
    const nostrilRim = ellipsoid(0.066, 0.07, 1.1, 0.045, 0.034, 0.085);
    const nostril = ellipsoid(0.08, 0.086, 1.16, 0.017, 0.013, 0.06);
    const brow = roundCone(0.125, 0.265, 0.47, 0.4, 0.335, 0.04, 0.06, 0.1);
    const socket = ellipsoid(0.262, 0.168, 0.36, 0.1, 0.075, 0.1);
    const zygo = roundCone(0.2, 0.045, 0.52, 0.37, 0.02, -0.08, 0.055, 0.095);
    const masseter = ellipsoid(0.3, -0.02, -0.04, 0.15, 0.15, 0.27);
    const lip = roundCone(0.235, -0.04, 0.1, 0.082, -0.045, 1.17, 0.058, 0.042);
    const under = roundBox(0, -0.42, 0.56, 0.5, 0.345, 0.82, 0.03);
    const vault = ellipsoid(0, -0.075, 0.6, 0.12, 0.05, 0.52);
    const sdf = (this.headSdf = (x, y, z) => {
      const ax = Math.abs(x);
      let d = smin(cranium(x, y, z), crown(x, y, z), 0.16);
      d = smin(d, snout(x, 0.05 + (y - 0.05) * 1.55, z) / 1.55, 0.14);
      d = smin(d, bridge(x, y, z), 0.09);
      d = smin(d, nostrilRim(ax, y, z), 0.05);
      d = smin(d, masseter(ax, y, z), 0.12);
      d = smin(d, zygo(ax, y, z), 0.06);
      d = smin(d, lip(ax, y, z) - 0.012 * tri(z / 0.075), 0.05);                       // labial scutes
      d = smin(d, brow(ax, y, z), 0.1);
      d = smax(d, -socket(ax, y, z), 0.03);
      d = smax(d, -nostril(ax, y, z), 0.02);
      d = smax(d, -under(x, y, z), 0.03);
      return smax(d, -vault(x, y, z), 0.03);
    });
    const eye = [0.258, 0.168, 0.345];
    const geo = polygonize(sdf, {
      min: [-0.6, -0.2, -0.72], max: [0.6, 0.6, 1.4], cell: cellSize(0.016, this.quality), relax: 1, ao: { attribute: 'aAO', dist: 0.12, strength: 1.3 },
      color: (x, y, z, nx, ny, nz, c) => {
        // A darker palate under the snout; brow and muzzle ridges a little paler.
        const palate = ny < -0.55 && y < 0.0 ? 0.4 : 1;
        c.r = c.g = c.b = palate * (1 + smooth(0.1, 0.3, y) * smooth(0.2, 0.6, nz) * 0.3);
      },
      attributes: {
        // Heat gathers along the lip line, round the nostrils and in the eye sockets, and fades smoothly.
        aGlow: (x, y, z) => {
          const ax = Math.abs(x), l = (y + 0.06) / 0.08, e = Math.hypot(ax - eye[0], y - eye[1], z - eye[2]) / 0.16, n = Math.hypot(ax - 0.075, y - 0.08, z - 1.14) / 0.12;
          return Math.min(1, 0.06 + 0.4 * Math.exp(-l * l) * smooth(-0.15, 0.25, z) + 0.3 * Math.exp(-e * e) + 0.25 * Math.exp(-n * n) + 0.08 * smooth(0.2, -0.1, y));
        },
        aDist: (x, y, z) => 1.5 + HEAD_SCALE * Math.hypot(x, y, z + 0.1),
        aScute: (x, y, z) => 1 + 0.7 * smooth(0.15, 0.7, z) + 0.5 * Math.exp(-((Math.abs(x) - eye[0]) ** 2 + (y - eye[1]) ** 2 + (z - eye[2]) ** 2) / 0.03),
        aRelief: (x, y, z, nx, ny) => (ny < -0.55 && y < 0.0 ? 0.25 : 1),
        aFurnace: () => 0,
      },
    });
    this.mesh(head, geo, this.mat.face, { cast: true });
    this.eyePos = eye;

    // Horn crown: a long swept main pair with growth rings, a ram-curled rear pair, three brow
    // spikes a side, a nasal horn and a crest down the skull.
    const main = chain([[0.24, 0.36, -0.32], [0.46, 0.52, -0.64], [0.72, 0.66, -0.94], [0.95, 0.8, -1.16], [1.08, 0.96, -1.26]], [0.125, 0.105, 0.078, 0.048, 0.01], 18);
    const rear = chain([[0.34, 0.2, -0.44], [0.62, 0.26, -0.76], [0.86, 0.16, -1.0], [0.98, -0.04, -1.08]], [0.085, 0.066, 0.038, 0.008], 12);
    const browSpikes = [
      chain([[0.3, 0.36, 0.2], [0.4, 0.47, 0.06], [0.45, 0.54, -0.08]], [0.04, 0.024, 0.004], 5),
      chain([[0.37, 0.34, 0.04], [0.49, 0.44, -0.12], [0.55, 0.5, -0.28]], [0.045, 0.026, 0.004], 5),
      chain([[0.4, 0.3, -0.14], [0.54, 0.38, -0.32], [0.62, 0.42, -0.5]], [0.045, 0.026, 0.004], 5),
    ];
    const nasal = chain([[0, 0.12, 1.02], [0, 0.2, 0.98], [0, 0.27, 0.9]], [0.045, 0.028, 0.004], 5);
    const crest = [0, 1, 2, 3].map((i) => chain([[0, 0.46 - i * 0.03, -0.1 - i * 0.2], [0, 0.6 - i * 0.04, -0.24 - i * 0.2], [0, 0.67 - i * 0.05, -0.38 - i * 0.2]], [0.05, 0.03, 0.004], 5));
    const hornSdf = (x, y, z) => {
      const ax = Math.abs(x);
      // growth rings: shells round each horn's root
      const rings = 0.006 * Math.sin(Math.hypot(ax - 0.24, y - 0.36, z + 0.32) * 70);
      let d = Math.min(main(ax, y, z) - rings * smooth(1.5, 0.3, Math.hypot(ax - 0.24, y - 0.36, z + 0.32)), rear(ax, y, z) - rings * 0.6);
      for (const s of browSpikes) d = Math.min(d, s(ax, y, z));
      for (const s of crest) d = Math.min(d, s(x, y, z));
      return Math.min(d, nasal(x, y, z));
    };
    const hornGeo = polygonize(hornSdf, {
      min: [-1.16, -0.16, -1.36], max: [1.16, 1.06, 1.1], cell: cellSize(0.024, this.quality), ao: { attribute: 'aAO', dist: 0.08, strength: 0.8 },
      color: (x, y, z, nx, ny, nz, c) => {
        // Charred where they leave the scales, polished ivory at the tips.
        const r = z > 0.6 ? Math.hypot(x, y - 0.12, z - 1.02) * 5 : Math.hypot(x, y - 0.2, z + 0.2);
        const k = 0.3 + 0.7 * smooth(0.35, 1.25, r);
        c.r = k; c.g = k * 0.97; c.b = k * 0.92;
      },
    });
    this.mesh(head, hornGeo, this.mat.horn, { cast: true });

    // Nostril anchors (steam, embers) and the mouth.
    for (const side of [-1, 1]) {
      const n = new THREE.Object3D();
      n.position.set(side * 0.082, 0.09, 1.22);
      head.add(n);
      this.nostrils.push(n);
    }
    this.mouthOrigin = new THREE.Object3D();
    this.mouthOrigin.position.set(0, -0.12, 1.1);
    head.add(this.mouthOrigin);
  }

  // A fan of five spines behind each cheek, webbed with membrane: it flares on phrases and drops.
  _frill() {
    const out = new THREE.Vector3(0.78, 0, -0.62), up = new THREE.Vector3(0, 1, 0);
    const angles = [0.95, 0.5, 0.05, -0.4, -0.85], lengths = [0.62, 0.72, 0.76, 0.68, 0.56];
    const lines = angles.map((a, k) => {
      const tip = out.clone().multiplyScalar(Math.cos(a) * lengths[k]).addScaledVector(up, Math.sin(a) * lengths[k]);
      const base = up.clone().multiplyScalar(Math.sin(a) * 0.06);
      const mid = base.clone().lerp(tip, 0.55).add(new THREE.Vector3(0.05, 0, 0.03));
      return [base.toArray(), mid.toArray(), tip.toArray()];
    });
    const spineGeo = mergeGeometries(lines.map((l) => tube(l, [0.04, 0.026, 0.004], { segments: 10, radial: 6, tint: [0.3, 0.95] })));
    const webGeo = mergeGeometries(lines.slice(0, 4).map((l, k) => membraneGeometry(l, lines[k + 1], { segU: 6, segV: 8, sag: 0.3, billow: 0.03 })));
    this.frills = [];
    for (const side of [1, -1]) {
      const g = new THREE.Group();
      g.position.set(side * 0.35, 0.06, -0.2);
      g.scale.x = side;
      this.head.add(g);
      this.mesh(g, spineGeo, this.mat.horn, { noShadow: true });
      this.mesh(g, webGeo, this.mat.frill, { noShadow: true });
      this.frills.push({ group: g, side });
    }
  }

  _jaw() {
    const jawPivot = (this.jawPivot = new THREE.Group());
    jawPivot.position.set(...JAW_PIVOT);
    this.head.add(jawPivot);
    const jaw = (this.jaw = new THREE.Group());
    jaw.position.set(-JAW_PIVOT[0], -JAW_PIVOT[1], -JAW_PIVOT[2]);
    jawPivot.add(jaw);

    const body = roundCone(0, -0.15, -0.08, 0, -0.125, 1.15, 0.22, 0.082);
    const back = ellipsoid(0, -0.15, 0.0, 0.3, 0.12, 0.26);
    const chin = ellipsoid(0, -0.145, 1.13, 0.08, 0.06, 0.085);
    const lip = roundCone(0.2, -0.105, 0.1, 0.07, -0.1, 1.13, 0.05, 0.036);
    const pouch = ellipsoid(0, -0.24, 0.24, 0.17, 0.09, 0.3);
    const trough = ellipsoid(0, -0.065, 0.5, 0.15, 0.065, 0.56);
    const barbs = [
      chain([[0.24, -0.24, 0.05], [0.4, -0.36, -0.12], [0.5, -0.46, -0.26]], [0.05, 0.03, 0.004], 6),
      chain([[0.15, -0.27, 0.5], [0.21, -0.39, 0.38], [0.25, -0.47, 0.26]], [0.035, 0.02, 0.003], 6),
      chain([[0.08, -0.22, 0.9], [0.11, -0.33, 0.8], [0.13, -0.4, 0.68]], [0.03, 0.018, 0.003], 6),
    ];
    const sdf = (this.jawSdf = (x, y, z) => {
      const ax = Math.abs(x);
      let d = smin(body(x, -0.14 + (y + 0.14) * 1.7, z) / 1.7, back(x, y, z), 0.12);
      d = smin(d, chin(x, y, z), 0.06);
      d = smin(d, pouch(x, y, z), 0.1);
      d = smin(d, lip(ax, y, z) - 0.01 * tri(z / 0.075 + 0.5), 0.04);
      d = smax(d, y - (UPPER_LIP - 0.008), 0.02);
      d = smax(d, -trough(x, y, z), 0.04);
      for (const b of barbs) d = smin(d, b(ax, y, z), 0.03);
      return d;
    });
    const geo = polygonize(sdf, {
      min: [-0.62, -0.56, -0.42], max: [0.62, -0.02, 1.26], cell: cellSize(0.019, this.quality), relax: 1, ao: { attribute: 'aAO', dist: 0.1, strength: 1.1 },
      color: (x, y, z, nx, ny, nz, c) => { c.r = c.g = c.b = ny > 0.5 && Math.abs(x) < 0.15 ? 0.35 : 1; },
      attributes: {
        aGlow: (x, y) => 0.1 + 0.4 * Math.exp(-(((y + 0.1) / 0.07) ** 2)),
        aDist: (x, y, z) => 1.5 + HEAD_SCALE * Math.hypot(x, y, z + 0.1),
        aScute: (x, y, z) => 1.3 + 0.5 * smooth(0.2, 0.8, z),
        aRelief: (x, y, z, nx, ny) => (ny > 0.5 && Math.abs(x) < 0.15 ? 0.2 : 1),
        aFurnace: () => 0,
      },
    });
    this.mesh(jaw, geo, this.mat.face, { cast: true });

    // A forked tongue lying in the trough, low enough that the closed jaw hides it; the material
    // curls and sways it (uTongue).
    const tongueGeo = polygonize((x, y, z) => {
      const ax = Math.abs(x);
      let d = smin(ellipsoid(0, -0.116, 0.36, 0.088, 0.03, 0.37)(x, y, z), roundCone(0.0, -0.113, 0.62, 0.03, -0.106, 0.92, 0.03, 0.007)(ax, y, z), 0.05);
      return smax(d, -roundCone(0, -0.09, 0.16, 0, -0.09, 0.66, 0.012, 0.012)(x, y, z), 0.012);   // the groove down its middle
    }, { min: [-0.16, -0.17, -0.04], max: [0.16, -0.05, 0.96], cell: cellSize(0.013, this.quality) });
    this.tongue = this.mesh(jaw, tongueGeo, this.mat.tongue, { noShadow: true });
  }

  // Teeth set into the sculpt. Each tooth is dropped onto the real bone (the lip ridge under the
  // snout, the rim of the jaw), moved in from the lip edge until the surface under its root is flat
  // enough to hold it, and sunk into it. Three profiles, uneven sizes, amber at the root; a gum
  // ridge runs along each row so the teeth grow out of flesh, not scales. One mesh per row.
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
    // A fang hanging along -y from the bone surface at the origin, curving back toward the throat.
    // kind 0: recurved canine, 1: flattened blade, 2: stub.
    const fang = (r, len, root, kind) => {
      const h = len + root;
      const g = new THREE.ConeGeometry(r, h, 8, 5).rotateX(Math.PI).translate(0, root - h / 2, 0);
      const p = g.attributes.position, color = new Float32Array(p.count * 3);
      const curve = [0.36, 0.22, 0.1][kind], flat = kind === 1 ? 0.62 : 1;
      for (let i = 0; i < p.count; i++) {
        const k = clamp01(-p.getY(i) / len);
        p.setX(i, p.getX(i) * flat);
        p.setZ(i, p.getZ(i) - k * k * len * curve);
        // amber where it leaves the gum, ivory at the tip
        const t = smooth(0, 0.6, k);
        color[i * 3] = 0.72 + 0.28 * t; color[i * 3 + 1] = 0.55 + 0.41 * t; color[i * 3 + 2] = 0.36 + 0.5 * t;
      }
      g.setAttribute('color', new THREE.BufferAttribute(color, 3));
      g.computeVertexNormals();
      return g;
    };
    const q = new THREE.Quaternion(), e = new THREE.Euler(), m = new THREE.Matrix4(), s = new THREE.Vector3(1, 1, 1), v = new THREE.Vector3();
    const jitter = (i) => { const h = Math.sin(i * 12.9898 + 4.1) * 43758.5453; return 0.85 + 0.3 * (h - Math.floor(h)); };
    const row = (sdf, n, line, size, fromBelow) => {
      const parts = [], seats = [];
      for (const side of [-1, 1]) for (let i = 0; i < n; i++) {
        const t = i / (n - 1);
        const [x0, z] = line(t);
        const { r, len, kind } = size(i, t);
        const hit = seat(sdf, x0, z, r, fromBelow);
        if (!hit) continue;
        if (side > 0) seats.push([z, hit.x, hit.y]);
        const k = kind === 0 ? 1 : jitter(i + (side > 0 ? 0 : 31) + (fromBelow ? 0 : 57));
        const g = fang(r * k, len * k, 0.012 + r * 0.9, kind);
        // Upper fangs hang down, lower ones stand up (turned about z, so they too curve back);
        // both lean out a little over the lip.
        e.set(0, 0, fromBelow ? side * 0.1 : Math.PI - side * 0.1);
        q.setFromEuler(e);
        v.set(side * hit.x, hit.y, z);
        g.applyMatrix4(m.compose(v, q, s));
        parts.push(g);
      }
      // The gum: a wet ridge through the seats on each side.
      let gum = null;
      if (seats.length > 2) {
        const sides = [1, -1].map((sd) => new THREE.TubeGeometry(
          new THREE.CatmullRomCurve3(seats.map(([z, x, y]) => new THREE.Vector3(sd * x, y + (fromBelow ? 0.004 : -0.004), z))), 26, 0.016, 6, false));
        gum = mergeGeometries(sides);
      }
      return { geometry: parts.length ? mergeGeometries(parts) : null, gum, seats };
    };
    // Upper row: an overbite of fangs under the lip ridge, long canines in the seventh socket.
    const upper = row(this.headSdf, 11, (t) => [0.236 - 0.15 * t, 0.06 + 1.08 * t],
      (i, t) => (i === 7 ? { r: 0.036, len: 0.17, kind: 0 } : i === 10 ? { r: 0.024, len: 0.08, kind: 0 }
        : { r: 0.02 + (i % 2) * 0.004, len: 0.05 + (1 - t) * 0.035, kind: i % 3 === 1 ? 2 : 1 }), true);
    if (upper.geometry) this.mesh(this.head, upper.geometry, this.mat.fang, { noShadow: true });
    if (upper.gum) this.mesh(this.head, upper.gum, this.mat.gum, { noShadow: true });
    // Lower row on the rim of the jaw, its canines in front of the upper ones.
    const lower = row(this.jawSdf, 10, (t) => [0.2 - 0.128 * t, 0.1 + 1.0 * t],
      (i, t) => (i === 8 ? { r: 0.03, len: 0.115, kind: 0 }
        : { r: 0.018 + (i % 2) * 0.004, len: 0.044 + (1 - t) * 0.026, kind: i % 3 === 0 ? 2 : 1 }), false);
    if (lower.geometry) this.mesh(this.jaw, lower.geometry, this.mat.fang, { noShadow: true });
    if (lower.gum) this.mesh(this.jaw, lower.gum, this.mat.gum, { noShadow: true });
    this.toothLines = { upper: upper.seats, lower: lower.seats };
  }

  // The inside of the mouth is sealed from throat to lips: palate above, tongue bed below, and a
  // cheek wall on each side from the upper tooth row to the lower one, so no head turn can look
  // through the gape. The walls face inward only (see _materials): from outside the jaws look
  // open along the tooth rows, like any long-snouted reptile's, and what shows between the
  // teeth is always the lit inside of the mouth.
  _mouth() {
    const surface = (sdf, x, z, fromBelow) => {
      const y0 = fromBelow ? -0.34 : 0.06, y1 = fromBelow ? 0.14 : -0.4;
      const f = segmentHit(sdf, x, y0, z, x, y1, z);
      return f === null ? (fromBelow ? UPPER_LIP : UPPER_LIP - 0.01) : y0 + (y1 - y0) * f;
    };
    // The sculpted neck projects forward of the skull origin. Keep the closed gullet ahead of that
    // volume so looking up or sideways cannot expose neck scales inside the mouth.
    const Z_BACK = 0.18, Z_TIP = 1.17;
    // Half-width of the cavity at depth z: just inside a tooth line, closing to a slit at the tip.
    const inside = (line, z) => {
      let x = line[0][1];
      for (let i = 1; i < line.length; i++) {
        if (z < line[i][0]) { const f = (z - line[i - 1][0]) / (line[i][0] - line[i - 1][0]); x = line[i - 1][1] + (line[i][1] - line[i - 1][1]) * Math.max(0, f); break; }
        x = line[i][1];
      }
      const zEnd = line[line.length - 1][0];
      if (z > zEnd) x *= 1 - 0.75 * Math.min(1, (z - zEnd) / Math.max(1e-3, Z_TIP - zEnd));
      return Math.max(0.025, x - 0.03);
    };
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
    this.head.add(this.cavity.mesh);
    this._jawMatrix = new THREE.Matrix4();
    const mu = this.mouthMat.uniforms;
    mu.uLightPos.value.set(0, -0.1, Z_BACK + 0.08);
    mu.uLightRange.value = 0.55;
    mu.uGlowFocus.value = 20;
    mu.uPalateLight.value = 0.2;
    mu.uGapShade.value = 1;
    mu.uCloseFade.value = 1;   // a shut mouth shows no lit lining between the lips
    // Cartilage rings all the way down the gullet: they give the furnace light something to model.
    mu.uRibRound.value = 1; mu.uRibs.value = 44; mu.uRibGain.value = 3.5;
    mu.uKey.value.setRGB(0.1, 0.085, 0.07);

  }

  // ------------------------------------------------------------------ eyes

  _eyes() {
    this.eyes = [];
    const ballGeo = new THREE.SphereGeometry(0.062, 28, 18);
    const lidGeo = new THREE.SphereGeometry(0.0685, 24, 12, 0, TAU, 0, Math.PI / 2);
    for (const side of [-1, 1]) {
      const e = new THREE.Group();
      e.position.set(side * this.eyePos[0], this.eyePos[1], this.eyePos[2]);
      e.rotation.set(0.05, side * 0.3, 0);
      this.head.add(e);
      this.mesh(e, ballGeo, this.eyeMat, { noShadow: true });
      // Upper and lower lids are caps that roll over the ball; the upper one is heavy.
      const upper = new THREE.Group(), lower = new THREE.Group();
      e.add(upper, lower);
      this.mesh(upper, lidGeo, this.mat.lid, { noShadow: true }).scale.set(1.02, 1, 1.04);
      const low = this.mesh(lower, lidGeo, this.mat.lid, { noShadow: true });
      low.rotation.x = Math.PI;
      low.scale.set(1.0, 0.92, 1.03);
      // The kick's flash is a soft halo in front of the eye, so the iris itself keeps its pupil.
      const glow = glowSprite(0.22, 3);
      glow.position.z = 0.075;
      glow.userData.noShadow = true;
      e.add(glow);
      this.eyes.push({ group: e, upper, lower, glow, side });
    }
  }

  // ------------------------------------------------------------------ heart (the "core")

  // The furnace behind the sternum plates: the vents are part of the body sculpt (aFurnace); this
  // is the light it throws on the jaw and the ledge, and its bloom.
  _heart() {
    const [x, y, z] = this.heartPos;
    this.heartHalo = glowSprite(1.3, 2);
    this.heartHalo.position.set(x, y, z + 0.1);
    this.body.add(this.heartHalo);
    // Inside the chest, so it never burns a highlight into the scales in front of it.
    this.heartLight = new THREE.PointLight(0xff6020, 2, 3.2, 2);
    this.heartLight.position.set(x, y, z - 0.22);
    this.body.add(this.heartLight);
  }

  // ------------------------------------------------------------------ palette + view

  setPalette(p) {
    const glow = p.glow ?? 1;
    // Cyan carries far more light than orange at the same level: an ice palette turns its fire down.
    this.fireGain = p.fireGain ?? 1;
    const fire = this.fire.set(p.seam ?? p.primary).multiplyScalar(glow);
    const lava = this.lava.set(p.primary).multiplyScalar(glow);
    const accent = new THREE.Color(p.accent).multiplyScalar(glow);
    const rim = new THREE.Color(p.rim ?? p.secondary);
    const armor = new THREE.Color(p.armor), flesh = new THREE.Color(p.flesh ?? '#8a2a2a');
    const hot = fire.clone().multiplyScalar(1.1).lerp(accent, 0.08);   // hotter, not whiter
    const deep = new THREE.Color(p.lavaDeep ?? p.secondary).multiplyScalar(0.3 * glow);
    for (const m of [this.mat.scutes, this.mat.face]) {
      const u = m.userData.skin;
      m.color.copy(armor);
      u.glowColor.value.copy(fire); u.glowHot.value.copy(hot); u.glowDeep.value.copy(deep);
      u.rimColor.value.copy(lava); u.rimColor2.value.copy(rim);
      u.edgeColor.value.copy(armor).multiplyScalar(2.0).addScalar(0.012);
    }
    this.mat.lid.color.copy(armor).multiplyScalar(0.8);
    this.mat.horn.color.set(p.horn).multiplyScalar(0.7);
    this.mat.horn.userData.skin.rimColor.value.copy(lava);
    this.mat.rock.color.copy(armor).multiplyScalar(0.4);
    const ru = this.mat.rock.userData.skin;
    ru.glowColor.value.copy(lava); ru.glowHot.value.copy(lava).lerp(accent, 0.3); ru.glowDeep.value.copy(deep);
    for (const m of [this.mat.membrane, this.mat.frill]) {
      m.color.set(p.membrane);
      m.userData.u.uBack.value.set(p.back ?? p.primary).multiplyScalar(glow);
    }
    this.mat.tongue.color.copy(flesh).multiplyScalar(0.5);
    this.mat.gum.color.copy(flesh).multiplyScalar(0.55);
    const mu = this.mouthMat.uniforms;
    mu.uGlow.value.copy(fire);
    mu.uLip.value.copy(flesh).multiplyScalar(0.6);
    mu.uFlesh.value.copy(flesh).multiplyScalar(0.22);
    mu.uDeep.value.copy(flesh).multiplyScalar(0.035);
    mu.uPalate.value.copy(flesh).multiplyScalar(0.7);
    const eu = this.eyeMat.uniforms;
    eu.uIris.value.set(p.eye ?? p.primary);
    eu.uHot.value.set(p.eye ?? p.primary).lerp(new THREE.Color(p.accent), 0.55);
    eu.uLava.value.copy(lava);
    this.heartLight.color.copy(fire);
  }

  // Portrait screens crop the wing span: raise the wings beside the horns, where the frame has
  // room. Ultrawide screens get them spread a little further.
  setView(view) {
    const a = view.aspect || 16 / 9;
    this.view.lift = 0.62 * smooth(1.5, 0.75, a);
    this.view.span = 1 - 0.22 * smooth(1.5, 0.75, a) + 0.1 * smooth(2.2, 3.2, a);
  }

  // ------------------------------------------------------------------ animation

  update(dt, t, audio, perf) {
    const a = this.anim;
    const dim = perf.dim, sleep = perf.sleep, kick = perf.kick, flash = kick.flash;

    // Beat choreography: every kick pumps the wings, phrases (and drops) toss the head and flare
    // the frill, waking snaps everything open.
    if (perf.beatHit && sleep < 0.5) {
      a.wing.kick(kick.strong ? 2.4 : 1.6);
      a.frill.kick(perf.phrase ? 5 : 1.2);
      if (perf.phrase) { a.wing.kick(2.6); a.toss.kick(1.5); }
    }
    if (perf.wake > 0.5 && a.wake <= 0.5) { a.wing.kick(5); a.frill.kick(6); }
    a.wake = perf.wake;
    const wing = a.wing.update(dt, audio.drop * 0.6 + audio.build * 0.3);
    const frill = a.frill.update(dt, perf.effort * 0.5 + audio.drop * 0.7);
    const toss = a.toss.update(dt, 0);

    // Body: breathing chest, a bob on the kick; wings pump forward and up, fold like a cloak asleep.
    this.body.position.y = perf.breathe * 0.02 - flash * 0.03;
    this.body.scale.set(1 + perf.breathe * 0.004, 1 + perf.breathe * 0.006, 1);
    for (const w of this.wings) {
      w.group.rotation.set(
        -0.02 - wing * 0.05 + sleep * 0.08,
        w.side * (0.04 - wing * 0.14 - sleep * 0.34),
        w.side * (perf.breathe * 0.025 + wing * 0.1 - sleep * 0.26 + this.view.lift));
      w.group.scale.set(w.side * this.view.span * (1 - sleep * 0.1), 1, 1);
    }

    // Jaw: tracks every syllable (perf.mouth.open is already shaped and capped), with a snappy open
    // and a slightly softer close. The gape is linear in the signal: it is never re-widened here.
    const target = clamp01(perf.mouth.open);
    a.jaw = damp(a.jaw, target, target > a.jaw ? 45 : 30, dt);
    const open = a.jaw;
    // While it sings the wyrm lifts its head with the phrase (a slow envelope, not every syllable),
    // so the open mouth faces the viewer instead of splitting down over the throat.
    a.lift = damp(a.lift, Math.min(1, open * 1.6), 3.5, dt);
    // Head: springs give the turn weight and a little overshoot; asleep it tucks down and aside.
    const yaw = a.yaw.update(dt, perf.yaw * 0.9 + sleep * 0.2);
    const pitch = a.pitch.update(dt, perf.pitch + perf.nod * 0.13 - a.lift * 0.2 - toss * 0.14 - sleep * 0.04);
    const roll = perf.roll + sleep * 0.12;
    // The neck takes its share of the turn (aNeck bends the body mesh), and the head rides on it.
    _q.setFromEuler(_e.set(pitch, yaw, roll, 'YXZ'));
    const half = Math.sqrt(Math.max(0, 1 - _q.w * _q.w));
    const bend = 2 * Math.acos(Math.min(1, Math.abs(_q.w))) * Math.sign(_q.w || 1) * NECK_SHARE;
    if (half > 1e-5) _axis.set(_q.x / half, _q.y / half, _q.z / half); else _axis.set(0, 1, 0);
    this.mat.scutes.userData.scute.neckRot.value.set(_axis.x, _axis.y, _axis.z, bend);
    _q.setFromAxisAngle(_axis, bend);
    this.head.position.copy(HEAD_POS).sub(NECK_BASE).applyQuaternion(_q).add(NECK_BASE);
    this.head.rotation.set(pitch + HEAD_TILT, yaw, roll, 'YXZ');
    for (const f of this.frills) f.group.rotation.y = f.side * (0.16 - frill * 0.5 + sleep * 0.3);

    const angle = open * GAPE * (1 - perf.mouth.round * 0.15);
    this.jawPivot.rotation.x = angle;
    this.jaw.scale.x = 1 + perf.mouth.wide * 0.1 - perf.mouth.round * 0.08;
    this.jaw.updateMatrix();
    this.jawPivot.updateMatrix();
    this.cavity.update(this._jawMatrix.multiplyMatrices(this.jawPivot.matrix, this.jaw.matrix));
    // The furnace in the gullet lights the palate and the tongue: brighter with every syllable and kick.
    const mu = this.mouthMat.uniforms;
    mu.uPower.value = (0.85 + open * 0.25) * dim;
    mu.uGlowPower.value = (0.16 + open * 0.3 + flash * 0.3) * dim * this.fireGain;
    mu.uOpen.value = open;
    mu.uTime.value = t;
    mu.uLight.value.copy(this.fire).multiplyScalar((0.2 + open * 0.5 + flash * 0.45) * dim * this.fireGain);
    // Tongue: its tip lifts and sways with the voice.
    this.tongueU.value.set(open * (0.05 + 0.03 * Math.sin(t * 5.3)) + perf.mouth.wide * 0.02, open * 0.03, t * 3.1);
    this.mouthOrigin.position.set(0, -0.08 - Math.sin(angle) * 0.55, 1.1);

    // Eyes: lids from eyeOpen (blink, squint, sleep), a raised brow opens them, effort and a happy
    // squint narrow them; pupils follow the saccades, tighten on a kick and widen on waking.
    const lidOpen = clamp01(perf.eyeOpen * (1 + perf.brow * 0.12) - perf.effort * 0.2);
    for (const e of this.eyes) {
      e.upper.rotation.x = 0.55 - 1.1 * lidOpen;
      e.lower.rotation.x = 0.4 + 0.3 * lidOpen - perf.happy * 0.4;
      e.glow.material.color.copy(this.eyeMat.uniforms.uIris.value).multiplyScalar((flash * 0.13 + perf.wake * 0.7) * dim * lidOpen);
    }
    const eu = this.eyeMat.uniforms;
    eu.uLook.value.set(perf.eye.x, -perf.eye.y);
    eu.uDilate.value = damp(eu.uDilate.value, clamp01(0.3 + audio.level * 0.15 - flash * 0.22 + perf.wake * 0.5 + perf.happy * 0.2), 9, dt);
    eu.uPower.value = (0.85 + flash * 0.22 + kick.vox * 0.12 + perf.wake * 0.8) * (0.35 + 0.65 * dim);
    eu.uKey.value = 0.45 + 0.55 * dim;

    // Lava: the seams breathe with the bass and surge on kicks, each kick running out from the heart;
    // asleep they cool to a slow ember breath.
    const ember = 0.16 + 0.07 * Math.sin(t * 0.8);
    const seams = ((0.5 + audio.bass * 0.4 + flash * 0.7 + perf.wake * 1.2) * (1 - sleep) + ember * sleep) * this.fireGain;
    for (const m of this.seamMats) {
      const u = m.userData.skin;
      u.glow.value = seams * (m === this.mat.face ? 0.5 : 0.62);
      u.heat.value = 0.8 + flash * 0.45;
      u.time.value = t;
      u.kick.value.copy(kick.uniform.value);
      u.rim.value = (0.2 + audio.bass * 0.12 + flash * 0.1) * dim;
    }
    const ru = this.mat.rock.userData.skin;
    ru.glow.value = (0.3 + audio.bass * 0.25 + kick.at(t, 0.08) * 0.5) * dim;
    ru.time.value = t;
    this.mat.horn.userData.skin.rim.value = (0.15 + flash * 0.12) * dim;
    // Membranes: the light behind them swells with the mids and every kick, and they billow with it.
    const wu = this.mat.membrane.userData.u, fu = this.mat.frill.userData.u;
    wu.uTime.value = fu.uTime.value = t;
    wu.uBackLevel.value = (0.085 + audio.mid * 0.07 + kick.at(t, 0.05) * 0.17) * dim;
    fu.uBackLevel.value = (0.1 + kick.vox * 0.1 + flash * 0.2) * dim;
    wu.uBillow.value = wing;
    fu.uBillow.value = frill * 0.5;
    // Heart: the furnace pumps with the sub.
    this.heartHalo.scale.setScalar(1 + audio.sub * 0.35 + flash * 0.2);
    this.heartHalo.material.color.copy(this.fire).multiplyScalar((0.015 + audio.bass * 0.03 + audio.sub * 0.04 + flash * 0.05) * dim * this.fireGain);
    this.heartLight.intensity = (1.4 + audio.bass * 3 + flash * 2.5) * dim;

    this.group.updateMatrixWorld(true);
  }

  anchors(out) {
    this.head.getWorldPosition(out.head);
    this.mouthOrigin.getWorldPosition(out.mouth);
    for (let i = 0; i < 2; i++) this.nostrils[i].getWorldPosition(out.nostrils[i]);
    out.direction.set(0, -0.35, 1).transformDirection(this.head.matrixWorld);
  }
}
