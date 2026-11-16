import * as THREE from 'three';
import { NOISE, backdrop, fbm, vnoise } from '../../core/backdrop.js';
import { KICK_GLSL } from '../../core/glow.js';

// The trench around the angler, in five depths of procedural shader planes (core/backdrop.js):
//   water  — deep blue fading to black, god rays from the far surface, the lantern's light hanging
//            in the water behind it, drifting motes, hazy far ridges and, now and then, a giant
//            silhouette with a row of lights gliding past in the distance;
//   cliffs — towering rock walls with strata and lit ledges;
//   mid    — rock pinnacles (one pierced by an arch) crowned with sea fans, swaying kelp, polyps;
//   rocks  — boulders with glowing anemone clusters, kelp and polyps;
//   fore   — dark, out-of-focus fronds in the lower corners, between the fish and the lens.
// The sea stays dark: the rock is shaped by light (a cold wash from the surface, the lantern's warm
// pool, the anemones' own glow) and each layer sinks into the water's haze with distance. On each
// kick the anemones and polyps flare in a ripple outward from the fish, the motes and specks blink,
// the sea fans glow and the light from above swells.

const COMMON = /* glsl */ `
uniform float uTime, uDim, uFlash, uTall;
uniform vec3 uPri, uSec, uAcc, uWater;
uniform vec4 uLure, uKick;     // the lantern (world position, level); the kick envelope
varying vec3 vL;
${NOISE}
${KICK_GLSL}
// The open water by height: what distant layers fade towards.
vec3 waterAt(float y){ return mix(vec3(.0004, .0016, .004), uWater * 1.05, pow(clamp((y + 12.) / 30., 0., 1.), 1.8)); }
// Rock with a relief taken from its own grain, lit by the surface (cold) and by the lantern, which
// stands 'depth' in front of the layer. 'edge' is the lit crest along the top of a ridge.
vec3 rock(vec2 p, float grain, float depth, float edge){
  float h = fbm3(p * grain), e = .08;
  vec3 n = normalize(vec3((h - fbm3((p + vec2(e, 0.)) * grain)) / e, (h - fbm3((p + vec2(0., e)) * grain)) / e, .9));
  vec3 L = vec3(uLure.xy - p, depth);
  float warm = max(dot(n, normalize(L)), 0.) * uLure.w / (1. + dot(L, L) * .03);
  float cold = max(dot(n, normalize(vec3(-.25, .85, .45))), 0.);
  float tone = .55 + .45 * h;
  return uWater * tone * (.22 + 2.4 * cold + 1.6 * edge) + uAcc * tone * warm * .07;
}`;

const WATER = /* glsl */ `${COMMON}
uniform vec3 uHaze;     // where the lantern stands in front of this plane (xy) and its level
void main(){
  vec2 p = vL.xy;
  vec3 col = waterAt(p.y);
  // God rays fanning down from the surface.
  vec2 o = vec2(0., 34.);
  float a = atan(p.x - o.x, o.y - p.y);
  float r = length(p - o);
  float rays = pow(vnoise(vec2(a * 18., uTime * .12)), 2.6) * .8 + pow(vnoise(vec2(a * 41. + 3., uTime * .2)), 4.) * .5;
  rays *= smoothstep(.75, .0, abs(a)) * exp(-(r - 18.) * .045) * smoothstep(-8., 10., p.y);
  col += mix(uSec, vec3(.55, .85, 1.), .55) * rays * .05 * (1. + uFlash * 1.3);
  col += vec3(.2, .45, .55) * .012 * pow(vnoise(p * vec2(.6, 1.8) + uTime * .25), 3.) * smoothstep(6., 16., p.y);
  // The lantern's light hangs in the water round it: a warm core and a wide, faint veil.
  vec2 hd = (p - uHaze.xy) * vec2(1., 1.25);
  col += uAcc * uHaze.z * (.03 * exp(-dot(hd, hd) * .012) + .012 * exp(-length(hd) * .07));
  // A giant (whale-shark-like) silhouette gliding across the far water every couple of minutes,
  // a row of photophores along its flank. Tall screens see it pass higher up.
  vec2 g = p - vec2(mod(uTime * .6 + 20., 110.) - 55., 7.5 + uTall * 9. + sin(uTime * .05) * 1.2);
  float body = length(g / vec2(6.5, 1.25));
  float tail = step(5.2, g.x) * step(abs(g.y - (g.x - 5.2) * .15), (g.x - 5.) * .55) * step(g.x, 8.4);
  float fin = step(abs(g.x + .6), 1.4 - (g.y - .9) * 1.2) * step(.9, g.y) * step(g.y, 2.2);
  float giant = max(max(1. - smoothstep(.85, 1., body), tail), fin);
  col = mix(col, col * .4, giant * .8);
  col += uSec * .05 * pow(.5 + .5 * cos(g.x * 3.1), 10.) * exp(-pow((g.y + .2) * 5., 2.)) * step(abs(g.x), 5.) * (1. + uFlash * 2.);
  // Far ridges, almost lost in the haze; the crest catches a little light.
  float ridge = -5.5 + fbm3(vec2(p.x * .09, 1.)) * 6. + smoothstep(8., 30., abs(p.x)) * (6. + uTall * 9.);
  col = mix(col, uWater * .3 + waterAt(p.y) * .5 + uWater * .45 * smoothstep(ridge - 1.4, ridge, p.y), smoothstep(ridge + .1, ridge - .1, p.y) * .8);
  // Drifting bioluminescent motes, scattered (not on the cell centres); a few blink brighter on each kick.
  vec2 mp = p * 1.6 + vec2(uTime * .05, sin(uTime * .1) * .3), mi = floor(mp);
  float mk = h21(mi);
  if (mk > .962) {
    vec2 mf = fract(mp) - .5 - (vec2(h21(mi + 3.7), h21(mi + 9.1)) - .5) * .6;
    float tw = .5 + .5 * sin(uTime * (1. + mk * 3.) + mk * 60.);
    col += mix(uPri, uSec, h21(mi + 4.)) * exp(-dot(mf, mf) * 140.) * (.25 + .5 * tw + uFlash * 1.4 * step(.985, mk));
  }
  gl_FragColor = vec4(col * uDim, 1.);
}`;

// Rock walls at the sides (far layer), half lost in the haze.
const CLIFFS = /* glsl */ `${COMMON}
float rockTop(float x){
  float ax = abs(x), s = sign(x);
  float wall = smoothstep(5.5, 15., ax) * (11. + fbm3(vec2(ax * .25, s * 7.)) * 6.) * (1. + uTall * .8);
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
    col = rock(vec2(x, y), .7, 26., smoothstep(top - .6, top, y));
    float strata = smoothstep(.45, .5, fract(y * .55 + fbm3(vec2(x * .4, y * .1)) * 1.4));
    col *= .7 + .4 * strata;
    col *= .6 + .4 * smoothstep(0., .08, cellEdge(vec2(x * .5, y * 1.2)));
    vec2 sc = vec2(x, y) * 6., si = floor(sc);
    vec2 sf = fract(sc) - .5 - (vec2(h21(si + 5.3), h21(si + 8.9)) - .5) * .6;
    float speck = step(.985, h21(si)) * smoothstep(.12, .0, length(sf)) * smoothstep(.65, .9, vnoise(vec2(x, y) * .4 + 2.));
    col += mix(uPri, uSec, h21(si + 3.)) * speck * (.5 + 1.8 * uFlash);
    col = mix(col, waterAt(y) * 1.5 + uWater * .22, .55);     // depth haze
  }
  gl_FragColor = vec4(col * cov * uDim, cov);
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
// Polyps are scattered inside their cells, so they never line up in rows.
float polyps(vec2 p, float density, out vec3 tint){
  vec2 g = p * 9., gi = floor(g);
  vec2 gf = fract(g) - .5 - (vec2(h21(gi + 13.), h21(gi + 23.)) - .5) * .56;
  float k = h21(gi + 31.);
  tint = mix(uPri, uSec, h21(gi + 7.));
  return step(1. - density, k) * exp(-dot(gf, gf) * (50. + 60. * k)) * (.6 + .4 * sin(uTime * 1.7 + k * 40.));
}
`;

// Mid-distance pinnacles: rounded rock spires (one pierced by an arch), crowned with sea fans.
const MID = /* glsl */ `${COMMON}
${LIFE}
const int N = 10;   // the last four stand beyond a 16:9 frame, for wider screens
void pin(int i, out float c, out float w, out float H){
  c = i == 0 ? -9.6 : i == 1 ? -6.9 : i == 2 ? -4.7 : i == 3 ? 5.1 : i == 4 ? 7.5 : i == 5 ? 10.2 : i == 6 ? -13.6 : i == 7 ? 14.1 : i == 8 ? -17.6 : 18.2;
  w = i == 0 ? 1.3 : i == 1 ? .95 : i == 2 ? .7 : i == 3 ? .8 : i == 4 ? 1.15 : i == 5 ? 1.45 : i == 6 ? 1.1 : i == 7 ? 1.25 : i == 8 ? 1.5 : 1.2;
  H = i == 0 ? 9.5 : i == 1 ? 6.2 : i == 2 ? 3.6 : i == 3 ? 4.6 : i == 4 ? 7.6 : i == 5 ? 10.5 : i == 6 ? 7. : i == 7 ? 8.4 : i == 8 ? 11. : 9.;
  H *= 1. + uTall * .8;     // tall screens: the spires climb into the upper half
}
void main(){
  float x = vL.x, y = vL.y, fwx = fwidth(x);
  vec3 pre = vec3(0.); float cov = 0.;
  float best = -1e3;
  for (int i = 0; i < N; i++) {
    float c, w, H; pin(i, c, w, H);
    float u = (x - c) / w;
    best = max(best, -6.3 + H * pow(max(0., 1. - u * u * (1. - .4 * smoothstep(-6., 0., y))), .55) + (fbm3(vec2(x * 2., float(i))) - .5) * .5);
  }
  float aa = fwidth(y) * 1.2;
  float stone = 1. - smoothstep(best - aa, best + aa, y);
  // An arch through the pinnacle at x = 7.5.
  stone *= smoothstep(1., 1.06, length((vec2(x, y) - vec2(7.5, -2.6)) / vec2(.5, 1.25)));
  if (stone > 0.) {
    vec3 col = rock(vec2(x, y), 1.1, 19., smoothstep(best - .35, best, y));
    col *= .65 + .35 * smoothstep(0., .1, cellEdge(vec2(x, y) * 1.6));
    vec3 tint; float pd = polyps(vec2(x, y), .07, tint) * smoothstep(best - 2.5, best - .2, y);
    col += tint * pd * (.35 + 1.6 * kickFlash(uKick, .08 + abs(x) * .015, 3.6));
    col = mix(col, waterAt(y) * 1.5 + uWater * .25, .42);       // depth haze
    pre = col * stone; cov = stone;
  }
  // Sea fans on the pinnacle tops: tapering ribs joined by cross veins over a thin membrane, the
  // outer edge aglow. Every line is anti-aliased against its own footprint, so nothing shimmers.
  for (int i = 0; i < N; i++) {
    float c, w, H; pin(i, c, w, H);
    vec2 d = vec2(x, y) - vec2(c, -6.3 + H - .1);
    float R = .85 + .3 * w, rr = length(d), ang = atan(d.x, d.y);
    if (rr < R && abs(ang) < 1.2 && d.y > -.05) {
      float bc = ang * 6.5 + sin(rr * 3. + float(i)) * .25, vc = rr * 8. / R + vnoise(vec2(ang * 5., rr * 4.)) * .6;
      float rw = .06 + .1 * (1. - rr / R);
      float ribs = 1. - smoothstep(rw, rw + fwidth(bc) * 1.5, abs(fract(bc) - .5));
      float veins = (1. - smoothstep(.07, .07 + fwidth(vc) * 1.5, abs(fract(vc) - .5))) * .5;
      float inside = smoothstep(R, R * .93, rr) * smoothstep(.0, .12, rr) * smoothstep(1.2, 1.08, abs(ang));
      float f = (max(ribs, veins) * .7 + .08) * inside;
      vec3 fc = mix(uSec, uAcc, .2) * (.03 + .07 * smoothstep(R * .7, R, rr) + .45 * kickFlash(uKick, .12 + abs(c) * .015, 3.6)) + uWater * .3;
      pre = mix(pre, fc, f * .8); cov = max(cov, f * .8);
    }
  }
  // Kelp rising from the trench floor.
  for (int i = 0; i < 11; i++) {
    float fi = float(i);
    float x0 = i < 7 ? (i < 4 ? -1. : 1.) * (3.8 + h11(fi * 3.1) * 6.5) : (i < 9 ? -1. : 1.) * (11.5 + h11(fi * 3.1) * 8.);
    float kc; vec3 k = kelp(vec2(x, y), x0, -6.5, (3.5 + h11(fi * 7.7) * 3.5) * (1. + uTall * .6), fi * 2.3, fwx, kc);
    pre = mix(pre, k, kc); cov = max(cov, kc);
  }
  gl_FragColor = vec4(pre * uDim, cov);
}`;

// Boulders with bioluminescent anemone clusters (tapering tendrils with glowing tips), kelp, polyps.
// Twelve clusters: six in a 16:9 frame, six more out to the sides for wide screens.
const CLUSTERS = [-19.6, -16.1, -12.6, -8.7, -6.0, -3.9, 4.2, 6.4, 9.0, 12.9, 16.4, 19.9];
const ROCKS = /* glsl */ `${COMMON}
uniform float uBase[12];     // height of the rock under each cluster (worked out on the CPU)
const float AX[12] = float[12](${CLUSTERS.map((x) => x.toFixed(1)).join(', ')});
${LIFE}
float top(float x){
  float ax = abs(x), s = sign(x);
  float t = -4.3 + min(max(ax - 4.6, 0.) * .62, 3.2) + (fbm(vec2(ax * .7, s * 4.)) - .5) * 1.3;   // mirrored in rockTopJS
  t += smoothstep(7.8, 8.6, ax) * (2.4 + (vnoise(vec2(ax * 2., s)) - .5) * .6);   // tall outer rocks
  return t;
}
vec3 anemone(vec2 p, vec2 base, float seed, float kick){
  vec2 q = p - base;
  // every tendril and its halo end well inside this window, and the window itself fades out
  float window = smoothstep(1.7, 1.35, abs(q.x)) * smoothstep(2.05, 1.75, q.y) * step(-.3, q.y);
  vec3 o = vec3(0.);
  if (window <= 0.) return o;
  for (int i = 0; i < 16; i++) {
    float fi = float(i), r = h11(seed + fi * 3.7);
    vec2 b = base + vec2((r - .5) * 1.1, (h11(seed + fi) - .5) * .2);
    float len = .55 + .8 * h11(seed + fi * 1.9);
    float lean = (b.x - base.x) * .6 + (h11(seed + fi * 5.3) - .5) * .4;
    float sway = sin(uTime * (.7 + r * .5) + fi) * .12;
    float t = clamp((p.y - b.y) / len, 0., 1.);
    float d = abs(p.x - b.x - (lean + sway) * t * t);
    float on = step(b.y, p.y) * step(p.y, b.y + len);
    vec2 tip = p - vec2(b.x + lean + sway, b.y + len);
    vec3 c = mix(uSec, uPri, r);
    o += c * (smoothstep(mix(.03, .009, t), .0, d) * on * (.08 + .34 * t) + exp(-dot(tip, tip) / .0016) * 1.6 + exp(-dot(tip, tip) / .03) * .22) * (.42 + kick * 2.);
  }
  return o * window;
}
void main(){
  float x = vL.x, y = vL.y, fwx = fwidth(x);
  vec2 p = vec2(x, y);
  float tp = top(x);
  float aa = fwidth(y) * 1.2;
  float cov = 1. - smoothstep(tp - aa, tp + aa, y);
  vec3 pre = vec3(0.), glow = vec3(0.), shed = vec3(0.);
  for (int i = 0; i < 12; i++) {
    vec2 base = vec2(AX[i], uBase[i]);
    float kick = kickFlash(uKick, .04 + abs(AX[i]) * .016, 3.6);
    glow += anemone(p, base, 1.3 + float(i) * 7.7, kick);
    // each cluster lights the rock it grows on
    vec2 q = p - base - vec2(0., .5);
    shed += mix(uSec, uPri, .5) * exp(-dot(q, q) * .55) * (.5 + kick * 1.6);
  }
  if (cov > 0.) {
    vec3 col = rock(p, 1.3, 12., smoothstep(tp - .4, tp, y)) + shed * (.012 + .03 * fbm3(p * 1.3));
    col *= .65 + .35 * smoothstep(0., .1, cellEdge(p * 1.4));
    vec3 tint; float pd = polyps(p * .8, .06, tint) * smoothstep(tp - 1.8, tp - .15, y);
    col += tint * pd * (.3 + 1.8 * kickFlash(uKick, .06 + abs(x) * .016, 3.6));
    pre = col * cov;
  }
  // Kelp behind the anemones.
  for (int i = 0; i < 10; i++) {
    float fi = float(i);
    float x0 = i < 6 ? (i < 3 ? -1. : 1.) * (4.4 + h11(fi * 5.3 + 1.) * 4.6) : (i < 8 ? -1. : 1.) * (10.5 + h11(fi * 5.3 + 1.) * 9.);
    float kc; vec3 k = kelp(p, x0, top(x0) - .1, 1.6 + h11(fi * 2.9) * 2.2, fi * 3.7 + 9., fwx, kc);
    pre = mix(pre, k, kc); cov = max(cov, kc);
  }
  gl_FragColor = vec4((pre + glow) * uDim, cov);
}`;

// Foreground: dark fronds between the fish and the lens, far out of focus (wide soft edges), with
// the lantern catching the edge that faces it.
const FORE = /* glsl */ `${COMMON}
void main(){
  vec2 p = vL.xy;
  float cov = 0., lit = 0.;
  for (int i = 0; i < 16; i++) {
    float fi = float(i), side = i < 8 ? -1. : 1., k = mod(fi, 8.);
    // in loose clumps of unequal height, never a row
    float x0 = side * (1.75 + k * 1.05 + h11(fi * 3.3) * 1.3 - step(.5, h11(fi * 5.9)) * .45), y0 = -.6;
    float len = (1.0 + k * .12 + pow(h11(fi * 7.1), 1.6) * 1.9) * (1. + uTall * .7);
    if (abs(p.x - x0) > .9 || p.y > y0 + len) continue;
    float t = clamp((p.y - y0) / len, 0., 1.);
    float cx = x0 + (sin(p.y * 1.2 + uTime * .45 + fi * 1.7) * .16 + sin(p.y * 2.9 + uTime * .8 + fi) * .04) * t + (h11(fi * 9.7) - .6) * side * .55 * t * t;
    float w = mix(.3, .04, pow(t, 1.2)) * (.8 + .2 * sin(p.y * 7. + fi * 2.)) * (.55 + .6 * h11(fi * 2.3));
    float c = (1. - smoothstep(w - .03, w + .09, abs(p.x - cx))) * (1. - smoothstep(.86, 1., t));
    cov = max(cov, c);
    lit = max(lit, c * smoothstep(-w, w, (cx - p.x) * side) * (1. - smoothstep(w * .2, w + .08, abs(p.x - cx)) * .3));
  }
  vec2 dl = uLure.xy - p;
  vec3 col = uWater * .15 + (uAcc * uLure.w * .07 / (1. + dot(dl, dl) * .1) + uWater * 2.2) * lit;
  gl_FragColor = vec4(col * cov * uDim, cov * .94);
}`;

export class DeepSea {
  constructor(parent, quality = {}, camera = null) {
    this.group = new THREE.Group(); parent.add(this.group);
    this.camera = camera;
    const c = () => ({ value: new THREE.Color() });
    this.u = {
      uTime: { value: 0 }, uDim: { value: 1 }, uFlash: { value: 0 }, uTall: { value: 0 }, uPri: c(), uSec: c(), uAcc: c(), uWater: c(),
      uLure: { value: new THREE.Vector4(0, 2.5, 2, 1) }, uKick: { value: new THREE.Vector4(99, 0, 99, 0) },
    };
    const shared = (extra = {}) => ({ ...this.u, ...extra });
    this.haze = { value: new THREE.Vector3(0, 3, 1) };
    // Layers are sized for 4:1 ultrawide and tall portrait screens.
    this.water = backdrop(WATER, shared({ uHaze: this.haze }), { size: [140, 52], center: [0, 4], z: -42, order: -100, transparent: false });
    this.far = backdrop(CLIFFS, shared(), { size: [92, 46], center: [0, 12], z: -24, order: -40 });
    this.mid = backdrop(MID, shared(), { size: [68, 36], center: [0, 10], z: -17, order: -39 });
    // Anemones sit on the rock tops: evaluate the shader's ridge on the CPU once.
    const rockTopJS = (x) => { const ax = Math.abs(x), s = Math.sign(x), ss = (a, b, v) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
      return -4.3 + Math.min(Math.max(ax - 4.6, 0) * .62, 3.2) + (fbm(ax * .7, s * 4) - .5) * 1.3 + ss(7.8, 8.6, ax) * (2.4 + (vnoise(ax * 2, s) - .5) * .6) - .05; };
    this.rocks = backdrop(ROCKS, shared({ uBase: { value: CLUSTERS.map(rockTopJS) } }), { size: [50, 12], center: [0, -1], z: -10, order: -38, depthWrite: true });
    this.group.add(this.water, this.far, this.mid, this.rocks);
    this.fore = null;
    if ((quality.fx ?? 2) >= 1) {
      this.fore = backdrop(FORE, shared(), { size: [40, 9], center: [0, 2], z: 3.4, order: 40 });
      this.group.add(this.fore);
    }
  }

  setPalette(p) {
    const g = p.glow ?? 1;
    this.u.uPri.value.set(p.primary).multiplyScalar(g);
    this.u.uSec.value.set(p.secondary).multiplyScalar(g);
    this.u.uAcc.value.set(p.accent).multiplyScalar(g);
    this.u.uWater.value.set(p.secondary).lerp(new THREE.Color(p.skin ?? '#102e34'), .55).multiplyScalar(.075);
  }

  // Portrait screens: walls, spires, kelp and fronds grow into the extra height.
  setView(view) {
    this.u.uTall.value = Math.min(1, Math.max(0, ((view.fit ?? 1) - 1) / 0.9));
  }

  update(t, audio, perf, kick, lantern) {
    const u = this.u, w = lantern.world;
    u.uTime.value = t; u.uDim.value = perf.dim; u.uFlash.value = kick.flash;
    u.uKick.value.copy(kick.uniform.value);
    u.uLure.value.set(w.x, w.y, w.z, lantern.level);
    // Where the lantern stands in front of the far water, seen from the camera.
    if (this.camera) {
      const c = this.camera.position, s = (this.water.position.z - c.z) / Math.min(-0.5, w.z - c.z);
      this.haze.value.set(c.x + (w.x - c.x) * s, c.y + (w.y - c.y) * s, lantern.level);
    }
    this.far.position.x = -perf.look.x * .3; this.mid.position.x = -perf.look.x * .22; this.rocks.position.x = -perf.look.x * .15;
    if (this.fore) this.fore.position.x = perf.look.x * .08;
  }
}
