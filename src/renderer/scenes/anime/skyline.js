import * as THREE from 'three';
import { mergeStatic } from '../../core/geometry.js';
import { glowSprite } from '../../core/glow.js';

// Night sky and a procedural neon skyline. Buildings, windows, signs, bridges and the river
// reflection are evaluated per pixel in world units, so the city stays crisp at any resolution
// and costs one draw call per depth layer. Every light group answers the music:
//   gain.x  primary windows/signs  (kick + bass)
//   gain.y  secondary windows      (vocal + highs)
//   gain.z  warm windows           (steady, small kick lift)
//   waves   rings of light that run outward from Aiko across the city on each kick
//   flash   extra windows flick on, signs and searchlights flare

const VERT = /* glsl */ `
varying vec3 vL;
void main(){ vL = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

export const NOISE = /* glsl */ `
float h11(float p){ p = fract(p * .1031); p *= p + 33.33; p *= p + p; return fract(p); }
float h21(vec2 p){ vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y); }
float fbm(vec2 p){ float v = 0., a = .5; for (int i = 0; i < 5; i++) { v += a * vnoise(p); p = p * 2.03 + vec2(1.7, 9.2); a *= .5; } return v; }
`;

const SKY_FRAG = /* glsl */ `
uniform float uTime, uDim, uFlash, uHigh, uGlow;
uniform vec3 uPri, uSec;
varying vec3 vL;
${NOISE}
float shaft(vec2 p, vec2 o, float ang, float spread){
  vec2 d = vec2(sin(ang), cos(ang)), q = p - o;
  float along = dot(q, d), across = abs(q.x * d.y - q.y * d.x), w = .2 + along * spread;
  return step(0., along) * exp(-across * across / (w * w)) * exp(-along * .045) * smoothstep(0., 4., along);
}
void main(){
  vec2 p = vL.xy;
  float hz = clamp((p.y + 1.) / 17., 0., 1.);
  vec3 col = mix(vec3(.060, .022, .085), vec3(.016, .010, .040), smoothstep(0., .35, hz));
  col = mix(col, vec3(.003, .003, .011), smoothstep(.3, 1., hz));
  vec3 tint = mix(uSec, uPri, smoothstep(-22., 22., p.x));
  col += tint * .075 * exp(-max(p.y + .5, 0.) * .30) * uGlow;
  // Drifting cloud banks, lit from below by the city.
  vec2 cp = vec2(p.x * .06 + uTime * .004, p.y * .15);
  float c = fbm(cp);
  float cl = smoothstep(.47, .78, c) * smoothstep(-1., 3., p.y) * (1. - smoothstep(11., 17., p.y));
  float lit = clamp((c - fbm(cp + vec2(.015, -.07))) * 7. + .45, 0., 1.);
  vec3 cloud = mix(vec3(.010, .008, .024), vec3(.045, .022, .07) + tint * .10 * uGlow, lit * exp(-max(p.y, 0.) * .11));
  col = mix(col, cloud, cl * .92);
  // Stars twinkle harder with the highs.
  vec2 sg = p * 3.; vec2 si = floor(sg); float sh = h21(si);
  if (sh > .972) {
    vec2 sp = fract(sg) - .5 - (vec2(h21(si + 3.1), h21(si + 7.7)) - .5) * .6;
    float tw = .55 + .45 * sin(uTime * (1. + sh * 4.) + sh * 80.);
    col += vec3(.75, .8, 1.) * exp(-dot(sp, sp) * 80.) * (sh - .972) * 32. * tw * (1. + uHigh * 1.2) * smoothstep(1., 6., p.y) * (1. - cl);
  }
  // Searchlights sweeping up from the skyline; they flare on every kick.
  float s1 = shaft(p, vec2(-17., -1.), -.40 + sin(uTime * .17) * .22, .05);
  float s2 = shaft(p, vec2(-5., -1.), .22 + sin(uTime * .23 + 2.) * .2, .03);
  float s3 = shaft(p, vec2(15., -1.), .36 + sin(uTime * .19 + 4.) * .25, .05);
  col += (uSec * (s1 + s2 * .6) + uPri * s3) * .065 * (1. + uFlash * 2.4) * uGlow;
  gl_FragColor = vec4(col * uDim, 1.);
}`;

const CITY_FRAG = /* glsl */ `
uniform float uTime, uDim, uFlash, uSeed, uBaseY, uWaterY, uWaterMode, uCell, uHMin, uHMax, uClear, uOcc, uHaze, uMist, uSigns, uRows;
uniform vec2 uWin;
uniform vec4 uCluster, uWaves;
uniform vec3 uPri, uSec, uWarm, uTone, uHazeCol, uGain;
uniform float uSpec[16];
varying vec3 vL;
${NOISE}
float envelope(float x){
  return smoothstep(uClear, uClear + 2.5, abs(x)) *
    (.5 + .55 * exp(-pow((x - uCluster.x) / uCluster.y, 2.)) + .6 * exp(-pow((x - uCluster.z) / uCluster.w, 2.)));
}
float waveGain(float x){
  float ax = abs(x);
  return uWaves.y * exp(-pow((ax - uWaves.x) / 2.4, 2.)) + uWaves.w * exp(-pow((ax - uWaves.z) / 2.4, 2.));
}
// One row of buildings: coverage, plus id / left edge / width / roof height.
float building(float x, float y, float cell, float seed, float hs, out float id, out float x0, out float w, out float top){
  float i = floor(x / cell);
  id = i + seed;
  float r1 = h11(id * 1.31 + .7), r2 = h11(id * 2.17 + 1.3), r3 = h11(id * 3.73 + 2.9), r4 = h11(id * 5.11 + .3);
  x0 = (i + .03 + r2 * .2) * cell;
  float x1 = (i + .8 + r3 * .2) * cell;
  w = x1 - x0;
  top = uBaseY + (uHMin + (uHMax - uHMin) * r1 * r1) * envelope((i + .5) * cell) * hs;
  if (h11(id * 13.7) > uOcc) top = uBaseY - 1.;
  float a = x0, b = x1, t = top;
  if (r4 > .55) {
    float tier = top - (top - uBaseY) * (.1 + .16 * h11(id * 6.3));
    if (y > tier) { float ins = w * (.12 + .14 * h11(id * 7.9)); a += ins; b -= ins; }
  }
  if (r4 < .14) t -= (x - x0) * .35;
  else if (r4 < .26) t -= abs((x - x0) / w - .5) * w * .5;
  float aa = fwidth(x) * .75;
  return smoothstep(a - aa, a + aa, x) * (1. - smoothstep(b - aa, b + aa, x)) * (1. - smoothstep(t - aa, t + aa, y));
}
vec3 shade(float id, float x0, float w, float top, float x, float y, float extraHaze){
  float lx = x - x0, ly = y - uBaseY, H = top - uBaseY;
  float fx = fwidth(x);
  vec3 col = uTone * (.55 + .55 * h11(id * 12.1)) * (.8 + .4 * smoothstep(uBaseY, top, y));
  col *= .9 + .2 * step(.5, fract(lx / (w * (.18 + .1 * h11(id * 21.7)))));
  col += uSec * .12 * smoothstep(fx * 2.5, 0., lx) + uPri * .12 * smoothstep(fx * 2.5, 0., w - lx);
  // Window grid.
  float cw = uWin.x * (.75 + .6 * h11(id * 8.1)), ch = uWin.y * (.8 + .5 * h11(id * 9.3));
  vec2 g = vec2(lx / cw, ly / ch), ci = floor(g), cf = fract(g), fw = fwidth(g);
  float inside = step(1., ci.x) * step(ci.x + 1.6, w / cw) * step(ci.y + 1.6, H / ch) * step(1., ci.y);
  float wx = smoothstep(.2 - fw.x, .2 + fw.x, cf.x) * (1. - smoothstep(.8 - fw.x, .8 + fw.x, cf.x));
  float wy = smoothstep(.22 - fw.y, .22 + fw.y, cf.y) * (1. - smoothstep(.76 - fw.y, .76 + fw.y, cf.y));
  float shape = mix(wx * wy, .33, smoothstep(.3, .7, max(fw.x, fw.y))) * inside;
  float dens = .12 + .46 * h11(id * 4.4);
  float on = step(h21(ci + id * 1.73), dens);
  float pop = step(1. - uFlash * .28, h21(ci * 1.31 + id * 2.9));
  float grp = h11(id * 10.1), gw = h21(ci + id * 3.3);
  if (gw < .07) grp = gw * 14.;
  vec3 wc = grp < .34 ? uSec * uGain.y : grp < .66 ? uPri * uGain.x : uWarm * uGain.z;
  float br = .12 + .88 * pow(h21(ci * 2.1 + id), 2.);
  if (h11(id * 11.3) > .9 && H > 2.5) {            // equaliser facade
    float rows = H / ch, band = uSpec[int(mod(ci.x, 16.))];
    on = step(ci.y / rows, band * 1.15 + .04); pop = 0.;
    wc = mix(uSec * uGain.y, uPri * uGain.x, ci.y / rows); br = 1.;
  }
  vec3 light = wc * shape * max(on, pop) * br * (1. + waveGain(x) * 1.8);
  // Roof neon, edge tubes and vertical signboards.
  float ry = abs(y - (top - .12));
  if (h11(id * 19.1) < .3 * uSigns + .08) light += (h11(id * 19.7) > .5 ? uPri * uGain.x : uSec * uGain.y) * .7 * smoothstep(.03 + fx, .0, ry);
  if (h11(id * 20.3) < .22) light += (h11(id * 20.9) > .5 ? uPri * uGain.x : uSec * uGain.y) * .5 * smoothstep(fx * 2. + .02, 0., min(lx, w - lx)) * step(y, top - .05);
  if (h11(id * 14.9) < uSigns) {
    float sw = .2 + .12 * h11(id * 15.3), sh = .9 + 1.4 * h11(id * 15.7);
    float sx = h11(id * 16.1) > .5 ? x0 + .06 : x0 + w - .06 - sw;
    float sy = top - .7 - sh - h11(id * 16.9) * H * .3;
    vec2 q = vec2((x - sx) / sw, (y - sy) / sh);
    if (q.x > 0. && q.x < 1. && q.y > 0. && q.y < 1.) {
      float glyph = step(.42, h21(floor(q * vec2(2., 7.)) + id));
      float frame = step(.1, q.x) * step(q.x, .9) * step(.03, q.y) * step(q.y, .97);
      vec3 sc = h11(id * 17.3) > .5 ? uPri * uGain.x : uSec * uGain.y;
      float flick = 1. - .5 * step(.92, h11(id * 18.1)) * step(.6, fract(uTime * 1.7 + id));
      col = vec3(0.); light = sc * (frame * (.22 + .5 * glyph) + (1. - frame) * .12) * flick * (1. + uFlash * 1.1);
    }
  }
  float hz = clamp(uHaze + extraHaze + uMist * exp(-max(ly, 0.) * .5), 0., 1.);
  return mix(col, uHazeCol, hz) + light * (1. - hz * .5);
}
// Embankment lights and two bridges (far layer only). Premultiplied colour + coverage.
vec4 river(float x, float y){
  vec4 o = vec4(0.);
  float aa = fwidth(x) + .004, W = uWaterY;
  float bank = step(W, y) * (1. - smoothstep(W + .12 - aa, W + .12 + aa, y));
  if (bank > 0.) {
    vec3 c = uTone * .5;
    c += uWarm * uGain.z * 1.2 * smoothstep(.12, .0, abs(fract(x * 1.7) - .5)) * smoothstep(.02, .0, abs(y - W - .08));
    c += uPri * uGain.x * .9 * smoothstep(.016, .0, abs(y - W - .035)) * (.4 + .6 * step(.55, fract(x * .6 - uTime * .35)));
    o = vec4(c * bank, bank);
  }
  // Arched bridge, left.
  float u = (x + 11.) / 6.;
  if (abs(u) < 1.) {
    float deck = W + .5 + .45 * (1. - u * u);
    float d = abs(y - deck);
    float cov = smoothstep(.05 + aa, .05 - aa, d);
    float pier = step(y, deck) * step(W, y) * smoothstep(.06 + aa, .06 - aa, abs(fract(x / 1.5) - .5) * 1.5);
    vec3 c = uTone * .45 + uPri * uGain.x * 1.4 * smoothstep(.02, .0, abs(y - deck - .015)) * (.35 + .65 * step(.5, fract(x * 1.2 + uTime * .5)));
    c += uWarm * uGain.z * 1.4 * smoothstep(.1, .0, abs(fract(x * 3.) - .5)) * smoothstep(.025, .0, abs(y - deck - .05));
    float k = max(cov, pier);
    o = vec4(c * k + o.rgb * (1. - k), max(o.a, k));
  }
  // Suspension bridge, right.
  if (x > 1.5 && x < 20.) {
    float deck = W + .33;
    float cov = smoothstep(.04 + aa, .04 - aa, abs(y - deck));
    float pyl = 0.;
    for (int k = 0; k < 2; k++) {
      float px = k == 0 ? 6.5 : 14.5;
      pyl = max(pyl, smoothstep(.06 + aa, .06 - aa, abs(x - px)) * step(W, y) * step(y, deck + 1.7));
    }
    float span = x < 6.5 ? (x - 6.5) / 5. : x > 14.5 ? (x - 14.5) / 5.5 : (x - 10.5) / 4.;
    float cy = deck + .12 + 1.55 * span * span;
    float cable = smoothstep(.014 + aa, .0, abs(y - cy)) * step(y, deck + 1.7);
    vec3 c = uTone * .45;
    c += uWarm * uGain.z * 1.3 * smoothstep(.12, .0, abs(fract(x * 2.6) - .5)) * smoothstep(.02, .0, abs(y - deck - .03));
    c += uPri * uGain.x * .9 * smoothstep(.014, .0, abs(y - deck + .01)) * (.3 + .7 * step(.6, fract(x * .9 - uTime * .7)));
    vec3 cc = uSec * uGain.y * (.9 + .6 * smoothstep(.15, .0, abs(fract(x * 1.4 - uTime * .2) - .5)));
    float k = max(cov, pyl);
    o = vec4(c * k + o.rgb * (1. - k), max(o.a, k));
    o.rgb += cc * cable; o.a = max(o.a, cable * .8);
  }
  return o;
}
vec4 city(float x, float y){
  float id, x0, w, top;
  float c = building(x, y, uCell, uSeed, 1., id, x0, w, top) * step(uBaseY, y);
  vec3 pre = c > 0. ? shade(id, x0, w, top, x, y, 0.) * c : vec3(0.);
  float cov = c;
  // Masts with blinking aviation lights.
  if (h11(id * 9.1) > .7 && top > uBaseY) {
    float mx = x0 + w * .5, mh = .45 + .9 * h11(id * 9.7), fx = fwidth(x);
    float mast = smoothstep(.014 + fx, .0, abs(x - mx)) * step(top - .05, y) * step(y, top + mh);
    float m = mast * (1. - cov); pre += uTone * .6 * m; cov += m;
    vec2 d = vec2(x - mx, y - top - mh);
    float blink = .25 + .75 * step(.5, fract(uTime * .8 + h11(id * 3.3)));
    pre += vec3(1., .16, .22) * exp(-dot(d, d) / .0025) * blink * (1. + uFlash);
  }
  if (uRows > 1.5 && cov < 1.) {
    float id2, x02, w2, top2;
    float c2 = building(x, y, uCell * 1.45, uSeed + 57., 1.2, id2, x02, w2, top2) * step(uBaseY, y);
    if (c2 > 0.) { pre += shade(id2, x02, w2, top2, x, y, .3) * c2 * (1. - cov); cov += c2 * (1. - cov); }
  }
  if (uWaterY > -50. && uWaterMode < .5) { vec4 r = river(x, y); pre = r.rgb + pre * (1. - r.a); cov = r.a + cov * (1. - r.a); }
  return vec4(pre, cov);
}
void main(){
  float x = vL.x, y = vL.y;
  if (y < uWaterY) {
    float d = uWaterY - y;
    float n = vnoise(vec2(x * 1.3, d * 8. - uTime * .6));
    float rip = (n - .5) * (.07 + d * .05) + sin(d * 38. - uTime * 2.) * .006;
    vec4 r1 = city(x + rip, uWaterY + d * 1.05);
    vec4 r2 = city(x + rip * 1.7, uWaterY + d * 1.17 + .05);
    vec3 refl = (r1.rgb + r2.rgb) * .32 * exp(-d * .2) * (.7 + .6 * n);
    if (uWaterMode > .5) {   // near bank: only the reflections, over the far river
      float a = max(r1.a, r2.a) * .85;
      gl_FragColor = vec4((refl + uHazeCol * .15 * a) * uDim, a);
      return;
    }
    vec3 water = mix(uHazeCol * .3, vec3(.003, .004, .012), smoothstep(0., 3., d));
    gl_FragColor = vec4((water + refl) * uDim, 1.);
    return;
  }
  vec4 c = city(x, y);
  gl_FragColor = vec4(c.rgb * uDim, c.a);
}`;

function cityMaterial(o) {
  return new THREE.ShaderMaterial({
    vertexShader: VERT, fragmentShader: CITY_FRAG,
    transparent: true, premultipliedAlpha: true, depthWrite: false,
    uniforms: {
      uTime: { value: 0 }, uDim: { value: 1 }, uFlash: { value: 0 },
      uSeed: { value: o.seed }, uBaseY: { value: o.baseY }, uWaterY: { value: o.waterY ?? -100 }, uWaterMode: { value: o.waterMode ?? 0 },
      uCell: { value: o.cell }, uHMin: { value: o.hMin }, uHMax: { value: o.hMax }, uClear: { value: o.clear },
      uOcc: { value: o.occ }, uHaze: { value: o.haze }, uMist: { value: o.mist }, uSigns: { value: o.signs }, uRows: { value: o.rows },
      uWin: { value: new THREE.Vector2(...o.win) }, uCluster: { value: new THREE.Vector4(...o.cluster) },
      uWaves: { value: new THREE.Vector4() },
      uPri: { value: new THREE.Color() }, uSec: { value: new THREE.Color() }, uWarm: { value: new THREE.Color() },
      uTone: { value: new THREE.Color(...o.tone) }, uHazeCol: { value: new THREE.Color() }, uGain: { value: new THREE.Vector3(1, 1, 1) },
      uSpec: { value: new Float32Array(16) },
    },
  });
}

export class Skyline {
  constructor(parent) {
    this.group = new THREE.Group(); parent.add(this.group);
    // Sky: a backdrop well behind everything. Every layer is sized for 4:1 ultrawide and tall
    // portrait screens; the shaders are unbounded in x, so wider screens just see more city.
    this.skyMat = new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: SKY_FRAG, depthWrite: false,
      uniforms: { uTime: { value: 0 }, uDim: { value: 1 }, uFlash: { value: 0 }, uHigh: { value: 0 }, uGlow: { value: 1 },
        uPri: { value: new THREE.Color() }, uSec: { value: new THREE.Color() } },
    });
    this.sky = new THREE.Mesh(new THREE.PlaneGeometry(150, 58).translate(0, 6, 0), this.skyMat);
    this.sky.position.z = -46; this.sky.renderOrder = -100; this.sky.frustumCulled = false; this.group.add(this.sky);

    // Far skyline across the river, then taller towers framing the portrait.
    this.far = new THREE.Mesh(new THREE.PlaneGeometry(104, 21).translate(0, 2.5, 0), cityMaterial({
      seed: 3.7, baseY: -.75, waterY: -.75, cell: 1.0, hMin: 1.1, hMax: 5.0, clear: -5, occ: 1, haze: .18, mist: .55,
      signs: .06, rows: 2, win: [.085, .11], cluster: [-12, 5, 9, 4.5], tone: [.020, .017, .045],
    }));
    this.far.position.z = -30; this.far.renderOrder = -29; this.group.add(this.far);
    this.mid = new THREE.Mesh(new THREE.PlaneGeometry(66, 15).translate(0, 3.3, 0), cityMaterial({
      seed: 91.3, baseY: -.5, waterY: -.5, waterMode: 1, cell: 1.9, hMin: 2.6, hMax: 6.2, clear: 3.0, occ: .68, haze: .04, mist: .45,
      signs: .5, rows: 1, win: [.115, .15], cluster: [-7.5, 3.5, 8.5, 3.5], tone: [.013, .012, .03],
    }));
    this.mid.position.z = -16; this.mid.renderOrder = -27; this.group.add(this.mid);
    this.layers = [this.far.material, this.mid.material];
    this._spire();
  }

  // Broadcast spire on the right: tapered hex shaft banded with light, a lit deck, a tilted
  // halo ring and a needle with an aviation light. Ring, bands and tip flash on the kick.
  _spire() {
    const s = this.spire = new THREE.Group(); s.position.set(11, 0, -22); this.group.add(s);
    const dark = new THREE.MeshBasicMaterial({ color: 0x0c0e2a });
    this.spireNeon = new THREE.MeshBasicMaterial({ toneMapped: false });
    this.spireBand = new THREE.MeshBasicMaterial({ toneMapped: false });
    this.spireRing = new THREE.MeshBasicMaterial({ toneMapped: false });
    this.spireTip = new THREE.MeshBasicMaterial({ toneMapped: false });
    const add = (geo, mat, y, rx = 0) => { const m = new THREE.Mesh(geo, mat); m.position.y = y; m.rotation.x = rx; s.add(m); return m; };
    const radius = (y) => .5 - (y + 3.6) / 9 * .34;          // shaft taper from y=-3.6 to 5.4
    add(new THREE.CylinderGeometry(radius(5.4), radius(-3.6), 9, 6), dark, .9);
    for (let y = -2.4; y < 5; y += .9) add(new THREE.CylinderGeometry(radius(y) + .012, radius(y) + .012, .035, 6, 1, true), this.spireBand, y);
    for (const a of [-1, 1]) {
      const strip = add(new THREE.BoxGeometry(.025, 9, .02), this.spireNeon, .9);
      strip.position.set(a * .2, .9, .42); strip.rotation.z = -a * .019;
    }
    add(new THREE.CylinderGeometry(.56, .44, .46, 12), dark, 5.15);
    add(new THREE.CylinderGeometry(.575, .575, .09, 24, 1, true), this.spireBand, 5.2);
    add(new THREE.CylinderGeometry(.1, .17, 2.0, 6), dark, 6.4);
    add(new THREE.CylinderGeometry(.11, .11, .9, 6, 1, true), this.spireNeon, 6.6);
    add(new THREE.CylinderGeometry(.006, .03, 2.0, 6), this.spireNeon, 8.35);
    this.ring = add(new THREE.TorusGeometry(.78, .03, 8, 72), this.spireRing, 6.95, Math.PI / 2 - .26);
    this.ring2 = add(new THREE.TorusGeometry(.56, .014, 6, 64), this.spireNeon, 6.75, Math.PI / 2 - .26);
    add(new THREE.SphereGeometry(.055, 10, 8), this.spireTip, 9.35);
    this.ringGlow = glowSprite(3.4, -28.5); this.ringGlow.scale.y = .55; this.ringGlow.position.set(0, 6.95, .3); s.add(this.ringGlow);
    this.tipGlow = glowSprite(1.1, -28.5); this.tipGlow.position.set(0, 9.35, .1); s.add(this.tipGlow);
    mergeStatic(s, [], new Set([this.ring, this.ring2, this.ringGlow, this.tipGlow]));
  }

  setPalette(pal) {
    for (const m of this.layers) {
      const u = m.uniforms;
      u.uPri.value.copy(pal.primary); u.uSec.value.copy(pal.secondary);
      u.uWarm.value.copy(pal.accent).lerp(new THREE.Color(1, .82, .62), .55).multiplyScalar(.85);
      u.uHazeCol.value.copy(pal.primary).lerp(pal.secondary, .45).multiplyScalar(.10).add(new THREE.Color(.025, .016, .05));
    }
    this.skyMat.uniforms.uPri.value.copy(pal.primary); this.skyMat.uniforms.uSec.value.copy(pal.secondary);
    this.palette = pal;
  }

  update(t, audio, dim, fx) {
    const u = this.skyMat.uniforms;
    u.uTime.value = t; u.uDim.value = dim; u.uFlash.value = fx.flash; u.uHigh.value = audio.high;
    u.uGlow.value = 1 + fx.flash * .35 + audio.bass * .15;
    for (const m of this.layers) {
      const v = m.uniforms;
      v.uTime.value = t; v.uDim.value = dim; v.uFlash.value = fx.flash;
      v.uGain.value.set(.58 + fx.flash * 1.5 + audio.bass * .3, .58 + fx.vox * .6 + audio.high * .4 + fx.flash * .7, .56 + fx.flash * .4);
      v.uWaves.value.copy(fx.waves);
      const s = v.uSpec.value;
      for (let i = 0; i < 16; i++) s[i] = (audio.spectrum[i * 5] + audio.spectrum[i * 5 + 2]) * .5;
    }
    const p = this.palette;
    this.spireNeon.color.copy(p.secondary).multiplyScalar((.7 + fx.vox * .8 + fx.flash * 1.4) * dim);
    this.spireBand.color.copy(p.primary).multiplyScalar((.35 + fx.flash * 1.4 + fx.waves.y * .6) * dim);
    this.spireRing.color.copy(p.primary).lerp(new THREE.Color(1, 1, 1), .25).multiplyScalar((1.1 + fx.flash * 2.6 + audio.bass * .5) * dim);
    const blink = (t * .9) % 1 < .5 ? 1 : .25;
    this.spireTip.color.setRGB(1, .2, .3).multiplyScalar((blink + fx.flash * 2) * 1.6 * dim);
    this.ringGlow.material.color.copy(p.primary).multiplyScalar((.12 + fx.flash * .6) * dim);
    this.tipGlow.material.color.setRGB(1, .2, .3).multiplyScalar((blink * .25 + fx.flash * .5) * dim);
    this.ring.rotation.z = t * .15; this.ring2.rotation.z = -t * .22;
  }
}
