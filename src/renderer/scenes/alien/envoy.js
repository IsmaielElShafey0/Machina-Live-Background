import * as THREE from 'three';
import { polygonize, surfacePoint, segmentHit, ellipsoid, roundCone, chain, smin, smax, noise3, cellSize } from '../../core/sdf.js';
import { skinMaterial } from '../../core/skin.js';
import { MouthCavity, mouthMaterial } from '../../core/mouth.js';
import { KICK_GLSL, Spring } from '../../core/glow.js';
import { tube, rotX, clamp01, smooth } from './organic.js';

// The envoy's head and neck, sculpted as one signed-distance surface: a tall cranium swept back
// to the occiput, obsidian almond lenses under a brow shelf, high cheekbones, a small
// muzzle with full lips, a throat pouch and gill slits on a slender neck.
//
// Everything that moves is skinned on the GPU, so no vertex buffer is touched after load:
//   - the mandible: every vertex below the lip line and forward of the hinge carries a jaw weight
//     (aJaw) and follows one matrix; soft lips (the corners are pinned, the centre rides the jaw)
//     make the opening an almond;
//   - the neck: its lower part stays with the body while the head turns (uNeck);
//   - expression: brow, cheeks and nostrils move by analytic offsets; the throat pouch swells with
//     the voice; the lobes of the cranium throb with the bass.
// The sculpt is the mouth held a little open (JAW_BIND). A slit thinner than the mesh cells cannot
// be meshed cleanly, so the lips are modelled apart and close by turning the jaw back up.
// Head-local frame: origin at the face centre (world y ≈ 1.97), +z forward, +y up.

const GLOW_GAIN = 0.5;
const UP = new THREE.Vector3(0, 1, 0);

// Mouth (head frame, bind pose).
const LIP_Y = -0.352;            // underside of the upper lip
const MOUTH_W = 0.175;           // half width, corner to corner
const GAPE_UP = 0.012;           // the bind pose parts the lips by GAPE_UP + GAPE_DOWN at the centre
const GAPE_DOWN = 0.048;
const LIP_Z = 0.5;               // behind this depth the gap opens into the mouth chamber
const POCKET_BACK = 0.3;
const HINGE = [-0.075, -0.07];   // y, z: just in front of the ear, level with the nose base
const CORNER_Z = 0.44;           // depth of the mouth corners; behind it the jaw line rises to the hinge
const JAW_MAX = 0.27;            // radians at full lip-sync opening, measured from the closed mouth
const JAW_BIND = 0.112;          // jaw angle the sculpt is modelled at
const RIM_PAD = 0.008;           // the lining reaches this far into the flesh beyond the mouth corners
const RIM_EMBED = 0.006;         // … and this far into the lips at its rim

// Soft lips: how much of the jaw's travel the lower lip takes across the mouth (0 at the corners).
const lens = (ax) => Math.pow(Math.max(0, 1 - (ax / MOUTH_W) ** 2), 0.75);
const pocketW = (z) => MOUTH_W + Math.max(0, LIP_Z - z) * 0.1;
const pocketF = (x, z) => { const r = Math.abs(x) / pocketW(z); return r >= 1 ? 0 : Math.pow(1 - r * r, 0.75); };
const roofH = (z) => GAPE_UP + Math.max(0, LIP_Z - z) * 0.3;
const floorH = (z) => GAPE_DOWN + Math.max(0, LIP_Z - z) * 0.26;
// The line the lips meet on lifts a little toward the corners: a serene mouth, not a stern slot.
const lipLine = (x) => LIP_Y + 0.016 * Math.min(1, (x / MOUTH_W) ** 2);
const pocketTop = (x, z) => lipLine(x) + roofH(z) * pocketF(x, z);
const pocketBottom = (x, z) => lipLine(x) - floorH(z) * pocketF(x, z);
// The air between the lips and inside the mouth (negative inside).
const pocket = (x, y, z) => Math.max(y - pocketTop(x, z), pocketBottom(x, z) - y, POCKET_BACK - z, Math.abs(x) - pocketW(z)) * 0.8;

// Jaw skin weight at a point of the bind pose. Across the open lips the split is sharp; toward the
// corners and along the jaw line it widens, so the cheeks stretch between the mouth corners and
// the hinge. The lower lip is soft tissue pinned at the corners, the chin is rigid, and the throat
// under the chin stays with the neck.
const jawWeight = (x, y, z) => {
  const ax = Math.abs(x), [hy, hz] = HINGE;
  const back = clamp01((CORNER_Z - z) / (CORNER_Z - hz));
  const jawLine = LIP_Y + (hy - LIP_Y) * back * back * (3 - 2 * back);
  const top = pocketTop(x, z), bottom = pocketBottom(x, z);
  const inMouth = (1 - smooth(MOUTH_W - 0.03, MOUTH_W + 0.05, ax)) * smooth(0.27, 0.35, z);
  const line = jawLine + ((top + bottom) / 2 - jawLine) * inMouth;
  const width = 0.08 + (Math.max(0.004, (top - bottom) * 0.3) - 0.08) * inMouth;
  let w = 1 - smooth(-width, width, y - line);
  w *= smooth(hz - 0.14, hz + 0.08, z);
  const lipZone = (1 - smooth(0.03, 0.16, bottom - y)) * smooth(0.36, 0.46, z);
  w *= 1 + (lens(ax) - 1) * lipZone;
  return w * smooth(-0.86, -0.64, y);
};

// A field placed at `centre` with Euler rotation `euler` (the same transform as a mesh), evaluated
// in its local frame, so the eye sockets and the eyes share one exact orientation.
const oriented = (fn, centre, euler) => {
  const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(...euler)).invert().elements;
  const [cx, cy, cz] = centre;
  return (x, y, z) => {
    const dx = x - cx, dy = y - cy, dz = z - cz;
    return fn(m[0] * dx + m[4] * dy + m[8] * dz, m[1] * dx + m[5] * dy + m[9] * dz, m[2] * dx + m[6] * dy + m[10] * dz);
  };
};

// Eye socket, lens and lids (+x side; the -x side mirrors it). The lens is a spheroid about its
// long axis, so the lids are sectors of a slightly larger spheroid that turn about that axis.
const EYE_C = [0.262, 0.135, 0.488];
const EYE_E = [0.05, 0.36, 0.42];
const EYE_R = [0.252, 0.118, 0.15];
const LENS_R = [0.238, 0.11, 0.11];
const LID_X = 0.243;
const LID_R = 0.1145;   // inside the socket wall (0.118), so the lids slide under the rim without touching it
const LID_UP = 1.08, LID_DOWN = -1.15;    // resting edges of the lids, radians from straight ahead

const SAC_GLSL = /* glsl */ `
  float envoySac(vec3 p) { vec3 d = (p - vec3(0.0, -0.68, 0.14)) / vec3(0.17, 0.2, 0.14); return exp(-dot(d, d)); }`;
// e: brow (-1..1), cheek raise, nostril flare, bass.
const MORPH_GLSL = /* glsl */ `
  vec3 envoyMorph(vec3 p, vec4 e) {
    vec3 q = vec3(abs(p.x), p.y, p.z);
    vec3 a = (q - vec3(0.24, 0.34, 0.52)) / vec3(0.2, 0.085, 0.2);
    vec3 b = (q - vec3(0.3, -0.1, 0.46)) / vec3(0.13, 0.1, 0.14);
    vec3 c = (q - vec3(0.05, -0.178, 0.645)) / vec3(0.035);
    vec3 o = vec3(0.0, 0.014, 0.004) * e.x * exp(-dot(a, a));
    o += vec3(0.004, 0.018, 0.008) * e.y * exp(-dot(b, b));
    o += vec3(0.007, 0.0, 0.002) * e.z * exp(-dot(c, c));
    o.x *= sign(p.x);
    return o;
  }`;

// Obsidian lens: a real glossy surface (the key, the rims and the chamber reflect in it and move
// with the head) over an iris that lives inside the glass. Three layers sit at different depths
// along the view ray, so the nebula, the iris and the motes slide against each other on head turns.
const LENS_PARS = /* glsl */ `
  uniform vec3 uA, uB, uC;
  uniform vec4 uGaze;    // xy look, z pupil width, w happy
  uniform vec4 uEye;     // x power, y flare (iris saturation), z nictitating film, w side
  uniform float uEyeTime;
  varying vec3 vLensPos;
  varying vec3 vLensRay;
  float lensHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float lensNoise(vec2 p) {
    vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
    return mix(mix(lensHash(i), lensHash(i + vec2(1, 0)), f.x), mix(lensHash(i + vec2(0, 1)), lensHash(i + vec2(1, 1)), f.x), f.y);
  }`;
const LENS_MAIN = /* glsl */ `
  {
    vec3 rd = normalize(vLensRay);
    vec2 reach = rd.xy / max(-rd.z, 0.3);
    vec2 look = uGaze.xy * vec2(0.3, 0.36);
    // The lens is 2.15x wider than tall: work in a frame where the iris is round on the face.
    vec2 q0 = (vLensPos.xy + reach * 0.08) * vec2(2.15, 1.0);
    vec2 q1 = (vLensPos.xy + reach * 0.22 - look) * vec2(2.15, 1.0);
    vec2 q2 = (vLensPos.xy + reach * 0.5 - look * 0.6) * vec2(2.15, 1.0);
    float r = length(q1), a = atan(q1.y, q1.x);
    // Deepest: a slow nebula, wound into a spiral.
    float l2 = length(q2), sa = l2 * 2.2 - uEyeTime * 0.1;
    vec2 sq = mat2(cos(sa), -sin(sa), sin(sa), cos(sa)) * q2;
    float neb = lensNoise(sq * 3.2) * 0.6 + lensNoise(sq * 7.0 + 3.7) * 0.4;
    vec3 col = mix(uB, uA, smoothstep(0.3, 0.8, neb)) * neb * neb * 0.42 * smoothstep(1.7, 0.3, l2);
    // Iris: fibres between the pupil and a limbal ring that keeps its colour on a kick.
    float R = 0.7;
    float disc = 1.0 - smoothstep(R - 0.03, R + 0.03, r);
    float fib = pow(0.5 + 0.5 * sin(a * 30.0 + lensNoise(vec2(cos(a), sin(a)) * 4.0 + r * 6.0) * 4.0), 2.0);
    col += mix(uB, uA, smoothstep(0.15, 0.65, r)) * disc * (0.1 + 0.5 * fib) * smoothstep(0.06, 0.34, r) * (0.75 + uEye.y * 0.6);
    col += mix(uA, uC, 0.25) * exp(-pow((r - R) * 16.0, 2.0)) * 0.45;
    // Slit pupil with a faint glow at its edge.
    float pup = 1.0 - smoothstep(0.8, 1.05, length(q1 / vec2(uGaze.z, 0.4)));
    col *= 1.0 - pup * 0.97;
    col += uB * exp(-pow((length(q1 / vec2(uGaze.z + 0.03, 0.46)) - 1.0) * 6.0, 2.0)) * 0.22 * disc;
    // A few soft motes just under the surface.
    vec2 mc = q0 * 5.0, mi = floor(mc), mf = fract(mc) - 0.5;
    float mk = lensHash(mi);
    col += uC * step(0.8, mk) * exp(-dot(mf, mf) * 26.0) * (0.5 + 0.5 * sin(uEyeTime * 1.3 + mk * 40.0)) * 0.22;
    // Happy: the iris brightens and a crescent of light rides its top.
    col += mix(uA, uC, 0.4) * exp(-pow((r - R - 0.05) * 14.0, 2.0)) * smoothstep(-0.1, 0.45, q1.y) * uGaze.w * 0.5;
    col *= 1.0 + uGaze.w * 0.25;
    // The edge of the lens falls into the shadow of the lids and the socket.
    col *= smoothstep(1.0, 0.7, length(vLensPos.xy * vec2(1.0, 1.05)));
    // Nictitating membrane: a milky film sweeps in from the inner corner ahead of the lids.
    float film = smoothstep(0.0, 0.25, uEye.z * 2.3 - (vLensPos.x * uEye.w + 1.0));
    col = mix(col, col * 0.3 + uA * 0.035, film * 0.85);
    roughnessFactor = mix(roughnessFactor, 0.4, film * 0.8);
    totalEmissiveRadiance += col * uEye.x;
  }`;

// A sector of the lid spheroid from angle phi0 (its free edge) to phi1, with a rolled margin that
// tucks in against the lens.
function lidGeometry(phi0, phi1, radius) {
  const cols = 30, rows = 12, pos = [], index = [];
  for (let k = 0; k <= rows + 1; k++) {
    const v = Math.max(0, k - 1) / rows;
    const phi = phi0 + (phi1 - phi0) * v;
    const rad = k === 0 ? LENS_R[1] + 0.002 : radius * (1 + 0.03 * Math.exp(-((v / 0.08) ** 2)));
    for (let i = 0; i <= cols; i++) {
      const th = (i / cols) * Math.PI, rho = rad * Math.sin(th);
      pos.push(LID_X * (rad / radius) * Math.cos(th), rho * Math.sin(phi), rho * Math.cos(phi));
      if (!k || !i) continue;
      const a = (k - 1) * (cols + 1) + i - 1, b = a + 1, c = k * (cols + 1) + i - 1, d = c + 1;
      if (phi1 > phi0) index.push(a, c, b, b, c, d); else index.push(a, b, c, b, d, c);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(index);
  geo.computeVertexNormals();
  return geo;
}

export class Envoy {
  constructor({ quality = {}, kick }) {
    this.kick = kick;
    this.group = new THREE.Group();
    this.group.position.y = 1.97;
    this.group.scale.setScalar(1.12);
    this.group.updateMatrix();
    this._bind = this.group.matrix.clone();
    this._neck = new THREE.Matrix4();
    this._jawMatrix = new THREE.Matrix4();
    this.palette = { primary: new THREE.Color(), secondary: new THREE.Color(), accent: new THREE.Color() };
    this._materials();
    this._head(quality);
    this._jaw();
    this._mouth();
    this._eyes();
    this._markings();
    this._filaments();
    const shadows = !!quality.shadows;
    this.headMesh.receiveShadow = shadows;
    for (const e of this.eyes) e.upper.receiveShadow = e.lower.receiveShadow = shadows;
    if (shadows) this._shadowProxy();
  }

  _materials() {
    const U = (this.U = {
      jaw: { value: this._jawMatrix }, neck: { value: this._neck },
      expr: { value: new THREE.Vector4() }, sac: { value: new THREE.Vector2() },
      deepA: { value: new THREE.Color() }, deepB: { value: new THREE.Color() }, sacColor: { value: new THREE.Color() },
      gillColor: { value: new THREE.Color() }, sss: { value: new THREE.Color() },
      live: { value: new THREE.Vector4() },   // deep lattice, vocal sac, gills, chromatophores
    });
    const skin = () => new THREE.MeshPhysicalMaterial({
      color: 0x9cc4bc, roughness: 0.46, metalness: 0, clearcoat: 0.22, clearcoatRoughness: 0.3,
      sheen: 0.25, sheenRoughness: 0.45, iridescence: 0.2, iridescenceIOR: 1.3, iridescenceThicknessRange: [180, 420],
      envMapIntensity: 0.35, fog: false,
    });
    const rim = { color: 0xffffff, color2: 0xffffff, strength: 0.3, power: 2.6, split: [-1, 0, 0], smooth: true };
    const head = skin();
    head.vertexColors = true;
    this.mat = {
      skin: skinMaterial(head, {
        relief: 'smooth', scale: 60, bump: 0.003,
        // The neural lattice: glowing seams under the skin of the cranium; each kick sends a front
        // through them from the brow gem to the nape.
        cracks: { width: 0.05, scale: 9, coverage: 0.5, flow: 0.12 }, glowAttribute: true,
        pulse: { attribute: 'aDist', speed: 3.2, width: 0.18, strength: 1, decay: 2.2, reveal: 0.75, kick: this.kick },
        cavity: { depth: 0.3, tint: 0x3a2a44, width: 0.5, roughness: 0.14 },
        variation: { color: 0.07, roughness: 0.1, scale: 2.6 },
        ao: { attribute: 'aAO', strength: 0.9, direct: 0.3 },
        rim,
        // The shaft of light behind the envoy shows through lips, nostrils, ear slits and brow ridge.
        translucency: { color: 0xff66aa, strength: 1, power: 3, distortion: 0.35, ambient: 0.07, attribute: 'aThin', light: [0, 7.5, -4.5], point: true },
        specularAA: true,
        key: 'envoy-skin',
        extend: (shader) => {
          Object.assign(shader.uniforms, {
            uJaw: U.jaw, uNeck: U.neck, uExpr: U.expr, uSac: U.sac, uDeepA: U.deepA, uDeepB: U.deepB,
            uSacColor: U.sacColor, uGillColor: U.gillColor, uSssColor: U.sss, uLive: U.live,
          });
          shader.vertexShader = shader.vertexShader
            .replace('#include <common>', `#include <common>
              attribute float aJaw;
              uniform mat4 uJaw;
              uniform mat4 uNeck;
              uniform vec4 uExpr;
              uniform vec2 uSac;
              varying vec3 vEnvoyRay;
              ${SAC_GLSL}
              ${MORPH_GLSL}`)
            .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>
              float envoyNeck = 1.0 - smoothstep(-1.2, -0.5, position.y);
              objectNormal = normalize(mix(objectNormal, mat3(uJaw) * objectNormal, aJaw));
              objectNormal = normalize(mix(objectNormal, mat3(uNeck) * objectNormal, envoyNeck));`)
            .replace('#include <begin_vertex>', `#include <begin_vertex>
              transformed += envoyMorph(position, uExpr) + normal * (envoySac(position) * uSac.x + aGlow * uExpr.w * 0.006);
              transformed = mix(transformed, (uJaw * vec4(transformed, 1.0)).xyz, aJaw);
              transformed = mix(transformed, (uNeck * vec4(transformed, 1.0)).xyz, envoyNeck);
              vEnvoyRay = position - (inverse(modelMatrix) * vec4(cameraPosition, 1.0)).xyz;`);
          shader.fragmentShader = shader.fragmentShader
            .replace('#include <common>', `#include <common>
              varying vec3 vEnvoyRay;
              uniform vec3 uDeepA;
              uniform vec3 uDeepB;
              uniform vec3 uSacColor;
              uniform vec3 uGillColor;
              uniform vec3 uSssColor;
              uniform vec4 uLive;
              ${SAC_GLSL}`)
            .replace('#include <lights_physical_fragment>', `{
              vec3 evd = normalize(vEnvoyRay);
              // The dome is wet glass over the lattice: tight highlights, dark between them.
              roughnessFactor = mix(roughnessFactor, 0.24, vSkinGlow * 0.85);
              vec2 efr = (vSkinDist - uSkinKick.xz * uSkinPulse.x) / (uSkinPulse.y * 1.6);
              float ewave = dot(exp(-efr * efr), uSkinKick.yw * exp(-uSkinKick.xz * uSkinPulse.w));
              if (vSkinGlow > 0.01) {
                // Glass-squid cranium: slow clouds of light at two depths below the surface, sliding
                // against the seams and each other as the head turns.
                float en1 = skinNoise((vSkinPos + evd * 0.05) * 6.0 + vec3(0.0, uSkinTime * 0.1, 3.0));
                float en2 = skinNoise((vSkinPos + evd * 0.12) * 3.4 + vec3(0.0, -uSkinTime * 0.07, 0.0));
                totalEmissiveRadiance += (uDeepA * smoothstep(0.45, 0.8, en1) * 0.5 + uDeepB * smoothstep(0.4, 0.85, en2) * 0.36) * vSkinGlow * uLive.x * (0.55 + ewave * 0.8);
              }
              // Vocal sac: lit from inside by the voice, its veins standing dark against the light.
              float esac = envoySac(vSkinPos);
              if (esac > 0.02) {
                vec2 sc = skinCells(vSkinPos * 16.0);
                float sv = smoothstep(0.02, 0.22, sc.y - sc.x);
                totalEmissiveRadiance += uSacColor * esac * esac * (0.3 + 0.7 * sv) * uLive.y * (0.45 + 0.55 * clamp(dot(normalize(vViewPosition), normal), 0.0, 1.0));
              }
              // Gill slits glow from within.
              float egy = (-0.62 - vSkinPos.y) / 0.085;
              float egill = pow(0.5 + 0.5 * cos(6.2832 * egy), 8.0) * step(-0.5, egy) * step(egy, 3.5)
                * smoothstep(0.11, 0.17, abs(vSkinPos.x)) * (1.0 - smoothstep(0.06, 0.13, abs(vSkinPos.z - 0.02)));
              totalEmissiveRadiance += uGillColor * egill * uLive.z;
              // Chromatophores: specks of light that drift across the face and neck in slow waves.
              float ech = smoothstep(0.72, 0.88, skinNoise(vSkinPos * 110.0)) * 0.18 * (0.5 + 0.5 * sin(dot(vSkinPos, vec3(2.0, 5.0, 3.0)) - uSkinTime * 1.4));
              totalEmissiveRadiance += uDeepA * ech * uLive.w * (1.0 - vSkinGlow);
              // Creases hold a faint deep glow instead of falling to black.
              totalEmissiveRadiance += uSssColor * (1.0 - vSkinAO) * (1.0 - vSkinAO);
            }
            #include <lights_physical_fragment>`);
        },
      }),
      lid: skinMaterial(skin(), { relief: 'smooth', scale: 60, bump: 0.003, rim, specularAA: true }),
      tongue: new THREE.MeshPhysicalMaterial({ color: 0x5a1846, roughness: 0.45, clearcoat: 0.5, clearcoatRoughness: 0.3, envMapIntensity: 0.15, fog: false }),
      teeth: new THREE.MeshPhysicalMaterial({ color: 0xcfe6e2, roughness: 0.24, clearcoat: 1, clearcoatRoughness: 0.1, iridescence: 0.5, envMapIntensity: 0.6, fog: false }),
      gem: new THREE.MeshBasicMaterial({ toneMapped: false }),
      dots: new THREE.MeshBasicMaterial({ toneMapped: false }),
    };
    this.mat.lid.side = THREE.DoubleSide;
    // The lining: violet flesh lit from the throat, with a wet highlight (core/mouth.js).
    this.mouthMat = mouthMaterial({ cavity: true, wet: 0.45 });
    // Markings sit on skin that the brow and cheeks move: they ride the same offsets.
    this.mat.dots.onBeforeCompile = (shader) => {
      shader.uniforms.uExpr = U.expr;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\nuniform vec4 uExpr;\n${MORPH_GLSL}`)
        .replace('#include <project_vertex>', `vec4 mvPosition = vec4(transformed, 1.0);
          #ifdef USE_INSTANCING
            mvPosition = instanceMatrix * mvPosition;
            mvPosition.xyz += envoyMorph(instanceMatrix[3].xyz, uExpr);
          #endif
          mvPosition = modelViewMatrix * mvPosition;
          gl_Position = projectionMatrix * mvPosition;`);
    };
  }

  mesh(parent, geo, mat, pos = [0, 0, 0], rot = [0, 0, 0], scale = null) {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(...pos);
    m.rotation.set(...rot);
    if (scale) m.scale.set(...scale);
    parent.add(m);
    return m;
  }

  _head(quality) {
    const cranium = rotX(ellipsoid(0, 0.6, -0.22, 0.585, 0.77, 0.84), -0.48, 0.6, -0.22);
    const occiput = ellipsoid(0, 0.98, -0.8, 0.44, 0.48, 0.5);
    // The dome is one unbroken sweep from the brow to the occiput.
    const dome = (x, y, z) => smin(cranium(x, y, z), occiput(x, y, z), 0.3);
    // Swept temporal lobes behind the eyes.
    const lobe = rotX(ellipsoid(0.36, 0.46, -0.12, 0.17, 0.3, 0.42), -0.5, 0.46, -0.12);
    const face = ellipsoid(0, 0.04, 0.2, 0.455, 0.54, 0.42);
    const jawTaper = roundCone(0, -0.02, 0.24, 0, -0.45, 0.34, 0.36, 0.125);
    const muzzle = ellipsoid(0, -0.3, 0.39, 0.205, 0.15, 0.165);
    const cheekbone = roundCone(0.16, -0.015, 0.52, 0.44, 0.07, 0.2, 0.05, 0.05);
    const cheekHollow = ellipsoid(0.31, -0.2, 0.4, 0.05, 0.06, 0.04);
    const brow = roundCone(0.05, 0.312, 0.6, 0.42, 0.368, 0.4, 0.03, 0.046);
    const socket = oriented(ellipsoid(0, 0, 0, ...EYE_R), EYE_C, EYE_E);
    const noseRidge = roundCone(0, 0.1, 0.61, 0, -0.16, 0.655, 0.02, 0.034);
    const alar = ellipsoid(0.046, -0.172, 0.632, 0.03, 0.028, 0.032);
    const nostril = ellipsoid(0.042, -0.19, 0.662, 0.012, 0.022, 0.02);
    const philtrum = roundCone(0, -0.2, 0.625, 0, -0.29, 0.59, 0.012, 0.016);
    const upperLip = ellipsoid(0, -0.316, 0.535, 0.155, 0.038, 0.054);
    const bow = ellipsoid(0.045, -0.32, 0.566, 0.048, 0.026, 0.03);
    // The lower jaw is modelled open: lower lip and chin sit where the bind angle puts them.
    const lowerLip = ellipsoid(0, -0.438, 0.5, 0.138, 0.046, 0.058);
    const chin = ellipsoid(0, -0.535, 0.375, 0.14, 0.11, 0.15);
    const ear = ellipsoid(0.4, -0.03, -0.02, 0.016, 0.07, 0.04);
    // Neck: a slender column with two long tendons, a throat pouch and four gill slits a side.
    const neck = roundCone(0, -0.3, -0.06, 0, -1.36, -0.13, 0.2, 0.25);
    const tendon = chain([[0.3, -0.22, -0.12], [0.24, -0.6, -0.04], [0.17, -0.95, 0.06], [0.12, -1.3, 0.12]], [0.05, 0.05, 0.045, 0.05], 10);
    const pouch = ellipsoid(0, -0.68, 0.12, 0.14, 0.19, 0.1);
    const gills = [0, 1, 2, 3].map((k) => rotX(ellipsoid(0.225, -0.62 - k * 0.085, 0.02, 0.04, 0.018, 0.07), 0.25, -0.62 - k * 0.085, 0.02));
    this.solidSdf = (x, y, z) => {
      const ax = Math.abs(x);
      let d = smin(dome(x, y, z), lobe(ax, y, z), 0.14);
      d = smin(d, face(x, y, z), 0.25);
      d = smin(d, jawTaper(x, y, z), 0.12);
      d = smin(d, muzzle(x, y, z), 0.1);
      d = smin(d, cheekbone(ax, y, z), 0.07);
      d = smax(d, -cheekHollow(ax, y, z), 0.18);
      d = smin(d, brow(ax, y, z), 0.05);
      d = smin(d, noseRidge(x, y, z), 0.05);
      d = smin(d, alar(ax, y, z), 0.03);
      d = smin(d, philtrum(x, y, z), 0.03);
      d = smin(d, upperLip(x, y, z), 0.035);
      d = smin(d, bow(ax, y, z), 0.03);
      d = smin(d, lowerLip(x, y, z), 0.03);
      d = smin(d, chin(x, y, z), 0.07);
      if (y < 0.05) {
        d = smin(d, neck(x, y, z), 0.16);
        d = smin(d, tendon(ax, y, z), 0.06);
        d = smin(d, pouch(x, y, z), 0.1);
        if (y < -0.5 && y > -1) for (let k = 0; k < 4; k++) d = smax(d, -gills[k](ax, y, z), 0.02);
      }
      d = smax(d, -socket(ax, y, z), 0.03);
      d = smax(d, -nostril(ax, y, z), 0.012);
      d = smax(d, -ear(ax, y, z), 0.035);
      return d;
    };
    const solid = this.solidSdf;
    this.headSdf = (x, y, z) => smax(solid(x, y, z), -pocket(x, y, z), 0.01);
    // Colour zones (they multiply the palette's skin tone): petrol over the dorsal cranium, a paler
    // muzzle and throat, dark saturated lips and socket rims, mottling over brow and cheeks, and
    // dark wet flesh inside the mouth, where the skin meets the lining.
    const zones = (x, y, z, nx, ny, nz, out) => {
      const ax = Math.abs(x);
      let r = 1, g = 1, b = 1;
      const dorsal = smooth(0.42, 0.78, y - z * 0.35);
      r *= 1 - 0.74 * dorsal; g *= 1 - 0.62 * dorsal; b *= 1 - 0.5 * dorsal;
      const pale = Math.max(smooth(0.3, 0.05, Math.hypot(ax * 1.2, y + 0.28, (z - 0.45) * 0.8)), smooth(-0.45, -0.75, y) * smooth(-0.05, 0.15, z));
      r *= 1 + 0.1 * pale; g *= 1 + 0.08 * pale; b *= 1 + 0.05 * pale;
      const lip = smooth(0.08, 0.035, Math.hypot(ax * 0.33, y - LIP_Y + 0.02, (z - 0.53) * 0.8));
      r *= 1 - 0.34 * lip; g *= 1 - 0.6 * lip; b *= 1 - 0.44 * lip;
      const rimD = smooth(0.04, 0, Math.abs(socket(ax, y, z)));
      r *= 1 - 0.45 * rimD; g *= 1 - 0.4 * rimD; b *= 1 - 0.3 * rimD;
      const mottle = smooth(0.1, 0.6, noise3(x * 15, y * 15, z * 15)) * smooth(-0.35, 0.05, y) * smooth(0.95, 0.35, y) * 0.2;
      r *= 1 - mottle; g *= 1 - mottle * 0.8; b *= 1 - mottle * 0.55;
      const mouth = smooth(0.02, 0.004, pocket(x, y, z));
      out.r = r + (0.34 - r) * mouth; out.g = g + (0.07 - g) * mouth; out.b = b + (0.16 - b) * mouth;
    };
    const gem = [0, 0.36, 0.66];
    const geo = polygonize(this.headSdf, {
      min: [-0.74, -1.42, -1.4], max: [0.74, 1.72, 0.8], cell: cellSize(0.02, quality), relax: 2, project: 2,
      ao: { attribute: 'aAO', dist: 0.1, strength: 0.85, floor: 0.4 },
      thickness: { attribute: 'aThin', dist: 0.14 },
      color: zones,
      attributes: {
        // The neural lattice covers the cranium, thins out down the temples and the nape, and stops at the face.
        aGlow: (x, y, z) => clamp01(Math.max(0, (y - 0.28) * 1.5) + Math.max(0, -z - 0.15) * 0.8) * smooth(-0.6, -0.2, y),
        aDist: (x, y, z) => Math.hypot(x - gem[0], y - gem[1], z - gem[2]),
        aJaw: jawWeight,
      },
      key: 'envoy-2',
    });
    this.headMesh = this.mesh(this.group, geo, this.mat.skin);
    this.headMesh.frustumCulled = false;
  }

  // The fine mesh casts no shadow of its own: a coarse copy of the sculpt does, drawn into the
  // shadow map only (it writes neither colour nor depth in the main pass).
  _shadowProxy() {
    const geo = polygonize(this.solidSdf, { min: [-0.74, -1.42, -1.4], max: [0.74, 1.72, 0.8], cell: 0.05, key: 'envoy-shadow' });
    const proxy = this.mesh(this.group, geo, new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false }));
    proxy.castShadow = true;
    proxy.renderOrder = -1;
  }

  _jaw() {
    const pivot = (this.jawPivot = new THREE.Group());
    pivot.position.set(0, HINGE[0], HINGE[1]);
    this.group.add(pivot);
    const jaw = (this.jaw = new THREE.Group());
    jaw.position.set(0, -HINGE[0], -HINGE[1]);
    pivot.add(jaw);
    // Tongue resting on the floor of the mouth, with a shallow central groove.
    const tongue = new THREE.SphereGeometry(1, 28, 14);
    const tp = tongue.attributes.position;
    for (let i = 0; i < tp.count; i++) {
      const x = tp.getX(i), y = tp.getY(i), z = tp.getZ(i);
      tp.setY(i, y - Math.exp(-x * x * 90) * Math.max(0, y) * (0.12 + z * 0.025));
    }
    tongue.computeVertexNormals();
    this.tongue = this.mesh(jaw, tongue, this.mat.tongue, [0, LIP_Y - 0.066, 0.385], [0.1, 0, 0], [0.115, 0.03, 0.12]);
  }

  // The lining is fitted to the sculpt: its roof and floor run just inside the palate and the floor
  // of the mouth, its rim ends inside the flesh of the lips all the way round (and beyond the
  // corners), and every floor point takes the jaw weight of the skin beside it. Nothing of its
  // outside can show, and no gap opens between lip and lining at any jaw angle or head turn.
  _mouth() {
    const solid = this.solidSdf;
    const eroded = (x, y, z) => solid(x, y, z) + 0.026;
    const hitZ = (x, y) => { const f = segmentHit(eroded, x, y, 0.95, x, y, 0.2, 150); return f === null ? 0.34 : 0.95 - f * 0.75; };
    const rims = new Map();
    const rimZ = (u) => {
      const key = Math.round(Math.abs(u) * 4096);
      if (!rims.has(key)) {
        const x = Math.abs(u) * (MOUTH_W + RIM_PAD), f = lens(x);
        rims.set(key, Math.max(0.36, Math.min(hitZ(x, lipLine(x) + GAPE_UP * f + RIM_EMBED + 0.004), hitZ(x, lipLine(x) - GAPE_DOWN * f - RIM_EMBED - 0.004))));
      }
      return rims.get(key);
    };
    const back = POCKET_BACK + 0.012;
    // Inside the mouth the lining keeps a hair clear of the skin; over the last tenth of its depth it
    // crosses into the lips.
    const surface = (u, t, h, sign, out) => {
      const z = back + t * (rimZ(u) - back);
      const x = u * (pocketW(z) + RIM_PAD);
      const edge = smooth(0.9, 1, t);
      const inner = Math.max(0, h(z) * pocketF(x, z) * 0.86 - 0.003);
      const outer = h(z) * pocketF(x, z) + RIM_EMBED;
      out.x = x; out.z = z; out.y = lipLine(x) + sign * (inner + (outer - inner) * edge);
    };
    const roof = (u, t, out) => surface(u, t, roofH, 1, out);
    const floor = (u, t, out) => surface(u, t, floorH, -1, out);
    const o = { x: 0, y: 0, z: 0 };
    this.cavity = new MouthCavity({
      rows: 16, cols: 24, sides: 6, roof, floor, material: this.mouthMat,
      followUV: (u, t) => { floor(u, t, o); return jawWeight(o.x, o.y, o.z); },
    });
    this.group.add(this.cavity.mesh);
    // Teeth: a row of small pearl points behind each lip, seated on the lining so the lower row
    // rides the soft lip exactly. They are always there (no popping) and tuck away as the mouth shuts.
    const profile = [[1, 0], [0.96, 0.25], [0.74, 0.6], [0.4, 0.9], [0.001, 1]].map(([r, y]) => new THREE.Vector2(r, y));
    const count = 11 + 9;
    this.teeth = new THREE.InstancedMesh(new THREE.LatheGeometry(profile, 10), this.mat.teeth, count);
    this.teeth.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.teeth.frustumCulled = false;
    this.group.add(this.teeth);
    this._teeth = [];
    for (let i = 0; i < count; i++) {
      const lower = i >= 11, n = lower ? 9 : 11, k = lower ? i - 11 : i;
      const u = ((k + 0.5) / n * 2 - 1) * (lower ? 0.7 : 0.78);
      this._teeth.push({ u, lower, r: 0.0085 * (1 - 0.3 * u * u), h: (lower ? 0.019 : 0.024) * (1 - 0.45 * u * u) * (k % 2 ? 0.86 : 1) });
    }
    this._p = new THREE.Vector3(); this._n = new THREE.Vector3(); this._q = new THREE.Quaternion(); this._s = new THREE.Vector3();
    this._m = new THREE.Matrix4();
    this._seatTeeth(0, false);
  }

  _seatTeeth(open, lowerOnly) {
    const grow = 0.55 + 0.45 * smooth(0.03, 0.3, open);
    for (let i = lowerOnly ? 11 : 0; i < this._teeth.length; i++) {
      const tooth = this._teeth[i];
      this.cavity.surface(tooth.u, 0.955, tooth.lower, this._p, this._n);
      this._p.addScaledVector(this._n, -0.004);
      this._q.setFromUnitVectors(UP, this._n);
      this._s.set(tooth.r, tooth.h * grow, tooth.r * 0.8);
      this.teeth.setMatrixAt(i, this._m.compose(this._p, this._q, this._s));
    }
    this.teeth.instanceMatrix.needsUpdate = true;
  }

  _eyes() {
    this.eyes = [];
    const glass = new THREE.SphereGeometry(1, 48, 24);
    const upper = lidGeometry(LID_UP, LID_UP + 2.6, LID_R), lower = lidGeometry(LID_DOWN, LID_DOWN - 1.65, LID_R - 0.0015);
    for (const side of [-1, 1]) {
      const u = {
        uA: { value: this.palette.primary }, uB: { value: this.palette.secondary }, uC: { value: this.palette.accent },
        uGaze: { value: new THREE.Vector4(0, 0, 0.08, 0) }, uEye: { value: new THREE.Vector4(1, 0, 0, side) }, uEyeTime: { value: 0 },
      };
      const mat = new THREE.MeshPhysicalMaterial({ color: 0x020305, roughness: 0.05, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.03, envMapIntensity: 1.5, fog: false });
      mat.onBeforeCompile = (shader) => {
        Object.assign(shader.uniforms, u);
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', '#include <common>\nvarying vec3 vLensPos;\nvarying vec3 vLensRay;')
          .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLensPos = position;\nvLensRay = position - (inverse(modelMatrix) * vec4(cameraPosition, 1.0)).xyz;');
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', `#include <common>\n${LENS_PARS}`)
          .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${LENS_MAIN}`);
      };
      mat.customProgramCacheKey = () => 'envoy-lens';
      // The eye shares the socket's exact orientation and sits just inside its opening.
      const rot = [EYE_E[0], side * EYE_E[1], side * EYE_E[2]];
      const off = new THREE.Vector3(0, 0, 0.02).applyEuler(new THREE.Euler(...rot));
      const eye = new THREE.Group();
      eye.position.set(side * EYE_C[0] + off.x, EYE_C[1] + off.y, EYE_C[2] + off.z);
      eye.rotation.set(...rot);
      this.group.add(eye);
      this.mesh(eye, glass, mat, [0, 0, 0], [0, 0, 0], LENS_R);
      this.eyes.push({ u, side, upper: this.mesh(eye, upper, this.mat.lid), lower: this.mesh(eye, lower, this.mat.lid) });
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
      for (let k = 0; k < 5; k++) add(side * (0.15 + k * 0.07), 0.4 + k * 0.022, 0.6 - k * 0.05, 0.011 - k * 0.0012, 1 + k * 0.25);
      for (let k = 0; k < 4; k++) add(side * (0.43 + k * 0.01), 0.02 - k * 0.05, 0.42 - k * 0.06, 0.011 - k * 0.0014, 1.5 + k * 0.3);
      for (let k = 0; k < 4; k++) add(side * (0.47 - k * 0.01), 0.3 + k * 0.1, 0.18 - k * 0.07, 0.01 - k * 0.0012, 2 + k * 0.3);
    }
    this.dots = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 10, 6), this.mat.dots, spots.length);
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
    this.gem = this.mesh(this.group, new THREE.SphereGeometry(1, 14, 10), this.mat.gem, [g.x, g.y, g.z + 0.004], [0, 0, 0], [0.02, 0.036, 0.012]);
    this._dotColor = new THREE.Color();
  }

  // Two slender luminous barbels hang from behind the angle of the jaw and end in glowing lures.
  // They trail the head on springs (they lag a turn and swing through), and each kick runs down them.
  _filaments() {
    const paths = [[[0.45, -0.1, -0.2], [0.53, -0.3, -0.2], [0.56, -0.48, -0.17], [0.56, -0.62, -0.13], [0.55, -0.72, -0.1]]];
    const radius = (t) => 0.017 * (1 - 0.5 * t) + 0.03 * Math.exp(-(((t - 0.95) / 0.045) ** 2));
    const geos = [];
    for (const side of [-1, 1]) paths.forEach((path, k) => geos.push(tube(path.map(([x, y, z]) => [x * side, y, z]), { radius, segments: 26, sides: 6, seed: side * (1.3 + k) })));
    const geo = mergeTubes(geos);
    const u = (this.filU = {
      uSwing: { value: new THREE.Vector3() }, uFilTime: { value: 0 }, uFilPower: { value: 1 }, uFilKick: this.kick.uniform,
      uFilA: { value: this.palette.primary }, uFilB: { value: this.palette.secondary },
    });
    const mat = new THREE.MeshPhysicalMaterial({ color: 0x1a2a2c, roughness: 0.4, clearcoat: 0.6, clearcoatRoughness: 0.3, envMapIntensity: 0.6, fog: false });
    mat.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, u);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec3 aTube;\nuniform vec3 uSwing;\nuniform float uFilTime;\nvarying float vFil;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          float bend = aTube.x * aTube.x;
          transformed.x += (uSwing.y + sin(uFilTime * 1.1 + aTube.z * 5.0 + aTube.x * 3.0) * 0.03) * bend;
          transformed.z += (sign(aTube.z) * uSwing.x + uSwing.z + cos(uFilTime * 0.8 + aTube.z * 3.0 + aTube.x * 2.0) * 0.02) * bend;
          vFil = aTube.x;`);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\nuniform vec3 uFilA;\nuniform vec3 uFilB;\nuniform vec4 uFilKick;\nuniform float uFilPower;\nvarying float vFil;\n${KICK_GLSL}`)
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
          float filK = kickFlash(uFilKick, vFil * 0.32, 4.5);
          totalEmissiveRadiance += mix(uFilA, uFilB, smoothstep(0.5, 1.0, vFil)) * (smoothstep(0.84, 0.95, vFil) * (0.55 + filK * 1.2) + 0.1 + 0.3 * vFil * vFil + filK * 0.5 * vFil) * uFilPower;`);
    };
    this.filaments = this.mesh(this.group, geo, mat);
    this.filaments.frustumCulled = false;
    this._lag = { yaw: new Spring({ stiffness: 38, damping: 5 }), roll: new Spring({ stiffness: 38, damping: 5 }), pitch: new Spring({ stiffness: 46, damping: 6 }) };
  }

  setPalette(p) {
    const glow = p.glow ?? 1, pal = this.palette, U = this.U;
    for (const k of ['primary', 'secondary', 'accent']) pal[k].set(p[k]).multiplyScalar(glow);
    const m = this.mat.skin, s = m.userData.skin;
    m.color.set(p.skin);
    m.sheenColor.copy(pal.primary).multiplyScalar(0.35);
    // The environment is primary; the light inside the envoy is secondary.
    s.glowColor.value.copy(pal.secondary).lerp(pal.primary, 0.2);
    s.rimColor.value.copy(pal.primary);
    s.rimColor2.value.copy(pal.secondary);
    s.backColor.value.copy(pal.secondary).lerp(pal.accent, 0.15);
    s.cavityTint.value.copy(pal.secondary).lerp(pal.primary, 0.5).multiplyScalar(0.45).addScalar(0.12);
    U.deepA.value.copy(pal.secondary).lerp(pal.primary, 0.45);
    U.deepB.value.copy(pal.primary);
    U.sacColor.value.copy(pal.secondary).lerp(pal.accent, 0.25);
    U.gillColor.value.copy(pal.secondary);
    U.sss.value.copy(pal.secondary).lerp(pal.primary, 0.3).multiplyScalar(0.05);
    const lid = this.mat.lid, ls = lid.userData.skin;
    lid.color.set(p.skin).multiplyScalar(0.62);
    lid.sheenColor.copy(m.sheenColor);
    ls.rimColor.value.copy(pal.primary); ls.rimColor2.value.copy(pal.secondary);
    const mu = this.mouthMat.uniforms;
    mu.uGlow.value.copy(pal.secondary);
    mu.uLip.value.setRGB(0.1, 0.03, 0.065); mu.uFlesh.value.setRGB(0.08, 0.022, 0.05); mu.uDeep.value.setRGB(0.004, 0.0015, 0.005);
    mu.uGlowFocus.value = 16; mu.uFloorLight.value = 0.75; mu.uSpots.value = 0.02; mu.uCloseFade.value = 1; mu.uGapShade.value = 1;
    this.mat.tongue.color.setRGB(0.26, 0.065, 0.17).lerp(pal.secondary, 0.06);
    this.mat.teeth.color.set('#a9c2bd').lerp(pal.accent, 0.15);
  }

  update(dt, t, audio, perf, kick) {
    const dim = perf.dim, flare = kick.flash, vox = kick.vox, pal = this.palette, g = this.group;
    g.rotation.set(perf.pitch + perf.nod * 0.14, perf.yaw, perf.roll, 'YXZ');
    g.position.y = 1.97 - audio.beat * 0.016 * perf.awake;
    // The base of the neck stays with the body: undo the head's motion there.
    g.updateMatrix();
    this._neck.copy(g.matrix).invert().multiply(this._bind);

    // Mandible: turns about the hinge from the closed mouth (the sculpt sits at JAW_BIND) and glides
    // a little forward, as a condyle does.
    const open = clamp01(perf.mouth.open);
    this.jawPivot.rotation.x = Math.pow(open, 0.9) * JAW_MAX - JAW_BIND;
    this.jawPivot.position.set(0, HINGE[0] - open * 0.008, HINGE[1] + open * 0.014);
    this.jaw.scale.x = 1 + perf.mouth.wide * 0.1 - perf.mouth.round * 0.14;
    this.jawPivot.updateMatrix(); this.jaw.updateMatrix();
    this._jawMatrix.multiplyMatrices(this.jawPivot.matrix, this.jaw.matrix);
    this.cavity.update(this._jawMatrix);
    this._seatTeeth(open, true);
    this.tongue.scale.set(0.115 * (1 + perf.mouth.wide * 0.12 - perf.mouth.round * 0.15), 0.03, 0.12 * (1 + perf.mouth.round * 0.1));
    const mu = this.mouthMat.uniforms;
    mu.uOpen.value = open;
    mu.uPower.value = (0.72 + open * 0.25) * dim;
    mu.uGlowPower.value = (0.03 + vox * 0.14 + flare * 0.03) * dim;   // the throat lights up with the voice
    mu.uTime.value = t;
    this.mat.teeth.emissive.copy(pal.primary).multiplyScalar((0.02 + flare * 0.2 + vox * 0.08) * dim);

    // Eyes: the lids close over the lens (a sliver stays lit in standby), the lower lid rises with
    // a smile and with effort; the iris follows the saccades, the slit pupil widens with the level
    // and snaps narrow on a kick. A flare shows as iris colour, never as a white ring.
    const eyeOpen = perf.sleep > 0.1 ? Math.max(0.07, perf.eyeOpen) : perf.eyeOpen;
    const shut = 1 - clamp01(eyeOpen);
    const rise = Math.min(0.62, shut * 0.45 + perf.happy * 0.36 + perf.effort * 0.14);
    const up = shut * (LID_UP - LID_DOWN - rise + 0.05) + (1 - shut) * perf.effort * 0.1;   // the upper lid comes down to meet the lower
    const power = Math.min(1.3, 0.72 + flare * 0.32 + vox * 0.15 + perf.wake * 0.6) * (1 - perf.sleep * 0.55) * GLOW_GAIN * 2;
    const pupil = Math.max(0.035, 0.075 + audio.level * 0.05 - flare * 0.035 + perf.sleep * 0.05);
    for (let i = 0; i < this.eyes.length; i++) {
      const e = this.eyes[i];
      e.upper.rotation.x = up;
      e.lower.rotation.x = -rise;
      e.u.uEyeTime.value = t;
      e.u.uGaze.value.set(perf.eye.x, -perf.eye.y, pupil, perf.happy);
      e.u.uEye.value.set(power, flare + perf.wake, clamp01(shut * 1.4), e.side);
    }

    // Skin: the lattice pulses with bass and kicks and flares on waking; the layer under it, the
    // throat pouch, the gills and the chromatophores each answer their own part of the music.
    const s = this.mat.skin.userData.skin;
    s.glow.value = (0.4 + audio.bass * 0.4 + flare * 0.55 + perf.wake * 2) * dim * GLOW_GAIN;
    s.time.value = t;
    s.rim.value = (0.2 + audio.mid * 0.16 + flare * 0.22) * dim;
    s.back.value.x = (0.55 + flare * 0.5 + audio.level * 0.25) * dim;
    this.mat.lid.userData.skin.rim.value = s.rim.value;
    this.U.live.value.set(
      (0.6 + audio.bass * 0.5 + flare * 0.6 + perf.wake * 1.5) * dim * GLOW_GAIN * 2,
      (0.05 + vox * 1.5 + perf.sing * 0.25 + flare * 0.15) * dim,
      (0.25 + audio.bass * 0.9 + flare * 0.9 + audio.snare * 0.6 + perf.breath * 0.2) * dim,
      (0.12 + audio.mid * 0.5 + flare * 0.2) * dim,
    );
    this.U.expr.value.set(perf.brow, Math.max(perf.smile, perf.happy * 0.6), clamp01(perf.breath * 0.3 + audio.sibilance * 0.8), audio.bass * perf.awake);
    this.U.sac.value.set((0.006 + perf.breath * 0.012 + vox * 0.032 + perf.sing * 0.01) * (0.4 + 0.6 * perf.awake), audio.bass);

    // Markings ripple outward from the brow gem and spark on the snare; the gem answers the voice too.
    this.mat.gem.color.copy(pal.accent).lerp(pal.secondary, 0.45).multiplyScalar((0.5 + kick.at(t, 0.08) * 1.5 + vox * 1.2 + perf.wake * 2) * dim);
    for (let i = 0; i < this._dotRings.length; i++) {
      const f = kick.at(t, 0.06 + this._dotRings[i] * 0.06);
      this._dotColor.copy(i % 3 ? pal.primary : pal.secondary).multiplyScalar((0.2 + f * 1.4 + audio.snare * 0.5 + audio.high * 0.15 + perf.wake) * dim);
      this.dots.setColorAt(i, this._dotColor);
    }
    this.dots.instanceColor.needsUpdate = true;

    // Lappets: how far each spring trails the head is how far the tips hang back.
    const lag = this._lag, f = this.filU;
    f.uSwing.value.set(
      (perf.yaw - lag.yaw.update(dt, perf.yaw)) * 0.9,
      -(perf.roll - lag.roll.update(dt, perf.roll)) * 1.1,
      (g.rotation.x - lag.pitch.update(dt, g.rotation.x)) * 0.9,
    );
    f.uFilTime.value = t;
    f.uFilPower.value = (0.8 + vox * 0.4) * dim;
  }
}

function mergeTubes(geos) {
  let count = 0;
  for (const g of geos) count += g.attributes.position.count;
  const pos = new Float32Array(count * 3), nrm = new Float32Array(count * 3), tb = new Float32Array(count * 3), index = [];
  let o = 0;
  for (const g of geos) {
    pos.set(g.attributes.position.array, o * 3);
    nrm.set(g.attributes.normal.array, o * 3);
    tb.set(g.attributes.aTube.array, o * 3);
    for (let i = 0; i < g.index.count; i++) index.push(g.index.array[i] + o);
    o += g.attributes.position.count;
    g.dispose();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  geo.setAttribute('aTube', new THREE.BufferAttribute(tb, 3));
  geo.setIndex(index);
  return geo;
}
