import * as THREE from 'three';
import { NOISE, backdrop } from '../../core/backdrop.js';

// Volcanic underworld behind the wyrm, far to near: a cool smoke sky with lightning in it, basalt
// spires with lava falls, a valley of winding lava rivers, ruined gothic arcades with hanging
// braziers, a bank of ground mist, and foreground rocks. Every layer is a procedural shader plane
// (core/backdrop.js).
// Colour script: the lava (uHot → uDeep, uGold at its hottest) is the only saturated warm; the sky
// (uSky) is its cool counterpoint, and distance fades toward it.
// Kick response (uFlash / uRune): lava, cracks, falls and rims surge, braziers flare, the smoke's
// underside and the horizon glow. uBolt: lightning inside the smoke.

const COMMON = /* glsl */ `
uniform float uTime, uDim, uFlash;
uniform vec2 uBolt;
uniform vec3 uHot, uDeep, uGold, uRock, uSky;
varying vec3 vL;
${NOISE}`;

const SKY = /* glsl */ `${COMMON}
void main(){
  vec2 p = vL.xy;
  float h = clamp((p.y + 2.) / 20., 0., 1.);
  // A cool, almost black zenith over the furnace glow of the valley.
  vec3 col = mix(uHot * .07 + uDeep * .05, uSky * .5, smoothstep(.02, .42, h));
  col = mix(col, uSky * .14, smoothstep(.4, 1., h));
  vec2 q = p * vec2(.065, .11) + vec2(uTime * .008, 0.);
  vec2 w = vec2(fbm(q + vec2(0., uTime * .005)), fbm(q + vec2(5.2, 1.3)));
  float c = fbm(q + w * 1.7);
  float below = exp(-max(p.y + 1.5, 0.) * .15);
  // Smoke: lit warm from below (it flares with the kick), its upper banks catching the sky.
  vec3 smoke = mix(uSky * .09 + vec3(.006), (uHot * .3 + uDeep * .14) * (1. + uFlash * .7), smoothstep(.45, .95, c) * below);
  smoke += uSky * .22 * smoothstep(.55, .9, c) * (1. - below);
  col = mix(col, smoke, smoothstep(.3, .68, c) * .92);
  col += (uHot * .6 + uDeep * .4) * .06 * exp(-max(p.y + 1., 0.) * .3) * (1. + uFlash * 1.2);
  // Lightning inside the smoke banks, away from the middle of the frame.
  float cell = vnoise(vec2(p.x * .09 + uBolt.y * 3.7, p.y * .12 + uBolt.y));
  col += (uSky * 2.5 + vec3(.25, .3, .4)) * uBolt.x * smoothstep(.55, .85, cell) * smoothstep(.35, .7, c) * smoothstep(3., 9., abs(p.x));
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
  vec3 warm = uHot * .7 + uDeep * .3;
  vec3 col = uRock * (.55 + .6 * vnoise(vec2(x * 3., y * 1.4 + id)));
  col *= .8 + .25 * step(.5, fract((x - cx) * 5. + id));
  // one flank faces the lava, the other the sky
  float flank = clamp((x - cx) / max(hw, 1e-3), -1., 1.);
  col += warm * smoothstep(-.1, 0., edge) * (.05 + .3 * exp(-ly * .3)) * (1. + uFlash * .8);
  col += warm * .05 * exp(-ly * .25) * clamp(-flank * sign(cx), 0., 1.) * (1. + uFlash * .6);
  col += uSky * .3 * clamp(flank * sign(cx), 0., 1.) * smoothstep(0., 5., ly);
  if (h11(id * 5.3) > .6) {
    float fx = cx + (h11(id * 6.1) - .5) * hw * .7;
    float top = uBase + H * (.4 + .45 * h11(id * 6.7));
    float d = abs(x - fx + sin(y * 2.7 + id) * .05);
    float on = step(y, top) * smoothstep(top, top - .4, y);
    float flow = .5 + .5 * vnoise(vec2(x * 18., y * 2.5 + uTime * 2.6));
    col += (uHot * 1.25 + uGold * .2) * smoothstep(.055, .0, d) * on * flow * (1. + uFlash * .7);
    col += uHot * smoothstep(.45, .0, d) * on * .14 * (1. + uFlash);
  }
  float mist = exp(-max(ly, 0.) * .7);
  col = mix(col, uDeep * .12 + uHot * .08, mist * .7);
  // distance takes the spires toward the sky's colour
  return mix(col, uSky * .2 + uDeep * .04 + uHot * .02, clamp(uHaze + haze, 0., 1.));
}
void main(){
  float x = vL.x, y = vL.y, id, cx, H, e, hw;
  float c = spire(x, y, uCell, 3.1, 1., id, cx, H, e, hw);
  vec3 pre = c > 0. ? shadeSpire(id, cx, H, e, hw, x, y, 0.) * c : vec3(0.);
  float cov = c;
  if (cov < 1.) {
    float c2 = spire(x + 3.7, y, uCell * 1.4, 41.7, 1.25, id, cx, H, e, hw);
    if (c2 > 0.) { pre += shadeSpire(id, cx, H, e, hw, x + 3.7, y, .35) * c2 * (1. - cov); cov += c2 * (1. - cov); }
  }
  gl_FragColor = vec4(pre * uDim, cov);
}`;

// Ruined gothic arcades at both edges: coursed masonry lit from below, pointed arches with lit
// reveals, a brazier hanging in each, rubble banked against the foot of the wall.
const RUINS = /* glsl */ `${COMMON}
uniform float uRune;
float arch(vec2 d, float w, float spring){        // inside a pointed arch opening
  if (d.y < spring) return step(abs(d.x), w);
  vec2 q = vec2(d.x, d.y - spring);
  return step(length(q + vec2(w, 0.)), 2. * w) * step(length(q - vec2(w, 0.)), 2. * w);
}
float archDist(vec2 d, float w, float spring){     // distance to the opening's edge (negative inside)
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
  float inWall = smoothstep(8.3 - aa, 8.3 + aa, ax) * (1. - smoothstep(top - aa, top + aa, y));
  // Rubble: the wall never meets the ground in a straight line.
  float talus = -2.5 + (fbm3(vec2(ax * .9, side * 4.)) - .2) * 1.5 * smoothstep(7.1, 8.8, ax);
  float inTalus = (1. - smoothstep(talus - .03, talus + .03, y)) * smoothstep(7.1, 7.5, ax);
  if (max(inWall, inTalus) <= 0.) { gl_FragColor = vec4(0.); return; }
  float open = 0., near = 9.;
  vec2 bc = vec2(0.);
  for (int k = 0; k < 3; k++) {
    vec2 d = vec2(ax - (9.55 + 2.8 * float(k)), y);
    open = max(open, arch(d, .72, 2.5));
    float dd = archDist(d, .72, 2.5);
    if (dd < near) { near = dd; bc = d; }
  }
  vec3 warm = uHot * .7 + uDeep * .3;
  float up = exp(-(y + 2.5) * .38);                  // lava light climbing the wall
  // Masonry: each course is a ledge whose underside catches the lava and whose top catches the sky.
  vec2 b = vec2(ax / .85 + .5 * step(1., mod(floor(y / .42), 2.)), y / .42);
  vec2 bi = floor(b), bf = fract(b);
  float mortar = smoothstep(.0, .06, min(min(bf.x, 1. - bf.x) * .85, min(bf.y, 1. - bf.y) * .42));
  vec3 stone = uRock * (.5 + .5 * h21(bi + side * 9.)) * (.4 + .6 * mortar) * (.75 + .4 * vnoise(vec2(ax, y) * 2.3));
  stone += warm * up * (.08 + .2 * smoothstep(.3, .0, bf.y) * mortar) * (1. + uFlash * .7);
  stone += uSky * .45 * smoothstep(.75, 1., bf.y) * mortar * smoothstep(-1., 4., y);
  float molding = smoothstep(.0, .05, near) * (1. - smoothstep(.16, .22, near));
  stone = mix(stone, uRock * 1.5 + warm * .14 * up, molding * .7);
  float coverage = inWall * (1. - open);
  vec3 pre = stone * coverage;
  if (open > 0. && inWall > 0.) {
    // The reveal: the wall's thickness, lit by the valley beyond; then the valley's own haze.
    float jamb = smoothstep(-.17, -.13, near);
    vec3 inner = mix(warm * (.04 + .12 * up) * (1. + uFlash), uRock * .9 + warm * .3 * up * (1. + uFlash * .8), jamb);
    float cv = mix(.35, 1., jamb) * inWall;
    // A brazier on a chain in each arch: an iron bowl and a flame that answers the kick.
    float chain = step(abs(bc.x), .014) * step(1.42, bc.y) * step(bc.y, 3.7);
    float bowl = step(length(vec2(bc.x, (bc.y - 1.36) * 1.7)), .2) * step(bc.y, 1.36);
    inner = mix(inner, uRock * .5 + warm * .12 * smoothstep(1.36, 1.16, bc.y), max(chain, bowl));
    cv = max(cv, max(chain, bowl) * inWall);
    float fd = length(vec2(bc.x * 1.7, bc.y - 1.5 - .05 * sin(uTime * 7. + side * 3. + bc.x * 9.)));
    float flick = .8 + .2 * sin(uTime * 11. + side * 5.) * sin(uTime * 6.3 + float(pk));
    inner += uGold * (min(1.4, exp(-fd * 6.) * 1.5 * uRune * flick) + exp(-fd * 1.5) * .22 * uRune) * inWall;
    pre = inner * cv; coverage = cv;
  }
  if (inTalus > coverage) {
    vec3 rub = uRock * (.3 + .9 * fbm3(vec2(ax * 3., y * 3.))) + warm * .22 * smoothstep(talus - .3, talus, y) * (1. + uFlash);
    pre = mix(pre, rub, inTalus); coverage = max(coverage, inTalus);
  }
  gl_FragColor = vec4(pre * uDim, coverage);
}`;

// Valley floor: cracked basalt with a glassy sheen and two lava rivers winding out of the distance.
const GROUND = /* glsl */ `${COMMON}
void main(){
  float x = vL.x, z = -vL.y;
  float dist = -z - 6.;
  float rock = fbm3(vec2(x, z) * .9);
  vec3 warm = uHot * .8 + uDeep * .2;
  vec3 col = uRock * 1.3 * (.35 + rock * 1.1);
  col += uSky * .3 * smoothstep(.55, .8, fbm3(vec2(x * .35, z * 1.6)));      // obsidian streaks catching the sky
  float ce = cellEdge(vec2(x * .8 + rock, z * 1.4) * .6);
  float veins = smoothstep(.04, .0, ce) * smoothstep(.6, .82, vnoise(vec2(x, z) * .3 + 4.));
  col += warm * .5 * veins * (.6 + .4 * vnoise(vec2(x, z) + uTime * .3)) * (1. + uFlash * 1.1);
  for (int k = 0; k < 2; k++) {
    float side = k == 0 ? -1. : 1.;
    float cx = side * (6.4 - dist * .12) + sin(z * .42 + float(k) * 2.) * 1.0 + sin(z * .15 + float(k)) * 1.3;
    float w = .42 + .16 * sin(z * .3 + float(k) * 4.) + dist * .014;
    float d = abs(x - cx);
    float crust = fbm3(vec2((x - cx) * 2.4, z * .8 - uTime * .55));
    float lava = smoothstep(w, w * .6, d);
    // Dark crust plates drift on the flow; the gaps between them burn in the lava's own hue.
    float plates = cellEdge(vec2((x - cx) * 2.6, z * 1.1 - uTime * .35) * 1.2);
    float core = max(smoothstep(.16, .0, plates), smoothstep(.55, .85, crust) * smoothstep(w * .7, 0., d));
    vec3 lc = mix(uDeep * .2 + uHot * .12, uHot * 1.15 + uGold * .2, core);
    col = mix(col, lc * (1. + uFlash * .45), lava);
    col += warm * .3 * exp(-max(d - w, 0.) * .5) * (1. - lava) * (1. + uFlash * .6);
  }
  col = mix(col, uSky * .1 + uDeep * .08 + uHot * .06, smoothstep(14., 30., -z) * .8);
  gl_FragColor = vec4(col * uDim, 1.);
}`;

// Ground mist banked between the arcades and the foreground rocks: it separates the layers.
const MIST = /* glsl */ `${COMMON}
void main(){
  vec2 p = vL.xy;
  float n = fbm(vec2(p.x * .12 + uTime * .02, p.y * .35 - uTime * .012)) * .7 + fbm3(vec2(p.x * .3 - uTime * .03, p.y * .6)) * .3;
  float a = smoothstep(4.5, -1.5, p.y) * smoothstep(-3.8, -2.3, p.y) * smoothstep(.35, .8, n) * .26;
  vec3 col = (uSky * .35 + uDeep * .1 + uHot * .18 * exp(-(p.y + 2.5) * .5)) * (1. + uFlash * .5);
  gl_FragColor = vec4(col * a * uDim, a);
}`;

// Jagged rocks framing the bottom corners: shaded as forms (lava light on the faces that look
// down, sky on the ones that look up), a lit crest, a few thin fissures.
const ROCKS = /* glsl */ `${COMMON}
void main(){
  float x = vL.x, y = vL.y, ax = abs(x);
  float top = -2.95 + min(max(ax - 3.1, 0.) * .5, 1.55) + (vnoise(vec2(ax * .35, 2.)) - .5) * .7 + (fbm3(vec2(ax * .9, sign(x) * 5.)) - .5) * 1.1 + (vnoise(vec2(ax * 4., 1.)) - .5) * .18;
  float aa = fwidth(y) * .8;
  float cov = 1. - smoothstep(top - aa, top + aa, y);
  if (cov <= 0.) discard;
  float n0 = fbm3(vec2(x, y) * 1.6), nx = fbm3(vec2(x + .06, y) * 1.6), ny = fbm3(vec2(x, y + .06) * 1.6);
  vec3 nrm = normalize(vec3((n0 - nx) * 10., (n0 - ny) * 10., 1.));
  vec3 warm = uHot * .75 + uDeep * .25;
  vec3 col = uRock * (.35 + .65 * n0);
  col += warm * .24 * clamp(.35 - nrm.y * .8, 0., 1.) * exp(-(y + 3.2) * .5) * (1. + uFlash * .9);
  col += uSky * .32 * clamp(.2 + nrm.y * .8, 0., 1.) * smoothstep(top - 1.2, top, y);
  col += warm * .3 * smoothstep(top - .1, top, y) * (1. + uFlash * .8);
  float ce = cellEdge(vec2(x, y) * 1.1);
  col += uHot * .55 * smoothstep(.022, .0, ce) * smoothstep(.72, .86, vnoise(vec2(x, y) * .5 + 9.)) * (1. + uFlash * 1.2);
  gl_FragColor = vec4(col * uDim * cov, cov);
}`;

export class Hellscape {
  constructor(parent, quality = {}) {
    this.group = new THREE.Group(); parent.add(this.group);
    const c = () => ({ value: new THREE.Color() });
    this.u = { uTime: { value: 0 }, uDim: { value: 1 }, uFlash: { value: 0 }, uBolt: { value: new THREE.Vector2() }, uHot: c(), uDeep: c(), uGold: c(), uRock: c(), uSky: c() };
    const shared = (extra = {}) => ({ ...this.u, ...extra });
    // Every layer is sized for 4:1 ultrawide and tall portrait screens, with a margin for the camera's own motion.
    this.sky = backdrop(SKY, shared(), { size: [130, 52], center: [0, 4], z: -46, order: -100, transparent: false });
    this.spires = backdrop(SPIRES, shared({ uBase: { value: -2.5 }, uCell: { value: 1.35 }, uHMin: { value: 2.5 }, uHMax: { value: 10.5 }, uHaze: { value: .12 } }),
      { size: [96, 32], center: [0, 13], z: -30, order: -40 });
    this.ground = backdrop(GROUND, shared(), { size: [110, 26], center: [0, 18], y: -2.5, ground: true, order: -39, transparent: false, depthWrite: true });
    this.ruinMat = shared({ uRune: { value: 1 } });
    this.ruins = backdrop(RUINS, this.ruinMat, { size: [66, 9.5], center: [0, 1.3], z: -16, order: -38 });
    // Nearer than the far field: the rocks write depth, so depth of field blurs them by their own distance.
    this.rocks = backdrop(ROCKS, shared(), { size: [44, 4.4], center: [0, -2.2], z: -7, order: -37, depthWrite: true });
    const layers = [this.sky, this.spires, this.ground, this.ruins, this.rocks];
    if ((quality.fx ?? 2) >= 1) {
      this.mist = backdrop(MIST, shared(), { size: [90, 9], center: [0, 0.5], z: -11, order: -37.5 });
      layers.push(this.mist);
    }
    for (const m of layers) this.group.add(m);
  }

  setPalette(p) {
    const g = (p.glow ?? 1) * (p.lavaGain ?? 1);
    const lava = new THREE.Color(p.lava ?? p.primary);
    this.u.uHot.value.copy(lava).multiplyScalar(g);
    this.u.uDeep.value.set(p.lavaDeep ?? p.secondary).multiplyScalar(g);
    this.u.uGold.value.set(p.accent).lerp(lava, .55).multiplyScalar(g);
    this.u.uRock.value.set(p.armor ?? '#3b252b').multiplyScalar(.14);
    this.u.uSky.value.set(p.sky ?? '#1b5263');
  }

  // A portrait screen opens the frame upward: the spires grow to fill it.
  setView(view) {
    const tall = Math.min(1, Math.max(0, (1.5 - (view.aspect || 1.78)) / 0.75));
    this.spires.material.uniforms.uHMax.value = 10.5 + 9 * tall;
    this.spires.material.uniforms.uHMin.value = 2.5 + 3 * tall;
  }

  update(t, audio, perf, kick, bolt = 0, boltSeed = 0) {
    this.u.uTime.value = t; this.u.uDim.value = perf.dim;
    this.u.uFlash.value = kick.flash;
    this.u.uBolt.value.set(bolt * perf.dim, boltSeed);
    this.ruinMat.uRune.value = (.6 + audio.mid * .25 + kick.at(t, .06) * .8) * perf.dim;
    // Gentle parallax with the gaze.
    this.spires.position.x = -perf.look.x * .5; this.ruins.position.x = -perf.look.x * .32;
    this.rocks.position.x = -perf.look.x * .16;
  }
}
