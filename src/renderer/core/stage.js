import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { random } from './random.js';

// Shared "venue" every scene can use: light rig, neon reflection environment, the spectrum halo
// (bars + peak caps + rings + beat shockwaves), floating dust, sparks/embers and light shafts.
// Every block is configurable or can be switched off and replaced by a scene's own version.
//
//   const stage = new Stage(renderer, scene, quality, options);
//   stage.setPalette(palette);                 // { primary, secondary, accent, glow }
//   stage.setView(view); stage.setPixelScale(heightPx);   // pass your own calls on
//   stage.update(dt, t, audio, perf, anchors); // anchors: { head: Vector3, roll, emitters: Vector3[] }
//   stage.spawnSpark(origin, spread, up, speed, size, dir);
//
// Options (all optional; defaults are the Machina look). A colour is 'primary' | 'secondary' |
// 'accent' (follows the palette) or a fixed hex number / '#rrggbb' string.
//   background, fog: { color, density } | false
//   kick: a KickEnvelope the stage's light and halo flashes follow (default: perf.kick)
//   lights: each light is merged with its defaults on its own, so { key: { intensity: 80 } } is enough;
//           every one takes color and beat (how much a kick adds), and any can be false
//     hemi:  { sky, ground, intensity }
//     key:   { position, target, intensity, color, beat, angle, penumbra, distance, decay,
//              castShadow, shadow: { focus, radius, bias, normalBias, mapSize } }
//     rims:  { left, right, target, intensity, color: one colour or [left, right], beat, angle, penumbra, distance, decay }
//     under: { position, intensity, color, beat, distance, decay }
//     core:  { position, intensity, color, beat, distance, decay }
//     extra: [{ type: 'spot' | 'point' | 'dir', color, intensity, position, target, distance, decay,
//               angle, penumbra, beat, dim }] — more lights (stage.extra[i].light); dim: false keeps one lit in standby
//   env: { panels: [{ color, intensity, size: [w,h], position }], build(envScene, palette, THREE),
//          intensity, pulse } | false — reflections are captured once per palette and cached
//   halo: { radius, offset: [x,y,z] from the head anchor, bars, barWidth, length, arcs, follow, waves,
//           waveCount, waveLife, waveScale, waveThreshold, waveSoft, waveDepth,
//           gradient: [base, tip], mirror, taper, minPixels, flash } | false
//   dust: { count, area: { x: [a,b], y: [a,b], z: [a,b] }, clear: { x, z }, size, colors: [a, b],
//           bokeh, drift, focus: [x,y,z] } | false
//   sparks: { max, gravity, rate, burst, color, warm, ember, streak, gain } | false
//   beams: { positions: [[x,y,z], …], tilt, lean, intensity, colors: [c, …], wide: [[x,y,z], …],
//            style: 'club' | 'moon', radius, length, streaks, haze, flicker, fadeIn, soft, falloff } | false
//     (`wide` beams are shown only on screens wider than 2:1; call stage.setView(view) from setView)

const TAU = Math.PI * 2;
const damp = (a, b, lambda, dt) => a + (b - a) * (1 - Math.exp(-lambda * dt));
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const merge = (base, over) => (over === false ? false : { ...base, ...(over || {}) });
const ROLES = new Set(['primary', 'secondary', 'accent']);
const NO_ANCHORS = Object.freeze({});
const NO_EMITTERS = Object.freeze([]);
// Scratch objects for the per-frame code (nothing in update() allocates).
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _dir = new THREE.Vector3();

const DUST_VERT = /* glsl */ `
  attribute float aSeed;
  uniform float uTime;
  uniform float uBass;
  uniform float uScale;
  uniform vec3 uColorA;
  uniform vec3 uColorB;
  uniform vec2 uYRange;
  uniform vec4 uFill;   // x: sideways squeeze (tall screens), y/z: the height range the motes were scattered over, w: drift
  uniform vec4 uLens;   // xyz: what the camera is focused on (world), w: bokeh amount
  varying vec3 vColor;
  varying float vAlpha;
  varying float vBlur;
  void main() {
    vec3 p = position;
    float span = uYRange.y - uYRange.x;
    float speed = 0.05 + aSeed * 0.12;
    p.y = mod((p.y - uFill.y) / (uFill.z - uFill.y) * span + uTime * speed, span) + uYRange.x;
    p.x = p.x * uFill.x + sin(uTime * 0.21 + aSeed * 40.0) * 0.3;
    p.z += cos(uTime * 0.17 + aSeed * 23.0) * 0.3;
    // Slow curl: the motes ride big lazy eddies (a divergence-free field) instead of rising in lanes.
    vec2 e = p.xy * 0.42 + vec2(uTime * 0.045 + aSeed * 2.0, uTime * 0.031 - p.z * 0.3);
    p.xy += vec2(sin(e.x) * cos(e.y), -cos(e.x) * sin(e.y)) * 0.45 * uFill.w;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    float twinkle = 0.5 + 0.5 * sin(uTime * (0.8 + aSeed * 2.5) + aSeed * 90.0);
    // Depth of field: motes on the focus plane stay crisp points, the ones in front of it swell
    // into large faint discs and the far ones soften.
    float depth = max(-mv.z, 0.1);
    float focus = -(viewMatrix * vec4(uLens.xyz, 1.0)).z;
    float sharp = uScale * (0.35 + aSeed * aSeed * aSeed * 1.4) * (1.0 + uBass * 0.6) / depth;
    float away = (depth - focus) / depth;
    float blur = uScale * uLens.w * (away < 0.0 ? -away * 0.8 : away * 0.08);
    float size = min(sharp + blur, uScale * 0.8);
    gl_PointSize = size;
    vBlur = smoothstep(0.3, 0.8, blur / max(size, 1e-3));
    vColor = aSeed > 0.96 ? vec3(1.0) : mix(uColorA, uColorB, step(0.5, fract(aSeed * 7.0)));
    vAlpha = twinkle * (0.12 + uBass * 0.45) * smoothstep(uYRange.x, uYRange.x + 1.5, p.y) * smoothstep(uYRange.y, uYRange.y - 1.5, p.y)
      * sharp / max(size, 1e-3);
  }
`;
const DUST_FRAG = /* glsl */ `
  uniform float uDim;
  varying vec3 vColor;
  varying float vAlpha;
  varying float vBlur;
  void main() {
    float d = length(gl_PointCoord - 0.5) * 2.0;
    float point = smoothstep(1.0, 0.0, d);
    float disc = smoothstep(1.0, 0.82, d) * (0.5 + 0.5 * d * d);   // a lens disc: flat, with a slightly brighter rim
    gl_FragColor = vec4(vColor * mix(point * point, disc * 0.6, vBlur) * vAlpha * 1.6 * uDim, 1.0);
  }
`;

const SPARK_VERT = /* glsl */ `
  attribute float aLife;
  attribute float aSize;
  attribute vec3 aVel;
  uniform float uScale;
  uniform float uHalfH;   // half the render height, px
  uniform float uStreak;  // seconds of travel smeared into a streak
  uniform vec3 uColor;
  uniform vec4 uEmber;    // rgb: colour a dying spark cools to, a: 1 when set (else a deeper shade of uColor)
  varying vec3 vColor;
  varying float vLife;
  varying vec3 vStreak;   // xy: travel direction inside the point sprite, z: share of the sprite that is streak
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    float depth = max(-mv.z, 0.1);
    float size = uScale * aSize * (0.4 + aLife) / depth;
    vec2 smear = (modelViewMatrix * vec4(aVel, 0.0)).xy * (uStreak * projectionMatrix[1][1] * uHalfH / depth);
    float len = min(length(smear), size * 4.0);
    gl_PointSize = aLife > 0.0 ? size + len : 0.0;
    vStreak = vec3(len > 0.01 ? normalize(smear) * vec2(1.0, -1.0) : vec2(1.0, 0.0), len / max(size + len, 1e-3));
    vLife = aLife;
    // Life ramp: white-hot at birth, the spark colour through mid-life, a deep ember as it dies.
    float top = max(max(uColor.r, uColor.g), max(uColor.b, 1e-3));
    vec3 deep = mix(pow(uColor / top, vec3(3.0)) * top * 0.8, uEmber.rgb, uEmber.a);
    vColor = mix(deep, mix(uColor, vec3(1.0, 0.95, 0.85), smoothstep(0.75, 1.0, aLife)), smoothstep(0.0, 0.45, aLife));
  }
`;
const SPARK_FRAG = /* glsl */ `
  uniform float uDim;
  uniform float uGain;
  varying vec3 vColor;
  varying float vLife;
  varying vec3 vStreak;
  void main() {
    if (vLife <= 0.0) discard;
    vec2 p = gl_PointCoord - 0.5;
    float along = dot(p, vStreak.xy);
    float across = dot(p, vec2(-vStreak.y, vStreak.x));
    float head = 0.5 * (1.0 - vStreak.z);   // radius of the spark itself
    float tail = 0.5 * vStreak.z;           // half the length of its smear
    float d = length(vec2(max(abs(along) - tail, 0.0), across)) / max(head, 1e-3);
    float a = smoothstep(1.0, 0.0, d);
    a *= a;
    // the spark leads; its trail thins out behind it
    a *= mix(1.0, 0.3 + 0.7 * smoothstep(-tail, tail, along), step(1e-3, tail));
    gl_FragColor = vec4(vColor * a * vLife * uGain * uDim, 1.0);
  }
`;

// Light shafts are shaded as real volumes: each pixel integrates the view ray's path through the
// cone of light (analytic ray-cone chord), so the shaft has no faces, facets or hard silhouette.
const BEAM_VERT = /* glsl */ `
  varying vec3 vPos;    // point on the proxy mesh, beam space (lamp at the origin, light travels down -y)
  varying vec3 vEye;    // camera, beam space
  varying float vSeed;  // decorrelates the haze of neighbouring shafts
  void main() {
    vPos = position;
    vEye = (inverse(modelMatrix) * vec4(cameraPosition, 1.0)).xyz;
    vSeed = dot(modelMatrix[3].xyz, vec3(0.37, 0.11, 0.23));
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;
const BEAM_FRAG = /* glsl */ `
  uniform vec3 uColor;
  uniform float uIntensity;
  uniform float uTime;
  uniform vec3 uCone;   // x: radius gained per unit of length, y: radius at the lamp, z: length
  uniform vec4 uLook;   // x: god-ray streaks, y: drifting haze, z: flicker, w: share of the length the lamp end fades in over
  uniform vec2 uSoft;   // x: edge softness (power on the cross profile), y: falloff power along the shaft
  varying vec3 vPos;
  varying vec3 vEye;
  varying float vSeed;

  float hash(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
  float noise(vec3 x) {
    vec3 i = floor(x), f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(mix(hash(i), hash(i + vec3(1.0, 0.0, 0.0)), f.x), mix(hash(i + vec3(0.0, 1.0, 0.0)), hash(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
      mix(mix(hash(i + vec3(0.0, 0.0, 1.0)), hash(i + vec3(1.0, 0.0, 1.0)), f.x), mix(hash(i + vec3(0.0, 1.0, 1.0)), hash(i + vec3(1.0, 1.0, 1.0)), f.x), f.y),
      f.z);
  }

  void main() {
    vec3 rd = normalize(vPos - vEye);
    // Cone with its tip just above the lamp: solve where the view ray is inside it.
    vec3 co = vEye - vec3(0.0, uCone.y / uCone.x, 0.0);
    float k = 1.0 + uCone.x * uCone.x;
    float a = 1.0 - k * rd.y * rd.y;
    a = abs(a) < 1e-5 ? 1e-5 : a;
    float b = dot(co, rd) - k * co.y * rd.y;
    float c = dot(co, co) - k * co.y * co.y;
    float sq = sqrt(max(b * b - a * c, 0.0));
    float ta = (-b - sq) / a, tb = (-b + sq) / a;
    // a > 0: the ray crosses the cone sideways and is inside between the two hits. Otherwise it runs
    // steeper than the cone's wall and stays inside from one hit on.
    float tn = a > 0.0 ? ta : (rd.y < 0.0 ? ta : -1e5);
    float tf = a > 0.0 ? tb : (rd.y < 0.0 ? 1e5 : tb);
    // ...clipped to the lit length (lamp at y = 0, far end at y = -length) and to what lies ahead
    float iy = 1.0 / (abs(rd.y) < 1e-5 ? 1e-5 : rd.y);
    float s0 = -vEye.y * iy, s1 = (-uCone.z - vEye.y) * iy;
    tn = max(max(tn, min(s0, s1)), 0.0);
    tf = min(tf, max(s0, s1));
    float chord = max(tf - tn, 0.0);

    vec3 pm = vEye + rd * (tn + tf) * 0.5;
    float along = clamp(1.0 + pm.y / uCone.z, 0.0, 1.0);    // 1 at the lamp, 0 at the far end
    float radius = uCone.y - uCone.x * pm.y;
    float thick = min(chord / (2.0 * radius), 1.6);          // 1 = straight through the middle
    float lampFade = clamp((1.0 - along) / max(uLook.w, 1e-4), 0.0, 1.0);
    float fall = pow(along, uSoft.y) * smoothstep(0.0, 0.35, along) * lampFade * lampFade * (3.0 - 2.0 * lampFade);

    // Dust in the light, in cone space so it fans out with the shaft; streaks are fixed to the
    // light's direction, so they read as rays leaving the lamp.
    vec3 q = vec3(pm.xz / radius, -pm.y);
    float haze = 0.65 * noise(vec3(q.xy * 0.8, q.z * 0.9 - uTime * 0.16) + vSeed)
      + 0.35 * noise(vec3(q.xy * 2.4, q.z * 2.1 - uTime * 0.27) - vSeed);
    float rays = noise(vec3(q.xy * 2.6 + vSeed, uTime * 0.04));
    float tex = mix(1.0, 0.4 + haze * 1.2, uLook.y) * mix(1.0, 0.2 + rays * 1.6, uLook.x);
    float flicker = 1.0 - uLook.z * (0.5 + 0.5 * sin(uTime * 7.0 + vSeed * 9.0));
    // interleaved gradient noise breaks up banding in the long dark gradient
    float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    // both faces of the proxy draw (so the shaft survives a camera inside it), each adding half
    float v = 0.7 * uIntensity * pow(thick, uSoft.x) * fall * tex * flicker * (0.97 + 0.06 * ign);
    gl_FragColor = vec4(uColor * v, 1.0);
  }
`;
const BEAM_STYLES = {
  // concert spot: hot at the lamp, dusty, breathing
  club: { streaks: 0.3, haze: 0.5, flicker: 0.2, fadeIn: 0, soft: 3, falloff: 2 },
  // moonlight through a gap: soft-edged, streaked into god rays, even along its length, perfectly still
  moon: { streaks: 0.8, haze: 0.3, flicker: 0, fadeIn: 0.3, soft: 6, falloff: 1 },
};

// Spectrum bars: instance colours as before, plus a base-to-tip gradient (tips run hot), an
// optional dimmer stub mirrored toward the centre, an optional taper, and a minimum on-screen
// width so thin bars never shimmer between pixels (widened bars are dimmed by the same factor).
const BAR_VERT = /* glsl */ `
  uniform float uHalfH;   // half the render height, px
  uniform vec2 uWidth;    // x: bar width (world units), y: smallest width in px
  uniform float uTaper;   // 0 = straight sides, 1 = narrows to a point at the tip
  varying vec3 vColor;
  varying float vY;
  void main() {
    #ifdef USE_INSTANCING
      mat4 m = modelViewMatrix * instanceMatrix;
    #else
      mat4 m = modelViewMatrix;
    #endif
    vec4 mv = m * vec4(position, 1.0);
    float px = uWidth.x * length(m[0].xyz) * projectionMatrix[1][1] * uHalfH / max(-mv.z, 0.01);
    float grow = max(1.0, uWidth.y / max(px, 1e-3));
    float x = position.x * grow * (1.0 - uTaper * clamp(position.y, 0.0, 1.0));
    gl_Position = projectionMatrix * (m * vec4(x, position.y, position.z, 1.0));
    vY = position.y;
    vColor = vec3(1.0 / grow);
    #ifdef USE_INSTANCING_COLOR
      vColor *= instanceColor;
    #endif
  }
`;
const BAR_FRAG = /* glsl */ `
  uniform vec3 uTint;
  uniform vec3 uGrade;    // x: level at the base, y: level at the tip, z: length of the mirrored stub
  varying vec3 vColor;
  varying float vY;
  void main() {
    float g = vY >= 0.0 ? mix(uGrade.x, uGrade.y, vY) : uGrade.x * 0.55 * (1.0 + vY / max(uGrade.z, 1e-3));
    gl_FragColor = vec4(vColor * uTint * g, 1.0);
    #include <colorspace_fragment>
  }
`;

// Soft light a shockwave drags behind its bright leading edge.
const TRAIL_VERT = /* glsl */ `
  varying vec2 vP;
  void main() { vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
`;
const TRAIL_FRAG = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;
  uniform float uWidth;
  varying vec2 vP;
  void main() {
    float x = 1.0 - clamp((1.0 - length(vP)) / uWidth, 0.0, 1.0);   // 1 at the front, 0 at the inner edge
    gl_FragColor = vec4(uColor * (uOpacity * x * x * x), 1.0);
    #include <colorspace_fragment>
  }
`;
const TRAIL_WIDTH = 0.12;

const DEFAULTS = {
  background: 0x000000,
  fog: { color: 0x010103, density: 0.045 },
  lights: {
    hemi: { intensity: 0.35, ground: 0x000000 },
    key: {
      position: [-3.2, 5.2, 5.6], target: [0, 1.2, 0], intensity: 140, color: 0xdfe8ff, beat: 25,
      distance: 16, angle: 0.42, penumbra: 0.75, decay: 2,
      castShadow: true, shadow: { focus: 1, radius: 1, bias: -0.0004, normalBias: 0.02 },
    },
    rims: {
      left: [-3.6, 3.2, -3.6], right: [3.6, 3.2, -3.6], target: [0, 1.0, 0], intensity: 130,
      color: ['primary', 'secondary'], beat: 120, distance: 14, angle: 0.55, penumbra: 0.6, decay: 2,
    },
    under: { position: [0, -1.6, 2.6], intensity: 3, beat: 0, distance: 8, decay: 2 },
    core: { position: [0, -0.1, 1.1], intensity: 1, color: 'secondary', beat: 3, distance: 3.5, decay: 2 },
  },
  env: {
    panels: [
      { color: 'primary', intensity: 4, size: [1.2, 7], position: [-6, 1, -1] },
      { color: 'secondary', intensity: 4, size: [1.2, 7], position: [6, 1, -1] },
      { color: 0xffffff, intensity: 2.2, size: [7, 0.5], position: [0, 6, 2] },
      { color: 0x9fb4ff, intensity: 0.9, size: [3, 2], position: [-3, 2, 6] },
      { color: 'accent', intensity: 0.6, size: [6, 0.3], position: [0, -5, 3] },
      { color: 'primary', intensity: 1.2, size: [0.25, 4], position: [-2, 0, 6] },
      { color: 'secondary', intensity: 1.2, size: [0.25, 4], position: [2.5, 0, 6] },
    ],
    intensity: 0.9, pulse: 0,
  },
  halo: {
    radius: 1.5, offset: [0, 0.5, -1.7], bars: 192, barWidth: 0.017, length: 0.85, arcs: true, follow: 0.4, waves: true,
    waveCount: 8, waveLife: 1.1, waveScale: 1.25, waveThreshold: 0.55, waveSoft: 0.6, waveDepth: 0,
    gradient: [0.7, 1.35], mirror: 0, taper: 0, minPixels: 1.25, flash: 0.3,
  },
  dust: {
    count: 2000, area: { x: [-8, 8], y: [-4, 6], z: [-7, 2.5] }, clear: { x: 1.2, z: -0.5 }, size: 42, colors: ['primary', 'secondary'],
    bokeh: 1, drift: 1, focus: [0, 1.4, 0],
  },
  sparks: { max: 420, gravity: 2.2, rate: 1, burst: 7, color: 'accent', warm: 0.35, ember: null, streak: 0.04, gain: 2.2 },
  beams: {
    positions: [[-3.4, 6.5, -4.5], [3.4, 6.5, -4.5]], tilt: 0.42, lean: 0.12, intensity: 1, colors: ['primary', 'secondary'],
    style: 'club', radius: 1.5, length: 10,
  },
};

// Each light merges with its own defaults, so a scene can change one field of one light.
function mergeLights(over = {}) {
  const lights = { extra: over.extra || [] };
  for (const name of ['hemi', 'key', 'rims', 'under', 'core']) lights[name] = merge(DEFAULTS.lights[name], over[name]);
  if (lights.key) lights.key.shadow = { ...DEFAULTS.lights.key.shadow, ...(over.key && over.key.shadow) };
  return lights;
}

// A free ring; failing that, one that has all but faded. Never one that is still on screen.
function spareWave(waves) {
  let spare = null;
  for (let i = 0; i < waves.length; i++) {
    const w = waves[i];
    if (!w.mesh.visible) return w;
    if (w.t > 0.9 && (!spare || w.t > spare.t)) spare = w;
  }
  return spare;
}

export class Stage {
  constructor(renderer, scene, quality = {}, options = {}) {
    this.renderer = renderer;
    this.scene = scene;
    this.quality = quality;
    this.opts = {
      background: options.background ?? DEFAULTS.background,
      fog: merge(DEFAULTS.fog, options.fog),
      lights: mergeLights(options.lights),
      env: merge(DEFAULTS.env, options.env),
      halo: merge(DEFAULTS.halo, options.halo),
      dust: merge({ ...DEFAULTS.dust, count: quality.dust ?? DEFAULTS.dust.count }, options.dust),
      sparks: merge(DEFAULTS.sparks, options.sparks),
      beams: merge(DEFAULTS.beams, options.beams),
    };
    this.kick = options.kick || null;
    this.palette = { primary: new THREE.Color(), secondary: new THREE.Color(), accent: new THREE.Color() };
    // Private per-stage state, kept in one place so subclasses' own fields cannot collide with it.
    this._fx = { waveBeat: -1, burstBeat: -1, dirs: null, env: new Map(), envSet: NaN, envBase: 1, heightPx: 1080 };
    scene.background = new THREE.Color(this.opts.background);
    if (this.opts.fog) scene.fog = new THREE.FogExp2(this.opts.fog.color, this.opts.fog.density);

    this.pmrem = new THREE.PMREMGenerator(renderer);
    this._lights(quality.shadows, quality.shadowSize || 1024);
    if (this.opts.halo) this._halo(this.opts.halo);
    if (this.opts.dust) this._dust(this.opts.dust);
    if (this.opts.sparks) this._sparks(this.opts.sparks);
    if (this.opts.beams) this._beams(this.opts.beams);
    this._sparkAcc = 0;
    this._lastWave = 0;
    this._lastBurst = 0;
    this._v = new THREE.Vector3();
  }

  _role(c) {
    return ROLES.has(c) ? this.palette[c] : new THREE.Color(c);
  }

  // Flash level the stage's own lights follow, 0..1 like audio.beat: the shared kick envelope
  // (perf.kick, or the one passed as options.kick), so every light in a scene rises and falls
  // together. A scene may hand update() a perf-like object of its own without a kick envelope
  // (Oni does): the stage then follows audio.beat.
  _flash(audio, perf) {
    const kick = this.kick || perf.kick;
    return kick ? Math.min(1, kick.flash * 0.8) : audio.beat;
  }

  // ------------------------------------------------------------------ lights

  _lights(shadows, shadowSize) {
    const s = this.scene;
    const L = this.opts.lights;
    const hemi = L.hemi || { intensity: 0 };
    this.hemi = new THREE.HemisphereLight(0x223355, hemi.ground ?? 0x000000, hemi.intensity ?? 0.35);
    s.add(this.hemi);

    if (L.key) {
      const k = L.key;
      this.key = new THREE.SpotLight(0xdfe8ff, k.intensity, k.distance, k.angle, k.penumbra, k.decay);
      this.key.position.set(...k.position);
      this.key.target.position.set(...k.target);
      s.add(this.key, this.key.target);
      if (shadows && k.castShadow !== false) {
        const sh = k.shadow;
        const size = sh.mapSize || shadowSize;
        this.key.castShadow = true;
        this.key.shadow.mapSize.set(size, size);
        this.key.shadow.bias = sh.bias;
        this.key.shadow.normalBias = sh.normalBias;
        this.key.shadow.radius = sh.radius;
        this.key.shadow.focus = sh.focus;
        this.key.shadow.camera.near = 3;
        this.key.shadow.camera.far = 14;
      }
    }
    if (L.rims) {
      const r = L.rims;
      this.rimL = new THREE.SpotLight(0xffffff, r.intensity, r.distance, r.angle, r.penumbra, r.decay);
      this.rimL.position.set(...r.left);
      this.rimL.target.position.set(...r.target);
      this.rimR = new THREE.SpotLight(0xffffff, r.intensity, r.distance, r.angle, r.penumbra, r.decay);
      this.rimR.position.set(...r.right);
      this.rimR.target.position.set(...r.target);
      s.add(this.rimL, this.rimL.target, this.rimR, this.rimR.target);
    }
    if (L.under) {
      this.under = new THREE.PointLight(0xffffff, L.under.intensity, L.under.distance, L.under.decay);
      this.under.position.set(...L.under.position);
      s.add(this.under);
    }
    if (L.core) {
      this.coreLight = new THREE.PointLight(0xffffff, L.core.intensity, L.core.distance, L.core.decay);
      this.coreLight.position.set(...L.core.position);
      s.add(this.coreLight);
    }
    this.extra = L.extra.map((o) => {
      const light = o.type === 'spot' ? new THREE.SpotLight(0xffffff, 0, o.distance ?? 14, o.angle ?? 0.5, o.penumbra ?? 0.6, o.decay ?? 2)
        : o.type === 'dir' ? new THREE.DirectionalLight(0xffffff, 0)
          : new THREE.PointLight(0xffffff, 0, o.distance ?? 8, o.decay ?? 2);
      light.intensity = o.intensity ?? 1;
      light.position.set(...(o.position || [0, 3, 3]));
      s.add(light);
      if (light.target) {
        light.target.position.set(...(o.target || [0, 1.2, 0]));
        s.add(light.target);
      }
      return { light, color: o.color ?? 0xffffff, intensity: light.intensity, beat: o.beat ?? 0, dim: o.dim !== false };
    });
    this._lightColors(true);
  }

  // Fixed colours are set once, when the lights are built (a scene may repaint a light afterwards);
  // palette roles, and the stock palette mixes of lights without a colour, follow every palette.
  _lightColors(fixed) {
    const L = this.opts.lights;
    const paint = (light, color) => { if (light && color != null && ROLES.has(color) !== fixed) light.color.copy(this._role(color)); };
    if (L.key) paint(this.key, L.key.color);
    if (L.rims) {
      const c = L.rims.color;
      paint(this.rimL, Array.isArray(c) ? c[0] : c);
      paint(this.rimR, Array.isArray(c) ? c[1] : c);
    }
    if (L.under) paint(this.under, L.under.color);
    if (L.core) paint(this.coreLight, L.core.color);
    if (L.hemi) {
      paint(this.hemi, L.hemi.sky);
      if (ROLES.has(L.hemi.ground) && !fixed) this.hemi.groundColor.copy(this.palette[L.hemi.ground]);
    }
    for (const e of this.extra) paint(e.light, e.color);
    if (fixed) return;
    const { primary, secondary } = this.palette;
    if (this.under && L.under.color == null) this.under.color.copy(secondary).lerp(primary, 0.3);
    if (!L.hemi || L.hemi.sky == null) this.hemi.color.copy(primary).multiplyScalar(0.25).add(_c.set(0x101420));
  }

  // Dark room lit by a few neon panels → colored streaks in every glossy reflection. Rendering and
  // filtering it takes a few milliseconds, so each palette's capture is kept: settings messages
  // re-send the same palette all the time, and that must not hitch.
  _environment() {
    const e = this.opts.env;
    if (!e) return;
    const { primary: a, secondary: b, accent: c } = this.palette;
    const key = [a.r, a.g, a.b, b.r, b.g, b.b, c.r, c.g, c.b].map((v) => v.toFixed(3)).join();
    const cache = this._fx.env;
    let rt = cache.get(key);
    if (rt) cache.delete(key); // re-added below as the most recent
    else {
      const env = new THREE.Scene();
      env.background = new THREE.Color(0x000000);
      for (const p of e.panels || []) {
        const m = new THREE.Mesh(new THREE.PlaneGeometry(...p.size), new THREE.MeshBasicMaterial({
          color: this._role(p.color).clone().multiplyScalar(p.intensity), side: THREE.DoubleSide,
        }));
        m.position.set(...p.position);
        m.lookAt(0, 0, 0);
        env.add(m);
      }
      if (e.build) e.build(env, this.palette, THREE);
      rt = this.pmrem.fromScene(env, 0.035);
      env.traverse((o) => { if (o.isMesh) { o.geometry.dispose(); o.material.dispose(); } });
    }
    cache.set(key, rt);
    if (cache.size > 4) {
      const oldest = cache.keys().next().value;
      cache.get(oldest).dispose();
      cache.delete(oldest);
    }
    this.envRT = rt;
    this.scene.environment = rt.texture;
    this.scene.environmentIntensity = e.intensity ?? 0.9;
  }

  // ------------------------------------------------------------------ halo visualizer

  _halo(o) {
    const halo = (this.halo = new THREE.Group());
    halo.position.set(o.offset[0], 1.55 + o.offset[1], o.offset[2]);
    this.scene.add(halo);
    this.haloRadius = o.radius;
    this.barCount = o.bars;

    let barGeo = new THREE.BoxGeometry(o.barWidth, 1, 0.01).translate(0, 0.5, 0);
    if (o.mirror > 0) barGeo = mergeGeometries([barGeo, new THREE.BoxGeometry(o.barWidth, o.mirror, 0.01).translate(0, -o.mirror / 2, 0)]);
    const barMat = new THREE.ShaderMaterial({
      vertexShader: BAR_VERT, fragmentShader: BAR_FRAG, toneMapped: false, fog: false,
      uniforms: {
        uTint: { value: new THREE.Color(1, 1, 1) },
        uHalfH: { value: this._fx.heightPx / 2 },
        uWidth: { value: new THREE.Vector2(o.barWidth, o.minPixels) },
        uGrade: { value: new THREE.Vector3(o.gradient[0], o.gradient[1], o.mirror) },
        uTaper: { value: o.taper },
      },
    });
    barMat.color = barMat.uniforms.uTint.value; // tintable like the basic material it replaced
    this.bars = new THREE.InstancedMesh(barGeo, barMat, this.barCount);
    this.caps = new THREE.InstancedMesh(new THREE.BoxGeometry(o.barWidth * 1.75, 0.012, 0.01), new THREE.MeshBasicMaterial({ toneMapped: false, fog: false }), this.barCount);
    const c = new THREE.Color(1, 1, 1);
    for (let i = 0; i < this.barCount; i++) {
      this.bars.setColorAt(i, c);
      this.caps.setColorAt(i, c);
    }
    for (const mesh of [this.bars, this.caps]) {
      // Bars grow far past the bounds three would measure on the first frame.
      mesh.frustumCulled = false;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    }
    halo.add(this.bars, this.caps);

    const glowMat = (opacity = 1) => new THREE.MeshBasicMaterial({
      toneMapped: false, fog: false, transparent: opacity < 1, opacity, blending: THREE.AdditiveBlending, depthWrite: false,
    });
    const R = this.haloRadius;
    this.innerRing = new THREE.Mesh(new THREE.TorusGeometry(R - 0.05, 0.008, 6, 200), glowMat());
    halo.add(this.innerRing);

    // HUD arcs: dashed rings rotating at different speeds
    this.hud = [];
    if (o.arcs) {
      const arcs = (r, w, count, fill, seed) => {
        const parts = [];
        let s = seed;
        for (let i = 0; i < count; i++) {
          s = (s * 9301 + 49297) % 233280;
          const len = ((TAU / count) * fill) * (0.4 + (s / 233280) * 0.6);
          parts.push(new THREE.RingGeometry(r, r + w, Math.max(2, Math.ceil(len * 40)), 1, (i / count) * TAU, len));
        }
        return mergeGeometries(parts);
      };
      const k = R / 1.5;
      this.hud = [
        { mesh: new THREE.Mesh(arcs(2.45 * k, 0.012, 48, 0.55, 7), glowMat(0.5)), speed: 0.03 },
        { mesh: new THREE.Mesh(arcs(2.6 * k, 0.03, 6, 0.7, 3), glowMat(0.35)), speed: -0.05 },
        { mesh: new THREE.Mesh(arcs(1.32 * k, 0.02, 3, 0.8, 5), glowMat(0.6)), speed: 0.12 },
        { mesh: new THREE.Mesh(arcs(2.85 * k, 0.006, 120, 0.3, 11), glowMat(0.4)), speed: -0.015 },
      ];
      for (const h of this.hud) halo.add(h.mesh);
    }

    // Shockwave rings on strong kicks: a pool, so every kick gets a ring of its own.
    this.waves = [];
    if (o.waves) {
      const ring = new THREE.RingGeometry(0.985, 1, 160);
      const trail = o.waveSoft > 0 ? new THREE.RingGeometry(1 - TRAIL_WIDTH, 1, 160) : null;
      for (let i = 0; i < o.waveCount; i++) {
        const mat = glowMat(0);
        const m = new THREE.Mesh(ring, mat);
        m.visible = false;
        m.position.z = o.waveDepth;
        halo.add(m);
        this.waves.push({ mesh: m, t: 1, strength: 0 });
        if (!trail) continue;
        // The soft trail rides along as a child and copies the ring's colour and opacity when it is
        // drawn, so it follows whatever animates the ring. A scene that swaps the ring's geometry
        // or material has restyled it: its ring then stays exactly as that scene drew it.
        const u = { uColor: { value: new THREE.Color() }, uOpacity: { value: 0 }, uWidth: { value: TRAIL_WIDTH } };
        const glow = new THREE.Mesh(trail, new THREE.ShaderMaterial({
          vertexShader: TRAIL_VERT, fragmentShader: TRAIL_FRAG, uniforms: u,
          transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false, fog: false,
        }));
        glow.onBeforeRender = () => {
          const stock = m.material === mat && m.geometry === ring;
          if (!stock) glow.visible = false;
          u.uColor.value.copy(stock ? mat.color : _c.setRGB(0, 0, 0));
          u.uOpacity.value = mat.opacity * o.waveSoft * 0.5;
        };
        m.add(glow);
      }
    }
    this._waveIndex = 0;
  }

  // ------------------------------------------------------------------ dust

  _dust(o) {
    // The configured area covers a 16:9 frame; extra motes at the same density carry on past both
    // sides, so ultrawide screens are not empty at the edges.
    const { x, y, z } = o.area, wide = o.wide ?? 12;
    const base = o.count, count = base + Math.round(base * 2 * wide / (x[1] - x[0]));
    const pos = new Float32Array(count * 3);
    const seed = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      pos[i * 3] = i < base ? x[0] + random() * (x[1] - x[0])
        : random() < 0.5 ? x[0] - random() * wide : x[1] + random() * wide;
      pos[i * 3 + 1] = y[0] + random() * (y[1] - y[0]);
      pos[i * 3 + 2] = z[0] + random() * (z[1] - z[0]);
      // keep a clear pocket in front of the character's face
      if (o.clear && Math.abs(pos[i * 3]) < o.clear.x && pos[i * 3 + 2] > o.clear.z) pos[i * 3 + 2] -= 2.5;
      seed[i] = random();
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
    this.dustMat = new THREE.ShaderMaterial({
      vertexShader: DUST_VERT,
      fragmentShader: DUST_FRAG,
      uniforms: {
        uTime: { value: 0 }, uBass: { value: 0 }, uScale: { value: o.size }, uDim: { value: 1 },
        uColorA: { value: new THREE.Color() }, uColorB: { value: new THREE.Color() },
        uYRange: { value: new THREE.Vector2(y[0], y[1]) },
        uFill: { value: new THREE.Vector4(1, y[0], y[1], o.drift) },
        uLens: { value: new THREE.Vector4(...o.focus, o.bokeh) },
      },
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    this.dust = new THREE.Points(geo, this.dustMat);
    this.dust.frustumCulled = false;
    this.scene.add(this.dust);
  }

  // ------------------------------------------------------------------ sparks

  _sparks(o) {
    const n = (this.sparkCount = o.max);
    this.sparkPos = new Float32Array(n * 3);
    this.sparkVel = new Float32Array(n * 3);
    this.sparkLife = new Float32Array(n);
    this.sparkDecay = new Float32Array(n);
    this.sparkSize = new Float32Array(n);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.sparkPos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aLife', new THREE.BufferAttribute(this.sparkLife, 1).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aSize', new THREE.BufferAttribute(this.sparkSize, 1).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aVel', new THREE.BufferAttribute(this.sparkVel, 3).setUsage(THREE.DynamicDrawUsage));
    this.sparkMat = new THREE.ShaderMaterial({
      vertexShader: SPARK_VERT,
      fragmentShader: SPARK_FRAG,
      uniforms: {
        uScale: { value: 60 }, uColor: { value: new THREE.Color() }, uEmber: { value: new THREE.Vector4(0, 0, 0, 0) },
        uHalfH: { value: this._fx.heightPx / 2 }, uStreak: { value: o.streak }, uGain: { value: o.gain }, uDim: { value: 1 },
      },
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    this.sparks = new THREE.Points(geo, this.sparkMat);
    this.sparks.frustumCulled = false;
    this.scene.add(this.sparks);
    this._sparkCursor = 0;
  }

  // Public: emit one spark/ember from a world-space origin. It rises (`up` × `speed`) and drifts
  // back from the camera; pass `dir` (a Vector3) to throw it along that direction instead, with
  // `spread` as the scatter around it.
  spawnSpark(origin, spread = 0.12, up = 1, speed = 0.9, size = 0.8, dir = null) {
    if (!this.sparkCount) return;
    const i = this._sparkCursor, j = i * 3;
    this._sparkCursor = (i + 1) % this.sparkCount;
    this.sparkPos[j] = origin.x + (random() - 0.5) * 0.08;
    this.sparkPos[j + 1] = origin.y;
    this.sparkPos[j + 2] = origin.z + (random() - 0.5) * 0.08;
    const a = random() * TAU;
    const r = random() * spread;
    const v = up * (0.6 + random() * 0.8) * speed;
    if (dir) {
      this.sparkVel[j] = dir.x * v + Math.cos(a) * r;
      this.sparkVel[j + 1] = dir.y * v + (random() - 0.5) * r;
      this.sparkVel[j + 2] = dir.z * v + Math.sin(a) * r;
    } else {
      this.sparkVel[j] = Math.cos(a) * r;
      this.sparkVel[j + 1] = v;
      this.sparkVel[j + 2] = Math.sin(a) * r - 0.2;
    }
    // A burst leaves over a moment, not from one point: start each spark a little way along its
    // path, or a kick's sparks pile up into a single white blob.
    const lead = random() * 0.06;
    for (let k = 0; k < 3; k++) this.sparkPos[j + k] += this.sparkVel[j + k] * lead;
    this.sparkLife[i] = 1;
    this.sparkDecay[i] = 0.7 + random() * 1.3;
    this.sparkSize[i] = size * (0.5 + random());
  }

  // ------------------------------------------------------------------ light shafts

  _beams(o) {
    this.beams = [];
    const look = { ...(BEAM_STYLES[o.style] || BEAM_STYLES.club), ...o };
    const lamp = 0.04;
    // Proxy cone for the volume shader; the lit cone is drawn a hair inside it so the light is
    // already zero where the mesh's facets end.
    const geo = new THREE.CylinderGeometry(lamp, o.radius, o.length, 40, 1, true).translate(0, -o.length / 2, 0);
    const cone = new THREE.Vector3((o.radius * 0.985 - lamp) / o.length, lamp, o.length);
    o.positions.concat(o.wide || []).forEach((pos, i) => {
      const side = pos[0] < 0 ? -1 : 1;
      const mat = new THREE.ShaderMaterial({
        vertexShader: BEAM_VERT,
        fragmentShader: BEAM_FRAG,
        uniforms: {
          uColor: { value: new THREE.Color() }, uIntensity: { value: 0.12 }, uTime: { value: 0 },
          uCone: { value: cone },
          uLook: { value: new THREE.Vector4(look.streaks, look.haze, look.flicker, look.fadeIn) },
          uSoft: { value: new THREE.Vector2(look.soft, look.falloff) },
        },
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      });
      const m = new THREE.Mesh(geo, mat);
      m.position.set(...pos);
      m.rotation.z = side * o.tilt;
      m.rotation.x = o.lean;
      m.frustumCulled = false;
      this.scene.add(m);
      const wide = i >= o.positions.length;
      if (wide) m.visible = false;
      this.beams.push({ mesh: m, mat, role: o.colors[i % o.colors.length], wide, home: pos, moved: false });
    });
  }

  // Screen shape (see main.js frameCamera): extra beams light up the sides of wide screens. A
  // portrait screen pulls the camera back and up, so the frame narrows and grows upward: the dust
  // volume and the lamps follow it, or the top of the picture would be empty.
  setView(view) {
    const cam = view.camera;
    const tall = !!cam && (view.fit ?? 1) > 1.001;
    let tan = 0, rise = 0, cy = 0, cz = 0;
    if (tall) {
      tan = Math.tan(THREE.MathUtils.degToRad(cam.fov / 2));
      // slope of the frame's top edge, from where the camera points
      rise = Math.tan(Math.asin(clamp(_dir.set(0, 0, -1).applyQuaternion(cam.quaternion).y, -1, 1)) + Math.atan(tan));
      cy = cam.position.y;
      cz = cam.position.z;
    }
    if (this.dustMat) {
      const { x, y, z } = this.opts.dust.area, u = this.dustMat.uniforms;
      u.uYRange.value.y = tall ? Math.max(y[1], cy + (cz - z[0]) * rise + 0.5) : y[1];
      // the side fill is off screen now: squeeze the cloud so the narrow frame keeps its density
      u.uFill.value.x = tall ? clamp(((cz - z[0]) * tan * view.aspect + 0.6) / Math.max(-x[0], x[1]), 0.3, 1) : 1;
    }
    for (const b of this.beams || []) {
      if (b.wide) { b.mesh.visible = view.aspect > 2.05 && !this._noBeams; continue; }
      if (!tall && !b.moved) continue;
      const [hx, hy, hz] = b.home;
      b.mesh.position.x = tall ? Math.sign(hx) * Math.min(Math.abs(hx), (cz - hz) * tan * view.aspect * 0.25) : hx;
      b.mesh.position.y = tall ? Math.max(hy, cy + (cz - hz) * rise + 1.2) : hy;
      b.moved = tall;
    }
  }

  // ------------------------------------------------------------------ palette + update

  setPalette(p) {
    const g = p.glow ?? 1;
    this.palette.primary.set(p.primary).multiplyScalar(g);
    this.palette.secondary.set(p.secondary).multiplyScalar(g);
    this.palette.accent.set(p.accent).multiplyScalar(g);
    this._lightColors(false);
    if (this.dustMat) {
      const [a, b] = this.opts.dust.colors;
      this.dustMat.uniforms.uColorA.value.copy(this._role(a));
      this.dustMat.uniforms.uColorB.value.copy(this._role(b));
    }
    if (this.sparkMat) {
      const o = this.opts.sparks, u = this.sparkMat.uniforms;
      u.uColor.value.copy(this._role(o.color)).lerp(_c.setRGB(1, 0.4, 0.1), o.warm);
      if (o.ember != null) { const e = this._role(o.ember); u.uEmber.value.set(e.r, e.g, e.b, 1); }
    }
    for (const b of this.beams || []) b.mat.uniforms.uColor.value.copy(this._role(b.role));
    this._environment();
  }

  setPixelScale(heightPx) {
    // Point sizes are in pixels; keep them proportional to the render height.
    const s = heightPx / 1080;
    this._fx.heightPx = heightPx;
    if (this.dustMat) this.dustMat.uniforms.uScale.value = this.opts.dust.size * s;
    if (this.sparkMat) {
      this.sparkMat.uniforms.uScale.value = 80 * s;
      if (this.sparkMat.uniforms.uHalfH) this.sparkMat.uniforms.uHalfH.value = heightPx / 2;
    }
    const bar = this.bars && this.bars.material.uniforms;
    if (bar && bar.uHalfH) bar.uHalfH.value = heightPx / 2;
  }

  update(dt, t, audio, perf, anchors = NO_ANCHORS) {
    const dim = perf.dim;
    const L = this.opts.lights;
    const beat = this._flash(audio, perf);

    // lights breathe with the music
    if (this.rimL) {
      const k = L.rims.intensity / 130;
      this.rimL.intensity = (130 + audio.mid * 90 + beat * L.rims.beat) * dim * k;
      this.rimR.intensity = (130 + audio.bass * 110 + beat * L.rims.beat) * dim * k;
    }
    if (this.coreLight) this.coreLight.intensity = (L.core.intensity + audio.bass * 4 + beat * L.core.beat) * dim;
    if (this.under) this.under.intensity = (L.under.intensity + audio.level * 5 + beat * L.under.beat) * dim;
    // the key only eases down in standby: it is what keeps the character readable
    if (this.key) this.key.intensity = (L.key.intensity + beat * L.key.beat) * (0.45 + 0.55 * dim);
    for (let i = 0; i < this.extra.length; i++) {
      const e = this.extra[i];
      e.light.intensity = (e.intensity + beat * e.beat) * (e.dim ? dim : 1);
    }
    const pulse = this.opts.env && this.opts.env.pulse;
    if (pulse) {
      // Scenes set scene.environmentIntensity themselves after setPalette: pulse around whatever is
      // there, and pick up a new value whenever someone else has written one.
      const f = this._fx, s = this.scene;
      if (s.environmentIntensity !== f.envSet) f.envBase = s.environmentIntensity;
      f.envSet = s.environmentIntensity = f.envBase * (1 + beat * pulse);
    }

    if (this.halo) this._updateHalo(dt, t, audio, perf, anchors);

    if (this.dustMat) {
      const u = this.dustMat.uniforms;
      u.uTime.value = t;
      u.uBass.value = (audio.bass * 0.7 + beat * 0.5) * dim;
      if (u.uDim) u.uDim.value = dim;
      // the camera is focused on the performer: motes around the head are the sharp ones
      if (anchors.head && u.uLens) { const f = u.uLens.value; f.x = anchors.head.x; f.y = anchors.head.y; f.z = anchors.head.z; }
    }

    if (this.sparkCount) this._updateSparks(dt, t, audio, perf, anchors.emitters || NO_EMITTERS);

    if (this.beams) {
      const level = (0.1 + audio.level * 0.12 + beat * 0.08) * dim * this.opts.beams.intensity;
      for (let i = 0; i < this.beams.length; i++) {
        const u = this.beams[i].mat.uniforms;
        u.uTime.value = t;
        u.uIntensity.value = level;
      }
    }
  }

  _updateHalo(dt, t, audio, perf, anchors) {
    const o = this.opts.halo, f = this._fx;
    const dim = perf.dim;
    const { primary, secondary } = this.palette;
    const beat = this._flash(audio, perf);
    // low frequencies at the crown, mirrored left/right
    const spec = audio.spectrum;
    const peaks = audio.peaks;
    const n = this.barCount, half = n / 2;
    const R = this.haloRadius;
    if (!f.dirs || f.dirs.length !== n * 2) {
      // each bar's direction never changes: work the angles out once
      f.dirs = new Float32Array(n * 2);
      for (let i = 0; i < n; i++) {
        const ang = Math.PI / 2 - (i < half ? 1 : -1) * ((i % half + 0.5) / half) * Math.PI;
        f.dirs[i * 2] = Math.cos(ang);
        f.dirs[i * 2 + 1] = Math.sin(ang);
      }
    }
    const dirs = f.dirs, calm = 1 - audio.level, flash = beat * o.flash;
    for (let i = 0; i < n; i++) {
      const k = i % half;
      const bin = Math.min(spec.length - 1, Math.floor((k / half) * spec.length));
      const v = spec[bin];
      const cs = dirs[i * 2], sn = dirs[i * 2 + 1];
      const idle = 0.02 + 0.015 * Math.sin(t * 2 + k * 0.4) * calm;
      const len = (idle + v * o.length) * dim;
      // rotation (bar pointing outward), length and position written straight into the matrix
      _m.set(sn, cs * len, 0, cs * R, -cs, sn * len, 0, sn * R, 0, 0, 1, 0, 0, 0, 0, 1);
      this.bars.setMatrixAt(i, _m);
      _c.copy(primary).lerp(secondary, k / half).multiplyScalar((0.32 + v * 1.5 + flash) * dim);
      this.bars.setColorAt(i, _c);

      const pk = R + (idle + peaks[bin] * o.length) * dim + 0.03;
      _m.set(sn, cs, 0, cs * pk, -cs, sn, 0, sn * pk, 0, 0, 1, 0, 0, 0, 0, 1);
      this.caps.setMatrixAt(i, _m);
      _c.setRGB(1, 1, 1).lerp(primary, 0.3).multiplyScalar((0.35 + peaks[bin] * 1.3) * dim);
      this.caps.setColorAt(i, _c);
    }
    this.bars.instanceMatrix.needsUpdate = true;
    this.bars.instanceColor.needsUpdate = true;
    this.caps.instanceMatrix.needsUpdate = true;
    this.caps.instanceColor.needsUpdate = true;

    // the halo follows the head a little, for parallax
    if (anchors.head) {
      this.halo.position.x = damp(this.halo.position.x, anchors.head.x * o.follow + o.offset[0], 3, dt);
      this.halo.position.y = damp(this.halo.position.y, anchors.head.y + o.offset[1], 3, dt);
    }
    this.halo.rotation.z = damp(this.halo.rotation.z, (anchors.roll ?? perf.roll) * 0.6, 3, dt);

    // the ring answers the voice as well as the drums (kick.vox: how wide the mouth is open)
    const kick = this.kick || perf.kick;
    const vox = kick ? kick.vox : 0;
    this.innerRing.material.color.copy(primary).multiplyScalar((0.6 + audio.bass * 1.0 + beat * 1.0 + vox * 0.5) * dim);
    this.innerRing.scale.setScalar(1 + beat * 0.02);
    for (let i = 0; i < this.hud.length; i++) {
      const h = this.hud[i];
      h.mesh.rotation.z += dt * h.speed * (1 + audio.energy * 3);
      h.mesh.material.color.copy(primary).lerp(secondary, 0.35).multiplyScalar((0.4 + audio.high * 0.6 + beat * 0.25) * dim);
    }

    // Shockwaves on strong kicks. Kicks are counted, not read off audio.beat (a threshold on a
    // decaying level misses them on slow frames), and a ring that is still visible is never restarted.
    const count = audio.beatCount || 0;
    const kicked = f.waveBeat !== -1 && count !== f.waveBeat;
    f.waveBeat = count;
    if (kicked && this.waves.length && t - this._lastWave > 0.2 && audio.bass > o.waveThreshold && perf.sleep < 0.5) {
      const w = spareWave(this.waves);
      if (w) {
        this._lastWave = t;
        this._waveIndex++;
        w.t = 0;
        w.mesh.visible = true;
        w.strength = 0.5 + audio.bass * 0.8;
      }
    }
    for (let i = 0; i < this.waves.length; i++) {
      const w = this.waves[i];
      if (!w.mesh.visible) continue;
      w.t += dt / o.waveLife;
      if (w.t >= 1) { w.mesh.visible = false; continue; }
      const fade = (1 - w.t) ** 3;
      w.mesh.scale.setScalar(R * (1 + (1 - fade) * o.waveScale));
      w.mesh.material.opacity = fade * w.strength * dim;
      w.mesh.material.color.copy(secondary).lerp(primary, w.t).multiplyScalar(1.6);
    }
  }

  _updateSparks(dt, t, audio, perf, emitters) {
    const o = this.opts.sparks, f = this._fx;
    const count = audio.beatCount || 0;
    const kicked = f.burstBeat !== -1 && count !== f.burstBeat;
    f.burstBeat = count;
    if (emitters.length) {
      // continuous embers, bursts on kicks
      this._sparkAcc += dt * (2 + audio.energy * 30) * perf.dim * o.rate;
      while (this._sparkAcc > 1) {
        this._sparkAcc -= 1;
        this.spawnSpark(emitters[Math.floor(random() * emitters.length)], 0.12, 1, 0.9, 0.8);
      }
      if (kicked && audio.bass > 0.6 && t - this._lastBurst > 0.2) {
        this._lastBurst = t;
        for (let e = 0; e < emitters.length; e++) for (let k = 0; k < o.burst; k++) this.spawnSpark(emitters[e], 0.5, 1, 2.2, 0.9);
      }
    }
    for (let i = 0; i < this.sparkCount; i++) {
      if (this.sparkLife[i] <= 0) continue;
      const j = i * 3;
      this.sparkVel[j + 1] -= o.gravity * dt;
      this.sparkVel[j] *= 1 - dt * 0.6;
      this.sparkVel[j + 2] *= 1 - dt * 0.6;
      this.sparkPos[j] += this.sparkVel[j] * dt;
      this.sparkPos[j + 1] += this.sparkVel[j + 1] * dt;
      this.sparkPos[j + 2] += this.sparkVel[j + 2] * dt;
      this.sparkLife[i] = Math.max(0, this.sparkLife[i] - dt * this.sparkDecay[i]);
    }
    const attr = this.sparks.geometry.attributes;
    attr.position.needsUpdate = true;
    attr.aLife.needsUpdate = true;
    attr.aSize.needsUpdate = true;
    if (attr.aVel) attr.aVel.needsUpdate = true;
    if (this.sparkMat.uniforms.uDim) this.sparkMat.uniforms.uDim.value = perf.dim;
  }
}
