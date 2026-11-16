import * as THREE from 'three';
import { polygonize, surfacePoint, ellipsoid, roundCone, chain, torus, smin, smax, cellSize } from '../../core/sdf.js';
import { skinMaterial } from '../../core/skin.js';
import { NOISE } from '../../core/backdrop.js';
import { KICK_GLSL, Spring, glowSprite } from '../../core/glow.js';
import { rotX, rotZ, smooth, rand, GLYPHS } from './organic.js';

// The envoy's carapace, sculpted as one signed-distance shell: three overlapping lames on each
// sloping shoulder, clavicle ridges running into a gorget, a sternum cradle that holds the
// resonance organ, and segmented costal plates. Light lives in an authored emissive map (channels
// along the ridges, capillaries fanning out of the cradle, short inscriptions) and in the seams,
// and every kick sends a wave of it out from the organ. Behind the neck a ribbed membrane hood
// flares on the beat. Only the front of the shell is meshed: the back is never seen.

const CORE = [0, 0.06, 0.6];
const MAP = { x0: -2.3, y0: -2.8, size: 4.6 };   // what the emissive map covers (body frame, front projection)
const CLAVICLE = [[0.34, 0.9, 0.3], [0.75, 0.86, 0.36], [1.2, 0.8, 0.3], [1.6, 0.62, 0.2]];
const CRADLE = [[0, 0.72, 0.5], [0.27, 0.42, 0.56], [0.33, 0.08, 0.6], [0.24, -0.3, 0.58], [0, -0.62, 0.5]];
const costal = (k) => [[1.3 - 0.07 * k, -0.38 - 0.3 * k, 0.14], [0.95, -0.3 - 0.3 * k, 0.36], [0.55, -0.34 - 0.3 * k, 0.47], [0.2, -0.52 - 0.3 * k, 0.5]];
const SEAMS = [
  [[0.36, -0.22, 0.6], [0.8, -0.16, 0.52], [1.22, 0.02, 0.34]],      // under the pectoral plate
  [[0.62, 0.72, 0.4], [1.0, 0.5, 0.4], [1.32, 0.16, 0.3]],           // between pectoral and shoulder
];

// Resonance organ: a membrane pod with slow plasma inside and a hot seed down its middle.
const CORE_VERT = /* glsl */ `
  varying vec3 vP;
  varying vec3 vN;
  varying vec3 vV;
  void main() {
    vP = position;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vN = normalize(normalMatrix * normal);
    vV = -mv.xyz;
    gl_Position = projectionMatrix * mv;
  }`;
const CORE_FRAG = /* glsl */ `
  uniform vec3 uA, uB, uC;
  uniform float uTime, uPower, uHeat;
  varying vec3 vP;
  varying vec3 vN;
  varying vec3 vV;
  ${NOISE}
  void main() {
    vec3 n = normalize(vN), v = normalize(vV);
    float f = clamp(dot(n, v), 0.0, 1.0);
    // The plasma sits inside the pod: its pattern shifts against the membrane as the view changes.
    vec2 q = vP.xy * vec2(2.2, 1.3) + n.xy * 0.3;
    float pl = fbm3(q * 2.0 + vec2(0.0, -uTime * 0.35) + fbm3(q * 3.1 + uTime * 0.2) * 0.8);
    vec2 s = vP.xy * vec2(2.6, 1.15);
    float seed = exp(-dot(s, s) * 2.4);
    float veins = smoothstep(0.09, 0.0, cellEdge(vP.xy * vec2(5.0, 3.0) + 2.0));
    vec3 col = uB * (0.1 + pl * pl * 1.2) * pow(f, 1.5);
    col += mix(uB, uC, 0.6) * seed * (0.45 + uHeat * 0.9);
    col *= 1.0 - 0.75 * veins * (1.0 - seed);
    col += uA * pow(1.0 - f, 3.0) * 0.45;
    gl_FragColor = vec4(col * uPower, 1.0);
  }`;

// Hood: one grid in (u across the fan, t root to tip); the vertex shader places it, so the spread,
// the sway and the lag behind the head cost nothing on the CPU. Spines are drawn inside the
// membrane as raised rays (as in a fin) and run on past its scalloped edge.
const FRILL_VERT = /* glsl */ `
  attribute vec2 aFin;
  uniform vec4 uFrill;     // spread (radians at the outer spine), time, lag behind the head, droop
  varying vec2 vFin;
  varying vec3 vN;
  varying vec3 vV;
  vec3 fin(float u, float t) {
    float a = u * uFrill.x + uFrill.z * t + 0.035 * sin(uFrill.y * 0.9 + u * 4.0) * t;
    float r = t * (1.55 + 0.4 * u * u);
    float sa = sin(a), ca = cos(a);
    return vec3(sa * r, ca * r * 0.92, 0.1 * r * r * sa * sa - 0.16 * t * t * ca - uFrill.w * t * t * 0.4);
  }
  void main() {
    vec3 p = fin(aFin.x, aFin.y);
    vec3 du = fin(aFin.x + 0.01, aFin.y) - p, dt = fin(aFin.x, aFin.y + 0.01) - p;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    vN = normalize(normalMatrix * cross(du, dt));
    vV = -mv.xyz;
    vFin = aFin;
    gl_Position = projectionMatrix * mv;
  }`;
const FRILL_FRAG = /* glsl */ `
  uniform vec3 uA, uB, uC, uShell;
  uniform vec4 uFrill;
  uniform vec4 uKick;
  uniform float uPower;
  varying vec2 vFin;
  varying vec3 vN;
  varying vec3 vV;
  ${NOISE}
  ${KICK_GLSL}
  void main() {
    float u = vFin.x, t = vFin.y;
    float f = abs(u * 4.0 - floor(u * 4.0 + 0.5));                    // 0 on a spine, 0.5 midway between two
    float d = f * 0.25 * uFrill.x * t * (1.55 + 0.4 * u * u);         // distance from the spine
    float edge = 1.0 - 0.24 * pow(sin(3.14159 * f) + 1e-4, 0.8);      // the membrane sags between the tips
    float memb = 1.0 - smoothstep(edge - 0.035, edge, t);
    float w = 0.008 + 0.034 * (1.0 - t);
    float spine = 1.0 - smoothstep(w * 0.7, w, d);
    float alpha = max(memb * 0.9, spine) * smoothstep(0.0, 0.05, t);
    if (alpha < 0.02) discard;
    vec3 n = normalize(vN) * (gl_FrontFacing ? 1.0 : -1.0), v = normalize(vV);
    float lit = max(dot(n, normalize(vec3(-0.5, 0.6, 0.62))), 0.0);
    float fres = pow(1.0 - abs(dot(n, v)), 2.5);
    float kf = kickFlash(uKick, 0.12 + t * 0.3, 4.0);                 // each kick runs root to tip
    float vein = smoothstep(0.07, 0.0, cellEdge(vec2(u * 13.0 * (0.4 + t), t * 15.0) + 3.3));
    float thin = smoothstep(0.0, 0.5, f);
    vec3 col = uShell * (0.25 + 0.5 * lit);
    col += uA * (0.02 + 0.11 * thin * t) * (1.0 + kf * 1.4);           // the shaft's light through the membrane
    col += mix(uB, uA, t) * vein * (0.05 + kf * 0.55) * (0.4 + 0.6 * t);
    col += mix(uA, uB, fres) * fres * 0.18;
    float c = clamp(d / w, 0.0, 1.0);
    vec3 bone = uShell * 2.2 * (0.25 + 0.75 * sqrt(1.0 - c * c)) * (0.5 + 0.5 * lit);
    bone += mix(uA, uC, 0.3) * (0.08 + kf * 1.3) * exp(-c * c * 5.0) * (0.3 + 0.7 * t);
    col = mix(col, bone, spine);
    gl_FragColor = vec4(col * uPower, alpha);
  }`;

export class Suit {
  constructor({ quality = {}, kick }) {
    this.kick = kick;
    this.group = new THREE.Group();
    this.emitters = [];
    this.palette = { primary: new THREE.Color(), secondary: new THREE.Color(), accent: new THREE.Color(), shell: new THREE.Color() };
    this._shell(quality);
    this._core();
    this._frill();
    for (const side of [-1, 1]) {
      const anchor = new THREE.Object3D();
      anchor.position.set(side * 1.9, 0.62, 0.2);
      this.group.add(anchor);
      this.emitters.push(anchor);
    }
  }

  _shell(quality) {
    const torso = ellipsoid(0, -0.8, -0.12, 1.3, 1.75, 0.56);
    const pec = ellipsoid(0.5, 0.1, 0.18, 0.64, 0.5, 0.36);
    const trap = roundCone(0.3, 1.02, -0.1, 1.45, 0.74, -0.1, 0.2, 0.25);
    const arm = roundCone(1.72, 0.25, -0.1, 1.92, -1.9, -0.04, 0.36, 0.3);
    // The gorget dips at the throat.
    const gorget = rotX(torus(0, 1.0, -0.1, 0.4, 0.1, 'y'), -0.26, 1.0, -0.1);
    // Shoulder lames: each lower and further out than the last, so their edges step down the arm.
    const lames = [0, 1, 2].map((k) => {
      const cx = 1.38 + 0.2 * k, cy = 0.62 - 0.19 * k;
      return rotZ(ellipsoid(cx, cy, -0.08, 0.62 - 0.05 * k, 0.26, 0.5 - 0.04 * k), -0.38 - 0.16 * k, cx, cy);
    });
    const clavicle = chain(CLAVICLE, [0.075, 0.06, 0.055, 0.04], 10);
    const rim = chain(CRADLE, [0.05, 0.06, 0.065, 0.06, 0.045], 14);
    const recess = ellipsoid(CORE[0], CORE[1], CORE[2] + 0.07, 0.25, 0.58, 0.16);
    const ribs = [0, 1, 2, 3].map((k) => chain(costal(k), [0.07, 0.085, 0.08, 0.05], 10));
    const tendon = roundCone(0, -0.6, 0.47, 0, -1.9, 0.36, 0.11, 0.1);
    const plates = (x, y, z) => {
      const ax = Math.abs(x);
      let d = smin(torso(x, y, z), pec(ax, y, z), 0.25);
      d = smin(d, trap(ax, y, z), 0.2);
      d = smin(d, arm(ax, y, z), 0.12);
      for (let k = 2; k >= 0; k--) d = smin(d, lames[k](ax, y, z), 0.03);
      d = smin(d, gorget(x, y, z), 0.06);
      d = smin(d, clavicle(ax, y, z), 0.05);
      if (y < 0) {
        d = smin(d, tendon(x, y, z), 0.08);
        for (let k = 0; k < 4; k++) d = smin(d, ribs[k](ax, y, z), 0.04);
      }
      d = smin(d, rim(ax, y, z), 0.04);
      return smax(d, -recess(x, y, z), 0.05);
    };
    // Seam grooves follow the surface: their centre lines are snapped onto it first.
    const snap = (pts) => pts.map(([x, y, z]) => { const p = surfacePoint(plates, x, y, z, 8); return p ? [p.x, p.y, p.z] : [x, y, z]; });
    const seams = SEAMS.map((pts) => chain(snap(pts), [0.03, 0.034, 0.03], 10));
    const seamDist = (ax, y, z) => Math.min(seams[0](ax, y, z), seams[1](ax, y, z));
    const sdf = (x, y, z) => smax(plates(x, y, z), -seamDist(Math.abs(x), y, z), 0.02);
    const geo = polygonize(sdf, {
      min: [-2.46, -1.76, -0.42], max: [2.46, 1.34, 0.96], cell: cellSize(0.041, quality), project: 2,
      ao: { attribute: 'aAO', dist: 0.16, strength: 1, floor: 0.3 },
      attributes: {
        // Capillaries glow along the seams and round the cradle.
        aGlow: (x, y, z) => Math.min(1, smooth(0.13, 0.02, seamDist(Math.abs(x), y, z)) + smooth(0.5, 0.22, Math.hypot(x - CORE[0], (y - CORE[1]) * 0.62)) * 0.7),
        aDist: (x, y, z) => Math.hypot(x - CORE[0], y - CORE[1], z - CORE[2]),
      },
      key: 'carapace-1',
    });
    const U = (this.U = {
      map: { value: suitMap(Math.round(1024 * (quality.textureScale ?? 1))) },
      lineA: { value: this.palette.primary }, lineB: { value: this.palette.secondary }, lineC: { value: this.palette.accent },
      glow: { value: new THREE.Vector4() },   // channels, inscriptions, photophores, kick wave
    });
    const shell = new THREE.MeshPhysicalMaterial({
      color: 0x142c31, metalness: 0.55, roughness: 0.36, clearcoat: 0.7, clearcoatRoughness: 0.25,
      iridescence: 0.55, iridescenceIOR: 1.6, iridescenceThicknessRange: [200, 520], envMapIntensity: 1, fog: false,
    });
    this.mat = {
      shell: skinMaterial(shell, {
        relief: 'plates', scale: 26, bump: 0.0032,
        cavity: { depth: 0.55, tint: 0x05080a, width: 0.4, roughness: 0.25 },
        variation: { color: 0.14, roughness: 0.18, scale: 1.2 },
        edgeWear: { color: 0x8fb0b4, strength: 0.3, roughness: -0.1, metalness: 0.2, noise: 5, gain: 0.1 },
        cracks: { width: 0.035, scale: 7, coverage: 0.6, flow: 0.08 }, glowAttribute: true,
        pulse: { attribute: 'aDist', speed: 2.6, width: 0.22, strength: 1.6, decay: 2, reveal: 0.7, kick: this.kick },
        ao: { attribute: 'aAO', strength: 1, direct: 0.4 },
        rim: { color: 0xffffff, color2: 0xffffff, strength: 0.25, power: 3, split: [-1, 0, 0], smooth: true },
        specularAA: true,
        key: 'envoy-suit',
        extend: (shader) => {
          Object.assign(shader.uniforms, { uSuitMap: U.map, uLineA: U.lineA, uLineB: U.lineB, uLineC: U.lineC, uSuitGlow: U.glow });
          shader.fragmentShader = shader.fragmentShader
            .replace('#include <common>', `#include <common>
              uniform sampler2D uSuitMap;
              uniform vec3 uLineA;
              uniform vec3 uLineB;
              uniform vec3 uLineC;
              uniform vec4 uSuitGlow;`)
            .replace('#include <lights_physical_fragment>', `{
              // The authored emissive map, projected from the front; a wave runs out from the organ on each kick.
              vec2 suv = (vSkinPos.xy - vec2(${MAP.x0.toFixed(2)}, ${MAP.y0.toFixed(2)})) / ${MAP.size.toFixed(2)};
              vec3 sm = texture2D(uSuitMap, suv).rgb * smoothstep(0.1, 0.45, normalize(vSkinNrm).z);
              vec2 sfr = (length(vSkinPos.xy - vec2(${CORE[0].toFixed(2)}, ${CORE[1].toFixed(2)})) - uSkinKick.xz * 2.6) / 0.3;
              float swave = dot(exp(-sfr * sfr), uSkinKick.yw * exp(-uSkinKick.xz * 1.6));
              totalEmissiveRadiance += (uLineA * sm.r * uSuitGlow.x + uLineB * sm.b * uSuitGlow.y + uLineC * sm.g * uSuitGlow.z) * (1.0 + swave * uSuitGlow.w);
            }
            #include <lights_physical_fragment>`);
        },
      }),
    };
    this.shell = new THREE.Mesh(geo, this.mat.shell);
    this.shell.receiveShadow = !!quality.shadows;
    this.group.add(this.shell);
  }

  _core() {
    this.coreU = {
      uA: { value: this.palette.primary }, uB: { value: this.palette.secondary }, uC: { value: this.palette.accent },
      uTime: { value: 0 }, uPower: { value: 1 }, uHeat: { value: 0 },
    };
    this.core = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 20), new THREE.ShaderMaterial({ vertexShader: CORE_VERT, fragmentShader: CORE_FRAG, uniforms: this.coreU }));
    this.core.position.set(...CORE);
    this.group.add(this.core);
    this.coreGlow = glowSprite(1.5, 4);
    this.coreGlow.position.set(CORE[0], CORE[1], CORE[2] + 0.2);
    this.coreGlow.scale.set(0.8, 1.3, 1);
    this.group.add(this.coreGlow);
  }

  _frill() {
    const cols = 48, rows = 16, fin = [], index = [];
    for (let k = 0; k <= rows; k++) for (let i = 0; i <= cols; i++) {
      fin.push((i / cols) * 2 - 1, k / rows);
      if (!k || !i) continue;
      const a = (k - 1) * (cols + 1) + i - 1, b = a + 1, c = k * (cols + 1) + i - 1, d = c + 1;
      index.push(a, b, c, b, d, c);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(fin.length / 2 * 3), 3));
    geo.setAttribute('aFin', new THREE.Float32BufferAttribute(fin, 2));
    geo.setIndex(index);
    this.frillU = {
      uA: { value: this.palette.primary }, uB: { value: this.palette.secondary }, uC: { value: this.palette.accent }, uShell: { value: this.palette.shell },
      uFrill: { value: new THREE.Vector4(1.3, 0, 0, 0) }, uKick: this.kick.uniform, uPower: { value: 1 },
    };
    this.frill = new THREE.Mesh(geo, new THREE.ShaderMaterial({
      vertexShader: FRILL_VERT, fragmentShader: FRILL_FRAG, uniforms: this.frillU, transparent: true, depthWrite: true, side: THREE.DoubleSide,
    }));
    this.frill.position.set(0, 1.02, -0.48);
    this.frill.frustumCulled = false;
    this.group.add(this.frill);
    this._flare = new Spring({ stiffness: 70, damping: 7 });
    this._lag = new Spring({ stiffness: 30, damping: 6 });
    this._kicks = -1;
  }

  setPalette(p) {
    const gain = p.glow ?? 1, pal = this.palette;
    pal.primary.set(p.primary).multiplyScalar(gain);
    pal.secondary.set(p.secondary).multiplyScalar(gain);
    pal.accent.set(p.accent).multiplyScalar(gain);
    pal.shell.set(p.shell ?? '#142c31');
    const m = this.mat.shell, s = m.userData.skin;
    m.color.copy(pal.shell).multiplyScalar(1.5);
    s.edgeColor.value.copy(pal.primary).multiplyScalar(0.25).addScalar(0.2);
    s.glowColor.value.copy(pal.primary).lerp(pal.secondary, 0.25);
    s.rimColor.value.copy(pal.primary);
    s.rimColor2.value.copy(pal.secondary);
  }

  update(dt, t, audio, perf, kick) {
    const dim = perf.dim, f = kick.flash, v = kick.vox;
    const s = this.mat.shell.userData.skin;
    s.glow.value = (0.1 + audio.bass * 0.22 + f * 0.4 + perf.wake) * dim;
    s.time.value = t;
    s.rim.value = (0.14 + audio.mid * 0.1 + f * 0.14) * dim;
    this.U.glow.value.set((0.34 + f * 0.6 + perf.wake) * dim, (0.45 + kick.at(t, 0.1) * 0.9 + v * 0.5) * dim, (0.5 + kick.at(t, 0.18) * 1.1 + audio.high * 0.3) * dim, 1.4);
    // The organ swells with the sub bass; the voice and the kick heat its seed.
    const pump = 1 + audio.sub * 0.13 + f * 0.03;
    this.core.scale.set(0.17 * pump, 0.4 * (1 + audio.sub * 0.04), 0.11 * pump);
    const c = this.coreU;
    c.uTime.value = t;
    c.uPower.value = (0.42 + audio.sub * 0.3 + f * 0.36 + v * 0.25 + perf.wake * 0.5) * dim;
    c.uHeat.value = f + v * 0.5;
    this.coreGlow.material.color.copy(this.palette.secondary).multiplyScalar((0.05 + audio.sub * 0.06 + f * 0.14 + v * 0.07) * dim);
    // Hood: a spring throws it open on each kick (wider as a phrase turns over, and it stays wide
    // through a drop), it trails the head's turn and droops in standby.
    if (kick.count !== this._kicks) { if (this._kicks !== -1) this._flare.kick((perf.phrase ? 3.2 : 1.6) * perf.awake); this._kicks = kick.count; }
    const fr = this.frillU.uFrill.value;
    fr.x = 1.3 * (1 + this._flare.update(dt, 0) * 0.6 + (audio.bass * 0.05 + audio.drop * 0.1) * perf.awake - perf.sleep * 0.18);
    fr.y = t;
    fr.z = (this._lag.update(dt, perf.yaw) - perf.yaw) * 0.5 + perf.roll * 0.4;
    fr.w = perf.sleep * 0.5;
    this.frillU.uPower.value = 0.45 + 0.55 * dim;
  }
}

// The emissive map: red = light channels (primary), green = photophores (accent), blue =
// inscriptions (secondary). Drawn once on a canvas; nothing here is a texture file.
function suitMap(size) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const g = canvas.getContext('2d');
  g.fillStyle = '#000';
  g.fillRect(0, 0, size, size);
  g.globalCompositeOperation = 'lighter';
  g.lineCap = g.lineJoin = 'round';
  const k = size / MAP.size;
  const X = (x) => (x - MAP.x0) * k, Y = (y) => size - (y - MAP.y0) * k;
  const curve = (pts, n = 28) => new THREE.CatmullRomCurve3(pts.map(([x, y]) => new THREE.Vector3(x, y, 0))).getPoints(n).map((p) => [p.x, p.y]);
  // Every stroke is drawn on both sides of the body, with a soft halo round a crisp core.
  const stroke = (pts, color, width, alpha = 1) => {
    for (const side of [1, -1]) {
      g.beginPath();
      pts.forEach(([x, y], i) => (i ? g.lineTo(X(x * side), Y(y)) : g.moveTo(X(x * side), Y(y))));
      g.strokeStyle = g.shadowColor = color;
      g.globalAlpha = alpha;
      g.lineWidth = Math.max(1, width * k);
      g.shadowBlur = width * k * 2.5;
      g.stroke();
    }
  };
  const dot = (x, y, r, color, alpha = 1) => {
    for (const side of x === 0 ? [1] : [1, -1]) {
      g.beginPath();
      g.arc(X(x * side), Y(y), r * k, 0, Math.PI * 2);
      g.fillStyle = g.shadowColor = color;
      g.globalAlpha = alpha;
      g.shadowBlur = r * k * 2;
      g.fill();
    }
  };
  const R = '#ff0000', G = '#00ff00', B = '#0000ff';
  // Channels along the clavicles, round the cradle and between the costal plates.
  stroke(curve(CLAVICLE.map(([x, y]) => [x, y - 0.075])), R, 0.012);
  stroke(curve(CRADLE.map(([x, y]) => [x * 1.24 + (x ? 0.03 : 0), y * 1.08])), R, 0.013);
  for (let i = 0; i < 4; i++) stroke(curve(costal(i).map(([x, y]) => [x, y + 0.115])), R, 0.009, 0.8 - i * 0.12);
  // Capillaries fan out of the cradle over the pectoral plates, forking as they thin.
  const r = rand(23);
  const branch = (x, y, angle, steps, width, alpha) => {
    const pts = [[x, y]];
    for (let i = 0; i < steps; i++) {
      angle += (r() - 0.5) * 0.7;
      x += Math.cos(angle) * 0.055; y += Math.sin(angle) * 0.055;
      pts.push([x, y]);
      if (i === Math.floor(steps * 0.45) && width > 0.004) branch(x, y, angle + (r() < 0.5 ? 0.7 : -0.7), Math.floor(steps * 0.6), width * 0.7, alpha * 0.7);
    }
    stroke(pts, R, width, alpha);
  };
  for (let i = 0; i < 7; i++) {
    const a = 1.15 - i * 0.36;
    branch(0.36 * Math.cos(a) + 0.02, 0.06 + 0.52 * Math.sin(a), a + (r() - 0.5) * 0.3, 9 + Math.floor(r() * 5), 0.007, 0.75);
  }
  // Photophores along the lames, the clavicle and the abdominal tendon.
  for (let i = 0; i < 3; i++) {
    const edge = curve([[0.95 + 0.2 * i, 0.6 - 0.2 * i], [1.5 + 0.12 * i, 0.4 - 0.22 * i], [1.98 + 0.08 * i, 0.26 - 0.26 * i]], 6);
    edge.forEach(([x, y], j) => dot(x, y, 0.011 - j * 0.0007, G, 0.9));
  }
  for (let i = 0; i < 6; i++) dot(0, -0.78 - i * 0.15, 0.012 - i * 0.001, G, 0.9);
  // Inscriptions: a short line on the gorget and one under each pectoral plate.
  const glyph = (cx, cy, scale, turn, n) => {
    const c = Math.cos(turn), s = Math.sin(turn), strokes = GLYPHS[n % GLYPHS.length];
    for (let i = 0; i < strokes.length; i += 2) {
      const [ax, ay] = strokes[i], [bx, by] = strokes[i + 1];
      stroke([[cx + (ax * c - ay * s) * scale, cy + (ax * s + ay * c) * scale], [cx + (bx * c - by * s) * scale, cy + (bx * s + by * c) * scale]], B, 0.006, 0.95);
    }
  };
  for (let i = 0; i < 4; i++) { const x = 0.085 + i * 0.075; glyph(x, 0.845 + 0.55 * x * x, 0.42, 0.25 * i, i * 3 + 1); }
  curve(SEAMS[0].map(([x, y]) => [x, y - 0.075]), 6).forEach(([x, y], i) => glyph(x, y, 0.5, 0.15 + i * 0.06, i * 2));
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.NoColorSpace;
  texture.anisotropy = 4;
  return texture;
}
