import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { panelMaps, hazardTexture, dashTexture, grilleTexture } from '../../core/textures.js';
import { profileGeometry, frontGeometry, taper, roundedRectShape, slats, mergeStatic } from '../../core/geometry.js';

// MX-07 "MACHINA": a procedurally modelled mech bust. Units are roughly meters.
// Hierarchy: group → body (breathing) → { torso parts, neck, head (yaw/pitch/roll) → jawPivot }

const TAU = Math.PI * 2;
const GLOW_GAIN = 0.48; // global scale for all neon so bloom stays crisp
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const damp = (a, b, lambda, dt) => a + (b - a) * (1 - Math.exp(-lambda * dt));
const smooth = (e0, e1, x) => {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};

const VISOR_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

// LED dot-matrix visor with two expressive eyes.
const VISOR_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uOpen;
  uniform float uHappy;
  uniform float uIntensity;
  uniform float uGlitch;
  uniform float uSleep;
  uniform float uLevel;
  uniform vec2 uLook;
  uniform vec2 uSize;
  uniform vec3 uColor;
  uniform vec3 uColor2;
  varying vec2 vUv;

  float hash(float n) { return fract(sin(n) * 43758.5453123); }
  float sdBox(vec2 p, vec2 b) { vec2 d = abs(p) - b; return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0); }

  float eye(vec2 p, float side) {
    p -= vec2(side * 0.235, 0.006) + uLook * vec2(0.055, 0.03);
    vec2 q = p;
    q.y -= side * q.x * 0.28 * (1.0 - uHappy);      // outer corner raised
    q.x += q.y * side * 0.45 * (1.0 - uHappy);       // forward lean
    float h = mix(0.005, 0.058, uOpen);
    float box = sdBox(q, vec2(0.13, h)) - 0.012;
    vec2 r = p - vec2(0.0, -0.07);
    float arc = abs(length(r) - 0.1) - 0.019;
    arc = max(arc, -(r.y - 0.012));
    return mix(box, arc, uHappy);
  }

  float eyes(vec2 p) { return min(eye(p, -1.0), eye(p, 1.0)); }

  void main() {
    vec2 p = (vUv - 0.5) * uSize;
    float tick = floor(uTime * 24.0);
    float row = floor(p.y / 0.0145);
    float g = step(0.72, hash(row * 7.13 + tick)) * uGlitch;
    p.x += (hash(row + tick * 1.7) - 0.5) * 0.09 * g;

    float cell = 0.0145;
    vec2 id = floor(p / cell);
    vec2 c = (id + 0.5) * cell;
    vec2 f = (p - c) / cell;
    float led = smoothstep(0.5, 0.28, length(f));

    float d = eyes(c);
    float lit = smoothstep(0.005, -0.005, d);
    float halo = exp(-max(eyes(p), 0.0) * 38.0);
    float core = smoothstep(-0.004, -0.03, d);
    vec3 eyeCol = mix(uColor, vec3(1.0), core * 0.35);

    float sweepX = sin(uTime * 1.4) * 0.42;
    float sx = (p.x - sweepX) * 16.0;
    float sweep = exp(-sx * sx) * smoothstep(0.025, 0.0, abs(p.y + 0.004)) * uSleep;

    vec3 col = vec3(0.012, 0.016, 0.022) * led;
    col += eyeCol * lit * led * uIntensity;
    col += uColor * halo * 0.22 * uIntensity;
    col += uColor2 * sweep * led * 3.0;

    float scan = fract(vUv.y * 2.0 - uTime * 0.4);
    col += uColor * 0.06 * smoothstep(0.93, 1.0, scan) * led * (1.0 - uSleep);
    col += uColor * 0.12 * led * g;

    // glass: soft top reflection + one diagonal streak
    col += vec3(0.05, 0.06, 0.08) * smoothstep(0.55, 1.0, vUv.y) * 0.6;
    col += vec3(0.07) * smoothstep(0.015, 0.0, abs(vUv.x * 0.9 - vUv.y * 0.35 - 0.12));
    col += vec3(0.03) * smoothstep(0.03, 0.0, abs(vUv.x * 0.9 - vUv.y * 0.35 - 0.2));
    gl_FragColor = vec4(col, 1.0);
  }
`;

// Back wall of the mouth: a hot glow with a mirrored mini spectrum.
const THROAT_FRAG = /* glsl */ `
  uniform float uIntensity;
  uniform float uTime;
  uniform vec3 uColor;
  uniform vec3 uColor2;
  uniform float uBars[12];
  varying vec2 vUv;
  // Oscilloscope voice line: a sum of sines weighted by the live spectrum.
  void main() {
    vec2 p = vUv - 0.5;
    float env = smoothstep(0.5, 0.12, abs(p.x));
    float w = 0.0;
    for (int k = 0; k < 12; k++) {
      float fk = float(k);
      w += sin(p.x * (5.0 + fk * 4.0) * 3.14159 + uTime * (4.0 + fk * 2.3) + fk * 1.7) * uBars[k];
    }
    w *= env * 0.11;
    float d = abs(p.y - w);
    float line = exp(-d * 70.0) * 1.5 + exp(-d * 14.0) * 0.3;
    float d2 = abs(p.y + w * 0.55);
    float echo = exp(-d2 * 110.0) * 0.6 * env;
    float glow = exp(-length(p * vec2(1.6, 2.6)) * 3.2);
    vec3 col = uColor2 * glow * 0.7 + mix(uColor, vec3(1.0), 0.25) * line * (0.3 + env) + uColor2 * echo;
    gl_FragColor = vec4(col * uIntensity, 1.0);
  }
`;

export class Robot {
  constructor({ shadows = true } = {}) {
    this.shadows = shadows;
    this.group = new THREE.Group();
    this.body = new THREE.Group();
    this.group.add(this.body);

    this.palette = {
      primary: new THREE.Color(), secondary: new THREE.Color(), accent: new THREE.Color(), white: new THREE.Color(1, 1, 1),
    };
    this.glows = [];
    this._glowCache = new Map();
    this.channels = { static: 1, trim: 1, core: 1, mouth: 0.3, ear: 1, antenna: 1, crest: 1, cable: 1 };
    this.pistons = [];
    this.emitters = [];
    this.anim = {
      yaw: 0, pitch: 0, roll: 0, nod: 0, nodVel: 0, jaw: 0, blink: 1, blinkTimer: 2.5, blinkT: -1,
      happy: 0, groove: 0, sleep: 0, earSpin: 0, coreSpin: 0, lastBeat: 0, look: new THREE.Vector2(),
      wake: 0, glance: new THREE.Vector2(), glanceTimer: 3,
    };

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
    this._mergeStatic();
  }

  // Bake every non-animated mesh into one mesh per (moving part, material). The model is built
  // from hundreds of small primitives; this takes it from ~300 draw calls to a few dozen.
  _mergeStatic() {
    mergeStatic(this.group, [
      this.body, this.torso, this.head, this.jawPivot, this.core,
      ...this.gyro, ...this.woofers, ...this.shoulders, ...this.earRings.map((e) => e.ring),
    ], new Set([this.coreGem, this.coreHalo, this.visor, ...this.pistons.flatMap((p) => [p.sleeve, p.rod])]));
  }

  // ------------------------------------------------------------------ materials

  _materials() {
    const maps = panelMaps(11);
    maps.bump.repeat.set(0.85, 0.85);
    maps.roughness.repeat.set(0.85, 0.85);
    this.maps = maps;

    this.mat = {
      armor: new THREE.MeshPhysicalMaterial({
        color: 0x2b2f38, metalness: 0.88, roughness: 0.4, roughnessMap: maps.roughness,
        bumpMap: maps.bump, bumpScale: 2.0, clearcoat: 0.35, clearcoatRoughness: 0.3,
      }),
      armorLight: new THREE.MeshPhysicalMaterial({
        color: 0x4a505c, metalness: 0.9, roughness: 0.32, roughnessMap: maps.roughness,
        bumpMap: maps.bump, bumpScale: 1.5, clearcoat: 0.5, clearcoatRoughness: 0.2,
      }),
      paint: new THREE.MeshPhysicalMaterial({
        color: 0x5a0a1c, metalness: 0.55, roughness: 0.38, roughnessMap: maps.roughness,
        bumpMap: maps.bump, bumpScale: 1.6, clearcoat: 1, clearcoatRoughness: 0.12,
      }),
      dark: new THREE.MeshStandardMaterial({ color: 0x0b0c10, metalness: 0.7, roughness: 0.5 }),
      joint: new THREE.MeshStandardMaterial({ color: 0x16181e, metalness: 0.95, roughness: 0.28 }),
      chrome: new THREE.MeshStandardMaterial({ color: 0xc4cad4, metalness: 1, roughness: 0.22 }),
      rubber: new THREE.MeshStandardMaterial({ color: 0x08090c, metalness: 0.1, roughness: 0.75 }),
      hazard: new THREE.MeshPhysicalMaterial({
        map: hazardTexture(), metalness: 0.3, roughness: 0.5, clearcoat: 0.6, bumpMap: maps.bump, bumpScale: 1,
      }),
      grille: new THREE.MeshStandardMaterial({
        color: 0x1a1c22, metalness: 0.9, roughness: 0.35, alphaMap: grilleTexture(), alphaTest: 0.5, side: THREE.DoubleSide,
      }),
    };
    this.mat.grille.alphaMap.repeat.set(4, 2);

    const dash = dashTexture();
    dash.repeat.set(1.3, 1);
    this.dash = dash;
    this.mat.cable = new THREE.MeshStandardMaterial({
      color: 0x0a0b0e, metalness: 0.2, roughness: 0.6, emissiveMap: dash, emissive: 0xffffff, emissiveIntensity: 2,
    });

    this.visorMat = new THREE.ShaderMaterial({
      vertexShader: VISOR_VERT,
      fragmentShader: VISOR_FRAG,
      uniforms: {
        uTime: { value: 0 }, uOpen: { value: 1 }, uHappy: { value: 0 }, uIntensity: { value: 2.5 },
        uGlitch: { value: 0 }, uSleep: { value: 0 }, uLevel: { value: 0 }, uLook: { value: new THREE.Vector2() },
        uSize: { value: new THREE.Vector2(0.98, 0.27) }, uColor: { value: new THREE.Color() }, uColor2: { value: new THREE.Color() },
      },
    });
    this.throatMat = new THREE.ShaderMaterial({
      vertexShader: VISOR_VERT,
      fragmentShader: THROAT_FRAG,
      uniforms: {
        uIntensity: { value: 1 }, uTime: { value: 0 }, uColor: { value: new THREE.Color() }, uColor2: { value: new THREE.Color() },
        uBars: { value: new Array(12).fill(0) },
      },
    });
  }

  // Unlit HDR material whose brightness is driven per frame (role = palette color, channel = animation bus).
  glow(role, base = 2, channel = 'static') {
    const key = `${role}|${base}|${channel}`;
    if (this._glowCache.has(key)) return this._glowCache.get(key);
    const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
    this.glows.push({ mat, role, base, channel });
    this._glowCache.set(key, mat);
    return mat;
  }

  add(parent, geo, mat, pos = [0, 0, 0], rot = [0, 0, 0], scale) {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(...pos);
    m.rotation.set(...rot);
    if (scale) m.scale.set(...scale);
    parent.add(m);
    return m;
  }

  // Thin glowing strip through a list of points (same parent space).
  neon(parent, points, mat, thickness = 0.018) {
    const group = new THREE.Group();
    for (let i = 0; i < points.length - 1; i++) {
      const a = new THREE.Vector3(...points[i]);
      const b = new THREE.Vector3(...points[i + 1]);
      const len = a.distanceTo(b);
      const m = new THREE.Mesh(new THREE.BoxGeometry(thickness, thickness, len + thickness * 0.5), mat);
      m.position.copy(a).add(b).multiplyScalar(0.5);
      m.lookAt(b);
      group.add(m);
    }
    // lookAt needs world space; positions here are parent-local and the group is identity at build time.
    parent.add(group);
    return group;
  }

  // ------------------------------------------------------------------ torso

  _torso() {
    const torso = (this.torso = new THREE.Group());
    this.body.add(torso);
    const { armor, armorLight, paint, dark, joint, chrome, grille } = this.mat;

    // Main carapace
    const chest = frontGeometry([
      [-1.02, 0.64], [1.02, 0.64], [1.5, 0.38], [1.62, -0.3], [1.18, -1.65], [-1.18, -1.65], [-1.62, -0.3], [-1.5, 0.38],
    ], 1.0, 0.08);
    this.add(torso, chest, armor, [0, 0, -0.05]);

    // Pectoral armor plates with speaker cut-outs
    const plate = [[-1.5, 0.44], [-0.44, 0.58], [-0.31, 0.1], [-0.55, -0.44], [-1.3, -0.58], [-1.6, -0.12]];
    for (const side of [-1, 1]) {
      this.add(torso, frontGeometry(plate, 0.1, 0.03, side > 0), paint, [0, 0, 0.56]);
      // under-plate seam light
      const s = side;
      this.neon(torso, [[s * 0.33, 0.06, 0.66], [s * 0.56, -0.47, 0.66], [s * 1.3, -0.62, 0.66]], this.glow('primary', 2.6, 'trim'), 0.02);
      this.neon(torso, [[s * 0.47, 0.6, 0.64], [s * 1.48, 0.47, 0.64]], this.glow('secondary', 1.6, 'trim'), 0.012);
      this._woofer(torso, s);
      // side vents
      this.add(torso, slats(5, [0.02, 0.05, 0.28], 0.08, 'y'), dark, [s * 1.6, -0.6, 0.15], [0, 0, s * 0.33]);
    }

    // Reactor core
    const core = (this.core = new THREE.Group());
    core.position.set(0, -0.14, 0.62);
    torso.add(core);
    this.add(core, new THREE.CylinderGeometry(0.31, 0.31, 0.08, 48), dark, [0, 0, -0.04], [Math.PI / 2, 0, 0]);
    this.add(core, new THREE.TorusGeometry(0.31, 0.07, 20, 64), armorLight);
    this.add(core, new THREE.TorusGeometry(0.245, 0.012, 8, 64), this.glow('secondary', 2.2, 'core'), [0, 0, 0.04]);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * TAU;
      this.add(core, new THREE.BoxGeometry(0.035, 0.06, 0.05), chrome, [Math.cos(a) * 0.31, Math.sin(a) * 0.31, 0.07], [0, 0, a]);
    }
    this.coreGem = this.add(core, new THREE.IcosahedronGeometry(0.13, 1), this.glow('secondary', 2.6, 'core'));
    this.coreGem.userData.noShadow = true;
    this.coreHalo = this.add(core, new THREE.SphereGeometry(0.19, 24, 16), new THREE.MeshBasicMaterial({
      color: 0xffffff, transparent: true, opacity: 0.25, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
    }));
    this.gyro = [];
    for (let i = 0; i < 2; i++) {
      const g = new THREE.Group();
      core.add(g);
      this.add(g, new THREE.TorusGeometry(0.205 - i * 0.03, 0.009, 8, 64, Math.PI * 1.5), this.glow('primary', 3, 'core'));
      this.gyro.push(g);
    }

    // Spectrum strip above the core
    const eqPanel = this.add(torso, new RoundedBoxGeometry(0.62, 0.15, 0.06, 2, 0.02), dark, [0, 0.33, 0.6]);
    eqPanel.userData.noShadow = true;
    const barGeo = new THREE.BoxGeometry(0.022, 1, 0.012).translate(0, 0.5, 0);
    this.eqBars = new THREE.InstancedMesh(barGeo, new THREE.MeshBasicMaterial({ toneMapped: false }), 16);
    for (let i = 0; i < 16; i++) {
      const m = new THREE.Matrix4().makeTranslation((i - 7.5) * 0.034, 0.27, 0.635);
      this.eqBars.setMatrixAt(i, m);
      this.eqBars.setColorAt(i, new THREE.Color(1, 1, 1));
    }
    torso.add(this.eqBars);

    // Collar around the neck socket
    this.add(torso, new THREE.CylinderGeometry(0.46, 0.6, 0.16, 40), joint, [0, 0.7, -0.12]);
    this.add(torso, new THREE.TorusGeometry(0.47, 0.016, 8, 64), this.glow('primary', 2.2, 'trim'), [0, 0.785, -0.12], [Math.PI / 2, 0, 0]);
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * TAU;
      this.add(torso, new THREE.CylinderGeometry(0.025, 0.025, 0.04, 10), chrome, [Math.cos(a) * 0.54, 0.78, -0.12 + Math.sin(a) * 0.54]);
    }

    // Abdomen bands (mostly below frame, catch rim light)
    for (let i = 0; i < 3; i++) {
      this.add(torso, new RoundedBoxGeometry(1.7 - i * 0.16, 0.18, 0.3, 2, 0.05), i % 2 ? armorLight : armor, [0, -0.86 - i * 0.24, 0.42]);
      this.add(torso, new THREE.BoxGeometry(1.3 - i * 0.16, 0.012, 0.012), this.glow('primary', 1.6, 'trim'), [0, -0.96 - i * 0.24, 0.58]);
    }

    // Back heat-sink fins: a V-meter that lights up with loudness
    const fin = profileGeometry([[0, 0], [0.42, 0], [0.36, 0.7], [0.06, 0.92]], 0.045, 0.01);
    const finLight = new THREE.BoxGeometry(0.05, 0.014, 0.36);
    this.fins = [];
    for (const side of [-1, 1]) {
      for (let i = 0; i < 5; i++) {
        const x = side * (0.82 + i * 0.13);
        const h = 1 - i * 0.12;
        const f = this.add(torso, fin, i % 2 ? armor : armorLight, [x, 0.58, -0.82], [0, 0, side * (0.18 + i * 0.05)], [1, h, 1]);
        const mat = new THREE.MeshBasicMaterial({ toneMapped: false, color: 0 });
        this.add(f, finLight, mat, [0, 0.82, 0.21], [Math.atan2(0.22, 0.3), 0, 0]);
        this.fins.push({ mat, order: i });
      }
    }

    // Neck socket grille
    this.add(torso, new THREE.CircleGeometry(0.42, 40), grille, [0, 0.79, -0.12], [-Math.PI / 2, 0, 0]);
  }

  _woofer(parent, side) {
    const g = new THREE.Group();
    g.position.set(side * 0.98, -0.02, 0.72);
    parent.add(g);
    const { armorLight, dark, chrome } = this.mat;
    this.add(g, new THREE.TorusGeometry(0.27, 0.045, 16, 48), armorLight);
    this.add(g, new THREE.CylinderGeometry(0.27, 0.27, 0.06, 40), dark, [0, 0, -0.04], [Math.PI / 2, 0, 0]);
    this.add(g, new THREE.TorusGeometry(0.325, 0.01, 8, 64), this.glow('primary', 2.4, 'trim'));
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * TAU + 0.3;
      this.add(g, new THREE.CylinderGeometry(0.018, 0.018, 0.03, 8), chrome, [Math.cos(a) * 0.27, Math.sin(a) * 0.27, 0.05], [Math.PI / 2, 0, 0]);
    }
    const cone = new THREE.Group();
    g.add(cone);
    const lathe = new THREE.LatheGeometry([
      new THREE.Vector2(0.06, -0.06), new THREE.Vector2(0.12, -0.04), new THREE.Vector2(0.2, -0.005), new THREE.Vector2(0.235, 0.01),
    ], 40);
    lathe.rotateX(Math.PI / 2);
    this.add(cone, lathe, new THREE.MeshStandardMaterial({ color: 0x15161a, metalness: 0.3, roughness: 0.55, side: THREE.DoubleSide }));
    this.add(cone, new THREE.SphereGeometry(0.07, 24, 12, 0, TAU, 0, Math.PI / 2), chrome, [0, 0, -0.05], [Math.PI / 2, 0, 0]);
    this.add(cone, new THREE.TorusGeometry(0.075, 0.008, 8, 40), this.glow('secondary', 2.5, 'core'), [0, 0, -0.03]);
    (this.woofers ||= []).push(cone);
  }

  // ------------------------------------------------------------------ shoulders

  _shoulders() {
    const { armor, armorLight, paint, joint, chrome, hazard, dark } = this.mat;
    const shell = [
      [-0.55, 0.42], [-0.45, 0.6], [0.4, 0.68], [0.74, 0.44], [0.84, -0.3], [0.68, -0.64],
      [0.55, -0.58], [0.63, -0.22], [0.56, 0.3], [0.3, 0.49], [-0.5, 0.37],
    ];
    for (const side of [-1, 1]) {
      const s = new THREE.Group();
      s.position.set(side * 2.02, 0.3, -0.06);
      s.rotation.z = side * -0.06;
      this.body.add(s);
      (this.shoulders ||= []).push(s);

      this.add(s, new RoundedBoxGeometry(1.0, 0.98, 1.08, 4, 0.14), armor);
      this.add(s, frontGeometry(shell, 1.24, 0.045, side < 0), paint, [0, 0.02, 0]);
      // armored brow on the shell front
      const sx = side;
      this.neon(s, [[sx * -0.45, 0.62, 0.69], [sx * 0.4, 0.71, 0.69], [sx * 0.76, 0.47, 0.69], [sx * 0.87, -0.3, 0.69], [sx * 0.7, -0.67, 0.69]],
        this.glow('primary', 2.6, 'trim'), 0.022);
      this.add(s, new THREE.PlaneGeometry(0.62, 0.1), hazard, [sx * 0.05, 0.56, 0.675], [0, 0, sx * 0.08]);
      // shell bolts
      for (let i = 0; i < 3; i++) {
        this.add(s, new THREE.CylinderGeometry(0.03, 0.03, 0.03, 10), chrome, [sx * (0.66 + i * 0.03), 0.2 - i * 0.28, 0.67], [Math.PI / 2, 0, 0]);
      }
      // status LEDs
      for (let i = 0; i < 3; i++) {
        this.add(s, new THREE.BoxGeometry(0.05, 0.022, 0.02), this.glow(i === 0 ? 'accent' : 'primary', 3, i === 0 ? 'antenna' : 'trim'),
          [sx * (-0.1 - i * 0.09), 0.41, 0.55]);
      }
      // upper arm, disappearing below frame
      this.add(s, new THREE.CylinderGeometry(0.4, 0.36, 0.5, 32), joint, [sx * 0.12, -0.6, 0]);
      this.add(s, new THREE.CylinderGeometry(0.34, 0.3, 1.8, 32), armorLight, [sx * 0.16, -1.6, 0]);
      this.add(s, new THREE.TorusGeometry(0.36, 0.014, 8, 48), this.glow('secondary', 2, 'trim'), [sx * 0.13, -0.86, 0], [Math.PI / 2, 0, 0]);
      // exhaust stacks
      for (let i = 0; i < 2; i++) {
        const ex = new THREE.Group();
        ex.position.set(sx * (-0.12 + i * 0.22), 0.55, -0.42);
        ex.rotation.set(-0.42, 0, sx * -0.12);
        s.add(ex);
        this.add(ex, new THREE.CylinderGeometry(0.075, 0.09, 0.5, 24), armorLight, [0, 0.25, 0]);
        this.add(ex, new THREE.TorusGeometry(0.075, 0.014, 8, 24), chrome, [0, 0.5, 0], [Math.PI / 2, 0, 0]);
        this.add(ex, new THREE.CircleGeometry(0.066, 24), this.glow('accent', 3.5, 'core'), [0, 0.49, 0], [-Math.PI / 2, 0, 0]);
        const tip = new THREE.Object3D();
        tip.position.set(0, 0.55, 0);
        ex.add(tip);
        this.emitters.push(tip);
      }
      // shoulder side grille
      this.add(s, new THREE.PlaneGeometry(0.5, 0.36), this.mat.grille, [sx * 0.505, -0.05, 0.1], [0, sx * Math.PI / 2, 0]);
      this.add(s, slats(4, [0.3, 0.025, 0.04], 0.06), dark, [sx * -0.2, -0.2, 0.55]);
    }
  }

  // ------------------------------------------------------------------ neck

  _neck() {
    const neck = (this.neck = new THREE.Group());
    neck.position.set(0, 0.78, -0.16);
    this.body.add(neck);
    const { joint, armorLight, chrome } = this.mat;
    this.neckRings = [];
    for (let i = 0; i < 5; i++) {
      this.add(neck, new THREE.CylinderGeometry(0.2 - i * 0.012, 0.22 - i * 0.012, 0.09, 28), i % 2 ? joint : armorLight, [0, 0.06 + i * 0.13, 0]);
      if (i < 4) {
        const ring = this.add(neck, new THREE.TorusGeometry(0.2 - i * 0.012, 0.011, 6, 40), new THREE.MeshBasicMaterial({ toneMapped: false }),
          [0, 0.125 + i * 0.13, 0], [Math.PI / 2, 0, 0]);
        this.neckRings.push(ring);
      }
    }
    // hydraulic pistons
    const pistonDefs = [
      { base: [-0.5, 0.78, -0.48], top: [-0.42, -0.08, -0.5] },
      { base: [0.5, 0.78, -0.48], top: [0.42, -0.08, -0.5] },
      { base: [-0.72, 0.76, -0.05], top: [-0.6, 0.02, -0.18] },
      { base: [0.72, 0.76, -0.05], top: [0.6, 0.02, -0.18] },
    ];
    this._pistonDefs = pistonDefs;
    this.pistonGeo = {
      sleeve: new THREE.CylinderGeometry(0.05, 0.055, 1, 16).translate(0, 0.5, 0).rotateX(Math.PI / 2),
      rod: new THREE.CylinderGeometry(0.026, 0.026, 1, 12).translate(0, 0.5, 0).rotateX(Math.PI / 2),
    };
    this._pistonMats = { sleeve: joint, rod: chrome };
  }

  _makePiston(parent, base, topObj, sleeveLen = 0.32, radius = 1) {
    const g = new THREE.Group();
    parent.add(g);
    const sleeve = this.add(g, this.pistonGeo.sleeve, this._pistonMats.sleeve, [0, 0, 0], [0, 0, 0], [radius, radius, sleeveLen]);
    const rod = this.add(g, this.pistonGeo.rod, this._pistonMats.rod, [0, 0, 0], [0, 0, 0], [radius, radius, 1]);
    const p = { g, sleeve, rod, base: new THREE.Vector3(...base), top: topObj, sleeveLen, _a: new THREE.Vector3(), _b: new THREE.Vector3() };
    this.pistons.push(p);
    return p;
  }

  // ------------------------------------------------------------------ head

  _head() {
    const head = (this.head = new THREE.Group());
    head.position.set(0, 1.66, 0.02);
    head.scale.setScalar(1.14);
    this.body.add(head);
    const { armor, armorLight, paint, dark, joint, chrome } = this.mat;

    // Cranium (side profile)
    this.add(head, taper(profileGeometry([
      [-0.56, 0.02], [0.5, 0.02], [0.62, 0.1], [0.66, 0.24], [0.6, 0.64], [0.48, 0.76],
      [0.1, 0.84], [-0.38, 0.8], [-0.6, 0.62], [-0.64, 0.24],
    ], 1.22, 0.05), 0.3, 0.9, 0.14), armor);

    // Visor + bezel, tilted with the face plane
    const faceTilt = -Math.atan2(0.06, 0.4);
    const face = new THREE.Group();
    face.position.set(0, 0.44, 0.7);
    face.rotation.x = faceTilt;
    head.add(face);
    const bezelShape = roundedRectShape(1.12, 0.38, 0.08);
    bezelShape.holes.push(roundedRectShape(0.98, 0.27, 0.05));
    const bezel = new THREE.ExtrudeGeometry(bezelShape, { depth: 0.05, bevelEnabled: true, bevelThickness: 0.012, bevelSize: 0.012, bevelSegments: 2 });
    this.add(face, bezel, joint, [0, 0, -0.03]);
    const visorGeo = new THREE.ShapeGeometry(roundedRectShape(0.98, 0.27, 0.05), 8);
    // ShapeGeometry UVs are in shape units; remap to 0..1 for the shader.
    const uv = visorGeo.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) / 0.98 + 0.5, uv.getY(i) / 0.27 + 0.5);
    this.visor = this.add(face, visorGeo, this.visorMat, [0, 0, -0.005]);
    this.visor.userData.noShadow = true;
    // brow lights + "third eye" sensor, on the face plane just above the bezel
    this.neon(face, [[-0.52, 0.225, -0.012], [-0.1, 0.225, -0.012]], this.glow('secondary', 2.4, 'trim'), 0.016);
    this.neon(face, [[0.52, 0.225, -0.012], [0.1, 0.225, -0.012]], this.glow('secondary', 2.4, 'trim'), 0.016);
    const tri = new THREE.Shape([new THREE.Vector2(-0.04, 0.025), new THREE.Vector2(0.04, 0.025), new THREE.Vector2(0, -0.03)]);
    this.add(face, new THREE.ShapeGeometry(tri), this.glow('accent', 4, 'antenna'), [0, 0.228, -0.008]);

    // lower face: vent grille with a sensor strip
    const snout = new THREE.Group();
    snout.position.set(0, 0.15, 0.715);
    snout.rotation.x = faceTilt * 0.5;
    head.add(snout);
    this.add(snout, new RoundedBoxGeometry(0.84, 0.15, 0.04, 2, 0.015), joint);
    this.add(snout, slats(4, [0.7, 0.014, 0.02], 0.028), dark, [0, 0, 0.02]);
    this.add(snout, new THREE.BoxGeometry(0.16, 0.012, 0.02), this.glow('secondary', 3, 'mouth'), [0, 0.058, 0.025]);
    // Dorsal crest
    this.add(head, profileGeometry([[-0.52, 0.78], [0.38, 0.76], [0.28, 0.86], [-0.3, 0.97], [-0.58, 0.92]], 0.07, 0.015), paint);
    this.neon(head, [[0, 0.875, 0.28], [0, 0.99, -0.3], [0, 0.945, -0.58]], this.glow('primary', 3, 'crest'), 0.02);

    // Cheek vents + lower face plate
    for (const side of [-1, 1]) {
      this.add(head, slats(4, [0.02, 0.025, 0.24], 0.05), dark, [side * 0.675, 0.16, 0.3]);
    }

    // Upper teeth
    const teeth = [];
    for (let i = 0; i < 10; i++) {
      const g = new THREE.BoxGeometry(0.044, 0.1, 0.07);
      g.translate((i - 4.5) * 0.098, -0.07, 0.58);
      teeth.push(g);
    }
    this.add(head, mergeGeometries(teeth), chrome);

    // Mouth interior: dark cavity, glowing throat with spectrum, light
    const cavity = this.add(head, new THREE.BoxGeometry(1.0, 0.36, 0.5), new THREE.MeshBasicMaterial({ color: 0x010102, side: THREE.BackSide }), [0, -0.2, 0.32]);
    cavity.userData.noShadow = true;
    const throat = this.add(head, new THREE.PlaneGeometry(0.96, 0.32), this.throatMat, [0, -0.19, 0.1]);
    throat.userData.noShadow = true;
    this.mouthLight = new THREE.PointLight(0xffffff, 0, 1.6, 2);
    this.mouthLight.position.set(0, -0.2, 0.32);
    head.add(this.mouthLight);

    // Jaw
    const jawPivot = (this.jawPivot = new THREE.Group());
    jawPivot.position.set(0, -0.12, -0.38);
    head.add(jawPivot);
    const jaw = new THREE.Group();
    jaw.position.set(0, 0.12, 0.38);
    jawPivot.add(jaw);
    this.add(jaw, taper(profileGeometry([
      [-0.42, -0.14], [0.5, -0.2], [0.6, -0.26], [0.58, -0.34], [0.44, -0.46], [-0.05, -0.5], [-0.4, -0.34],
    ], 1.1, 0.04), -0.18, -0.54, 0.2), armorLight);
    const lower = [];
    for (let i = 0; i < 9; i++) {
      const g = new THREE.BoxGeometry(0.044, 0.1, 0.07);
      g.translate((i - 4) * 0.098, -0.11, 0.56);
      lower.push(g);
    }
    this.add(jaw, mergeGeometries(lower), chrome);
    this.neon(jaw, [[-0.36, -0.37, 0.64], [0.36, -0.37, 0.64]], this.glow('secondary', 2.2, 'mouth'), 0.02);
    this.neon(jaw, [[-0.2, -0.43, 0.6], [0.2, -0.43, 0.6]], this.glow('primary', 2.2, 'mouth'), 0.014);
    for (const side of [-1, 1]) {
      this.add(jaw, slats(3, [0.02, 0.025, 0.3], 0.05), dark, [side * 0.56, -0.3, 0.1]);
    }
    // jaw pistons on the cheeks
    for (const side of [-1, 1]) {
      const top = new THREE.Object3D();
      top.position.set(side * 0.57, -0.32, 0.32);
      jaw.add(top);
      this._makePiston(head, [side * 0.68, 0.24, 0.42], top, 0.2, 0.7);
    }

    // Ear modules: audio drivers with spinning rings and antennae
    this.earRings = [];
    for (const side of [-1, 1]) {
      const ear = new THREE.Group();
      ear.position.set(side * 0.69, 0.4, -0.08);
      ear.rotation.y = -side * 0.45;
      head.add(ear);
      this.add(ear, new THREE.CylinderGeometry(0.31, 0.33, 0.16, 48), armorLight, [0, 0, 0], [0, 0, Math.PI / 2]);
      this.add(ear, new THREE.CylinderGeometry(0.25, 0.27, 0.06, 48), dark, [side * 0.09, 0, 0], [0, 0, Math.PI / 2]);
      this.add(ear, new THREE.TorusGeometry(0.255, 0.014, 8, 64), this.glow('primary', 3, 'ear'), [side * 0.1, 0, 0], [0, Math.PI / 2, 0]);
      const coneGeo = new THREE.LatheGeometry([
        new THREE.Vector2(0.0, -0.035), new THREE.Vector2(0.06, -0.03), new THREE.Vector2(0.18, 0.0), new THREE.Vector2(0.22, 0.012),
      ], 40);
      coneGeo.rotateZ(-side * Math.PI / 2);
      this.add(ear, coneGeo, new THREE.MeshStandardMaterial({ color: 0x1a1b20, metalness: 0.5, roughness: 0.4, side: THREE.DoubleSide }), [side * 0.11, 0, 0]);
      this.add(ear, new THREE.SphereGeometry(0.055, 20, 10), this.glow('secondary', 3, 'ear'), [side * 0.095, 0, 0], [0, 0, 0], [0.5, 1, 1]);
      const ring = new THREE.Group();
      ring.position.x = side * 0.12;
      ear.add(ring);
      const segs = [];
      for (let i = 0; i < 18; i++) {
        const a = (i / 18) * TAU;
        const g = new THREE.BoxGeometry(0.02, 0.06, 0.03);
        g.rotateX(a);
        g.translate(0, Math.cos(a) * 0.3, Math.sin(a) * 0.3);
        segs.push(g);
      }
      this.add(ring, mergeGeometries(segs), this.glow('primary', 2.2, 'ear'));
      this.earRings.push({ ring, side });

      // antenna
      const ant = new THREE.Group();
      ant.position.set(side * 0.04, 0.28, -0.12);
      ant.rotation.set(-0.5, 0, side * -0.22);
      ear.add(ant);
      this.add(ant, new THREE.CylinderGeometry(0.04, 0.05, 0.12, 16), joint, [0, 0.06, 0]);
      this.add(ant, new THREE.CylinderGeometry(0.012, 0.02, 0.72, 10), chrome, [0, 0.48, 0]);
      for (let i = 0; i < 3; i++) this.add(ant, new THREE.CylinderGeometry(0.026, 0.026, 0.02, 10), armorLight, [0, 0.25 + i * 0.13, 0]);
      this.add(ant, new THREE.SphereGeometry(0.032, 16, 10), this.glow('accent', 5, 'antenna'), [0, 0.86, 0]);
    }

    // Neck pistons connect torso to head
    for (const def of this._pistonDefs) {
      const top = new THREE.Object3D();
      top.position.set(...def.top);
      head.add(top);
      this._makePiston(this.body, def.base, top, 0.32, 1);
    }
  }

  // ------------------------------------------------------------------ cables

  _cables() {
    const defs = [
      [[-0.3, 0.72, -0.5], [-0.42, 1.0, -0.62], [-0.3, 1.35, -0.6], [-0.2, 1.55, -0.4]],
      [[0.3, 0.72, -0.5], [0.42, 1.0, -0.62], [0.3, 1.35, -0.6], [0.2, 1.55, -0.4]],
      [[-0.95, 0.6, -0.2], [-1.25, 0.9, -0.1], [-1.6, 0.85, -0.05], [-1.75, 0.7, 0.0]],
      [[0.95, 0.6, -0.2], [1.25, 0.9, -0.1], [1.6, 0.85, -0.05], [1.75, 0.7, 0.0]],
      [[0.0, 0.7, -0.62], [0.0, 1.05, -0.75], [0.05, 1.4, -0.68], [0.0, 1.6, -0.5]],
    ];
    for (const pts of defs) {
      const curve = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p)));
      this.add(this.body, new THREE.TubeGeometry(curve, 48, 0.038, 10, false), this.mat.cable);
    }
  }

  // ------------------------------------------------------------------ theme + animation

  setTheme(theme) {
    const g = theme.glow ?? 1;
    this.palette.primary.set(theme.primary).multiplyScalar(g);
    this.palette.secondary.set(theme.secondary).multiplyScalar(g);
    this.palette.accent.set(theme.accent).multiplyScalar(g);
    this.mat.paint.color.set(theme.paint);
    this.visorMat.uniforms.uColor.value.copy(this.palette.primary);
    this.visorMat.uniforms.uColor2.value.copy(this.palette.secondary);
    this.throatMat.uniforms.uColor.value.copy(this.palette.primary);
    this.throatMat.uniforms.uColor2.value.copy(this.palette.secondary);
    this.mat.cable.emissive.copy(this.palette.primary);
    this.mouthLight.color.copy(this.palette.primary).lerp(this.palette.secondary, 0.4);
    this.coreHalo.material.color.copy(this.palette.secondary);
  }

  // perf: shared Performer state (core/performer.js) — jaw, eyes, gaze, nod, sleep, glow buses.
  update(dt, t, audio, perf) {
    const a = this.anim;
    const awake = perf.awake;
    const dim = perf.dim;
    a.sleep = perf.sleep;
    a.roll = perf.roll;

    // ---- body
    const breathe = perf.breathe;
    this.body.position.y = breathe * 0.012 * (1 + perf.sleep * 0.6) + audio.beat * -0.012;
    this.shoulders.forEach((s) => { s.position.y = 0.3 + breathe * 0.008 + audio.bass * 0.01; });

    // ---- head + jaw
    this.head.rotation.set(perf.pitch + perf.nod * 0.12, perf.yaw, perf.roll, 'YXZ');
    a.jaw = perf.jaw;
    this.jawPivot.rotation.x = a.jaw * 0.4 + Math.max(0, Math.sin(t * 0.8)) * 0.01;

    // ---- eyes
    const vu = this.visorMat.uniforms;
    vu.uTime.value = t;
    vu.uOpen.value = perf.eyeOpen;
    vu.uHappy.value = perf.happy;
    vu.uLook.value.set(perf.look.x, -perf.look.y);
    vu.uIntensity.value = (1.3 + audio.level * 0.55 + audio.beat * 0.35 + perf.wake * 2) * (1 - perf.sleep * 0.55);
    vu.uGlitch.value = Math.max(audio.beat * audio.high, perf.wake) * 0.9;
    vu.uSleep.value = perf.sleep;

    // ---- glow buses
    const ch = this.channels;
    const g = perf.glow;
    ch.trim = g.trim;
    ch.core = g.core;
    ch.mouth = g.mouth;
    ch.ear = g.mid;
    ch.crest = g.high;
    ch.antenna = g.blink;
    for (const gl of this.glows) {
      gl.mat.color.copy(this.palette[gl.role]).multiplyScalar(gl.base * ch[gl.channel] * GLOW_GAIN);
    }

    // ---- core, woofers, ears
    a.coreSpin += dt * (0.6 + audio.energy * 3 + audio.beat * 4);
    this.coreGem.rotation.set(a.coreSpin * 0.7, a.coreSpin, 0);
    this.coreGem.scale.setScalar(1 + audio.bass * 0.22 + audio.beat * 0.12);
    this.coreHalo.scale.setScalar(1 + audio.bass * 0.5 + audio.beat * 0.3);
    this.coreHalo.material.opacity = (0.06 + audio.bass * 0.14 + audio.beat * 0.1) * dim;
    this.gyro[0].rotation.set(a.coreSpin * 1.3, a.coreSpin * 0.4, 0);
    this.gyro[1].rotation.set(-a.coreSpin * 0.5, a.coreSpin * 1.1, a.coreSpin * 0.3);
    for (const w of this.woofers) {
      const push = audio.sub * 0.055 + audio.beat * 0.02;
      w.position.z = push;
      w.scale.setScalar(1 + push * 0.6);
    }
    a.earSpin += dt * (0.3 + audio.energy * 4 + audio.high * 3);
    for (const { ring, side } of this.earRings) ring.rotation.x = a.earSpin * side;

    // ---- spectrum displays
    const spec = audio.spectrum;
    const n = spec.length;
    const c = new THREE.Color();
    const m = new THREE.Matrix4();
    for (let i = 0; i < 16; i++) {
      let v = 0;
      const from = Math.floor((i / 16) * n * 0.75);
      const to = Math.floor(((i + 1) / 16) * n * 0.75);
      for (let j = from; j < to; j++) v = Math.max(v, spec[j]);
      const h = 0.012 + v * 0.11 * dim;
      m.makeScale(1, h, 1).setPosition((i - 7.5) * 0.034, 0.27, 0.635);
      this.eqBars.setMatrixAt(i, m);
      c.copy(this.palette.primary).lerp(this.palette.secondary, i / 15).multiplyScalar(0.8 + v * 1.6);
      this.eqBars.setColorAt(i, c);
    }
    this.eqBars.instanceMatrix.needsUpdate = true;
    this.eqBars.instanceColor.needsUpdate = true;

    const bars = this.throatMat.uniforms.uBars.value;
    for (let i = 0; i < 12; i++) {
      const j = Math.floor(4 + i * 3.5);
      bars[i] = damp(bars[i], spec[j] || 0, 20, dt);
    }
    this.throatMat.uniforms.uIntensity.value = (0.15 + a.jaw * 0.9) * dim;
    this.mouthLight.intensity = (a.jaw * 0.8 + 0.03) * dim;

    // fins as a loudness meter
    const loud = audio.level * awake;
    for (const f of this.fins) {
      const on = smooth(f.order / 5 - 0.05, f.order / 5 + 0.12, loud * 1.1);
      f.mat.color.copy(this.palette.primary).lerp(this.palette.secondary, f.order / 4).multiplyScalar(0.04 + on * 0.9);
    }

    // neck data rings chase upward
    this.neckRings.forEach((r, i) => {
      const phase = (t * (1.2 + audio.energy * 3) - i * 0.25) % 1;
      const pulse = Math.exp(-((phase - 0.5) ** 2) * 40);
      r.material.color.copy(this.palette.primary).multiplyScalar((0.2 + pulse * 0.9) * dim);
    });

    this.dash.offset.x -= dt * (0.15 + audio.energy * 1.4);
    this.mat.cable.emissiveIntensity = (0.25 + audio.level * 1.1) * dim;

    // ---- pistons follow their anchors
    this.group.updateMatrixWorld(true);
    for (const p of this.pistons) {
      const parent = p.g.parent;
      p._a.copy(p.base);
      parent.localToWorld(p._a);
      p.top.getWorldPosition(p._b);
      p.g.position.copy(p.base);
      p.g.lookAt(p._b);
      const len = p._a.distanceTo(p._b);
      p.sleeve.scale.z = p.sleeveLen;
      p.rod.scale.z = len;
    }
  }

  // Emitter world positions for sparks/embers.
  emitterPositions(out) {
    this.emitters.forEach((e, i) => { (out[i] ||= new THREE.Vector3()); e.getWorldPosition(out[i]); });
    return out;
  }

  headWorldPosition(out = new THREE.Vector3()) {
    return this.head.getWorldPosition(out);
  }
}
