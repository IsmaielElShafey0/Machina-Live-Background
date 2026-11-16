import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { hazardTexture, dashTexture, hexGrilleTexture } from '../../core/textures.js';
import { profileGeometry, frontGeometry, taper, slats, mergeStatic } from '../../core/geometry.js';
import { KICK_GLSL, Spring } from '../../core/glow.js';
import { skinMaterial } from '../../core/skin.js';
import { mouthMaterial, MouthCavity } from '../../core/mouth.js';
import { luminance } from '../../core/palette.js';

// MX-07 "MACHINA": a procedurally modelled mech bust. Units are roughly meters.
// Hierarchy: group → body (breathing, bobbing, twisting) → { torso, shoulders[2], neck,
//   head (yaw/pitch/roll) → { face, ears → antennae, mandible shutters[2], jawPivot → jaw } }

const TAU = Math.PI * 2;
const GLOW_GAIN = 0.48; // global scale for all neon so bloom stays crisp
const ARC_Z = 0.63, ARC_K = 0.42; // the dental arch both tooth rows follow: z = ARC_Z - ARC_K x²
const arcZ = (x) => ARC_Z - ARC_K * x * x;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const damp = (a, b, lambda, dt) => a + (b - a) * (1 - Math.exp(-lambda * dt));
const smooth = (e0, e1, x) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

// Neon: one unlit material for every glowing strip on the robot. Each vertex carries its palette
// role, level, animation channel and the delay after which a kick's flash reaches it, so a beat
// ripples outward from the reactor and the whole lot costs one draw call per moving part.
const ROLE = { primary: 0, secondary: 1, accent: 2 };
const CH = { static: 0, trim: 1, core: 2, mouth: 3, ear: 4, crest: 5, antenna: 6, fin: 7, neck: 12 }; // fin: 5 channels, neck: 4
const CHANNELS = 16;
const NEON_VERT = /* glsl */ `
  attribute vec4 aNeon;     // palette role, level, channel, kick delay (s)
  uniform vec3 uRole[3];
  uniform float uChan[${CHANNELS}];
  uniform vec4 uKick;
  uniform float uFlash;
  varying vec3 vColor;
  ${KICK_GLSL}
  void main() {
    float level = uChan[int(aNeon.z + 0.5)] + kickFlash(uKick, aNeon.w, 4.5) * uFlash;
    vColor = uRole[int(aNeon.x + 0.5)] * (aNeon.y * level * ${GLOW_GAIN.toFixed(2)});
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;
const NEON_FRAG = /* glsl */ `
  varying vec3 vColor;
  void main() { gl_FragColor = vec4(vColor, 1.0); }
`;

const VISOR_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vView;
  void main() {
    vUv = uv;
    vView = (inverse(modelMatrix) * vec4(cameraPosition, 1.0)).xyz - position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

// LED dot-matrix visor: two eyes with pupils and catchlights, brow bars, a lid that wipes down to
// blink, happy arcs, and closed lids with drifting z's when asleep. The matrix sits a little behind
// the glass (parallax) and its dots dissolve into an even tone before they can moire.
const VISOR_FRAG = /* glsl */ `
  uniform float uTime, uOpen, uHappy, uIntensity, uGlitch, uSleep, uWake, uLevel, uBrow;
  uniform vec2 uLook, uSize;
  uniform vec3 uColor, uColor2;
  varying vec2 vUv;
  varying vec3 vView;
  const float CELL = 0.0175;

  float hash(float n) { return fract(sin(n) * 43758.5453123); }
  float sdBox(vec2 p, vec2 b) { vec2 d = abs(p) - b; return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0); }
  float sdSeg(vec2 p, vec2 a, vec2 b) { vec2 pa = p - a, ba = b - a; return length(pa - ba * clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0)); }

  // One eye about its own centre: an alert slab, an upward arc when happy, a closed lid when asleep.
  float eyeShape(vec2 p, float side) {
    float calm = (1.0 - uHappy) * (1.0 - uSleep);
    vec2 q = p;
    q.y -= side * q.x * 0.1 * calm;
    float slab = sdBox(q, vec2(0.118, 0.058 + 0.014 * uLevel)) - 0.02;
    vec2 r = p - vec2(0.0, -0.08);
    float arc = max(abs(length(r) - 0.11) - 0.017, 0.02 - r.y);
    vec2 s = p - vec2(0.0, 0.1);
    float lid = max(abs(length(s) - 0.115) - 0.012, s.y + 0.035);
    return mix(mix(slab, arc, uHappy), lid, uSleep);
  }

  void main() {
    vec2 p = (vUv - 0.5) * uSize;
    vec3 v = normalize(vView);
    p -= v.xy / max(v.z, 0.25) * 0.016;
    float tick = floor(uTime * 24.0);
    float row = floor(p.y / CELL);
    float g = step(0.72, hash(row * 7.13 + tick)) * uGlitch;
    p.x += (hash(row + tick * 1.7) - 0.5) * 0.09 * g;

    vec2 c = (floor(p / CELL) + 0.5) * CELL;
    vec2 f = (p - c) / CELL;
    float led = mix(smoothstep(0.5, 0.26, length(f)), 0.4, smoothstep(0.3, 0.75, fwidth(p.x) / CELL));

    float calm = (1.0 - uHappy) * (1.0 - uSleep);
    vec3 col = vec3(0.010, 0.013, 0.019) * led;
    float halo = 0.0;
    for (int i = 0; i < 2; i++) {
      float side = i == 0 ? -1.0 : 1.0;
      vec2 centre = vec2(side * 0.245, -0.012) + uLook * vec2(0.03, 0.012) * (1.0 - calm);
      vec2 e = c - centre;
      float lit = smoothstep(0.004, -0.004, eyeShape(e, side));
      // a blink wipes the slab from the top down to a slit
      lit *= step(e.y, mix(-0.045, 0.12, max(uOpen, 1.0 - calm)));
      float outline = smoothstep(-0.03, -0.006, eyeShape(e, side));
      vec2 pc = uLook * vec2(0.06, 0.024);
      float pupil = smoothstep(0.004, -0.004, sdBox(e - pc, vec2(0.03, 0.032)) - 0.012) * calm;
      float spark = smoothstep(0.003, -0.003, sdBox(e - pc - vec2(-0.026, 0.026), vec2(0.007))) * calm;
      float level = mix(mix(0.2 + 0.45 * outline, 1.0, 1.0 - calm), 1.35, pupil) + spark * 0.8;
      vec3 ec = mix(mix(uColor, vec3(1.0), 0.3 * pupil), vec3(1.0), spark * 0.85);
      col += ec * lit * led * uIntensity * level;
      halo += exp(-max(eyeShape(p - centre, side), 0.0) * 34.0);
      // brow bar: the inner end drops when knitted, the whole bar lifts when raised
      vec2 b0 = centre + vec2(-side * 0.105, 0.118 + 0.026 * uBrow), b1 = centre + vec2(side * 0.115, 0.124 + 0.006 * uBrow);
      col += uColor2 * smoothstep(0.009, 0.004, sdSeg(c, b0, b1)) * calm * led * uIntensity * 0.55;
    }
    col += uColor * halo * 0.16 * uIntensity;

    // asleep: little z's drift up from the right eye
    for (int i = 0; i < 2; i++) {
      float ph = fract(uTime * 0.16 + float(i) * 0.5);
      float s = 0.016 + 0.014 * ph;
      vec2 z = c - vec2(0.36 + 0.09 * ph, 0.03 + 0.1 * ph);
      float dz = min(min(sdSeg(z, vec2(-s, s), vec2(s, s)), sdSeg(z, vec2(s, s), vec2(-s, -s))), sdSeg(z, vec2(-s, -s), vec2(s, -s)));
      col += uColor2 * smoothstep(0.008, 0.003, dz) * led * sin(ph * 3.14159) * uSleep * 1.1;
    }
    // waking: a bright bar wipes across; awake: a faint scan line, glitch rows on hard hits
    col += uColor2 * exp(-pow((p.x - mix(0.62, -0.62, uWake)) * 16.0, 2.0)) * led * uWake * 2.5;
    col += uColor * 0.05 * smoothstep(0.93, 1.0, fract(vUv.y * 2.0 - uTime * 0.4)) * led * (1.0 - uSleep);
    col += uColor * 0.12 * led * g;
    col += vec3(0.012, 0.016, 0.024) * smoothstep(0.3, 1.0, vUv.y);
    gl_FragColor = vec4(col, 1.0);
  }
`;

const FLAT_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
`;

// The voice at the back of the throat: an oscilloscope line (a sum of sines weighted by the live
// spectrum) over ripples leaving a horn. Additive and faded to nothing at its edges, so the display
// has no outline inside the mouth.
const VOICE_FRAG = /* glsl */ `
  uniform float uIntensity, uTime;
  uniform vec3 uColor, uColor2;
  uniform float uBars[12];
  varying vec2 vUv;
  void main() {
    vec2 p = vUv - 0.5;
    float env = smoothstep(0.5, 0.1, abs(p.x));
    float w = 0.0;
    for (int k = 0; k < 12; k++) {
      float fk = float(k);
      w += sin(p.x * (5.0 + fk * 4.0) * 3.14159 + uTime * (4.0 + fk * 2.3) + fk * 1.7) * uBars[k];
    }
    w *= env * 0.1;
    float d = abs(p.y - w);
    float line = exp(-d * 60.0) * 1.4 + exp(-d * 12.0) * 0.25;
    float echo = exp(-abs(p.y + w * 0.55) * 90.0) * 0.5;
    float r = length(p * vec2(1.0, 2.4));
    float rings = pow(0.5 + 0.5 * sin(r * 46.0 - uTime * 9.0), 6.0) * exp(-r * 5.0);
    float edge = smoothstep(0.5, 0.34, abs(p.x)) * smoothstep(0.5, 0.28, abs(p.y));
    vec3 col = mix(uColor, vec3(1.0), 0.15) * line + uColor2 * (echo + rings * 0.3 + exp(-r * r * 14.0) * 0.15);
    gl_FragColor = vec4(col * edge * uIntensity, 1.0);
  }
`;

// Reactor core seen through its dome: swirling plasma behind turbine blades, a hot centre, a
// containment ring, and a collar of tick LEDs that steps round with the kicks. Its peak is held
// under the level where a saturated colour clips to white.
const REACTOR_FRAG = /* glsl */ `
  uniform float uTime, uPower, uSpin, uStep;
  uniform vec3 uColor, uColor2, uAccent;
  varying vec2 vUv;
  float h2(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
  float vn(vec2 p) {
    vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(h2(i), h2(i + vec2(1.0, 0.0)), f.x), mix(h2(i + vec2(0.0, 1.0)), h2(i + vec2(1.0, 1.0)), f.x), f.y);
  }
  void main() {
    vec2 p = vUv * 2.0 - 1.0;
    float r = length(p);
    if (r > 1.0) discard;
    float a = atan(p.y, p.x);
    float s = uSpin + r * 2.5;
    vec2 q = mat2(cos(s), -sin(s), sin(s), cos(s)) * p;
    float n = vn(q * 4.0 + uTime * 0.3) * 0.6 + vn(q * 9.0 - uTime * 0.5) * 0.4;
    float inner = smoothstep(0.8, 0.72, r);
    float gap = smoothstep(0.2, 0.34, abs(fract((a + uSpin * 0.6 + r * 1.2) * 9.0 / 6.2831853) - 0.5));
    vec3 col = uColor * (0.2 + 0.9 * n) * (0.3 + 0.7 * gap) * inner;
    col += mix(uColor, vec3(1.0), 0.35) * exp(-r * r * 9.0) * 1.0;
    col += uColor2 * smoothstep(0.035, 0.0, abs(r - 0.76)) * 0.9;
    col *= uPower;
    col *= min(1.0, 2.6 / max(max(col.r, col.g), max(col.b, 1e-3)));
    // tick collar: the lit run steps one LED per kick and trails off behind it
    float ti = floor(fract(0.25 - a / 6.2831853) * 24.0);
    float tick = smoothstep(0.34, 0.22, abs(fract(fract(0.25 - a / 6.2831853) * 24.0) - 0.5)) * smoothstep(0.05, 0.03, abs(r - 0.9));
    float trail = mod(uStep - ti + 24.0, 24.0);
    col += uAccent * tick * (0.12 + 1.5 * max(0.0, 1.0 - trail / 7.0)) * min(uPower, 1.6);
    gl_FragColor = vec4(col, 1.0);
  }
`;

const Z = new THREE.Vector3(0, 0, 1);
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Color();
const _m = new THREE.Matrix4();

// Text decals share one atlas: each label gets a band, and its plane the matching UV rectangle.
function decalAtlas(labels) {
  const band = 64, c = document.createElement('canvas');
  c.width = 1024;
  c.height = band * labels.length;
  const g = c.getContext('2d');
  g.fillStyle = '#000';
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = '#fff';
  g.textBaseline = 'middle';
  const rects = labels.map(([text, font], i) => {
    g.font = `${font} "Bahnschrift", "Segoe UI", Arial`;
    g.fillText(text, 6, band * i + band / 2 + 2);
    const w = Math.min(c.width, g.measureText(text).width + 12);
    return { u1: w / c.width, v0: 1 - (i + 1) / labels.length, v1: 1 - i / labels.length, aspect: w / band };
  });
  const tex = new THREE.CanvasTexture(c);
  tex.anisotropy = 8;
  return { tex, rects };
}

// A cuboid whose long x axis is bent back along the dental arch.
function arcBar(length, height, depth, y, z) {
  const g = new THREE.BoxGeometry(length, height, depth, 18, 1, 1);
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) pos.setZ(i, pos.getZ(i) - ARC_K * pos.getX(i) ** 2);
  g.computeVertexNormals();
  return g.translate(0, y, z);
}

// One tooth: a bevelled trapezoid, root at y = 0, tip pointing down.
function toothGeometry(root, tip, height) {
  const s = new THREE.Shape([new THREE.Vector2(-root / 2, 0), new THREE.Vector2(root / 2, 0), new THREE.Vector2(tip / 2, -height), new THREE.Vector2(-tip / 2, -height)]);
  return new THREE.ExtrudeGeometry(s, { depth: 0.036, bevelEnabled: true, bevelThickness: 0.007, bevelSize: 0.005, bevelSegments: 1 }).translate(0, 0, -0.018);
}

export class Robot {
  constructor({ shadows = true } = {}) {
    this.shadows = shadows;
    this.group = new THREE.Group();
    this.body = new THREE.Group();
    this.group.add(this.body);

    this.palette = { primary: new THREE.Color(), secondary: new THREE.Color(), accent: new THREE.Color() };
    this.channels = new Float32Array(CHANNELS).fill(1);
    this.uKick = { value: new THREE.Vector4(99, 0, 99, 0) }; // copy of perf.kick's uniform, shared by every shader here
    this.uSeam = { value: new THREE.Color() }; // colour the armour's panel seams flash on a kick
    this.pistons = [];
    this.emitters = [];
    this.shoulders = [];
    this.woofers = [];
    this.gyro = [];
    this.earRings = [];
    this.antennas = [];
    this.shutters = [];
    // Follow-through: the bust dips and twists on alternate kicks, each pauldron pumps on its own beat.
    this.bob = new Spring({ stiffness: 110, damping: 11 });
    this.twist = new Spring({ stiffness: 60, damping: 8 });
    this.pump = [new Spring({ stiffness: 90, damping: 9 }), new Spring({ stiffness: 90, damping: 9 })];
    this.anim = { earSpin: 0, coreSpin: 0, kicks: -1, yaw: 0, phrase: 0 };

    this._materials();
    this._torso();
    this._shoulders();
    this._neck();
    this._head();
    this._cables();

    this.group.traverse((o) => {
      if (o.isMesh && !o.userData.noShadow && o.material && !o.material.isMeshBasicMaterial && !o.material.isShaderMaterial) {
        o.castShadow = this.shadows;
        o.receiveShadow = this.shadows;
      }
    });
    // Bake every non-animated mesh into one mesh per (moving part, material): about 600 primitives
    // become a few dozen draw calls.
    mergeStatic(this.group, [
      this.body, this.head, this.jawPivot, ...this.shutters.map((s) => s.g), ...this.gyro, ...this.woofers, ...this.shoulders,
      ...this.earRings.map((e) => e.ring), ...this.antennas.map((a) => a.g),
    ], new Set([this.reactor, this.visor, this.glass, this.voice, ...this.pistons.flatMap((p) => [p.sleeve, p.rod])]));
  }

  // ------------------------------------------------------------------ materials

  _materials() {
    // Painted armour: object-space plates with seams, rivets and worn edges (no UVs involved, so
    // the plate size is the same on every part), a two-colour fresnel rim that lifts the silhouette
    // off the dark bay, and seams that flash as each kick passes through.
    const seams = (shader) => {
      shader.uniforms.uMxKick = this.uKick;
      shader.uniforms.uMxSeam = this.uSeam;
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\nuniform vec4 uMxKick;\nuniform vec3 uMxSeam;\n${KICK_GLSL}`)
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
          totalEmissiveRadiance += uMxSeam * (1.0 - smoothstep(0.04, 0.45, skinHeight)) * kickFlash(uMxKick, 0.05 + length(vSkinPos) * 0.16, 5.0);`);
    };
    const armour = (params, wear = {}) => skinMaterial(new THREE.MeshPhysicalMaterial(params), {
      relief: 'panels', scale: 0.95, bump: 0.008,
      panels: { size: [1, 0.7], split: 0.25, seam: 0.022, bevel: 0.02, rivets: 0.02, rivetShare: 0.35, inset: 0.09 },
      cavity: { depth: 0.45, tint: 0x05060a, width: 0.5, roughness: 0.25 },
      variation: { color: 0.05, roughness: 0.1, scale: 1.3 },
      edgeWear: { color: 0xaab2c0, strength: 0.5, roughness: -0.12, metalness: 0.35, noise: 5, gain: 0.1, ...wear },
      rim: { color: 0xffffff, color2: 0xffffff, strength: 0.3, power: 4, split: [1, 0.15, 0], smooth: true },
      specularAA: true, extend: seams, key: 'mx07-seams',
    });
    this.mat = {
      armor: armour({ color: 0x434a55, metalness: 0.55, roughness: 0.5, clearcoat: 0.25, clearcoatRoughness: 0.35 }),
      armorLight: armour({ color: 0x5f6775, metalness: 0.55, roughness: 0.4, clearcoat: 0.4, clearcoatRoughness: 0.25 }),
      paint: armour({ color: 0x5e0c22, metalness: 0.3, roughness: 0.36, clearcoat: 1, clearcoatRoughness: 0.12 }, { color: 0x9aa2b0, strength: 0.65 }),
      // chipped ceramic: the wear shows the dark primer underneath
      ceramic: armour({ color: 0x8f96a3, metalness: 0.08, roughness: 0.42, clearcoat: 0.6, clearcoatRoughness: 0.2 }, { color: 0x3a3f48, strength: 0.4, metalness: 0.2, roughness: 0.1 }),
      dark: new THREE.MeshStandardMaterial({ color: 0x0c0e13, metalness: 0.6, roughness: 0.55 }),
      joint: new THREE.MeshStandardMaterial({ color: 0x1b1e26, metalness: 0.9, roughness: 0.32 }),
      chrome: new THREE.MeshStandardMaterial({ color: 0xc9cfd8, metalness: 1, roughness: 0.2 }),
      tooth: new THREE.MeshStandardMaterial({ color: 0xd2d7df, metalness: 0.75, roughness: 0.26 }),
      rubber: new THREE.MeshStandardMaterial({ color: 0x0a0b0e, metalness: 0.05, roughness: 0.8 }),
      cone: new THREE.MeshStandardMaterial({ color: 0x17181d, metalness: 0.35, roughness: 0.5, side: THREE.DoubleSide }),
      grille: new THREE.MeshStandardMaterial({
        color: 0x1a1c22, metalness: 0.9, roughness: 0.35, alphaMap: hexGrilleTexture({ cells: 10 }), alphaTest: 0.5, side: THREE.DoubleSide,
      }),
      // clear glass (visor, reactor dome): only its reflections are drawn, added over what is behind
      glass: new THREE.MeshPhysicalMaterial({
        color: 0x000000, metalness: 0, roughness: 0.14, ior: 2.1, envMapIntensity: 1.8,
        transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
      }),
    };
    const hazard = hazardTexture();
    this.mat.hazard = new THREE.MeshStandardMaterial({ map: hazard, metalness: 0.3, roughness: 0.5, emissive: 0xffffff, emissiveMap: hazard, emissiveIntensity: 0 });

    this.decals = decalAtlas([['MX-07', 'bold 46px'], ['07', '900 58px'], ['VOX CORE', '600 30px'], ['CAUTION  96 dB', '600 28px'], ['UNIT 07 / MACHINA', '600 26px']]);
    this.mat.decal = new THREE.MeshStandardMaterial({
      color: 0xd6dbe4, alphaMap: this.decals.tex, transparent: true, depthWrite: false, roughness: 0.6, metalness: 0.1,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    });

    const dash = dashTexture();
    dash.repeat.set(1.3, 1);
    this.dash = dash;
    this.mat.cable = new THREE.MeshStandardMaterial({
      color: 0x0a0b0e, metalness: 0.2, roughness: 0.6, emissiveMap: dash, emissive: 0xffffff, emissiveIntensity: 2,
    });

    const { primary, secondary, accent } = this.palette;
    this.mat.neon = new THREE.ShaderMaterial({
      vertexShader: NEON_VERT, fragmentShader: NEON_FRAG,
      uniforms: { uRole: { value: [primary, secondary, accent] }, uChan: { value: this.channels }, uKick: this.uKick, uFlash: { value: 0.85 } },
    });
    this.visorMat = new THREE.ShaderMaterial({
      vertexShader: VISOR_VERT, fragmentShader: VISOR_FRAG,
      uniforms: {
        uTime: { value: 0 }, uOpen: { value: 1 }, uHappy: { value: 0 }, uIntensity: { value: 1.2 }, uGlitch: { value: 0 },
        uSleep: { value: 0 }, uWake: { value: 0 }, uLevel: { value: 0 }, uBrow: { value: 0 }, uLook: { value: new THREE.Vector2() },
        uSize: { value: new THREE.Vector2(1.04, 0.32) }, uColor: { value: primary }, uColor2: { value: secondary },
      },
    });
    this.voiceMat = new THREE.ShaderMaterial({
      vertexShader: FLAT_VERT, fragmentShader: VOICE_FRAG, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { uIntensity: { value: 1 }, uTime: { value: 0 }, uColor: { value: primary }, uColor2: { value: secondary }, uBars: { value: new Array(12).fill(0) } },
    });
    this.reactorMat = new THREE.ShaderMaterial({
      vertexShader: FLAT_VERT, fragmentShader: REACTOR_FRAG,
      uniforms: {
        uTime: { value: 0 }, uPower: { value: 1 }, uSpin: { value: 0 }, uStep: { value: 0 },
        uColor: { value: secondary }, uColor2: { value: primary }, uAccent: { value: accent },
      },
    });
    // The inside of the mouth: a machined, ribbed duct lit from the throat (core/mouth.js).
    this.mouthMat = mouthMaterial({ cavity: true, preset: 'metal' });
    const mu = this.mouthMat.uniforms;
    mu.uSpots.value = 0.5;
    mu.uCloseFade.value = 0.5;
    mu.uGapShade.value = 1;
    mu.uPalateLight.value = 0.3;
    mu.uKey.value.setRGB(0.045, 0.05, 0.06);
    mu.uGlowFocus.value = 10;
    mu.uFloorLight.value = 0.7;
  }

  // Marks a geometry as neon: palette role, level, animation channel (a name or an index) and the
  // delay after which a kick's flash arrives.
  lit(geo, role, level = 2, channel = 'static', delay = 0) {
    const n = geo.attributes.position.count, a = new Float32Array(n * 4);
    const ch = typeof channel === 'number' ? channel : CH[channel];
    for (let i = 0; i < n; i++) { a[i * 4] = ROLE[role]; a[i * 4 + 1] = level; a[i * 4 + 2] = ch; a[i * 4 + 3] = delay; }
    geo.setAttribute('aNeon', new THREE.BufferAttribute(a, 4));
    return geo;
  }

  add(parent, geo, mat, pos = [0, 0, 0], rot = [0, 0, 0], scale) {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(...pos);
    m.rotation.set(...rot);
    if (scale) m.scale.set(...scale);
    parent.add(m);
    return m;
  }

  // A glowing shape: geometry + lit() spec ([role, level, channel, delay]).
  glow(parent, geo, spec, pos, rot, scale) {
    return this.add(parent, this.lit(geo, ...spec), this.mat.neon, pos, rot, scale);
  }

  // Thin glowing strip through a list of points (in the parent's space).
  neon(parent, points, spec, thickness = 0.018) {
    for (let i = 0; i < points.length - 1; i++) {
      _a.set(...points[i]);
      _b.set(...points[i + 1]);
      const m = new THREE.Mesh(this.lit(new THREE.BoxGeometry(thickness, thickness, _a.distanceTo(_b) + thickness * 0.5), ...spec), this.mat.neon);
      m.position.copy(_a).add(_b).multiplyScalar(0.5);
      m.quaternion.setFromUnitVectors(Z, _b.sub(_a).normalize());
      parent.add(m);
    }
  }

  // A text label from the decal atlas, `height` tall.
  decal(parent, index, height, pos, rot) {
    const r = this.decals.rects[index];
    const g = new THREE.PlaneGeometry(height * r.aspect, height);
    const uv = g.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * r.u1, r.v0 + uv.getY(i) * (r.v1 - r.v0));
    this.add(parent, g, this.mat.decal, pos, rot).userData.noShadow = true;
  }

  // ------------------------------------------------------------------ torso

  _torso() {
    const torso = (this.torso = new THREE.Group());
    this.body.add(torso);
    const { armor, armorLight, paint, ceramic, dark, joint, chrome, grille } = this.mat;

    // Main carapace
    this.add(torso, frontGeometry([
      [-1.02, 0.64], [1.02, 0.64], [1.5, 0.38], [1.62, -0.3], [1.18, -1.65], [-1.18, -1.65], [-1.62, -0.3], [-1.5, 0.38],
    ], 1.0, 0.08), armor, [0, 0, -0.05]);

    // Pectoral plates with speaker cut-outs, trapezius plates sloping up to the collar
    const plate = [[-1.5, 0.44], [-0.44, 0.58], [-0.31, 0.1], [-0.55, -0.44], [-1.3, -0.58], [-1.6, -0.12]];
    for (const s of [-1, 1]) {
      this.add(torso, frontGeometry(plate, 0.1, 0.03, s > 0), paint, [0, 0, 0.56]);
      this.neon(torso, [[s * 0.33, 0.06, 0.665], [s * 0.56, -0.47, 0.665], [s * 1.3, -0.62, 0.665]], ['primary', 2.6, 'trim', 0.03], 0.02);
      this.neon(torso, [[s * 0.47, 0.6, 0.645], [s * 1.48, 0.47, 0.645]], ['secondary', 1.6, 'trim', 0.06], 0.012);
      this.add(torso, new RoundedBoxGeometry(0.6, 0.1, 0.86, 3, 0.03), ceramic, [s * 1.27, 0.58, -0.02], [0, 0, s * -0.5]);
      this._woofer(torso, s);
      this.add(torso, slats(5, [0.02, 0.05, 0.28], 0.08, 'y'), dark, [s * 1.6, -0.6, 0.15], [0, 0, s * 0.33]);
    }
    // Collar plate under the chin
    this.add(torso, frontGeometry([[-0.6, 0.62], [0.6, 0.62], [0.46, 0.46], [0.2, 0.43], [-0.2, 0.43], [-0.46, 0.46]], 0.06, 0.02), ceramic, [0, 0, 0.6]);
    this.decal(torso, 0, 0.075, [-0.36, 0.545, 0.655]);
    this.decal(torso, 4, 0.034, [0.3, 0.55, 0.655]);
    this.decal(torso, 2, 0.05, [-0.86, 0.42, 0.645], [0, 0, 0.13]);
    this.decal(torso, 3, 0.04, [0.86, -0.47, 0.645], [0, 0, 0.19]);

    // Reactor core: recessed housing, plasma disc, gyro arcs, glass dome
    const core = new THREE.Group();
    core.position.set(0, -0.14, 0.62);
    torso.add(core);
    this.add(core, new THREE.CylinderGeometry(0.31, 0.31, 0.08, 48), dark, [0, 0, -0.04], [Math.PI / 2, 0, 0]);
    this.add(core, new THREE.TorusGeometry(0.31, 0.07, 20, 64), armorLight);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * TAU;
      this.add(core, new THREE.BoxGeometry(0.035, 0.06, 0.05), chrome, [Math.cos(a) * 0.31, Math.sin(a) * 0.31, 0.07], [0, 0, a]);
    }
    this.reactor = this.add(core, new THREE.CircleGeometry(0.27, 48), this.reactorMat, [0, 0, 0.012]);
    for (let i = 0; i < 2; i++) {
      const g = new THREE.Group();
      core.add(g);
      this.glow(g, new THREE.TorusGeometry(0.2 - i * 0.03, 0.008, 8, 64, Math.PI * 1.5), ['primary', 2.6, 'core', 0]);
      this.gyro.push(g);
    }
    const dome = new THREE.SphereGeometry(0.29, 32, 12, 0, TAU, 0, 0.95).rotateX(Math.PI / 2).scale(1, 1, 0.45);
    this.add(core, dome, this.mat.glass, [0, 0, -0.05]).userData.noShadow = true;

    // Spectrum strip above the core
    this.add(torso, new RoundedBoxGeometry(0.62, 0.15, 0.06, 2, 0.02), dark, [0, 0.33, 0.6]);
    this.eqBars = new THREE.InstancedMesh(new THREE.BoxGeometry(0.022, 1, 0.012).translate(0, 0.5, 0), new THREE.MeshBasicMaterial({ toneMapped: false }), 16);
    for (let i = 0; i < 16; i++) {
      this.eqBars.setMatrixAt(i, _m.makeTranslation((i - 7.5) * 0.034, 0.27, 0.635));
      this.eqBars.setColorAt(i, _c.setRGB(1, 1, 1));
    }
    torso.add(this.eqBars);

    // Gorget round the neck socket
    this.add(torso, new THREE.CylinderGeometry(0.46, 0.6, 0.16, 40), joint, [0, 0.7, -0.12]);
    this.glow(torso, new THREE.TorusGeometry(0.47, 0.016, 8, 64), ['primary', 2.2, 'trim', 0.08], [0, 0.785, -0.12], [Math.PI / 2, 0, 0]);
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * TAU;
      this.add(torso, new THREE.CylinderGeometry(0.025, 0.025, 0.04, 10), chrome, [Math.cos(a) * 0.54, 0.78, -0.12 + Math.sin(a) * 0.54]);
    }
    this.add(torso, new THREE.CircleGeometry(0.42, 40), grille, [0, 0.79, -0.12], [-Math.PI / 2, 0, 0]);

    // Abdomen bands (mostly below frame, catch rim light)
    for (let i = 0; i < 3; i++) {
      this.add(torso, new RoundedBoxGeometry(1.7 - i * 0.16, 0.18, 0.3, 2, 0.05), i % 2 ? armorLight : armor, [0, -0.86 - i * 0.24, 0.42]);
      this.glow(torso, new THREE.BoxGeometry(1.3 - i * 0.16, 0.012, 0.012), ['primary', 1.6, 'trim', 0.05 + i * 0.03], [0, -0.96 - i * 0.24, 0.58]);
    }

    // Back heat-sink fins: a V-meter that lights up with loudness
    const fin = profileGeometry([[0, 0], [0.42, 0], [0.36, 0.7], [0.06, 0.92]], 0.045, 0.01);
    for (const s of [-1, 1]) {
      for (let i = 0; i < 5; i++) {
        const f = new THREE.Group();
        f.position.set(s * (0.82 + i * 0.13), 0.58, -0.82);
        f.rotation.z = s * (0.18 + i * 0.05);
        f.scale.set(1, 1 - i * 0.12, 1);
        torso.add(f);
        this.add(f, fin, i % 2 ? armor : armorLight);
        this.glow(f, new THREE.BoxGeometry(0.05, 0.014, 0.36), [i < 3 ? 'primary' : 'secondary', 2.2, CH.fin + i, 0.16 + i * 0.03], [0, 0.82, 0.21], [Math.atan2(0.22, 0.3), 0, 0]);
      }
    }
  }

  _woofer(parent, side) {
    const g = new THREE.Group();
    g.position.set(side * 0.98, -0.02, 0.72);
    parent.add(g);
    const { armorLight, dark, chrome, rubber } = this.mat;
    this.add(g, new THREE.TorusGeometry(0.27, 0.045, 16, 48), armorLight);
    this.add(g, new THREE.CylinderGeometry(0.27, 0.27, 0.06, 40), dark, [0, 0, -0.04], [Math.PI / 2, 0, 0]);
    this.glow(g, new THREE.TorusGeometry(0.325, 0.01, 8, 64), ['primary', 2.4, 'trim', 0.05]);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * TAU + 0.3;
      this.add(g, new THREE.CylinderGeometry(0.018, 0.018, 0.03, 8), chrome, [Math.cos(a) * 0.27, Math.sin(a) * 0.27, 0.05], [Math.PI / 2, 0, 0]);
    }
    // the moving cone: ridged paper, a rubber surround, a dust cap with its own ring
    const cone = new THREE.Group();
    g.add(cone);
    const lathe = new THREE.LatheGeometry([
      [0.06, -0.06], [0.1, -0.046], [0.125, -0.04], [0.15, -0.026], [0.175, -0.02], [0.2, -0.006], [0.222, 0.006],
    ].map(([r, y]) => new THREE.Vector2(r, y)), 40).rotateX(Math.PI / 2);
    this.add(cone, lathe, this.mat.cone);
    this.add(cone, new THREE.TorusGeometry(0.232, 0.02, 10, 48), rubber, [0, 0, 0.008]);
    this.add(cone, new THREE.SphereGeometry(0.07, 24, 12, 0, TAU, 0, Math.PI / 2), chrome, [0, 0, -0.05], [Math.PI / 2, 0, 0]);
    this.glow(cone, new THREE.TorusGeometry(0.075, 0.008, 8, 40), ['secondary', 2.5, 'core', 0.05], [0, 0, -0.03]);
    this.woofers.push(cone);
  }

  // ------------------------------------------------------------------ shoulders

  _shoulders() {
    const { armor, armorLight, paint, ceramic, joint, chrome, hazard, dark } = this.mat;
    // Three overlapping plates per pauldron, each shallower than the one above so the edges step.
    const cap = [[-0.54, 0.42], [-0.44, 0.58], [0.36, 0.7], [0.74, 0.48], [0.84, 0.2], [0.48, 0.33], [-0.48, 0.28]];
    const mid = [[-0.48, 0.26], [0.48, 0.31], [0.84, 0.18], [0.92, -0.2], [0.6, -0.12], [-0.42, -0.1]];
    const skirt = [[-0.38, -0.12], [0.6, -0.14], [0.92, -0.22], [0.84, -0.58], [0.62, -0.7], [-0.1, -0.56]];
    for (const sx of [-1, 1]) {
      const s = new THREE.Group();
      s.position.set(sx * 1.9, 0.3, -0.06);
      s.rotation.z = sx * -0.06;
      this.body.add(s);
      this.shoulders.push(s);

      this.add(s, new RoundedBoxGeometry(0.9, 0.9, 0.96, 4, 0.12), armor, [sx * 0.1, -0.05, 0]);
      this.add(s, new THREE.SphereGeometry(0.3, 24, 16), joint, [sx * -0.42, 0.02, 0.1]);
      this.add(s, frontGeometry(cap, 1.22, 0.035, sx < 0), ceramic);
      this.add(s, frontGeometry(mid, 1.14, 0.03, sx < 0), paint);
      this.add(s, frontGeometry(skirt, 1.04, 0.03, sx < 0), armor);
      // trim along the cap's lower edge and the skirt's hem
      this.neon(s, [[sx * -0.46, 0.243, 0.612], [sx * 0.48, 0.293, 0.612], [sx * 0.835, 0.163, 0.612], [sx * 0.915, -0.2, 0.612]], ['primary', 2.5, 'trim', 0.12], 0.02);
      this.neon(s, [[sx * -0.08, -0.59, 0.562], [sx * 0.62, -0.73, 0.562], [sx * 0.85, -0.6, 0.562]], ['secondary', 1.8, 'trim', 0.16], 0.014);
      this.add(s, new THREE.PlaneGeometry(0.56, 0.09), hazard, [sx * -0.02, 0.5, 0.652], [0, 0, sx * 0.15]);
      for (let i = 0; i < 3; i++) {
        this.add(s, new THREE.CylinderGeometry(0.028, 0.028, 0.03, 10), chrome, [sx * (0.78 + i * 0.035), 0.08 - i * 0.09, 0.605], [Math.PI / 2, 0, 0]);
        this.glow(s, new THREE.BoxGeometry(0.05, 0.022, 0.02), [i === 0 ? 'accent' : 'primary', 3, i === 0 ? 'antenna' : 'trim', 0.14], [sx * (-0.34 + i * 0.09), -0.03, 0.608]);
      }
      this.add(s, slats(4, [0.34, 0.022, 0.03], 0.06), dark, [sx * 0.3, -0.38, 0.555]);
      // upper arm with its hydraulic lines, disappearing below frame
      this.add(s, new THREE.CylinderGeometry(0.4, 0.36, 0.5, 32), joint, [sx * 0.14, -0.62, 0]);
      this.add(s, new THREE.CylinderGeometry(0.34, 0.3, 1.8, 32), armorLight, [sx * 0.18, -1.6, 0]);
      this.glow(s, new THREE.TorusGeometry(0.36, 0.014, 8, 48), ['secondary', 2, 'trim', 0.2], [sx * 0.15, -0.86, 0], [Math.PI / 2, 0, 0]);
      for (const dx of [-0.12, 0.12]) this.add(s, new THREE.CylinderGeometry(0.022, 0.022, 1.2, 8), chrome, [sx * 0.18 + dx, -1.4, 0.33]);
      // exhaust stacks
      for (let i = 0; i < 2; i++) {
        const ex = new THREE.Group();
        ex.position.set(sx * (-0.12 + i * 0.22), 0.6, -0.42);
        ex.rotation.set(-0.42, 0, sx * -0.12);
        s.add(ex);
        this.add(ex, new THREE.CylinderGeometry(0.075, 0.09, 0.5, 24), armorLight, [0, 0.25, 0]);
        this.add(ex, new THREE.TorusGeometry(0.075, 0.014, 8, 24), chrome, [0, 0.5, 0], [Math.PI / 2, 0, 0]);
        this.glow(ex, new THREE.CircleGeometry(0.066, 24), ['accent', 3.5, 'core', 0.1], [0, 0.49, 0], [-Math.PI / 2, 0, 0]);
        const tip = new THREE.Object3D();
        tip.position.set(0, 0.55, 0);
        ex.add(tip);
        this.emitters.push(tip);
      }
      if (sx < 0) {
        // unit number on one pauldron…
        this.decal(s, 1, 0.24, [sx * 0.18, 0.09, 0.606], [0, 0, sx * 0.05]);
      } else {
        // …a sensor pod on the other
        const pod = new THREE.Group();
        pod.position.set(0.16, 0.76, 0.2);
        pod.rotation.z = -0.15;
        s.add(pod);
        this.add(pod, new RoundedBoxGeometry(0.26, 0.14, 0.36, 2, 0.03), armorLight);
        this.add(pod, new THREE.CylinderGeometry(0.055, 0.055, 0.03, 20), dark, [0.02, 0, 0.18], [Math.PI / 2, 0, 0]);
        this.glow(pod, new THREE.CircleGeometry(0.038, 20), ['accent', 3.5, 'antenna', 0.2], [0.02, 0, 0.197]);
        this.add(pod, new THREE.CylinderGeometry(0.007, 0.011, 0.42, 6), chrome, [-0.08, 0.26, -0.1]);
      }
    }
  }

  // ------------------------------------------------------------------ neck

  _neck() {
    const neck = (this.neck = new THREE.Group());
    neck.position.set(0, 0.78, -0.2); // clear of the back of the mouth at every head angle
    this.body.add(neck);
    const { joint, armorLight, chrome, rubber } = this.mat;
    // ribbed bellows with four data rings that chase upward
    const profile = [];
    for (let i = 0; i <= 17; i++) profile.push(new THREE.Vector2((i % 2 ? 0.2 : 0.236) - i * 0.002, i * 0.05));
    this.add(neck, new THREE.LatheGeometry(profile, 32), rubber, [0, 0.02, 0]);
    this.add(neck, new THREE.TorusGeometry(0.34, 0.05, 12, 48), armorLight, [0, 0.04, 0], [Math.PI / 2, 0, 0]);
    for (let i = 0; i < 4; i++) {
      this.glow(neck, new THREE.TorusGeometry(0.245 - i * 0.008, 0.011, 6, 40), ['primary', 2, CH.neck + i, 0.08 + i * 0.03], [0, 0.17 + i * 0.2, 0], [Math.PI / 2, 0, 0]);
    }
    // hydraulic rams between the gorget and the back of the head
    this._pistonDefs = [
      { base: [-0.5, 0.78, -0.48], top: [-0.42, -0.08, -0.5] },
      { base: [0.5, 0.78, -0.48], top: [0.42, -0.08, -0.5] },
      { base: [-0.72, 0.76, -0.05], top: [-0.6, 0.02, -0.2] },
      { base: [0.72, 0.76, -0.05], top: [0.6, 0.02, -0.2] },
    ];
    this.pistonGeo = {
      sleeve: new THREE.CylinderGeometry(0.075, 0.08, 1, 16).translate(0, 0.5, 0).rotateX(Math.PI / 2),
      rod: new THREE.CylinderGeometry(0.036, 0.036, 1, 12).translate(0, 0.5, 0).rotateX(Math.PI / 2),
    };
    this._pistonMats = { sleeve: joint, rod: chrome };
  }

  _makePiston(parent, base, topObj, sleeveLen = 0.32) {
    const g = new THREE.Group();
    parent.add(g);
    const sleeve = this.add(g, this.pistonGeo.sleeve, this._pistonMats.sleeve, [0, 0, 0], [0, 0, 0], [1, 1, sleeveLen]);
    const rod = this.add(g, this.pistonGeo.rod, this._pistonMats.rod);
    this.pistons.push({ g, sleeve, rod, base: new THREE.Vector3(...base), top: topObj });
  }

  // ------------------------------------------------------------------ head

  _head() {
    const head = (this.head = new THREE.Group());
    head.position.set(0, 1.74, 0.02);
    head.scale.setScalar(1.22);
    this.body.add(head);
    const { armor, armorLight, paint, ceramic, dark, joint, chrome, tooth } = this.mat;

    // Helmet shell (side profile; the bevel carries its surface 0.05 past the outline)
    this.add(head, taper(profileGeometry([
      [-0.56, 0.05], [0.42, 0.05], [0.5, 0.1], [0.54, 0.26], [0.52, 0.6], [0.4, 0.74],
      [0.08, 0.81], [-0.34, 0.78], [-0.56, 0.62], [-0.61, 0.26],
    ], 1.1, 0.05), 0.3, 0.9, 0.24, 0.6), armor);
    // Brow: a ceramic band whose peak overhangs the visor, dipping in the middle and lifting at the
    // temples; a painted stripe runs from it over the crown into the crest
    const brow = profileGeometry([[0.44, 0.68], [0.54, 0.6], [0.76, 0.6], [0.78, 0.635], [0.7, 0.72], [0.52, 0.775]], 1.24, 0.02);
    const bp = brow.attributes.position;
    for (let i = 0; i < bp.count; i++) bp.setY(i, bp.getY(i) + (0.06 * Math.abs(bp.getX(i)) - 0.02) * smooth(0.45, 0.72, bp.getZ(i)));
    this.add(head, taper(brow, 0.3, 0.9, 0.24, 0.6), ceramic);
    this.add(head, profileGeometry([[0.585, 0.7], [0.475, 0.83], [0.08, 0.885], [-0.3, 0.86], [-0.3, 0.84], [0.08, 0.86], [0.45, 0.8], [0.55, 0.7]], 0.3, 0.012), paint);
    for (const s of [-1, 1]) this.neon(head, [[s * 0.08, 0.559, 0.765], [s * 0.53, 0.586, 0.765]], ['secondary', 1.5, 'trim', 0.15], 0.012);
    const tri = new THREE.Shape([new THREE.Vector2(-0.045, 0.028), new THREE.Vector2(0.045, 0.028), new THREE.Vector2(0, -0.034)]);
    this.glow(head, new THREE.ShapeGeometry(tri), ['accent', 4, 'antenna', 0.22], [0, 0.664, 0.772], [-0.65, 0, 0]);
    // Dorsal crest
    this.add(head, profileGeometry([[0.48, 0.84], [0.38, 1.03], [-0.3, 1.0], [-0.6, 0.93], [-0.56, 0.76], [0.0, 0.84]], 0.07, 0.015), paint);
    this.neon(head, [[0, 1.056, 0.38], [0, 1.027, -0.3], [0, 0.955, -0.6]], ['primary', 3, 'crest', 0.22], 0.02);
    this.decal(head, 0, 0.04, [-0.36, 0.688, 0.772], [-0.65, 0, 0]);

    // Face: bezel and curved LED visor recessed under the brow, with real glass in front
    const face = new THREE.Group();
    face.position.set(0, 0.42, 0.62);
    face.rotation.x = -0.06;
    head.add(face);
    const outer = new THREE.Shape(), hole = new THREE.Path();
    const rounded = (path, w, h, r) => {
      const x = -w / 2, y = -h / 2;
      path.moveTo(x + r, y);
      path.lineTo(x + w - r, y); path.quadraticCurveTo(x + w, y, x + w, y + r);
      path.lineTo(x + w, y + h - r); path.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
      path.lineTo(x + r, y + h); path.quadraticCurveTo(x, y + h, x, y + h - r);
      path.lineTo(x, y + r); path.quadraticCurveTo(x, y, x + r, y);
    };
    rounded(outer, 1.18, 0.44, 0.09);
    rounded(hole, 1.04, 0.32, 0.06);
    outer.holes.push(hole);
    this.add(face, new THREE.ExtrudeGeometry(outer, { depth: 0.05, bevelEnabled: true, bevelThickness: 0.012, bevelSize: 0.012, bevelSegments: 2 }), joint, [0, 0, -0.03]);
    this.add(face, new THREE.BoxGeometry(1.16, 0.42, 0.03), dark, [0, 0, -0.085]);
    const curved = (z) => {
      const g = new THREE.PlaneGeometry(1.04, 0.32, 24, 2);
      const pos = g.attributes.position;
      for (let i = 0; i < pos.count; i++) pos.setZ(i, z - 0.16 * pos.getX(i) ** 2);
      g.computeVertexNormals();
      return g;
    };
    this.visor = this.add(face, curved(-0.004), this.visorMat);
    this.visor.userData.noShadow = true;
    this.glass = this.add(face, curved(0.01), this.mat.glass);
    this.glass.userData.noShadow = true;
    this.glass.renderOrder = 2;

    // Muzzle: vent grille and a sensor strip over the upper tooth rail
    this.add(head, frontGeometry([[-0.44, 0.05], [0.44, 0.05], [0.4, 0.18], [-0.4, 0.18]], 0.1, 0.02), armorLight, [0, 0, 0.6]);
    this.add(head, slats(4, [0.62, 0.014, 0.02], 0.03), dark, [0, 0.105, 0.676]);
    this.glow(head, new THREE.BoxGeometry(0.18, 0.012, 0.02), ['secondary', 3, 'mouth', 0.15], [0, 0.172, 0.676]);

    // Cheek guards flank the jaw and close the sides of the mouth
    for (const s of [-1, 1]) {
      const guard = new THREE.Group();
      guard.position.x = s * 0.585;
      guard.rotation.set(0, -s * 0.1, -s * 0.07);
      head.add(guard);
      this.add(guard, profileGeometry([[0.0, 0.2], [0.5, 0.25], [0.63, 0.16], [0.66, -0.1], [0.6, -0.5], [0.38, -0.58], [0.04, -0.36]], 0.07, 0.015), paint);
      this.add(guard, slats(3, [0.02, 0.022, 0.2], 0.05), dark, [s * 0.052, -0.12, 0.3]);
    }

    // Upper teeth: bevelled trapezoids rooted in a rail, following the arch
    this.add(head, arcBar(0.86, 0.036, 0.07, 0.014, ARC_Z - 0.006), joint);
    const upper = [];
    for (let i = 0; i < 12; i++) {
      const x = (i - 5.5) * 0.068;
      upper.push(toothGeometry(0.056, 0.044, 0.078).rotateY(Math.atan(2 * ARC_K * x)).translate(x, -0.002, arcZ(x)));
    }
    this.add(head, mergeGeometries(upper), tooth);

    // Jaw: hinged at the back of the skull, dropping between the cheek guards
    const jawPivot = (this.jawPivot = new THREE.Group());
    jawPivot.position.set(0, -0.12, -0.38);
    head.add(jawPivot);
    const jaw = (this.jaw = new THREE.Group());
    jaw.position.set(0, 0.12, 0.38);
    jawPivot.add(jaw);
    this.add(jaw, taper(profileGeometry([
      [-0.4, -0.22], [0.58, -0.22], [0.635, -0.26], [0.64, -0.4], [0.49, -0.48], [-0.05, -0.48], [-0.36, -0.36],
    ], 0.84, 0.02), -0.2, -0.5, 0.22, 0.6), armorLight);
    this.add(jaw, frontGeometry([[-0.33, -0.25], [0.33, -0.25], [0.29, -0.4], [0.17, -0.465], [-0.17, -0.465], [-0.29, -0.4]], 0.02, 0.01), ceramic, [0, 0, 0.67]);
    this.add(jaw, arcBar(0.86, 0.036, 0.07, -0.183, ARC_Z - 0.006), joint);
    const lower = [];
    for (let i = 0; i < 11; i++) {
      const x = (i - 5) * 0.068;
      lower.push(toothGeometry(0.056, 0.044, 0.074).rotateZ(Math.PI).rotateY(Math.atan(2 * ARC_K * x)).translate(x, -0.17, arcZ(x) - 0.004));
    }
    this.add(jaw, mergeGeometries(lower), tooth);
    this.neon(jaw, [[-0.25, -0.31, 0.693], [0.25, -0.31, 0.693]], ['secondary', 2.2, 'mouth', 0.15], 0.018);
    this.neon(jaw, [[-0.13, -0.42, 0.693], [0.13, -0.42, 0.693]], ['primary', 2.2, 'mouth', 0.17], 0.013);

    // Mandible shutters: plates in front of the mouth corners that slide apart for "ee" and
    // together for "oo", their inner edges lit by the voice
    const plateShape = [[0.36, 0.035], [0.5, 0.035], [0.52, -0.3], [0.48, -0.56], [0.4, -0.6], [0.36, -0.5]];
    for (const s of [-1, 1]) {
      const g = new THREE.Group();
      head.add(g);
      this.add(g, frontGeometry(plateShape, 0.02, 0.008, s < 0), armor, [0, 0, 0.712]);
      this.neon(g, [[s * 0.366, 0.01, 0.732], [s * 0.366, -0.49, 0.732]], ['primary', 2.4, 'mouth', 0.15], 0.012);
      this.shutters.push({ g, side: s });
    }

    // Mouth interior: a sealed cavity whose rim runs along the two tooth rails. The roof lines the
    // underside of the skull, the floor rides the jaw, the cheek walls stand just inside the
    // cheek guards and the mandible shutters always cover its corners.
    const half = (t) => 0.39 + 0.05 * t;
    const depth = (x, t) => 0.12 + (arcZ(x) - 0.032 - 0.12) * t;
    this.cavity = new MouthCavity({
      rows: 12, cols: 14, sides: 4, material: this.mouthMat,
      roof: (u, t, o) => { o.x = u * half(t); o.y = -0.002; o.z = depth(o.x, t); },
      floor: (u, t, o) => { o.x = u * half(t); o.y = -0.193 + 0.025 * smooth(0.8, 1, t); o.z = depth(o.x, t); },
    });
    head.add(this.cavity.mesh);
    this.voice = this.add(head, new THREE.PlaneGeometry(0.8, 0.3), this.voiceMat, [0, -0.1, 0.2]);
    this.voice.userData.noShadow = true;
    this.voice.renderOrder = 1;

    // Ear modules: recessed audio drivers with spinning rings and sprung antennae
    for (const s of [-1, 1]) {
      const ear = new THREE.Group();
      ear.position.set(s * 0.655, 0.44, -0.12);
      ear.rotation.y = -s * 0.3;
      head.add(ear);
      this.add(ear, new THREE.CylinderGeometry(0.26, 0.28, 0.14, 40), armorLight, [0, 0, 0], [0, 0, Math.PI / 2]);
      this.add(ear, new THREE.CylinderGeometry(0.21, 0.22, 0.05, 40), dark, [s * 0.075, 0, 0], [0, 0, Math.PI / 2]);
      this.glow(ear, new THREE.TorusGeometry(0.215, 0.012, 8, 56), [s < 0 ? 'primary' : 'secondary', 1.3, 'ear', 0.18], [s * 0.085, 0, 0], [0, Math.PI / 2, 0]);
      const coneGeo = new THREE.LatheGeometry([[0.0, -0.035], [0.05, -0.03], [0.15, 0.0], [0.19, 0.012]].map(([r, y]) => new THREE.Vector2(r, y)), 40);
      coneGeo.rotateZ(-s * Math.PI / 2);
      this.add(ear, coneGeo, this.mat.cone, [s * 0.1, 0, 0]);
      this.glow(ear, new THREE.SphereGeometry(0.045, 20, 10), [s < 0 ? 'secondary' : 'primary', 1.2, 'ear', 0.18], [s * 0.085, 0, 0], [0, 0, 0], [0.5, 1, 1]);
      const ring = new THREE.Group();
      ring.position.x = s * 0.1;
      ear.add(ring);
      const segs = [];
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * TAU;
        segs.push(new THREE.BoxGeometry(0.016, 0.05, 0.026).rotateX(a).translate(0, Math.cos(a) * 0.25, Math.sin(a) * 0.25));
      }
      this.glow(ring, mergeGeometries(segs), [s < 0 ? 'primary' : 'secondary', 1.1, 'ear', 0.2]);
      this.earRings.push({ ring, side: s });

      const ant = new THREE.Group();
      ant.position.set(s * 0.03, 0.22, -0.12);
      ant.rotation.set(-0.5, 0, s * -0.22);
      ear.add(ant);
      this.add(ant, new THREE.CylinderGeometry(0.04, 0.05, 0.12, 16), joint, [0, 0.06, 0]);
      this.add(ant, new THREE.CylinderGeometry(0.01, 0.02, 0.72, 10), chrome, [0, 0.48, 0]);
      for (let i = 0; i < 3; i++) this.add(ant, new THREE.CylinderGeometry(0.026, 0.026, 0.02, 10), armorLight, [0, 0.25 + i * 0.13, 0]);
      this.glow(ant, new THREE.SphereGeometry(0.03, 16, 10), ['accent', 4.5, 'antenna', 0.24], [0, 0.86, 0]);
      this.antennas.push({ g: ant, side: s, spring: new Spring({ stiffness: 70, damping: 5 }) });
    }

    // Neck rams connect torso to head
    for (const def of this._pistonDefs) {
      const top = new THREE.Object3D();
      top.position.set(...def.top);
      head.add(top);
      this._makePiston(this.body, def.base, top, 0.32);
    }
  }

  // ------------------------------------------------------------------ cables

  _cables() {
    const defs = [
      [[-0.3, 0.72, -0.5], [-0.42, 1.0, -0.62], [-0.3, 1.4, -0.6], [-0.2, 1.62, -0.4]],
      [[0.3, 0.72, -0.5], [0.42, 1.0, -0.62], [0.3, 1.4, -0.6], [0.2, 1.62, -0.4]],
      [[-0.95, 0.6, -0.2], [-1.2, 0.9, -0.1], [-1.5, 0.85, -0.05], [-1.62, 0.7, 0.0]],
      [[0.95, 0.6, -0.2], [1.2, 0.9, -0.1], [1.5, 0.85, -0.05], [1.62, 0.7, 0.0]],
      [[0.0, 0.7, -0.62], [0.0, 1.05, -0.75], [0.05, 1.45, -0.68], [0.0, 1.66, -0.5]],
    ];
    for (const pts of defs) {
      const curve = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p)));
      this.add(this.body, new THREE.TubeGeometry(curve, 48, 0.038, 10, false), this.mat.cable);
    }
  }

  // ------------------------------------------------------------------ theme + animation

  setTheme(theme) {
    const g = theme.glow ?? 1;
    const { primary, secondary, accent } = this.palette;
    primary.set(theme.primary).multiplyScalar(g);
    secondary.set(theme.secondary).multiplyScalar(g);
    accent.set(theme.accent).multiplyScalar(g);
    // paint must never be so dark that the key light cannot find it
    const paint = this.mat.paint.color.set(theme.paint);
    const lum = luminance(paint);
    if (lum < 0.03) paint.multiplyScalar(0.03 / Math.max(lum, 1e-3));
    this.mat.armor.color.set(theme.metal ?? 0x434a55);
    this.mat.ceramic.color.set(theme.ceramic ?? 0x8f96a3);
    for (const name of ['armor', 'armorLight', 'paint', 'ceramic']) {
      const skin = this.mat[name].userData.skin;
      skin.rimColor.value.copy(secondary);
      skin.rimColor2.value.copy(primary);
    }
    this.uSeam.value.copy(primary).lerp(secondary, 0.35).multiplyScalar(0.55);
    this.mat.cable.emissive.copy(primary);
    const mu = this.mouthMat.uniforms;
    mu.uGlow.value.copy(secondary);
    mu.uLip.value.setRGB(0.16, 0.17, 0.2).lerp(primary, 0.12);
    mu.uFlesh.value.setRGB(0.045, 0.05, 0.062).lerp(secondary, 0.06);
    mu.uPalate.value.copy(mu.uLip.value);
  }

  // perf: shared Performer state (core/performer.js) — jaw, eyes, gaze, nod, sleep, glow buses.
  update(dt, t, audio, perf) {
    const a = this.anim;
    const dim = perf.dim;
    const k = perf.kick;
    const flash = k.flash;
    this.uKick.value.copy(k.uniform.value);

    // ---- body: breathing, plus follow-through on the kicks (dip, twist left / right, one pauldron each)
    if (k.count !== a.kicks) {
      if (a.kicks >= 0) {
        const s = k.count & 1 ? 1 : -1;
        this.bob.kick(-0.5);
        this.twist.kick(s * 0.42);
        this.pump[s > 0 ? 1 : 0].kick(0.5);
        for (const ant of this.antennas) ant.spring.kick(-ant.side * s * 1.4);
      }
      a.kicks = k.count;
    }
    const breathe = perf.breathe;
    this.body.position.y = breathe * 0.012 * (1 + perf.sleep * 0.6) + this.bob.update(dt);
    this.body.rotation.y = this.twist.update(dt);
    for (let i = 0; i < 2; i++) {
      const s = this.shoulders[i], lift = this.pump[i].update(dt) + audio.bass * 0.012;
      s.position.y = 0.3 + breathe * 0.008 + lift;
      s.rotation.z = (i ? 1 : -1) * (-0.06 - lift * 0.7);
    }

    // ---- head + jaw + visemes
    this.head.rotation.set(perf.pitch + perf.nod * 0.12, perf.yaw, perf.roll, 'YXZ');
    this.jawPivot.rotation.x = perf.jaw * 0.4 + Math.max(0, Math.sin(t * 0.8)) * 0.01;
    for (const sh of this.shutters) sh.g.position.x = sh.side * (perf.mouth.wide * 0.04 - perf.mouth.round * 0.09);
    const yawRate = dt > 0 ? (perf.yaw - a.yaw) / dt : 0;
    a.yaw = perf.yaw;
    for (const ant of this.antennas) {
      const x = ant.spring.update(dt, clamp(-yawRate * 0.5, -1, 1));
      ant.g.rotation.z = ant.side * -0.22 + x * 0.3;
      ant.g.rotation.x = -0.5 - Math.abs(x) * 0.05;
    }

    // every fourth bar (and a drop) opens with a flourish: glitch across the visor, the crest and ears flare
    a.phrase = perf.phrase ? 1 : a.phrase * Math.exp(-dt * 3);

    // ---- eyes
    const vu = this.visorMat.uniforms;
    vu.uTime.value = t;
    vu.uOpen.value = perf.eyeOpen * (1 - perf.effort * 0.3);
    vu.uHappy.value = perf.happy;
    vu.uBrow.value = perf.brow;
    vu.uLook.value.set(perf.eye.x, -perf.eye.y);
    vu.uLevel.value = k.vox;
    // asleep, the closed lids breathe slowly
    vu.uIntensity.value = (1.35 + audio.level * 0.4 + flash * 0.5 + audio.drop * 0.5 + perf.wake * 2) * (1 - perf.sleep * (0.5 + 0.14 * Math.sin(t * 0.9)));
    vu.uGlitch.value = Math.max(audio.beat * audio.high, perf.wake, a.phrase * 0.7) * 0.9;
    vu.uSleep.value = perf.sleep;
    vu.uWake.value = perf.wake;

    // ---- glow channels (the kick ripple is added per vertex in the neon shader)
    const ch = this.channels, g = perf.glow;
    ch[CH.static] = dim;
    ch[CH.trim] = g.trim;
    ch[CH.core] = g.core;
    ch[CH.mouth] = g.mouth;
    ch[CH.ear] = g.mid + audio.snare * 0.8 * dim;
    ch[CH.crest] = g.high + a.phrase * 1.2 * dim;
    ch[CH.antenna] = g.blink + audio.hat * 1.2 * dim;
    const loud = audio.level * perf.awake;
    for (let i = 0; i < 5; i++) ch[CH.fin + i] = (0.05 + smooth(i / 5 - 0.05, i / 5 + 0.12, loud * 1.1) * 0.95) * dim;
    for (let i = 0; i < 4; i++) {
      const phase = (t * (1.2 + audio.energy * 3) - i * 0.25) % 1;
      ch[CH.neck + i] = (0.2 + Math.exp(-((phase - 0.5) ** 2) * 40) * 0.9) * dim;
    }
    this.mat.neon.uniforms.uFlash.value = 0.45 * dim;
    const rim = (0.22 + audio.level * 0.06 + flash * 0.22) * dim;
    this.mat.armor.userData.skin.rim.value = rim;
    this.mat.armorLight.userData.skin.rim.value = rim;
    this.mat.paint.userData.skin.rim.value = rim;
    this.mat.ceramic.userData.skin.rim.value = rim * 0.8;
    this.mat.hazard.emissiveIntensity = (0.04 + k.at(t, 0.12) * 0.5) * dim;

    // ---- reactor, woofers, ears
    a.coreSpin += dt * (0.6 + audio.energy * 3 + audio.beat * 4 + audio.build * 7);
    const ru = this.reactorMat.uniforms;
    ru.uTime.value = t;
    ru.uSpin.value = a.coreSpin;
    ru.uPower.value = g.core * 0.42 + flash * 0.3 * dim;
    ru.uStep.value = k.count % 24;
    this.gyro[0].rotation.set(a.coreSpin * 1.3, a.coreSpin * 0.4, 0);
    this.gyro[1].rotation.set(-a.coreSpin * 0.5, a.coreSpin * 1.1, a.coreSpin * 0.3);
    const push = audio.sub * 0.055 + audio.beat * 0.02;
    for (let i = 0; i < 2; i++) {
      this.woofers[i].position.z = push;
      this.woofers[i].scale.setScalar(1 + push * 0.6);
    }
    a.earSpin += dt * (0.3 + audio.energy * 4 + audio.high * 3 + a.phrase * 8);
    for (let i = 0; i < 2; i++) this.earRings[i].ring.rotation.x = a.earSpin * this.earRings[i].side;

    // ---- spectrum displays
    const spec = audio.spectrum, n = spec.length;
    const { primary, secondary } = this.palette;
    const eqFlash = k.at(t, 0.03) * 0.8;
    for (let i = 0; i < 16; i++) {
      let v = 0;
      const from = Math.floor((i / 16) * n * 0.75), to = Math.floor(((i + 1) / 16) * n * 0.75);
      for (let j = from; j < to; j++) v = Math.max(v, spec[j]);
      _m.makeScale(1, 0.012 + v * 0.11 * dim, 1).setPosition((i - 7.5) * 0.034, 0.27, 0.635);
      this.eqBars.setMatrixAt(i, _m);
      this.eqBars.setColorAt(i, _c.copy(primary).lerp(secondary, i / 15).multiplyScalar((0.7 + v * 1.5 + eqFlash) * dim));
    }
    this.eqBars.instanceMatrix.needsUpdate = true;
    this.eqBars.instanceColor.needsUpdate = true;

    // ---- voice: the scope in the throat and the light it throws through the mouth
    const vo = this.voiceMat.uniforms, bars = vo.uBars.value;
    for (let i = 0; i < 12; i++) bars[i] = damp(bars[i], spec[Math.floor(4 + i * 3.5)] || 0, 20, dt);
    const throat = k.at(t, 0.15);
    vo.uTime.value = t;
    vo.uIntensity.value = (0.1 + perf.jaw * 1.0 + throat * 0.35) * dim;
    const mu = this.mouthMat.uniforms;
    mu.uTime.value = t;
    mu.uOpen.value = perf.mouth.open;
    mu.uPower.value = 0.4 + 0.6 * dim;
    mu.uGlowPower.value = (0.07 + k.vox * 0.3 + throat * 0.14) * dim;

    this.dash.offset.x -= dt * (0.15 + audio.energy * 1.4);
    this.mat.cable.emissiveIntensity = (0.25 + audio.level * 1.1 + k.at(t, 0.1) * 1.3) * dim;

    // ---- rams follow their anchors, the mouth lining follows the jaw
    this.group.updateMatrixWorld(true);
    for (let i = 0; i < this.pistons.length; i++) {
      const p = this.pistons[i];
      p.g.parent.localToWorld(_a.copy(p.base));
      p.top.getWorldPosition(_b);
      p.g.position.copy(p.base);
      p.g.lookAt(_b);
      p.rod.scale.z = _a.distanceTo(_b);
    }
    this.cavity.update(_m.multiplyMatrices(this.jawPivot.matrix, this.jaw.matrix));
  }

  // Emitter world positions for sparks/embers.
  emitterPositions(out) {
    for (let i = 0; i < this.emitters.length; i++) this.emitters[i].getWorldPosition((out[i] ||= new THREE.Vector3()));
    return out;
  }

  headWorldPosition(out = new THREE.Vector3()) {
    return this.head.getWorldPosition(out);
  }
}
