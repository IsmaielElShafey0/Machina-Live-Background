import * as THREE from 'three';
import { backdrop, NOISE } from '../../core/backdrop.js';
import { glowTexture } from '../../core/glow.js';

// Volcanic activity around the wyrm.
// - Two volcanoes on the far horizon smoulder all the time (glowing craters, faint lava rivers, lazy
//   smoke) and spit lava on strong kicks.
// - A hard beat (a kick that stands out from the ones before it, or a big hit out of a quieter
//   stretch) blows a lava vent in the valley beside the wyrm: a geyser of molten bombs shoots up past
//   its wings and rains back down, ash rolls up lit from below, the vent's light washes over the
//   wyrm, the volcano on that side erupts with it and the whole valley's lava flares. Sides alternate.
// Particles live in fixed pools: emission allocates nothing.

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const BASE = -2.5;            // valley floor (hellscape ground)
const Z = -26;                // in front of the basalt spires (-30), behind the ruined arcades (-16)
// [centre x, peak height, half base width, crater half width]
const VOLCANOES = [[-10.5, 5.4, 7.2, 0.8], [11.6, 4.7, 6.2, 0.7]];
// Lava vents in the valley pools beside the wyrm [x, z], behind the foreground rocks (z -7).
const VENTS = [[-6.3, -9.6], [6.5, -10.2]];
const COOLDOWN = 5;           // at least this long between big eruptions
const OVERDUE = 20;           // in steady loud music, a strong kick sets one off after this long anyway

// ------------------------------------------------------------------ the mountains

const MOUNTAIN = /* glsl */ `
uniform float uTime, uDim, uFlash;
uniform vec3 uHot, uDeep, uGold, uRock, uSky;
uniform vec4 uV0, uV1;        // centre x, peak, half base, crater half width
uniform vec2 uHeat;           // crater heat per volcano (flares on an eruption)
uniform vec2 uFlow;           // brightness of the lava rivers
uniform vec2 uReach;          // how far down the flanks the fresh lava has run (0..1)
varying vec3 vL;
${NOISE}
const float BASE = ${BASE.toFixed(1)};
float top(float x, vec4 v, float seed){
  float ax = abs(x - v.x);
  float u = clamp((ax - v.w) / max(v.z - v.w, 1e-3), 0., 1.);
  float h = (v.y - BASE) * pow(1. - u, 1.7);
  h -= (1. - smoothstep(v.w * .5, v.w * 1.25, ax)) * .38;              // the crater notch
  h += (fbm3(vec2(x * .7, seed)) - .5) * (.5 + 1.4 * u) + (vnoise(vec2(x * 3.1, seed)) - .5) * .18;
  return BASE + h;
}
// Lava rivers: a few meandering channels from the crater rim down each flank.
float rivers(vec2 p, vec4 v, float seed, float reach){
  float f = clamp((v.y - p.y) / max(v.y - BASE, 1e-3), 0., 1.);       // 0 at the crater, 1 at the base
  float g = 0.;
  for (int k = 0; k < 4; k++) {
    float fk = float(k), side = k == 0 || k == 2 ? -1. : 1.;
    float spread = .35 + .5 * h11(seed + fk * 3.1);
    float cx = v.x + side * (v.w * .7 + f * (v.z - v.w) * spread) + sin(f * 9. + fk * 2.3 + seed) * .45 * f;
    float w = .05 + f * .16;
    float len = min(reach, .45 + .55 * h11(seed + fk * 7.7));           // some rivers stop short
    float on = 1. - smoothstep(len - .06, len + .02, f);
    g = max(g, (1. - smoothstep(0., w, abs(p.x - cx))) * on * (1. - f * .55));
  }
  return g;
}
// One volcano, drawn over what is already in pre / cov (premultiplied).
void volcano(vec2 p, vec4 v, float heat, float flow, float reach, float seed, inout vec3 pre, inout float cov){
  // The sky around the crater glows with its heat (added light, no coverage).
  float dl = length((p - vec2(v.x, v.y + .6)) * vec2(.667, .909));
  pre += (uHot * .7 + uDeep * .3) * (heat + uFlash * .12) * (exp(-dl * .42) * .16 + exp(-dl * 1.6) * .35) * (1. - cov);
  float t = top(p.x, v, seed);
  float aa = max(fwidth(p.y) * 1.2, 1e-4);
  float c = 1. - smoothstep(t - aa, t + aa, p.y);
  if (c <= 0.) return;
  // Basalt flanks: dark, rim-lit at the silhouette, warmer near the crater, the sky on their ledges.
  float n = fbm3(p * vec2(1.2, 2.2) + seed);
  vec3 rock = uRock * (.35 + .7 * n) * (.75 + .5 * step(.5, fract(fbm3(p * .6 + seed) * 5.)));
  float edge = smoothstep(t - .5, t, p.y);
  float nearCrater = exp(-length((p - vec2(v.x, v.y)) * vec2(.385, .455)));
  rock += (uHot * .8 + uDeep * .2) * (edge * .12 * (.3 + heat + uFlash * .5) + nearCrater * .25 * (.2 + heat));
  rock += uSky * .25 * smoothstep(.45, .75, n) * (1. - nearCrater);
  // Lava rivers flowing down; the crust moves with the flow. They surge with the kick.
  float r = rivers(p, v, seed, reach);
  float crust = .55 + .45 * vnoise(vec2(p.x * 6., p.y * 2.5 + uTime * 1.3 + seed));
  vec3 lava = mix(uHot * 1.2 + uDeep * .2, uGold * 1.2, crust * .3) * crust;
  rock = mix(rock, lava * (.35 + flow + uFlash * .3), clamp(r * (.25 + flow * .9 + uFlash * .2), 0., 1.));
  // The crater itself: a churning lava lake just under the rim, crusted dark between its bright cells.
  float bowl = (1. - smoothstep(v.w * .2, v.w * 1.1, abs(p.x - v.x))) * smoothstep(v.y - 1.1, v.y - .2, p.y);
  float churn = fbm3(vec2(p.x * 3., p.y * 2. - uTime * .4 + seed));
  vec3 lake = mix(uDeep * .5 + uHot * .25, uHot * 1.2 + uGold * .2, smoothstep(.35, .75, churn)) * (.45 + heat * .6 + uFlash * .3);
  rock = mix(rock, lake, bowl * clamp(.5 + heat, 0., 1.));
  rock = mix(rock, uSky * .16 + uHot * .03, .3);                       // distance haze
  pre = rock * c + pre * (1. - c);
  cov = max(cov, c);
}
void main(){
  vec2 p = vL.xy;
  vec3 pre = vec3(0.); float cov = 0.;
  volcano(p, uV0, uHeat.x, uFlow.x, uReach.x, 3., pre, cov);
  volcano(p, uV1, uHeat.y, uFlow.y, uReach.y, 20.3, pre, cov);
  gl_FragColor = vec4(pre * uDim, cov);
}`;

// ------------------------------------------------------------------ particles

// Camera-facing quads stretched along their own motion on screen (lava bombs leave streaks).
const VERT = /* glsl */ `
  attribute vec2 corner;
  attribute vec3 iPos;
  attribute vec3 iVel;
  attribute vec4 iData;   // life (1 → 0), size, seed, stretch
  uniform float uGrow;
  varying vec2 vUv;
  varying float vLife;
  varying float vSeed;
  void main() {
    vLife = iData.x;
    vSeed = iData.z;
    vUv = corner + 0.5;
    if (iData.x <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
    vec4 mv = modelViewMatrix * vec4(iPos, 1.0);
    vec2 vv = (modelViewMatrix * vec4(iVel, 0.0)).xy;
    float speed = length(vv);
    vec2 dir = speed > 0.001 ? vv / speed : vec2(0.0, 1.0);
    vec2 across = vec2(dir.y, -dir.x);   // (across, dir) keeps the quad's winding front-facing
    float age = 1.0 - iData.x;
    float size = iData.y * (1.0 + age * uGrow);
    float stretch = 1.0 + clamp(speed * iData.w, 0.0, 3.0);
    mv.xy += dir * (corner.y * size * stretch) + across * (corner.x * size);
    gl_Position = projectionMatrix * mv;
  }
`;

const NOISE2 = /* glsl */ `
  float n21(vec2 p) { vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
  float vn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
    return mix(mix(n21(i), n21(i + vec2(1, 0)), f.x), mix(n21(i + vec2(0, 1)), n21(i + vec2(1, 1)), f.x), f.y); }
  float fb(vec2 p) { float v = 0., a = .5; for (int i = 0; i < 4; i++) { v += a * vn(p); p = p * 2.07 + vec2(3.1, 1.7); a *= .5; } return v; }
`;

// Molten blobs: a soft glowing droplet with a hot core, drawn stretched along its flight so it
// leaves a short streak; it cools from orange-gold to crimson and dims as it falls.
const LAVA_FRAG = /* glsl */ `
  uniform float uTime, uDim;
  uniform vec3 uCore, uHot, uMid, uCool;
  varying vec2 vUv;
  varying float vLife;
  varying float vSeed;
  void main() {
    if (vLife <= 0.0) discard;
    vec2 p = vUv - 0.5;
    // Head of the droplet near the leading end of the streak, tail fading behind it.
    float along = p.y - 0.18;
    float r = length(vec2(p.x * 2.2, along * (along > 0.0 ? 2.4 : 1.0)));
    float glow = 1.0 - smoothstep(0.2, 1.0, r);
    float core = exp(-r * r * 14.0);
    float heat = clamp(vLife * 1.15, 0.0, 1.0);
    vec3 hot = heat > 0.55 ? mix(uHot, uCore, (heat - 0.55) / 0.45) : mix(uCool, uHot, heat / 0.55);
    vec3 col = hot * core * 1.4 + mix(uCool, uMid, heat) * glow * 0.6;
    float a = (glow * 0.7 + core) * min(1.0, vLife * 6.0);
    if (a < 0.004) discard;
    gl_FragColor = vec4(col * uDim, min(1.0, a));
  }
`;

// Ash: billowing grey-black puffs, lit orange from below while they are young and near the vent.
const ASH_FRAG = /* glsl */ `
  uniform float uTime, uDim;
  uniform vec3 uColor, uGlow;
  varying vec2 vUv;
  varying float vLife;
  varying float vSeed;
  ${NOISE2}
  void main() {
    if (vLife <= 0.0) discard;
    vec2 p = vUv - 0.5;
    float n = fb(p * 2.4 + vec2(vSeed * 13.0, vSeed * 7.0 - uTime * 0.25));
    float r = length(p) + (n - 0.5) * 0.42;
    float cloud = 1.0 - smoothstep(0.2, 0.5, r);
    float env = smoothstep(0.0, 0.18, 1.0 - vLife) * smoothstep(0.0, 0.45, vLife);
    float under = smoothstep(0.1, -0.35, p.y) * pow(vLife, 3.0);   // the vent lights the underside
    vec3 col = uColor * (0.5 + 0.9 * n) + uGlow * under;
    gl_FragColor = vec4(col * uDim, cloud * env * 0.8);
  }
`;

function quadPool(count, fragmentShader, uniforms, blending, order) {
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('corner', new THREE.Float32BufferAttribute([-0.5, -0.5, 0.5, -0.5, 0.5, 0.5, -0.5, 0.5], 2));
  geo.setIndex([0, 1, 2, 0, 2, 3]);
  const p = {
    count, cursor: 0, live: 0,
    pos: new Float32Array(count * 3), vel: new Float32Array(count * 3), data: new Float32Array(count * 4),
    decay: new Float32Array(count), drag: new Float32Array(count), fall: new Float32Array(count),
  };
  geo.setAttribute('iPos', new THREE.InstancedBufferAttribute(p.pos, 3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('iVel', new THREE.InstancedBufferAttribute(p.vel, 3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('iData', new THREE.InstancedBufferAttribute(p.data, 4).setUsage(THREE.DynamicDrawUsage));
  geo.instanceCount = count;
  const mat = new THREE.ShaderMaterial({
    vertexShader: VERT, fragmentShader, uniforms,
    transparent: true, depthWrite: false, depthTest: true, blending, toneMapped: false, fog: false,
  });
  p.mesh = new THREE.Mesh(geo, mat);
  p.mesh.frustumCulled = false;
  p.mesh.renderOrder = order;
  p.attrs = [geo.attributes.iPos, geo.attributes.iVel, geo.attributes.iData];
  return p;
}

export class Eruptions {
  constructor(parent, quality = {}) {
    const q = Math.min(1, Math.max(0.5, (quality.dust ?? 2000) / 2000));
    this.q = q;
    this.u = {
      uTime: { value: 0 }, uDim: { value: 1 }, uFlash: { value: 0 },
      uHot: { value: new THREE.Color() }, uDeep: { value: new THREE.Color() }, uGold: { value: new THREE.Color() }, uRock: { value: new THREE.Color() }, uSky: { value: new THREE.Color() },
      uV0: { value: new THREE.Vector4(...VOLCANOES[0]) }, uV1: { value: new THREE.Vector4(...VOLCANOES[1]) },
      uHeat: { value: new THREE.Vector2() }, uFlow: { value: new THREE.Vector2() }, uReach: { value: new THREE.Vector2() },
    };
    // Drawn over the sky and the spires, under the ground and the ruined arcades in front.
    this.mountains = backdrop(MOUNTAIN, this.u, { size: [96, 26], center: [0, 6], z: Z, order: -39.6 });
    parent.add(this.mountains);

    const time = this.u.uTime, dim = this.u.uDim;
    this.lava = quadPool(Math.round(520 * q), LAVA_FRAG, {
      uTime: time, uDim: dim, uGrow: { value: -0.35 },
      uCore: { value: new THREE.Color() }, uHot: { value: new THREE.Color() }, uMid: { value: new THREE.Color() }, uCool: { value: new THREE.Color() },
    }, THREE.AdditiveBlending, -39.4);
    this.ash = quadPool(Math.round(110 * q), ASH_FRAG, {
      uTime: time, uDim: dim, uGrow: { value: 3.2 }, uColor: { value: new THREE.Color() }, uGlow: { value: new THREE.Color() },
    }, THREE.NormalBlending, -39.5);
    parent.add(this.ash.mesh, this.lava.mesh);
    // The valley vents get their own pools: they stand in front of the ruins, behind the rocks.
    this.ventLava = quadPool(Math.round(460 * q), LAVA_FRAG, this.lava.mesh.material.uniforms, THREE.AdditiveBlending, -37.5);
    this.ventLava.mesh.material.dispose(); this.ventLava.mesh.material = this.lava.mesh.material;
    this.ventAsh = quadPool(Math.round(90 * q), ASH_FRAG, this.ash.mesh.material.uniforms, THREE.NormalBlending, -37.6);
    this.ventAsh.mesh.material.dispose(); this.ventAsh.mesh.material = this.ash.mesh.material;
    parent.add(this.ventAsh.mesh, this.ventLava.mesh);
    this.vents = VENTS.map(([x, z]) => {
      const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, fog: false }));
      glow.position.set(x, BASE + 0.4, z); glow.renderOrder = -37.4; parent.add(glow);
      // The lava's light on the wyrm: low, in front and to the side, so it climbs the chest, the jaw
      // and the undersides of the wings. It never goes out, and an eruption on its side flares it.
      const light = new THREE.PointLight(0xff6a20, 0, 16, 1.6);
      light.position.set(Math.sign(x) * 3.6, -1.0, 1.8); parent.add(light);
      return { x, z, glow, light, burst: 0, heat: 0, acc: 0, ashAcc: 0 };
    });
    // A flash over each crater.
    this.flashes = VOLCANOES.map(([x, peak]) => {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, fog: false }));
      s.position.set(x, peak + 0.3, Z + 0.5); s.renderOrder = -39.3; parent.add(s);
      return s;
    });

    this.state = VOLCANOES.map(() => ({ heat: 0.25, flow: 0.18, reach: 0.35, burst: 0, small: 0, since: 99 }));
    this.turn = 0;
    this.since = 0;               // since the last big eruption (starts at 0: a warm-up)
    this.kickAvg = -1;
    this.lastSmall = -99;
    this.flash = 0;               // scene-wide flare on a big eruption (index.js feeds it to the valley lava)
    this.forceAt = -1;
    this._seed = 51721;
    this._o = new THREE.Vector3(); this._v = new THREE.Vector3();
  }

  _rand() { this._seed = (Math.imul(this._seed, 1664525) + 1013904223) >>> 0; return this._seed / 4294967296; }

  setPalette(p) {
    const g = (p.glow ?? 1) * (p.lavaGain ?? 1);
    const primary = new THREE.Color(p.lava ?? p.primary), secondary = new THREE.Color(p.lavaDeep ?? p.secondary), accent = new THREE.Color(p.accent);
    this.u.uHot.value.copy(primary).multiplyScalar(g);
    this.u.uDeep.value.copy(secondary).multiplyScalar(g);
    this.u.uGold.value.copy(accent).lerp(primary, 0.55).multiplyScalar(g);
    this.u.uRock.value.set(p.armor ?? '#3b252b').multiplyScalar(0.14);
    this.u.uSky.value.set(p.sky ?? '#1b5263');
    const l = this.lava.mesh.material.uniforms;
    // Molten colours from the palette: a gold-orange core, the flame colour, cooling to crimson.
    l.uCore.value.copy(primary).lerp(accent, 0.4).multiplyScalar(1.1 * g);
    l.uHot.value.copy(primary).multiplyScalar(0.95 * g);
    l.uMid.value.copy(primary).multiplyScalar(0.55).add(secondary.clone().multiplyScalar(0.25)).multiplyScalar(g);
    l.uCool.value.copy(secondary).multiplyScalar(0.45 * g);
    const a = this.ash.mesh.material.uniforms;
    a.uColor.value.copy(secondary).multiplyScalar(0.03).addScalar(0.018);
    a.uGlow.value.copy(primary).lerp(secondary, 0.3).multiplyScalar(0.3 * g);
    this.flashColor = primary.clone().lerp(accent, 0.2).multiplyScalar(g);
    for (const v of this.vents) v.light.color.copy(primary).lerp(accent, 0.2);
  }

  // Narrow (portrait) screens see less of the valley: bring the vents in so the geysers stay in frame.
  setView(view) {
    const cam = view.camera;
    const tanX = Math.tan(THREE.MathUtils.degToRad(cam.fov / 2)) * view.aspect;
    this.vents.forEach((v, i) => {
      const [x, z] = VENTS[i];
      const half = tanX * Math.max(1, cam.position.z - z);
      v.x = Math.sign(x) * Math.min(Math.abs(x), half * 0.8);
      v.glow.position.x = v.x;
    });
  }

  debug(flags) {
    this.disabled = flags.has('noerupt');
    for (const m of [this.lava.mesh, this.ash.mesh, this.ventLava.mesh, this.ventAsh.mesh, ...this.flashes, ...this.vents.map((v) => v.glow)]) m.visible = !this.disabled;
    if (flags.has('erupt')) this.forceAt = 2.4;   // snapshot review: a big eruption one second before --at=3.4
  }

  _spawn(p, x, y, z, vx, vy, vz, life, size, stretch, drag, fall) {
    const i = p.cursor; p.cursor = (i + 1) % p.count;
    p.pos[i * 3] = x; p.pos[i * 3 + 1] = y; p.pos[i * 3 + 2] = z;
    p.vel[i * 3] = vx; p.vel[i * 3 + 1] = vy; p.vel[i * 3 + 2] = vz;
    p.data[i * 4] = 1; p.data[i * 4 + 1] = size; p.data[i * 4 + 2] = this._rand(); p.data[i * 4 + 3] = stretch;
    p.decay[i] = 1 / life; p.drag[i] = drag; p.fall[i] = fall;
  }

  // One volcano blows: power 1 for a big eruption, ~0.25 for a spit on a strong kick.
  _erupt(i, power) {
    const [x, peak, , crater] = VOLCANOES[i], s = this.state[i];
    s.heat = Math.max(s.heat, 0.4 + power * 1.3);
    if (power > 0.6) { s.burst = 1.25; s.flow = 1; s.reach = Math.min(s.reach, 0.08); s.since = 0; }
    else s.small = 0.35;
    // The opening blast: a spray of bombs straight away; a big eruption keeps pumping (update()).
    const n = Math.round((power > 0.6 ? 90 : 10) * this.q);
    for (let k = 0; k < n; k++) this._bomb(x, peak, crater, power);
    const puffs = Math.round((power > 0.6 ? 10 : 2) * this.q);
    for (let k = 0; k < puffs; k++) this._puff(x, peak, crater, power);
  }

  _bomb(x, peak, crater, power) {
    const up = (power > 0.6 ? 9 : 5) + this._rand() * (power > 0.6 ? 6 : 3);
    const side = (this._rand() - 0.5) * 2;
    this._spawn(this.lava, x + side * crater * 0.6, peak - 0.3, Z + (this._rand() - 0.5) * 1.2,
      side * (1.5 + this._rand() * 4.5) * (0.5 + power * 0.5), up, (this._rand() - 0.5) * 1.2,
      1.3 + this._rand() * 1.1, (0.09 + this._rand() * 0.12) * (0.7 + power * 0.3), 0.16, 0.15, 12);
  }

  _puff(x, peak, crater, power) {
    this._spawn(this.ash, x + (this._rand() - 0.5) * crater * 1.5, peak + this._rand() * 0.6, Z - 0.3 + (this._rand() - 0.5) * 1.2,
      (this._rand() - 0.5) * 1.2 + 0.4, 2.6 + this._rand() * 2.6 * (0.4 + power), (this._rand() - 0.5) * 0.6,
      3.6 + this._rand() * 2.6, (0.9 + this._rand() * 0.6) * (0.6 + power * 0.4), 0, 0.55, -0.25);
  }

  // A vent blows: a geyser of lava bombs, ash, and a flash of light over the wyrm.
  _blowVent(i) {
    const v = this.vents[i];
    v.burst = 1.7; v.heat = 1.6;
    for (let k = 0; k < Math.round(55 * this.q); k++) this._ventBomb(v, 1);
    for (let k = 0; k < Math.round(30 * this.q); k++) this._ventJet(v, 1);
    for (let k = 0; k < Math.round(10 * this.q); k++) this._ventPuff(v);
  }

  _ventBomb(v, power) {
    const a = this._rand() * Math.PI * 2, r = this._rand();
    this._spawn(this.ventLava, v.x + Math.cos(a) * r * 0.35, BASE - 0.1, v.z + Math.sin(a) * r * 0.3,
      (this._rand() - 0.5) * 2.4 + Math.sign(v.x) * 0.5, (8 + this._rand() * 7) * (0.6 + 0.4 * power), (this._rand() - 0.5) * 1.2,
      1.2 + this._rand() * 0.9, 0.07 + this._rand() * 0.09, 0.16, 0.1, 12.5);
  }

  // The body of the geyser: big, fast-dying blobs packed close over the vent, so the fountain
  // reads as a thick column of molten rock with the droplets spraying out of it.
  _ventJet(v, power) {
    this._spawn(this.ventLava, v.x + (this._rand() - 0.5) * 0.4, BASE - 0.1, v.z + (this._rand() - 0.5) * 0.3,
      (this._rand() - 0.5) * 1.1 + Math.sign(v.x) * 0.3, (6.5 + this._rand() * 5) * (0.6 + 0.4 * power), (this._rand() - 0.5) * 0.5,
      0.5 + this._rand() * 0.45, 0.24 + this._rand() * 0.24, 0.1, 0.6, 9);
  }

  _ventPuff(v) {
    this._spawn(this.ventAsh, v.x + (this._rand() - 0.5) * 0.8, BASE + 0.3 + this._rand() * 0.6, v.z + (this._rand() - 0.5) * 0.6,
      Math.sign(v.x) * (0.3 + this._rand() * 0.6), 2.2 + this._rand() * 2.2, (this._rand() - 0.5) * 0.5,
      2.8 + this._rand() * 1.8, 1.0 + this._rand() * 0.7, 0, 0.6, -0.2);
  }

  _step(p, dt, turbulence, t) {
    let live = 0;
    for (let i = 0; i < p.count; i++) {
      const k = i * 4;
      if (p.data[k] <= 0) continue;
      const j = i * 3, f = Math.exp(-p.drag[i] * dt), sd = p.data[k + 2] * 40;
      p.vel[j] = p.vel[j] * f + Math.sin(t * 1.7 + sd) * turbulence * dt;
      p.vel[j + 1] = p.vel[j + 1] * f - p.fall[i] * dt;
      p.vel[j + 2] *= f;
      p.pos[j] += p.vel[j] * dt; p.pos[j + 1] += p.vel[j + 1] * dt; p.pos[j + 2] += p.vel[j + 2] * dt;
      p.data[k] = Math.max(0, p.data[k] - p.decay[i] * dt);
      if (p.pos[j + 1] < BASE) p.data[k] = 0;   // landed in the valley
      if (p.data[k] > 0) live++;
    }
    if (live || p.live) for (const a of p.attrs) a.needsUpdate = true;
    p.live = live;
  }

  update(dt, t, audio, perf) {
    if (!(dt > 0)) return;
    dt = Math.min(dt, 0.05);
    const flash = perf.kick ? perf.kick.flash : audio.beat;
    this.u.uTime.value = t;
    this.u.uDim.value = perf.dim;
    this.u.uFlash.value = flash;
    this.since += dt;

    // Hard beats set a volcano off; ordinary strong kicks make the other one spit.
    let big = false;
    if (this.forceAt >= 0 && t >= this.forceAt) { this.forceAt = -1; big = true; }
    if (perf.beatHit && perf.sleep < 0.3 && !this.disabled) {
      const hit = (audio.bass || 0) * 0.7 + (audio.level || 0) * 0.3;
      if (this.kickAvg < 0) this.kickAvg = hit;
      const hard = hit > Math.max(0.74, this.kickAvg + 0.13) || (hit > 0.7 && hit - (audio.energy || 0) > 0.42);
      const overdue = this.since > OVERDUE && hit > 0.7 && (audio.energy || 0) > 0.3;
      if ((hard || overdue) && this.since > COOLDOWN) big = true;
      else if (hit > 0.62 && t - this.lastSmall > 1.1) { this.lastSmall = t; this._erupt(1 - this.turn, 0.25); }
      this.kickAvg += (hit - this.kickAvg) * 0.18;
    }
    if (big) { this.since = 0; this._blowVent(this.turn); this._erupt(this.turn, 1); this.turn = 1 - this.turn; }

    this.flash = 0;
    for (let i = 0; i < this.state.length; i++) {
      const s = this.state[i], [x, peak, , crater] = VOLCANOES[i];
      s.since += dt;
      // A big eruption keeps pumping bombs and ash for a second or so.
      if (s.burst > 0) {
        const k = s.burst / 1.25;
        s.burstAcc = (s.burstAcc || 0) + dt * 150 * this.q * k;
        while (s.burstAcc >= 1) { s.burstAcc -= 1; this._bomb(x, peak, crater, 0.7 + 0.3 * k); }
        s.ashAcc = (s.ashAcc || 0) + dt * 16 * this.q * k;
        while (s.ashAcc >= 1) { s.ashAcc -= 1; this._puff(x, peak, crater, 1); }
        s.burst = Math.max(0, s.burst - dt);
      }
      // Fresh lava runs down the flanks over a few seconds and cools slowly; idle volcanoes smoulder.
      s.reach = Math.min(1, s.reach + dt * (s.since < 8 ? 0.22 : 0.02));
      s.flow += (0.18 - s.flow) * (1 - Math.exp(-dt * 0.12));
      s.heat += (0.22 + audio.bass * 0.08 - s.heat) * (1 - Math.exp(-dt * 1.4));
      const flare = Math.max(0, s.heat - 0.3);
      this.flash = Math.max(this.flash, s.since < 3 ? flare * 0.6 : 0);
      const fl = this.flashes[i];
      fl.visible = !this.disabled;
      fl.scale.setScalar(2.2 + flare * 5);
      if (this.flashColor) fl.material.color.copy(this.flashColor).multiplyScalar((0.12 + flash * 0.1 + flare * 0.55) * perf.dim);
      // An occasional lazy puff keeps the smoking vents alive between eruptions.
      if (this._rand() < dt * 0.35 * this.q) this._puff(x, peak, crater, 0.15);
    }
    for (const v of this.vents) {
      if (v.burst > 0) {
        const k = v.burst / 1.7;
        v.acc += dt * 190 * this.q * k;
        while (v.acc >= 1) { v.acc -= 1; this._ventBomb(v, 0.55 + 0.45 * k); }
        v.jetAcc = (v.jetAcc || 0) + dt * 140 * this.q * k;
        while (v.jetAcc >= 1) { v.jetAcc -= 1; this._ventJet(v, 0.5 + 0.5 * k); }
        v.ashAcc += dt * 24 * this.q * k;
        while (v.ashAcc >= 1) { v.ashAcc -= 1; this._ventPuff(v); }
        v.burst = Math.max(0, v.burst - dt);
      }
      v.heat += (0 - v.heat) * (1 - Math.exp(-dt * 1.6));
      const flick = 0.85 + 0.15 * Math.sin(t * 31 + v.x) * Math.sin(t * 19);
      v.glow.visible = !this.disabled;
      v.glow.scale.setScalar(1.2 + v.heat * 1.8 + flash * 0.3);
      if (this.flashColor) v.glow.material.color.copy(this.flashColor).multiplyScalar((0.05 + flash * 0.1 + v.heat * 0.42) * flick * perf.dim);
      const slow = 0.85 + 0.15 * Math.sin(t * 1.7 + v.x) * Math.sin(t * 0.9 + v.z);
      v.light.intensity = ((7 + audio.bass * 6 + flash * 9) * slow + (this.disabled ? 0 : v.heat * 26 * flick)) * perf.dim;
      this.flash = Math.max(this.flash, v.heat * 0.7);
    }
    this.u.uHeat.value.set(this.state[0].heat, this.state[1].heat);
    this.u.uFlow.value.set(this.state[0].flow, this.state[1].flow);
    this.u.uReach.value.set(this.state[0].reach, this.state[1].reach);
    this._step(this.lava, dt, 0.6, t);
    this._step(this.ash, dt, 0.5, t);
    this._step(this.ventLava, dt, 0.8, t);
    this._step(this.ventAsh, dt, 0.6, t);
  }
}
