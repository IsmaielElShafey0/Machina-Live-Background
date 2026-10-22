import * as THREE from 'three';
import { NOISE, backdrop } from '../../core/backdrop.js';

// Volcanic underworld behind the wyrm: smoke lit from below, basalt spires with lava falls,
// ruined gothic arcades with glowing rune banners, a valley of winding lava rivers and
// foreground rocks. Every layer is a procedural shader plane (core/backdrop.js).
// Kick response (uFlash / uRune): lava, cracks and falls surge, runes flare, the horizon glows.

const COMMON = /* glsl */ `
uniform float uTime, uDim, uFlash;
uniform vec3 uHot, uDeep, uGold, uRock;
varying vec3 vL;
${NOISE}`;

const SKY = /* glsl */ `${COMMON}
void main(){
  vec2 p = vL.xy;
  float h = clamp((p.y + 2.) / 18., 0., 1.);
  vec3 col = mix(vec3(.05, .012, .006), vec3(.006, .003, .004), smoothstep(0., .55, h));
  vec2 q = p * vec2(.065, .11) + vec2(uTime * .008, 0.);
  vec2 w = vec2(fbm(q + vec2(0., uTime * .005)), fbm(q + vec2(5.2, 1.3)));
  float c = fbm(q + w * 1.7);
  float below = exp(-max(p.y + 1.5, 0.) * .16);
  vec3 lit = uHot * .26 + uDeep * .12;
  vec3 smoke = mix(vec3(.010, .006, .007), lit, smoothstep(.45, .95, c) * below);
  col = mix(col, smoke, smoothstep(.3, .68, c) * .94);
  col += (uHot * .6 + uDeep * .4) * .045 * exp(-max(p.y + 1., 0.) * .35) * (1. + uFlash * 1.4);
  gl_FragColor = vec4(col * uDim, 1.);
}`;

// Basalt spires, two rows; lava pours down some of them.
const SPIRES = /* glsl */ `${COMMON}
uniform float uBase, uCell, uHMin, uHMax, uHaze;
float spire(float x, float y, float cell, float seed, float hs, out float id, out float cx, out float H, out float edge, out float hw){
  float best = 0.; id = 0.; cx = 0.; H = 1.; edge = 1.; hw = 1.;
  float i0 = floor(x / cell);
  for (int k = -1; k <= 1; k++) {
    float i = i0 + float(k), j = i + seed;
    float c = (i + .5 + (h11(j * 1.7) - .5) * .6) * cell;
    float r = h11(j * 2.3);
    float env = .28 + 1.05 * smoothstep(3., 16., abs(c));
    float hh = (uHMin + (uHMax - uHMin) * r * r) * env * hs;
    float t = clamp((y - uBase) / hh, 0., 1.);
    float bw = cell * (.38 + .3 * h11(j * 3.1));
    float jag = (vnoise(vec2(y * 3.2, j * 7.)) - .5) * .5 * bw + (vnoise(vec2(y * 10., j * 3.)) - .5) * .14 * bw;
    float w = bw * pow(1. - t, .75) + jag * (1. - t) * .6;
    float dx = abs(x - c) - w;
    float aa = fwidth(x) * .8;
    float cov = (1. - smoothstep(-aa, aa, dx)) * step(y, uBase + hh) * step(uBase - .4, y);
    if (cov > best) { best = cov; id = j; cx = c; H = hh; edge = dx; hw = w; }
  }
  return best;
}
vec3 shadeSpire(float id, float cx, float H, float edge, float hw, float x, float y, float haze){
  float ly = y - uBase;
  vec3 col = uRock * (.55 + .6 * vnoise(vec2(x * 3., y * 1.4 + id)));
  col *= .8 + .25 * step(.5, fract((x - cx) * 5. + id));
  col += (uHot * .7 + uDeep * .3) * smoothstep(-.1, 0., edge) * (.05 + .3 * exp(-ly * .3));
  if (h11(id * 5.3) > .6) {
    float fx = cx + (h11(id * 6.1) - .5) * hw * .7;
    float top = uBase + H * (.4 + .45 * h11(id * 6.7));
    float d = abs(x - fx + sin(y * 2.7 + id) * .05);
    float on = step(y, top) * smoothstep(top, top - .4, y);
    float flow = .5 + .5 * vnoise(vec2(x * 18., y * 2.5 + uTime * 2.6));
    col += (uHot * 1.7 + vec3(.35, .16, 0.)) * smoothstep(.055, .0, d) * on * flow * (1. + uFlash * 1.4);
    col += uHot * smoothstep(.45, .0, d) * on * .14 * (1. + uFlash);
  }
  float mist = exp(-max(ly, 0.) * .7);
  col = mix(col, uDeep * .12 + uHot * .08, mist * .7);
  return mix(col, uDeep * .07 + uHot * .03, clamp(uHaze + haze, 0., 1.));
}
void main(){
  float x = vL.x, y = vL.y, id, cx, H, e, hw;
  float c = spire(x, y, uCell, 3.1, 1., id, cx, H, e, hw);
  vec3 pre = c > 0. ? shadeSpire(id, cx, H, e, hw, x, y, 0.) * c : vec3(0.);
  float cov = c;
  if (cov < 1.) {
    float c2 = spire(x + 3.7, y, uCell * 1.4, 41.7, 1.25, id, cx, H, e, hw);
    if (c2 > 0.) { pre += shadeSpire(id, cx, H, e, hw, x + 3.7, y, .3) * c2 * (1. - cov); cov += c2 * (1. - cov); }
  }
  gl_FragColor = vec4(pre * uDim, cov);
}`;

// Ruined gothic arcades at both edges: block masonry, pointed arches, rune banners.
const RUINS = /* glsl */ `${COMMON}
uniform float uRune;
float arch(vec2 d, float w, float spring){        // inside a pointed arch opening
  if (d.y < spring) return step(abs(d.x), w);
  vec2 q = vec2(d.x, d.y - spring);
  return step(length(q + vec2(w, 0.)), 2. * w) * step(length(q - vec2(w, 0.)), 2. * w);
}
float archDist(vec2 d, float w, float spring){     // approximate distance outside the opening
  if (d.y < spring) return abs(d.x) - w;
  vec2 q = vec2(d.x, d.y - spring);
  return max(length(q + vec2(w, 0.)), length(q - vec2(w, 0.))) - 2. * w;
}
void main(){
  float x = vL.x, y = vL.y, ax = abs(x), side = sign(x);
  float aa = fwidth(x) * .8;
  float top = 4.9 + (vnoise(vec2(ax * 1.3, side * 3.)) - .5) * .7 + (vnoise(vec2(ax * 5., side)) - .5) * .18;
  top -= smoothstep(10.6, 11.2, ax) * smoothstep(12.4, 11.6, ax) * 1.1;       // broken bay
  // Past the third bay the arcade has collapsed: the wall drops in jagged courses to a low rubble
  // line, and only broken piers stand further along the valley (seen on ultrawide screens).
  top -= smoothstep(15.9, 18.6, ax) * (4.1 + (vnoise(vec2(ax * 2.2, side * 7.)) - .5) * 1.2);
  float pk = floor(ax / 2.8), pc = (pk + .5) * 2.8;
  if (ax > 19.5 && h11(pk * 3.7 + side * 11.) > .3 && abs(ax - pc) < .34 + (vnoise(vec2(y * 3., pk)) - .5) * .1)
    top = max(top, 1.4 + 3.2 * h11(pk * 5.1 + side * 3.) + (vnoise(vec2(ax * 9., pk)) - .5) * .5);
  float wall = smoothstep(8.3 - aa, 8.3 + aa, ax) * (1. - smoothstep(top - aa, top + aa, y)) * step(-3.5, y);
  if (wall <= 0.) { gl_FragColor = vec4(0.); return; }
  float open = 0., near = 9.;
  vec2 bc = vec2(0.);
  for (int k = 0; k < 3; k++) {
    float cx = 9.55 + 2.8 * float(k);
    vec2 d = vec2(ax - cx, y);
    open = max(open, arch(d, .72, 2.5));
    float dd = archDist(d, .72, 2.5);
    if (dd < near) { near = dd; bc = d; }
  }
  // Masonry with mortar lines, per-block tone, a lit molding around each arch.
  vec2 b = vec2(ax / .85 + .5 * step(1., mod(floor(y / .42), 2.)), y / .42);
  vec2 bi = floor(b), bf = fract(b);
  float mortar = smoothstep(.0, .06, min(min(bf.x, 1. - bf.x) * .85, min(bf.y, 1. - bf.y) * .42));
  vec3 stone = uRock * (.45 + .55 * h21(bi + side * 9.)) * (.35 + .65 * mortar);
  stone *= .75 + .4 * vnoise(vec2(ax, y) * 2.3);
  float molding = smoothstep(.0, .05, near) * (1. - smoothstep(.16, .22, near));
  stone = mix(stone, uRock * 1.3, molding * .6);
  stone += (uHot * .7 + uDeep * .3) * .07 * exp(-(y + 3.) * .45);          // lava light from below
  stone += uHot * .12 * molding * smoothstep(2., -2.5, y) * (1. + uFlash * .6);
  stone += uDeep * .008;
  float coverage = wall * (1. - open);
  vec3 pre = stone * coverage;
  // Rune banner hanging inside each arch.
  float bx = abs(bc.x);
  if (open > 0. && bx < .2 && bc.y > -.2 && bc.y < 3.15) {
    vec2 u = vec2(bc.x / .2, bc.y);
    vec3 cloth = vec3(.016, .008, .01);
    float g = 0.;
    g = max(g, smoothstep(.09, .03, abs(u.x)) * step(.3, u.y) * step(u.y, 2.9));            // spine
    float cell = floor(u.y / .55), fy = fract(u.y / .55) - .5, kind = h11(cell + side * 13.);
    vec2 gp = vec2(u.x, fy * 2.75);
    if (kind < .35) g = max(g, smoothstep(.12, .04, abs(length(gp) - .62)));                  // ring
    else if (kind < .6) g = max(g, smoothstep(.1, .03, abs(abs(gp.x) + abs(gp.y) - .6)));    // diamond
    else if (kind < .8) g = max(g, smoothstep(.1, .03, abs(gp.y - abs(gp.x) * .8)) * step(abs(gp.x), .7)); // chevron
    else g = max(g, smoothstep(.1, .03, abs(gp.y)) * step(abs(gp.x), .75));                   // bar
    g *= step(.3, u.y) * step(u.y, 2.95);
    float edge = smoothstep(.85, 1., abs(u.x));
    vec3 c = cloth + uGold * (g * (.9 + .25 * sin(uTime * 1.3 + cell)) + edge * .25) * uRune;
    c += uGold * .08 * uRune * smoothstep(1.4, 0., length(gp));
    pre = c; coverage = 1.;
  }
  // Warm haze glowing inside the empty openings.
  if (open > 0. && coverage < 1.) { pre += (uHot * .6 + uDeep * .4) * .03 * smoothstep(3.5, -2., y) * wall; coverage = max(coverage, .25 * wall); }
  gl_FragColor = vec4(pre * uDim, coverage);
}`;

// Valley floor: cracked basalt and two lava rivers winding out of the distance.
const GROUND = /* glsl */ `${COMMON}
void main(){
  float x = vL.x, z = -vL.y;
  float dist = -z - 6.;
  float rock = fbm3(vec2(x, z) * .9);
  vec3 col = uRock * .45 * (.35 + rock * 1.1);
  float ce = cellEdge(vec2(x * .8 + rock, z * 1.4) * .6);
  float veins = smoothstep(.045, .0, ce) * smoothstep(.62, .82, vnoise(vec2(x, z) * .3 + 4.));
  col += (uHot * .85 + uDeep * .15) * .45 * veins * (.6 + .4 * vnoise(vec2(x, z) + uTime * .3)) * (1. + uFlash * 1.3);
  for (int k = 0; k < 2; k++) {
    float side = k == 0 ? -1. : 1.;
    float cx = side * (6.4 - dist * .12) + sin(z * .42 + float(k) * 2.) * 1.0 + sin(z * .15 + float(k)) * 1.3;
    float w = .34 + .14 * sin(z * .3 + float(k) * 4.) + dist * .014;
    float d = abs(x - cx);
    float crust = fbm3(vec2((x - cx) * 2.4, z * .8 - uTime * .55));
    float lava = smoothstep(w, w * .6, d);
    // Dark crust plates drift on the flow; the gaps between them and the centre burn.
    float plates = cellEdge(vec2((x - cx) * 2.6, z * 1.1 - uTime * .35) * 1.2);
    float core = max(smoothstep(.16, .0, plates), smoothstep(.55, .85, crust) * smoothstep(w * .7, 0., d));
    vec3 lc = mix(uDeep * .16 + uHot * .1, uHot * 1.9 + vec3(.6, .35, .08), core);
    col = mix(col, lc * (1. + uFlash * .9), lava);
    col += (uHot * .8 + uDeep * .2) * .22 * exp(-max(d - w, 0.) * 1.6) * (1. - lava) * (1. + uFlash * .7);
  }
  col = mix(col, uDeep * .1 + uHot * .07, smoothstep(16., 30., -z) * .8);
  gl_FragColor = vec4(col * uDim, 1.);
}`;

// Jagged rocks framing the bottom corners, rim-lit by the lava.
const ROCKS = /* glsl */ `${COMMON}
void main(){
  float x = vL.x, y = vL.y, ax = abs(x);
  float top = -2.95 + min(max(ax - 3.1, 0.) * .5, 1.55) + (vnoise(vec2(ax * .35, 2.)) - .5) * .7 + (fbm3(vec2(ax * .9, sign(x) * 5.)) - .5) * 1.1 + (vnoise(vec2(ax * 4., 1.)) - .5) * .18;
  float aa = fwidth(y) * .8;
  float cov = 1. - smoothstep(top - aa, top + aa, y);
  if (cov <= 0.) { gl_FragColor = vec4(0.); return; }
  vec3 col = uRock * .5 * (.3 + 1.1 * fbm3(vec2(x, y) * 1.8)) * (.8 + .4 * step(.5, fract(fbm3(vec2(x, y) * .7) * 6.)));
  col += (uHot * .75 + uDeep * .25) * .35 * smoothstep(top - .14, top, y);
  float ce = cellEdge(vec2(x, y) * 1.3);
  col += uHot * .5 * smoothstep(.05, .0, ce) * smoothstep(.55, .8, vnoise(vec2(x, y) * .6 + 9.)) * (1. + uFlash * 1.3);
  gl_FragColor = vec4(col * uDim * cov, cov);
}`;

export class Hellscape {
  constructor(parent) {
    this.group = new THREE.Group(); parent.add(this.group);
    const c = () => ({ value: new THREE.Color() });
    this.u = { uTime: { value: 0 }, uDim: { value: 1 }, uFlash: { value: 0 }, uHot: c(), uDeep: c(), uGold: c(), uRock: c() };
    const shared = (extra = {}) => ({ ...this.u, ...extra });
    // Every layer is sized for 4:1 ultrawide and tall portrait screens.
    this.sky = backdrop(SKY, shared(), { size: [130, 52], center: [0, 4], z: -46, order: -100, transparent: false });
    this.spires = backdrop(SPIRES, shared({ uBase: { value: -2.5 }, uCell: { value: 1.35 }, uHMin: { value: 2.5 }, uHMax: { value: 10.5 }, uHaze: { value: .05 } }),
      { size: [96, 18], center: [0, 6], z: -30, order: -40 });
    this.ground = backdrop(GROUND, shared(), { size: [110, 26], center: [0, 18], y: -2.5, ground: true, order: -39, transparent: false, depthWrite: true });
    this.ruinMat = shared({ uRune: { value: 1 } });
    this.ruins = backdrop(RUINS, this.ruinMat, { size: [66, 9.5], center: [0, 1.3], z: -16, order: -38 });
    this.rocks = backdrop(ROCKS, shared(), { size: [44, 4.4], center: [0, -2.2], z: -7, order: -37 });
    for (const m of [this.sky, this.spires, this.ground, this.ruins, this.rocks]) this.group.add(m);
  }

  setPalette(p) {
    const g = p.glow ?? 1;
    this.u.uHot.value.set(p.primary).multiplyScalar(g);
    this.u.uDeep.value.set(p.secondary).multiplyScalar(g);
    this.u.uGold.value.set(p.accent).lerp(new THREE.Color(p.primary), .35).multiplyScalar(g * 1.15);
    this.u.uRock.value.set(p.armor ?? '#3b252b').multiplyScalar(.16);
  }

  update(t, audio, perf, kick) {
    this.u.uTime.value = t; this.u.uDim.value = perf.dim;
    this.u.uFlash.value = kick.flash;
    this.ruinMat.uRune.value = (.55 + audio.mid * .25 + kick.at(t, .06) * 1.6) * perf.dim;
    // Gentle parallax with the gaze.
    this.spires.position.x = -perf.look.x * .5; this.ruins.position.x = -perf.look.x * .32;
    this.rocks.position.x = -perf.look.x * .16;
  }
}
