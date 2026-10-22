import * as THREE from 'three';
import { NOISE, backdrop, fbm, vnoise } from '../../core/backdrop.js';

// The trench around the angler, in four depths of procedural shader planes (core/backdrop.js):
//   water  — deep blue fading to black, god rays from the far surface, drifting bioluminescent
//            motes and, very faintly, a giant silhouette gliding past in the distance;
//   cliffs — towering rock walls with strata and lit ledges, a school of fish;
//   mid    — rock pinnacles (one pierced by an arch) crowned with sea fans, swaying kelp, polyps;
//   rocks  — corner boulders with glowing anemones, kelp and polyps.
// The scene is kept dark so the light belongs to living things. On each kick the anemone tips
// and polyps flare in a ripple outward from the fish, the motes and specks blink, the sea fans
// glow and the light from above swells.

const COMMON = /* glsl */ `
uniform float uTime, uDim, uFlash;
uniform vec3 uPri, uSec, uAcc, uWater;
varying vec3 vL;
${NOISE}`;

const WATER = /* glsl */ `${COMMON}
void main(){
  vec2 p = vL.xy;
  float h = clamp((p.y + 12.) / 30., 0., 1.);
  vec3 col = mix(vec3(.0004, .0016, .004), uWater * 1.05, pow(h, 1.8));
  // God rays fanning down from the surface.
  vec2 o = vec2(0., 34.);
  float a = atan(p.x - o.x, o.y - p.y);
  float r = length(p - o);
  float rays = pow(vnoise(vec2(a * 18., uTime * .12)), 2.6) * .8 + pow(vnoise(vec2(a * 41. + 3., uTime * .2)), 4.) * .5;
  rays *= smoothstep(.75, .0, abs(a)) * exp(-(r - 18.) * .045) * smoothstep(-8., 10., p.y);
  col += mix(uSec, vec3(.55, .85, 1.), .55) * rays * .05 * (1. + uFlash * 1.3);
  col += vec3(.2, .45, .55) * .012 * pow(vnoise(p * vec2(.6, 1.8) + uTime * .25), 3.) * smoothstep(6., 16., p.y);
  // A giant (whale-shark-like) silhouette gliding across the far water every couple of minutes.
  vec2 g = p - vec2(mod(uTime * .6 + 20., 110.) - 55., 7.5 + sin(uTime * .05) * 1.2);
  float body = length(g / vec2(6.5, 1.25));
  float tail = step(5.2, g.x) * step(abs(g.y - (g.x - 5.2) * .15), (g.x - 5.) * .55) * step(g.x, 8.4);
  float fin = step(abs(g.x + .6), 1.4 - (g.y - .9) * 1.2) * step(.9, g.y) * step(g.y, 2.2);
  float giant = max(max(1. - smoothstep(.85, 1., body), tail), fin);
  col = mix(col, col * .45, giant * .8);
  // Ghostly far ridges.
  float ridge = -5.5 + fbm3(vec2(p.x * .09, 1.)) * 6. + smoothstep(8., 30., abs(p.x)) * 6.;
  col = mix(col, uWater * .35, smoothstep(ridge + .1, ridge - .1, p.y) * .75);
  // Drifting bioluminescent motes; a few blink brighter on each kick.
  vec2 mp = p * 1.6 + vec2(uTime * .05, sin(uTime * .1) * .3), mi = floor(mp), mf = fract(mp) - .5;
  float mk = h21(mi);
  if (mk > .965) {
    float tw = .5 + .5 * sin(uTime * (1. + mk * 3.) + mk * 60.);
    col += mix(uPri, uSec, h21(mi + 4.)) * exp(-dot(mf, mf) * 120.) * (.25 + .5 * tw + uFlash * 1.4 * step(.985, mk));
  }
  gl_FragColor = vec4(col * uDim, 1.);
}`;

// Rock walls at the sides (far layer) with a slow school of fish crossing in front of them.
const CLIFFS = /* glsl */ `${COMMON}
uniform float uFar;
float rockTop(float x){
  float ax = abs(x), s = sign(x);
  float wall = smoothstep(5.5, 15., ax) * (11. + fbm3(vec2(ax * .25, s * 7.)) * 6.);
  float ledges = floor((fbm3(vec2(ax * .5, s * 3.)) * 3.5)) / 3.5 * 2.6;
  return -6. + wall + ledges + (fbm3(vec2(ax * 1.1, s)) - .5) * 1.4;
}
void main(){
  float x = vL.x, y = vL.y;
  float top = abs(x) < 4.5 ? -6. : rockTop(x);
  float aa = fwidth(y) * 1.2;
  float cov = 1. - smoothstep(top - aa, top + aa, y);
  vec3 col = vec3(0.);
  if (cov > 0.) {
    float n = fbm3(vec2(x, y) * .7);
    col = uWater * (.3 + .8 * n);
    col += uWater * 1.3 * smoothstep(top - .6, top, y);                        // light from above on the ledges
    float strata = smoothstep(.45, .5, fract(y * .55 + fbm3(vec2(x * .4, y * .1)) * 1.4));
    col *= .7 + .4 * strata;
    // Crevices.
    col *= .6 + .4 * smoothstep(0., .08, cellEdge(vec2(x * .5, y * 1.2)));
    vec2 sc = vec2(x, y) * 6., si = floor(sc);
    float speck = step(.985, h21(si)) * smoothstep(.12, .0, length(fract(sc) - .5)) * smoothstep(.65, .9, vnoise(vec2(x, y) * .4 + 2.));
    col += mix(uPri, uSec, h21(si + 3.)) * speck * (.5 + 1.8 * uFlash);
    col = mix(col, uWater * .7, uFar);
  }
  vec3 pre = col * cov;
  // School of fish: small dark silhouettes circling around a slowly drifting centre.
  vec2 c = vec2(8.6 + sin(uTime * .05) * 1.5, 3.6 + sin(uTime * .09) * .5);
  vec2 q = vec2(x, y) - c;
  if (abs(q.x) < 4. && abs(q.y) < 2.) {
    vec2 g = vec2(x + uTime * .35, y) * vec2(2.6, 4.2);
    vec2 gi = floor(g), gf = fract(g) - .5;
    float k = h21(gi);
    float inSchool = smoothstep(1., .6, length(q / vec2(3.6, 1.5)));
    if (k < .55 * inSchool) {
      vec2 f = (gf - (vec2(h21(gi + 2.), h21(gi + 5.)) - .5) * .4) * vec2(1., 1.6);
      float body = length(f / vec2(.28, .11));
      float tail = step(.24, f.x) * step(abs(f.y), (f.x - .24) * .9) * step(f.x, .4);
      float fish = max(1. - smoothstep(.85, 1., body), tail);
      vec3 fc = uWater * (.1 + 1.1 * smoothstep(-.02, .1, f.y) * step(body, 1.));
      pre = mix(pre, fc, fish * .9); cov = max(cov, fish * .9);
    }
  }
  gl_FragColor = vec4(pre * uDim, cov);
}`;

// Shared life on the rocks: swaying kelp and glowing polyp dots.
const LIFE = /* glsl */ `
vec3 kelp(vec2 p, float x0, float y0, float len, float seed, float aa, out float cov){
  cov = 0.;
  if (abs(p.x - x0) > 1.1 || p.y < y0 || p.y > y0 + len) return vec3(0.);
  float t = (p.y - y0) / len;
  float cx = x0 + sin(p.y * 1.3 + uTime * .7 + seed) * .28 * t + sin(p.y * 3.1 + uTime * 1.1 + seed * 2.) * .06 * t;
  float w = mix(.07, .025, t);
  float blade = smoothstep(w + aa, w, abs(p.x - cx));
  // Leaves alternating along the stipe.
  float leafY = fract(p.y * 2.2 + seed);
  float side = step(.5, fract((p.y * 2.2 + seed) * .5)) * 2. - 1.;
  vec2 lp = vec2((p.x - cx) * side - .12, (leafY - .5) * .45);
  float leaf = smoothstep(1., .85, length(lp / vec2(.13, .05))) * step(.15, t);
  cov = max(blade, leaf) * (1. - smoothstep(.9, 1., t));
  vec3 c = mix(uWater * .5, uWater * 1.8, t) * (.7 + .3 * leaf);
  // Light from above catches one edge of the blade; a few bioluminescent beads ride the stipe.
  c += uWater * 1.6 * smoothstep(.0, w, p.x - cx) * blade;
  float bead = exp(-pow((fract(p.y * 1.4 + seed) - .5) * 9., 2.) - pow((p.x - cx) * 30., 2.)) * step(.3, t) * step(.5, h11(floor(p.y * 1.4 + seed) + seed));
  c += mix(uPri, uSec, h11(seed)) * bead * (.6 + 1.6 * uFlash);
  return c;
}
float polyps(vec2 p, float density, out vec3 tint){
  vec2 g = p * 9., gi = floor(g), gf = fract(g) - .5;
  float k = h21(gi + 31.);
  tint = mix(uPri, uSec, h21(gi + 7.));
  return step(1. - density, k) * exp(-dot(gf, gf) * 60.) * (.6 + .4 * sin(uTime * 1.7 + k * 40.));
}
`;

// Mid-distance pinnacles: rounded rock spires (one pierced by an arch), crowned with sea fans.
const MID = /* glsl */ `${COMMON}
uniform vec4 uKick;
${LIFE}
const int N = 10;   // the last four stand beyond a 16:9 frame, for wider screens
float pin(int i, out float c, out float w, out float H){
  c = i == 0 ? -9.6 : i == 1 ? -6.9 : i == 2 ? -4.7 : i == 3 ? 5.1 : i == 4 ? 7.5 : i == 5 ? 10.2 : i == 6 ? -13.6 : i == 7 ? 14.1 : i == 8 ? -17.6 : 18.2;
  w = i == 0 ? 1.3 : i == 1 ? .95 : i == 2 ? .7 : i == 3 ? .8 : i == 4 ? 1.15 : i == 5 ? 1.45 : i == 6 ? 1.1 : i == 7 ? 1.25 : i == 8 ? 1.5 : 1.2;
  H = i == 0 ? 9.5 : i == 1 ? 6.2 : i == 2 ? 3.6 : i == 3 ? 4.6 : i == 4 ? 7.6 : i == 5 ? 10.5 : i == 6 ? 7. : i == 7 ? 8.4 : i == 8 ? 11. : 9.;
  return 0.;
}
void main(){
  float x = vL.x, y = vL.y, fwx = fwidth(x);
  vec3 pre = vec3(0.); float cov = 0.;
  float best = -1e3, bc = 0., bw = 1., bH = 1.;
  for (int i = 0; i < N; i++) {
    float c, w, H; pin(i, c, w, H);
    float u = (x - c) / w;
    float top = -6.3 + H * pow(max(0., 1. - u * u * (1. - .4 * smoothstep(-6., 0., y))), .55) + (fbm3(vec2(x * 2., float(i))) - .5) * .5;
    if (top > best) { best = top; bc = c; bw = w; bH = H; }
  }
  float aa = fwidth(y) * 1.2;
  float rock = 1. - smoothstep(best - aa, best + aa, y);
  // An arch through the pinnacle at x = 7.5.
  rock *= smoothstep(1., 1.06, length((vec2(x, y) - vec2(7.5, -2.6)) / vec2(.5, 1.25)));
  if (rock > 0.) {
    float n = fbm3(vec2(x, y) * 1.1);
    vec3 col = uWater * (.16 + .55 * n);
    col += uWater * 1.1 * smoothstep(best - .35, best, y);
    col *= .65 + .35 * smoothstep(0., .1, cellEdge(vec2(x, y) * 1.6));
    vec3 tint; float pd = polyps(vec2(x, y), .07, tint) * smoothstep(best - 2.5, best - .2, y);
    col += tint * pd * (.35 + 1.6 * uKick.y);
    pre = col * rock; cov = rock;
  }
  // Sea fans: lacy fans on the pinnacle tops.
  for (int i = 0; i < N; i++) {
    float c, w, H; pin(i, c, w, H);
    vec2 tipP = vec2(c, -6.3 + H - .1);
    vec2 d = vec2(x, y) - tipP;
    float R = .75 + .25 * w;
    float rr = length(d), ang = atan(d.x, d.y);
    if (rr < R && abs(ang) < 1.15 && d.y > -.05) {
      // Thin radiating branches joined by a finer lace: lines where the cell coordinate nears its edge.
      float branches = smoothstep(.38, .46, abs(fract(ang * 7. + rr * 1.5 + float(i)) - .5));
      float lace = smoothstep(.4, .47, abs(fract(rr * 9. + vnoise(vec2(ang * 5., rr * 4.)) * .8) - .5)) * .7;
      float f = max(branches, lace) * smoothstep(R, R * .9, rr) * smoothstep(.0, .12, rr);
      vec3 fc = mix(uSec, vec3(.7, .2, .35), .5) * (.1 + .7 * uKick.z) + uWater * .4;
      pre = mix(pre, fc, f * .9); cov = max(cov, f * .9);
    }
  }
  // Kelp rising from the trench floor.
  for (int i = 0; i < 11; i++) {
    float fi = float(i);
    float x0 = i < 7 ? (i < 4 ? -1. : 1.) * (3.8 + h11(fi * 3.1) * 6.5) : (i < 9 ? -1. : 1.) * (11.5 + h11(fi * 3.1) * 8.);
    float kc; vec3 k = kelp(vec2(x, y), x0, -6.5, 3.5 + h11(fi * 7.7) * 3.5, fi * 2.3, fwx, kc);
    pre = mix(pre, k, kc); cov = max(cov, kc);
  }
  gl_FragColor = vec4(pre * uDim, cov);
}`;

// Corner boulders with bioluminescent anemone clusters (tendrils with glowing tips), kelp, polyps.
const ROCKS = /* glsl */ `${COMMON}
uniform vec4 uKick;      // kick envelope arriving at four distances from the centre
uniform vec3 uBaseA, uBaseB;   // anemone base heights (precomputed on the CPU)
${LIFE}
float top(float x){
  float ax = abs(x), s = sign(x);
  float t = -4.3 + min(max(ax - 4.6, 0.) * .62, 3.2) + (fbm(vec2(ax * .7, s * 4.)) - .5) * 1.3;   // mirrored in rockTopJS
  t += smoothstep(7.8, 8.6, ax) * (2.4 + (vnoise(vec2(ax * 2., s)) - .5) * .6);   // tall outer rocks
  return t;
}
vec3 anemone(vec2 p, vec2 base, float seed, float kick){
  vec3 o = vec3(0.);
  if (abs(p.x - base.x) > 1.3 || p.y < base.y - .2 || p.y > base.y + 1.6) return o;
  for (int i = 0; i < 16; i++) {
    float fi = float(i), r = h11(seed + fi * 3.7);
    vec2 b = base + vec2((r - .5) * 1.1, (h11(seed + fi) - .5) * .2);
    float len = .55 + .8 * h11(seed + fi * 1.9);
    float lean = (b.x - base.x) * .9 + (h11(seed + fi * 5.3) - .5) * .5;
    float sway = sin(uTime * (.7 + r * .5) + fi) * .12;
    float t = clamp((p.y - b.y) / len, 0., 1.);
    float cx = b.x + (lean + sway) * t * t;
    float d = abs(p.x - cx);
    float on = step(b.y, p.y) * step(p.y, b.y + len);
    vec2 tip = vec2(b.x + lean + sway, b.y + len);
    float bulb = exp(-dot(p - tip, p - tip) / .0016);
    float halo = exp(-dot(p - tip, p - tip) / .03);
    vec3 c = mix(uSec, uPri, r);
    o += c * (smoothstep(.022, .0, d) * on * (.1 + .4 * t) + bulb * 2. + halo * .3) * (.75 + kick * 2.);
  }
  return o;
}
void main(){
  float x = vL.x, y = vL.y, fwx = fwidth(x);
  float tp = top(x);
  float aa = fwidth(y) * 1.2;
  float cov = 1. - smoothstep(tp - aa, tp + aa, y);
  vec3 pre = vec3(0.);
  if (cov > 0.) {
    vec3 col = uWater * (.12 + .5 * fbm3(vec2(x, y) * 1.3));
    col += uWater * .9 * smoothstep(tp - .4, tp, y);
    float ce = cellEdge(vec2(x, y) * 1.4);
    col *= .65 + .35 * smoothstep(0., .1, ce);
    vec3 tint; float pd = polyps(vec2(x, y) * .8, .06, tint) * smoothstep(tp - 1.8, tp - .15, y);
    col += tint * pd * (.3 + 1.8 * uKick.z);
    pre = col * cov;
  }
  // Kelp behind the anemones.
  for (int i = 0; i < 10; i++) {
    float fi = float(i);
    float x0 = i < 6 ? (i < 3 ? -1. : 1.) * (4.4 + h11(fi * 5.3 + 1.) * 4.6) : (i < 8 ? -1. : 1.) * (10.5 + h11(fi * 5.3 + 1.) * 9.);
    float kc; vec3 k = kelp(vec2(x, y), x0, top(x0) - .1, 1.6 + h11(fi * 2.9) * 2.2, fi * 3.7 + 9., fwx, kc);
    pre = mix(pre, k, kc); cov = max(cov, kc);
  }
  vec3 glow = vec3(0.);
  vec2 p = vec2(x, y);
  glow += anemone(p, vec2(-8.7, uBaseA.x), 1.3, uKick.w);
  glow += anemone(p, vec2(-6.0, uBaseA.y), 7.9, uKick.z);
  glow += anemone(p, vec2(-3.9, uBaseA.z), 31.3, uKick.y);
  glow += anemone(p, vec2(4.2, uBaseB.x), 41.9, uKick.y);
  glow += anemone(p, vec2(6.4, uBaseB.y), 13.1, uKick.z);
  glow += anemone(p, vec2(9.0, uBaseB.z), 21.7, uKick.w);
  gl_FragColor = vec4((pre + glow) * uDim, cov);
}`;

export class DeepSea {
  constructor(parent) {
    this.group = new THREE.Group(); parent.add(this.group);
    const c = () => ({ value: new THREE.Color() });
    this.u = { uTime: { value: 0 }, uDim: { value: 1 }, uFlash: { value: 0 }, uPri: c(), uSec: c(), uAcc: c(), uWater: c() };
    const shared = (extra = {}) => ({ ...this.u, ...extra });
    this.kickU = { value: new THREE.Vector4() };
    // Layers are sized for 4:1 ultrawide and tall portrait screens.
    this.water = backdrop(WATER, shared(), { size: [140, 52], center: [0, 4], z: -42, order: -100, transparent: false });
    this.far = backdrop(CLIFFS, shared({ uFar: { value: .4 } }), { size: [92, 30], center: [0, 4], z: -24, order: -40 });
    this.mid = backdrop(MID, shared({ uKick: this.kickU }), { size: [68, 20], center: [0, 2], z: -17, order: -39 });
    // Anemones sit on the rock tops: evaluate the shader's ridge on the CPU once.
    const rockTopJS = (x) => { const ax = Math.abs(x), s = Math.sign(x), ss = (a, b, v) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
      return -4.3 + Math.min(Math.max(ax - 4.6, 0) * .62, 3.2) + (fbm(ax * .7, s * 4) - .5) * 1.3 + ss(7.8, 8.6, ax) * (2.4 + (vnoise(ax * 2, s) - .5) * .6) - .05; };
    this.rocksU = shared({ uKick: this.kickU,
      uBaseA: { value: new THREE.Vector3(rockTopJS(-8.7), rockTopJS(-6.0), rockTopJS(-3.9)) },
      uBaseB: { value: new THREE.Vector3(rockTopJS(4.2), rockTopJS(6.4), rockTopJS(9.0)) } });
    this.rocks = backdrop(ROCKS, this.rocksU, { size: [50, 12], center: [0, -1], z: -10, order: -38, depthWrite: true });
    for (const m of [this.water, this.far, this.mid, this.rocks]) this.group.add(m);
  }

  setPalette(p) {
    const g = p.glow ?? 1;
    this.u.uPri.value.set(p.primary).multiplyScalar(g);
    this.u.uSec.value.set(p.secondary).multiplyScalar(g);
    this.u.uAcc.value.set(p.accent).multiplyScalar(g);
    this.u.uWater.value.set(p.secondary).lerp(new THREE.Color(p.skin ?? '#102e34'), .55).multiplyScalar(.075);
  }

  update(t, audio, perf, kick) {
    this.u.uTime.value = t; this.u.uDim.value = perf.dim; this.u.uFlash.value = kick.flash;
    this.kickU.value.set(kick.flash, kick.at(t, .05), kick.at(t, .11), kick.at(t, .17));
    this.far.position.x = -perf.look.x * .35; this.mid.position.x = -perf.look.x * .26; this.rocks.position.x = -perf.look.x * .18;
  }
}
