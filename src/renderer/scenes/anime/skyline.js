import * as THREE from 'three';
import { mergeStatic } from '../../core/geometry.js';
import { glowSprite, KICK_GLSL } from '../../core/glow.js';

// Night sky and a procedural neon skyline. Buildings, windows, signs, bridges and the river
// reflection are evaluated per pixel in world units, so the city stays crisp at any resolution
// and costs one draw call per depth layer. Every light group answers the music:
//   gain.x  primary windows/signs  (bass)
//   gain.y  secondary windows      (vocal + highs)
//   gain.z  warm and cool windows  (steady)
//   kick    every building takes the kick a moment later than its neighbour (its own delay,
//           growing with distance from Aiko), so a hit sparkles across the skyline
//   waves   rings of light that run outward from Aiko across the city, one per kick (a pool of
//           six: each fades out on its own, none is cut short by the next kick)

const VERT = /* glsl */ `
varying vec3 vL;
void main(){ vL = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

export const NOISE = /* glsl */ `
float h11(float p){ p = fract(p * .1031); p *= p + 33.33; p *= p + p; return fract(p); }
float h21(vec2 p){ vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y); }
float fbm(vec2 p){ float v = 0., a = .5; for (int i = 0; i < 5; i++) { v += a * vnoise(p); p = p * 2.03 + vec2(1.7, 9.2); a *= .5; } return v; }
float sq(float v){ return v * v; }
`;

const SKY_FRAG = /* glsl */ `
uniform float uTime, uDim, uFlash, uHigh, uGlow, uBeams;
uniform vec3 uPri, uSec, uMoon;   // moon: x, y, radius
varying vec3 vL;
${NOISE}
// A searchlight: a soft cone with a bright narrow core.
float shaft(vec2 p, vec2 o, float ang, float spread){
  vec2 d = vec2(sin(ang), cos(ang)), q = p - o;
  float along = dot(q, d), across = abs(q.x * d.y - q.y * d.x), w = .1 + along * spread;
  float core = exp(-across * across / (w * w));
  return step(0., along) * (core * .6 + core * core * core * .7) * exp(-along * .04) * smoothstep(0., 3., along);
}
void main(){
  vec2 p = vL.xy;
  float hz = clamp((p.y + 1.) / 17., 0., 1.);
  vec3 col = mix(vec3(.060, .022, .085), vec3(.016, .010, .040), smoothstep(0., .35, hz));
  col = mix(col, vec3(.003, .003, .011), smoothstep(.3, 1., hz));
  vec3 tint = mix(uSec, uPri, smoothstep(-22., 22., p.x));
  // The city's light dome: a tight glow on the horizon and a wide one above it.
  float up = max(p.y + .5, 0.);
  col += tint * (.12 * exp(-up * .30) + .035 * exp(-up * .07)) * uGlow;
  // Moon: a pale disc with soft maria and a wide halo.
  vec2 mp = p - uMoon.xy;
  float md = length(mp), disc = 1. - smoothstep(uMoon.z - .05, uMoon.z + .05, md);
  float mare = fbm(mp * (2.2 / uMoon.z) + 7.3);
  vec3 moon = vec3(.78, .83, 1.) * (.62 + .42 * smoothstep(.3, .7, mare)) * (1. - .3 * md / uMoon.z);
  float halo = .10 * exp(-md / (uMoon.z * 2.5)) + .05 * exp(-md / (uMoon.z * 7.));
  col += vec3(.30, .36, .70) * halo;
  col = mix(col, moon, disc);
  // Drifting cloud banks, lit from below by the city and rimmed by the moon; a thin high deck
  // above them for the top of tall screens.
  vec2 cp = vec2(p.x * .06 + uTime * .004, p.y * .15);
  float c = fbm(cp);
  float cl = smoothstep(.47, .78, c) * smoothstep(-1., 3., p.y) * (1. - smoothstep(11., 17., p.y));
  float lit = clamp((c - fbm(cp + vec2(.015, -.07))) * 7. + .45, 0., 1.);
  vec3 cloud = mix(vec3(.010, .008, .024), vec3(.05, .026, .08) + tint * .13 * uGlow, lit * exp(-max(p.y, 0.) * .10));
  cloud += vec3(.20, .24, .42) * halo * (.4 + lit);
  col = mix(col, cloud, cl * .92);
  float c2 = fbm(vec2(p.x * .035 - uTime * .003, p.y * .11) + 11.);
  float cl2 = smoothstep(.5, .82, c2) * smoothstep(12., 17., p.y) * (1. - smoothstep(27., 34., p.y));
  col = mix(col, vec3(.016, .017, .036) + vec3(.20, .24, .42) * halo, cl2 * .7);
  // Stars twinkle harder with the highs.
  vec2 sg = p * 3.; vec2 si = floor(sg); float sh = h21(si);
  if (sh > .972) {
    vec2 sp = fract(sg) - .5 - (vec2(h21(si + 3.1), h21(si + 7.7)) - .5) * .6;
    float tw = .55 + .45 * sin(uTime * (1. + sh * 4.) + sh * 80.);
    col += vec3(.75, .8, 1.) * exp(-dot(sp, sp) * 80.) * (sh - .972) * 32. * tw * (1. + uHigh * 1.2) * smoothstep(1., 6., p.y) * (1. - cl) * (1. - cl2) * (1. - disc);
  }
  // Searchlights sweeping up from the skyline; they flare on every kick.
  if (uBeams > 0.) {
    float t = uTime;
    float a = shaft(p, vec2(-19., -1.), -.42 + sin(t * .17) * .22, .022) + shaft(p, vec2(-7.5, -1.), .20 + sin(t * .23 + 2.) * .2, .016) * .7
            + shaft(p, vec2(-33., -1.), .3 + sin(t * .14 + 1.) * .25, .022);
    float b = shaft(p, vec2(16., -1.), .36 + sin(t * .19 + 4.) * .25, .022) + shaft(p, vec2(8., -1.), -.26 + sin(t * .21 + 5.) * .2, .016) * .7
            + shaft(p, vec2(34., -1.), -.3 + sin(t * .16 + 3.) * .25, .022);
    col += (uSec * a + uPri * b) * .075 * (1. + uFlash * 2.2) * uGlow * uBeams;
  }
  gl_FragColor = vec4(col * uDim, 1.);
}`;

const CITY_FRAG = /* glsl */ `
uniform float uTime, uDim, uFlash, uSeed, uBaseY, uWaterY, uWaterMode, uCell, uHMin, uHMax, uClear, uOcc, uHaze, uMist, uSigns, uRows, uTall;
uniform vec2 uWin;
uniform vec4 uCluster, uKick;
uniform vec4 uWaves[3];           // six waves: (radius, strength) pairs
uniform vec3 uPri, uSec, uWarm, uTone, uHazeCol, uGain;
uniform float uSpec[16];
varying vec3 vL;
${NOISE}
${KICK_GLSL}
// Skyline profile: two clusters near the frame, and further ones repeating out to the sides of
// ultrawide screens.
float envelope(float x){
  float outer = .5 * sq(.5 + .5 * sin(x * .19 + uSeed * 1.7)) * smoothstep(14., 24., abs(x));
  return smoothstep(uClear, uClear + 2.5, abs(x)) *
    (.5 + .55 * exp(-sq((x - uCluster.x) / uCluster.y)) + .6 * exp(-sq((x - uCluster.z) / uCluster.w)) + outer);
}
float waveGain(float x){
  float ax = abs(x), g = 0.;
  for (int i = 0; i < 3; i++) g += uWaves[i].y * exp(-sq((ax - uWaves[i].x) / 2.4)) + uWaves[i].w * exp(-sq((ax - uWaves[i].z) / 2.4));
  return g;
}
// One row of buildings: coverage, plus id / left edge / width / roof height.
float building(float x, float y, float cell, float seed, float hs, out float id, out float x0, out float w, out float top){
  float i = floor(x / cell);
  id = i + seed;
  float r1 = h11(id * 1.31 + .7), r2 = h11(id * 2.17 + 1.3), r3 = h11(id * 3.73 + 2.9), r4 = h11(id * 5.11 + .3);
  x0 = (i + .03 + r2 * .2) * cell;
  float x1 = (i + .8 + r3 * .2) * cell;
  w = x1 - x0;
  top = uBaseY + (uHMin + (uHMax - uHMin) * r1 * r1) * envelope((i + .5) * cell) * hs * uTall;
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
  // The wall turned toward the middle of the frame is seen at a slant: a darker strip with
  // narrower windows of its own, which gives each tower a second face.
  float inner = (x0 + w * .5) > 0. ? lx : w - lx;
  float sw = w * (.16 + .08 * h11(id * 27.1));
  float sideFace = 1. - smoothstep(sw - fx, sw + fx, inner);
  vec3 col = uTone * (.55 + .55 * h11(id * 12.1)) * (.8 + .4 * smoothstep(uBaseY, top, y));
  col *= .9 + .2 * step(.5, fract(lx / (w * (.18 + .1 * h11(id * 21.7)))));
  col *= 1. - .45 * sideFace;
  col += uSec * .12 * smoothstep(fx * 2.5, 0., lx) + uPri * .12 * smoothstep(fx * 2.5, 0., w - lx);
  col += uTone * .8 * (1. - smoothstep(0., .07, top - y));     // parapet
  float kf = kickFlash(uKick, .02 + h11(id * 5.7) * .2 + abs(x0) * .008, 4.);
  // Window grid.
  float side = step(.5, sideFace);
  float cw = uWin.x * (.75 + .6 * h11(id * 8.1)) * mix(1., .5, side), ch = uWin.y * (.8 + .5 * h11(id * 9.3));
  float gx = mix(inner - sw, inner, side), gw = mix(w - sw, sw, side);
  vec2 g = vec2(gx / cw, ly / ch), ci = floor(g), cf = fract(g), fw = fwidth(g);
  float inside = step(1., ci.x) * step(ci.x + 1.6, gw / cw) * step(ci.y + 1.6, H / ch) * step(1., ci.y);
  vec2 cid = ci + vec2(37. * side, 0.);
  float wx = smoothstep(.2 - fw.x, .2 + fw.x, cf.x) * (1. - smoothstep(.8 - fw.x, .8 + fw.x, cf.x));
  float wy = smoothstep(.22 - fw.y, .22 + fw.y, cf.y) * (1. - smoothstep(.76 - fw.y, .76 + fw.y, cf.y));
  float shape = mix(wx * wy, .33, smoothstep(.3, .7, max(fw.x, fw.y))) * inside;
  float dens = .12 + .46 * h11(id * 4.4);
  float on = step(h21(cid + id * 1.73), dens);
  float pop = step(1. - kf * .3, h21(cid * 1.31 + id * 2.9));
  float grp = h11(id * 10.1), gw2 = h21(cid + id * 3.3);
  if (gw2 < .07) grp = gw2 * 14.;
  vec3 wc = grp < .3 ? uSec * uGain.y : grp < .58 ? uPri * uGain.x : grp < .84 ? uWarm * uGain.z : vec3(.62, .74, 1.) * uGain.z * .8;
  float br = .08 + .92 * pow(h21(cid * 2.1 + id), 3.);
  if (h11(id * 11.3) > .9 && H > 2.5) {            // equaliser facade
    float rows = H / ch, band = uSpec[int(mod(ci.x, 16.))];
    on = step(ci.y / rows, band * 1.15 + .04); pop = 0.;
    wc = mix(uSec * uGain.y, uPri * uGain.x, ci.y / rows); br = 1.;
  }
  vec3 light = wc * shape * max(on, pop) * br * (1. - .5 * side) * (1. + kf * 1.3 + waveGain(x) * 1.8);
  // Roof neon, edge tubes and vertical signboards.
  float ry = abs(y - (top - .12));
  if (h11(id * 19.1) < .3 * uSigns + .08) light += (h11(id * 19.7) > .5 ? uPri * uGain.x : uSec * uGain.y) * .7 * (1. + kf) * (1. - smoothstep(0., .03 + fx, ry));
  if (h11(id * 20.3) < .22) light += (h11(id * 20.9) > .5 ? uPri * uGain.x : uSec * uGain.y) * .5 * (1. + kf) * (1. - smoothstep(0., fx * 2. + .02, min(lx, w - lx))) * step(y, top - .05);
  if (h11(id * 14.9) < uSigns) {
    float sgw = .2 + .12 * h11(id * 15.3), sgh = .9 + 1.4 * h11(id * 15.7);
    float sx = h11(id * 16.1) > .5 ? x0 + .06 : x0 + w - .06 - sgw;
    float sy = top - .7 - sgh - h11(id * 16.9) * H * .3;
    vec2 q = vec2((x - sx) / sgw, (y - sy) / sgh);
    if (q.x > 0. && q.x < 1. && q.y > 0. && q.y < 1.) {
      float glyph = step(.42, h21(floor(q * vec2(2., 7.)) + id));
      float frame = step(.1, q.x) * step(q.x, .9) * step(.03, q.y) * step(q.y, .97);
      vec3 sc = h11(id * 17.3) > .5 ? uPri * uGain.x : uSec * uGain.y;
      float flick = 1. - .5 * step(.92, h11(id * 18.1)) * step(.6, fract(uTime * 1.7 + id));
      col = vec3(0.); light = sc * (frame * (.22 + .5 * glyph) + (1. - frame) * .12) * flick * (1. + kf * 1.1);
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
    c += uWarm * uGain.z * 1.2 * (1. - smoothstep(0., .12, abs(fract(x * 1.7) - .5))) * (1. - smoothstep(0., .02, abs(y - W - .08)));
    c += uPri * uGain.x * .9 * (1. - smoothstep(0., .016, abs(y - W - .035))) * (.4 + .6 * step(.55, fract(x * .6 - uTime * .35)));
    o = vec4(c * bank, bank);
  }
  // Arched bridge, left.
  float u = (x + 11.) / 6.;
  if (abs(u) < 1.) {
    float deck = W + .5 + .45 * (1. - u * u);
    float d = abs(y - deck);
    float cov = 1. - smoothstep(.05 - aa, .05 + aa, d);
    float pier = step(y, deck) * step(W, y) * (1. - smoothstep(.06 - aa, .06 + aa, abs(fract(x / 1.5) - .5) * 1.5));
    vec3 c = uTone * .45 + uPri * uGain.x * 1.4 * (1. - smoothstep(0., .02, abs(y - deck - .015))) * (.35 + .65 * step(.5, fract(x * 1.2 + uTime * .5)));
    c += uWarm * uGain.z * 1.4 * (1. - smoothstep(0., .1, abs(fract(x * 3.) - .5))) * (1. - smoothstep(0., .025, abs(y - deck - .05)));
    float k = max(cov, pier);
    o = vec4(c * k + o.rgb * (1. - k), max(o.a, k));
  }
  // Suspension bridge, right.
  if (x > 1.5 && x < 20.) {
    float deck = W + .33;
    float cov = 1. - smoothstep(.04 - aa, .04 + aa, abs(y - deck));
    float pyl = 0.;
    for (int k = 0; k < 2; k++) {
      float px = k == 0 ? 6.5 : 14.5;
      pyl = max(pyl, (1. - smoothstep(.06 - aa, .06 + aa, abs(x - px))) * step(W, y) * step(y, deck + 1.7));
    }
    float span = x < 6.5 ? (x - 6.5) / 5. : x > 14.5 ? (x - 14.5) / 5.5 : (x - 10.5) / 4.;
    float cy = deck + .12 + 1.55 * span * span;
    float cable = (1. - smoothstep(0., .014 + aa, abs(y - cy))) * step(y, deck + 1.7);
    vec3 c = uTone * .45;
    c += uWarm * uGain.z * 1.3 * (1. - smoothstep(0., .12, abs(fract(x * 2.6) - .5))) * (1. - smoothstep(0., .02, abs(y - deck - .03)));
    c += uPri * uGain.x * .9 * (1. - smoothstep(0., .014, abs(y - deck + .01))) * (.3 + .7 * step(.6, fract(x * .9 - uTime * .7)));
    vec3 cc = uSec * uGain.y * (.9 + .6 * (1. - smoothstep(0., .15, abs(fract(x * 1.4 - uTime * .2) - .5))));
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
  if (top > uBaseY) {
    float fx = fwidth(x);
    // Roof furniture: a plant room or water tank on most roofs.
    if (h11(id * 23.3) > .4) {
      float bx = x0 + w * (.14 + .4 * h11(id * 24.1)), bw = w * (.16 + .2 * h11(id * 25.7)), bh = .07 + .2 * h11(id * 26.9);
      float m = step(bx, x) * step(x, bx + bw) * step(top - .03, y) * step(y, top + bh) * (1. - cov);
      pre += uTone * .7 * m; cov += m;
    }
    // Masts with blinking aviation lights.
    if (h11(id * 9.1) > .7) {
      float mx = x0 + w * .5, mh = .45 + .9 * h11(id * 9.7);
      float mast = (1. - smoothstep(0., .014 + fx, abs(x - mx))) * step(top - .05, y) * step(y, top + mh);
      float m = mast * (1. - cov); pre += uTone * .6 * m; cov += m;
      vec2 d = vec2(x - mx, y - top - mh);
      float blink = .25 + .75 * step(.5, fract(uTime * .8 + h11(id * 3.3)));
      pre += vec3(1., .16, .22) * exp(-dot(d, d) / .0025) * blink * (1. + uFlash);
    }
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

function cityMaterial(o, waves, kick) {
  return new THREE.ShaderMaterial({
    vertexShader: VERT, fragmentShader: CITY_FRAG,
    transparent: true, premultipliedAlpha: true, depthWrite: false,
    uniforms: {
      uTime: { value: 0 }, uDim: { value: 1 }, uFlash: { value: 0 }, uTall: { value: 1 },
      uSeed: { value: o.seed }, uBaseY: { value: o.baseY }, uWaterY: { value: o.waterY ?? -100 }, uWaterMode: { value: o.waterMode ?? 0 },
      uCell: { value: o.cell }, uHMin: { value: o.hMin }, uHMax: { value: o.hMax }, uClear: { value: o.clear },
      uOcc: { value: o.occ }, uHaze: { value: o.haze }, uMist: { value: o.mist }, uSigns: { value: o.signs }, uRows: { value: o.rows },
      uWin: { value: new THREE.Vector2(...o.win) }, uCluster: { value: new THREE.Vector4(...o.cluster) },
      uWaves: waves, uKick: kick,
      uPri: { value: new THREE.Color() }, uSec: { value: new THREE.Color() }, uWarm: { value: new THREE.Color() },
      uTone: { value: new THREE.Color(...o.tone) }, uHazeCol: { value: new THREE.Color() }, uGain: { value: new THREE.Vector3(1, 1, 1) },
      uSpec: { value: new Float32Array(16) },
    },
  });
}

const WHITE = new THREE.Color(1, 1, 1), WARM = new THREE.Color(1, .82, .62), NIGHT = new THREE.Color(.025, .016, .05);
const SPIRE_X = 11, MOON = [-15.5, 10.8, 1.5];

export class Skyline {
  constructor(parent) {
    this.group = new THREE.Group(); parent.add(this.group);
    // Shared by both city layers: the pool of light waves and the kick the buildings stagger.
    this.waves = { value: [new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4()] };
    this.kick = { value: new THREE.Vector4(99, 0, 99, 0) };
    // Sky: a backdrop well behind everything. Every layer is sized for 4:1 ultrawide and tall
    // portrait screens; the shaders are unbounded in x, so wider screens just see more city.
    this.skyMat = new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: SKY_FRAG, depthWrite: false,
      uniforms: { uTime: { value: 0 }, uDim: { value: 1 }, uFlash: { value: 0 }, uHigh: { value: 0 }, uGlow: { value: 1 }, uBeams: { value: 1 },
        uPri: { value: new THREE.Color() }, uSec: { value: new THREE.Color() }, uMoon: { value: new THREE.Vector3(...MOON) } },
    });
    this.sky = new THREE.Mesh(new THREE.PlaneGeometry(150, 58).translate(0, 6, 0), this.skyMat);
    this.sky.position.z = -46; this.sky.renderOrder = -100; this.sky.frustumCulled = false; this.group.add(this.sky);

    // Far skyline across the river, then taller towers framing the portrait.
    this.far = new THREE.Mesh(new THREE.PlaneGeometry(104, 21).translate(0, 2.5, 0), cityMaterial({
      seed: 3.7, baseY: -.75, waterY: -.75, cell: 1.0, hMin: 1.1, hMax: 5.0, clear: -5, occ: 1, haze: .18, mist: .55,
      signs: .06, rows: 2, win: [.085, .11], cluster: [-12, 5, 9, 4.5], tone: [.020, .017, .045],
    }, this.waves, this.kick));
    this.far.position.z = -30; this.far.renderOrder = -29; this.group.add(this.far);
    this.mid = new THREE.Mesh(new THREE.PlaneGeometry(66, 15).translate(0, 3.3, 0), cityMaterial({
      seed: 91.3, baseY: -.5, waterY: -.5, waterMode: 1, cell: 1.9, hMin: 2.6, hMax: 6.2, clear: 3.0, occ: .68, haze: .04, mist: .45,
      signs: .5, rows: 1, win: [.115, .15], cluster: [-7.5, 3.5, 8.5, 3.5], tone: [.013, .012, .03],
    }, this.waves, this.kick));
    this.mid.position.z = -16; this.mid.renderOrder = -27; this.group.add(this.mid);
    this.layers = [this.far.material, this.mid.material];
    this.spireX = SPIRE_X;
    this._spire();
  }

  // Broadcast spire on the right: tapered hex shaft banded with light, a lit deck, a tilted
  // halo ring and a needle with an aviation light. Ring, bands and tip flash on the kick.
  _spire() {
    const s = this.spire = new THREE.Group(); s.position.set(SPIRE_X, 0, -22); this.group.add(s);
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
      u.uWarm.value.copy(pal.accent).lerp(WARM, .55).multiplyScalar(.85);
      u.uHazeCol.value.copy(pal.primary).lerp(pal.secondary, .45).multiplyScalar(.10).add(NIGHT);
    }
    this.skyMat.uniforms.uPri.value.copy(pal.primary); this.skyMat.uniforms.uSec.value.copy(pal.secondary);
    this.palette = pal;
  }

  // Tall screens look up a long way: the towers grow, the spire moves in beside her and rises,
  // and the moon comes in high above the halo, so the upper half is not empty sky.
  setView(view) {
    const tall = Math.min(1, Math.max(0, (view.fit ?? 1) - 1));
    for (const m of this.layers) m.uniforms.uTall.value = 1 + tall * .9;
    this.spireX = SPIRE_X + (3.7 - SPIRE_X) * tall;
    this.spire.scale.setScalar(1 + tall * .6);
    this.skyMat.uniforms.uMoon.value.set(MOON[0] + (-4.6 - MOON[0]) * tall, MOON[1] + (20 - MOON[1]) * tall, MOON[2] + 1.1 * tall);
  }

  // kick: the shared KickEnvelope; waves: Float32Array of six (age, strength) pairs; look: perf.look.
  update(t, audio, dim, kick, waves, look) {
    const f = kick.flash, vox = kick.vox, u = this.skyMat.uniforms;
    u.uTime.value = t; u.uDim.value = dim; u.uFlash.value = f; u.uHigh.value = audio.high;
    u.uGlow.value = 1 + f * .35 + audio.bass * .15;
    // A wave runs outward at 15 units a second and thins with distance; it is gone by the time
    // its slot comes round again.
    for (let i = 0; i < 3; i++) {
      const a0 = waves[i * 4], a1 = waves[i * 4 + 2];
      this.waves.value[i].set(a0 * 15, waves[i * 4 + 1] * Math.exp(-a0 * .9), a1 * 15, waves[i * 4 + 3] * Math.exp(-a1 * .9));
    }
    const front = waves[1] * Math.exp(-waves[0] * .9);
    this.kick.value.copy(kick.uniform.value);
    for (let k = 0; k < this.layers.length; k++) {
      const v = this.layers[k].uniforms;
      v.uTime.value = t; v.uDim.value = dim; v.uFlash.value = f;
      v.uGain.value.set(.6 + audio.bass * .3 + f * .25, .6 + vox * .6 + audio.high * .4 + f * .15, .58 + f * .1);
      const s = v.uSpec.value;
      for (let i = 0; i < 16; i++) s[i] = (audio.spectrum[i * 5] + audio.spectrum[i * 5 + 2]) * .5;
    }
    // Parallax: the far city drifts less than the near towers.
    this.far.position.x = -look.x * .25; this.mid.position.x = -look.x * .4; this.spire.position.x = this.spireX - look.x * .32;
    this.far.position.y = this.mid.position.y = look.y * .08;
    // The spire takes the kick late (it is far away) and keeps its colour at the peak.
    const p = this.palette, late = kick.at(t, .18);
    this.spireNeon.color.copy(p.secondary).multiplyScalar((.7 + vox * .8 + late * 1.1) * dim);
    this.spireBand.color.copy(p.primary).multiplyScalar((.35 + late * 1.2 + front * .5) * dim);
    this.spireRing.color.copy(p.primary).lerp(WHITE, .12).multiplyScalar(Math.min(2.6, 1.0 + late * 1.6 + audio.bass * .4) * dim);
    const blink = (t * .9) % 1 < .5 ? 1 : .25;
    this.spireTip.color.setRGB(1, .2, .3).multiplyScalar((blink + late * 1.6) * 1.5 * dim);
    this.ringGlow.material.color.copy(p.primary).multiplyScalar((.12 + late * .7) * dim);
    this.tipGlow.material.color.setRGB(1, .2, .3).multiplyScalar((blink * .25 + late * .5) * dim);
    this.ring.rotation.z = t * .15; this.ring2.rotation.z = -t * .22;
  }
}
