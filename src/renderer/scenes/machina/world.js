import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { backdrop, NOISE } from '../../core/backdrop.js';
import { KICK_GLSL, GlowField } from '../../core/glow.js';

// The docking bay MX-07 stands in. Far: a megastructure wall of windows, LED columns and vent fans.
// Mid: hangar ribs marching away, line-array speaker stacks, a wet deck with light lanes. Near: the
// resonator dish behind the head (the dark plate the spectrum halo plays on), gantry arms clamped
// on the pauldrons, an overhead truss with hanging cables, drifting haze.
// Everything is unlit (the stage's lights fall off long before they get here) and shaded by a small
// lighting model of its own: primary from the left, secondary from the right, haze with distance.
// Every light answers the kick a little later the further it is from the robot, so each beat runs
// down the bay as a wave. Nine draw calls.

const TAU = Math.PI * 2;
const WALL_Z = -34;
const FLOOR_Y = -2.6;
const DISH = { x: 0, y: 2.25, z: -2.05, r: 3.05 };
const RIB_Z = -5, RIB_STEP = 3.6;

const WALL_FRAG = /* glsl */ `
uniform vec3 uPrimary, uSecondary, uAccent;
uniform vec4 uKick;
uniform float uTime, uDim, uLevel;
varying vec3 vL;
${NOISE}
${KICK_GLSL}
void main() {
  vec2 p = vL.xy;
  vec3 tint = mix(uPrimary, uSecondary, smoothstep(-26.0, 26.0, p.x));
  // haze pools above the deck and thins with height
  float haze = exp(-max(p.y + 2.6, 0.0) * 0.065);
  float high = smoothstep(44.0, 14.0, p.y);
  vec3 col = vec3(0.011, 0.014, 0.023) * (0.4 + 1.0 * haze) + tint * 0.012 * haze;

  // plating: brick-laid plates with dark seams, each a slightly different tone
  vec2 g = p / vec2(3.5, 1.7);
  g.x += 0.5 * mod(floor(g.y), 2.0);
  vec2 gf = fract(g);
  float seam = smoothstep(0.0, 0.04, min(min(gf.x, 1.0 - gf.x) * 3.5, min(gf.y, 1.0 - gf.y) * 1.7));
  col *= (0.5 + 0.5 * seam) * (0.75 + 0.5 * h21(floor(g)));

  // pilasters every 7 units carry a climbing column of LEDs
  float pid = floor(p.x / 7.0 + 0.5);
  float px = p.x - 7.0 * pid;
  float pil = smoothstep(0.95, 0.8, abs(px));
  col = mix(col, col * 1.8 + vec3(0.004), pil);
  float kx = kickFlash(uKick, 0.22 + abs(p.x) * 0.012, 4.5);
  float run = step(0.35, fract(p.y * 0.45 - uTime * 0.12 + h11(pid) * 3.0));
  float led = smoothstep(0.1, 0.04, abs(px)) * run * smoothstep(-2.6, -1.0, p.y) * high;
  vec3 ledCol = mix(tint, uAccent, step(0.6, h11(pid * 3.7 + 1.0)));
  col += ledCol * led * (0.3 + 0.7 * kx) * uDim;
  col += ledCol * exp(-abs(px) * 2.0) * 0.016 * (1.0 + 2.5 * kx) * uDim * high;

  // decks every 3.4 units: a row of small windows over a catwalk light
  float deck = floor(p.y / 3.4), dy = p.y - 3.4 * deck;
  float wid = floor(p.x / 0.62), wx = fract(p.x / 0.62);
  float on = step(0.55, h21(vec2(wid, deck)));
  float win = on * smoothstep(0.08, 0.16, wx) * smoothstep(0.92, 0.84, wx) * smoothstep(1.25, 1.33, dy) * smoothstep(1.8, 1.72, dy);
  win *= (1.0 - pil) * step(-1.0, p.y) * high;
  vec3 winCol = mix(vec3(1.0, 0.82, 0.6), tint, 0.5 + 0.5 * h21(vec2(wid, deck + 7.0)));
  float tw = 0.75 + 0.25 * sin(uTime * (0.6 + h11(wid) * 2.0) + wid);
  col += winCol * win * (0.16 + 0.34 * kx) * tw * uDim;
  col += tint * smoothstep(0.06, 0.0, abs(dy - 1.05)) * (1.0 - pil) * 0.05 * uDim * step(-1.0, p.y) * high;

  // vent fans, backlit through slowly turning blades, one every 28 units. The middle one sits
  // above the dish: tall screens look straight up at it.
  vec2 q = vec2(p.x - 28.0 * floor(p.x / 28.0 + 0.5), p.y - 13.5);
  float r = length(q);
  if (r < 9.0) {
    float a = atan(q.y, q.x) + uTime * 0.22;
    float gap = smoothstep(0.3, 0.42, abs(fract(a * 7.0 / 6.2831853) - 0.5));
    float disc = smoothstep(5.2, 5.05, r);
    vec3 back = (vec3(0.5, 0.62, 0.8) * 0.5 + tint * 0.5) * (0.26 + 0.12 * uLevel + 0.26 * kx) * uDim;
    col += back * exp(-max(r - 5.2, 0.0) * 0.9) * 0.3 * step(5.2, r);       // spill onto the wall
    col = mix(col, back * gap * (0.5 + 0.5 * smoothstep(5.2, 1.0, r)) + vec3(0.004), disc);
    col = mix(col, vec3(0.024, 0.028, 0.037), smoothstep(0.34, 0.22, abs(r - 5.45)));   // housing
    col = mix(col, vec3(0.02, 0.023, 0.03), smoothstep(1.1, 0.95, r));                    // hub
  }
  col *= 0.3 + 0.7 * smoothstep(75.0, 24.0, p.y);
  gl_FragColor = vec4(col, 1.0);
}`;

const FLOOR_FRAG = /* glsl */ `
uniform vec3 uPrimary, uSecondary, uAccent, uFog;
uniform vec4 uKick;
uniform float uTime, uDim;
varying vec3 vL;
${NOISE}
${KICK_GLSL}
void main() {
  float x = vL.x, z = vL.y;                     // z grows away from the hero, toward the far wall
  vec3 tint = mix(uPrimary, uSecondary, smoothstep(-10.0, 10.0, x));
  vec2 g = vec2(x, z) / 2.4, gf = abs(fract(g) - 0.5);
  float seam = smoothstep(0.455, 0.49, max(gf.x, gf.y));
  vec3 col = vec3(0.014, 0.017, 0.024) * (0.75 + 0.5 * h21(floor(g))) * (1.0 - 0.55 * seam);
  // wet patches smear the bay lights out
  float wet = smoothstep(0.35, 0.75, fbm3(vec2(x, z) * 0.22));
  // light lanes let into the deck run to the far wall; every kick chases down them
  vec3 lane = vec3(0.0);
  for (int i = 0; i < 3; i++) {
    float d = abs(abs(x) - (4.6 + float(i) * 6.2));
    float k = kickFlash(uKick, 0.05 + z * 0.028, 5.0);
    float dash = step(0.45, fract(z * 0.22 - uTime * 0.25 + float(i) * 0.3));
    vec3 c = i == 1 ? uAccent : tint;
    lane += c * (smoothstep(0.1, 0.05, d) * (0.2 + 0.35 * dash + 1.0 * k) + exp(-d * 1.6) * (0.014 + 0.035 * wet) * (1.0 + 3.0 * k));
  }
  col += lane * uDim;
  // each rib's strips pool on the deck below it
  float zr = (z - 5.0) / 3.6, ri = floor(zr + 0.5);
  float pool = exp(-pow((zr - ri) * 3.6, 2.0) * 0.9) * step(-0.5, ri) * step(ri, 6.5);
  float kr = kickFlash(uKick, 0.05 + ri * 0.06, 4.5);
  col += tint * pool * exp(-pow((abs(x) - 8.6) * 0.35, 2.0)) * (0.025 + 0.04 * wet) * (1.0 + 2.5 * kr) * uDim;
  col = mix(col, uFog, 1.0 - exp(-length(vec2(x, z + 9.4)) * 0.026));
  gl_FragColor = vec4(col, 1.0);
}`;

// The resonator dish: a machined disc whose grooves throw a turntable sheen in the two rim colours.
const DISH_FRAG = /* glsl */ `
uniform vec3 uPrimary, uSecondary;
uniform vec4 uKick, uDish;       // uDish: centre x, y, radius, sub-bass
uniform float uDim;
varying vec3 vL;
${KICK_GLSL}
void main() {
  vec2 q = vL.xy - uDish.xy;
  float r = length(q) / uDish.z;
  if (r > 1.0) discard;
  float a = atan(q.y, q.x);
  // grooves, band-limited so they never shimmer
  float gx = r * 190.0;
  float groove = mix(0.5 + 0.5 * sin(gx), 0.5, smoothstep(0.8, 2.5, fwidth(gx)));
  float ring = smoothstep(0.012, 0.004, min(min(abs(r - 0.62), abs(r - 0.8)), abs(r - 0.925)));
  float arc = (0.5 - abs(fract(a * 16.0 / 6.2831853) - 0.5)) * 0.3927 * r * uDish.z;   // distance to the nearest of 16 sector seams
  float seam = smoothstep(0.02, 0.006, arc) * step(0.62, r);
  vec3 col = vec3(0.014, 0.016, 0.023) * (0.55 + 0.45 * groove) * (1.0 - 0.6 * max(ring, seam));
  float lp = pow(abs(cos(a - 2.45)), 26.0), ls = pow(abs(cos(a - 0.69)), 26.0), lt = pow(abs(cos(a - 1.5708)), 60.0);
  vec3 sheen = (uPrimary * lp + uSecondary * ls) * 0.04 + vec3(0.6, 0.7, 1.0) * lt * 0.016;
  col += sheen * (0.4 + 0.6 * groove) * smoothstep(0.1, 0.5, r) * uDim;
  // every kick sends a ring out across the dish
  vec3 tint = mix(uPrimary, uSecondary, 0.5 + 0.5 * cos(a));
  col += tint * kickFlash(uKick, r * 0.42, 5.5) * (0.02 + 0.06 * groove) * uDim;
  // collar with tick lights that flash round from the top
  float collar = smoothstep(0.925, 0.94, r);
  col = mix(col, vec3(0.036, 0.04, 0.052) * (0.7 + 0.5 * smoothstep(0.94, 1.0, r)), collar);
  float tick = smoothstep(0.22, 0.14, abs(fract(a * 48.0 / 6.2831853) - 0.5)) * smoothstep(0.016, 0.008, abs(r - 0.965));
  col += tint * tick * (0.14 + 0.8 * kickFlash(uKick, 0.1 + abs(atan(q.x, q.y)) * 0.11, 5.0)) * uDim;
  // darker toward the middle, where the halo and the head sit; the sub-bass breathes through it
  col *= mix(0.45, 1.0, smoothstep(0.15, 0.85, r));
  col += tint * uDish.w * 0.014 * smoothstep(0.62, 0.0, r) * uDim;
  gl_FragColor = vec4(col, 1.0);
}`;

// Structure (ribs, gantries, truss, cabinets as instanced boxes; cables as plain tubes).
const BAY_VERT = /* glsl */ `
varying vec3 vW, vN, vB, vS, vF;
void main() {
  #ifdef USE_INSTANCING
    mat4 m = modelMatrix * instanceMatrix;
  #else
    mat4 m = modelMatrix;
  #endif
  vS = vec3(length(m[0].xyz), length(m[1].xyz), length(m[2].xyz));
  vB = position;
  vF = normal;
  vN = normalize(mat3(m) * (normal / (vS * vS)));
  vec4 w = m * vec4(position, 1.0);
  vW = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
const BAY_FRAG = /* glsl */ `
uniform vec3 uPrimary, uSecondary, uFog;
uniform vec4 uKick;
uniform float uDim;
varying vec3 vW, vN, vB, vS, vF;
${KICK_GLSL}
void main() {
  vec3 n = normalize(vN);
  vec3 tint = mix(uPrimary, uSecondary, smoothstep(-5.0, 5.0, vW.x));
  float dist = distance(vW, cameraPosition);
  vec3 albedo = vec3(0.03, 0.034, 0.043);
#ifndef PLAIN
  // each face in its own world-size coordinates: plate seams every 1.5 units and a worn bright edge
  vec3 s = vB * vS, h = vS * 0.5, f = abs(vF);
  vec2 uv = f.x > 0.5 ? s.zy : f.y > 0.5 ? s.xz : s.xy;
  vec2 hs = f.x > 0.5 ? h.zy : f.y > 0.5 ? h.xz : h.xy;
  vec2 e = hs - abs(uv);
  vec2 pf = (0.5 - abs(fract(uv / 1.5) - 0.5)) * 1.5;
  albedo *= 1.0 - 0.5 * smoothstep(0.03, 0.01, min(pf.x, pf.y));
  albedo += vec3(0.034, 0.038, 0.048) * smoothstep(0.07, 0.015, min(e.x, e.y));
#endif
  float top = max(n.y, 0.0), front = max(n.z, 0.0), inward = max(-n.x * sign(vW.x), 0.0), under = max(-n.y, 0.0);
  float k = kickFlash(uKick, 0.03 + dist * 0.012, 4.5);
  vec3 col = albedo * (0.22 + 0.5 * top + 0.35 * front) * vec3(0.8, 0.9, 1.1);
  col += albedo * tint * (0.9 * inward + 0.5 * under + 0.25) * (1.0 + 1.6 * k) * uDim;
  col = mix(col, uFog, 1.0 - exp(-max(dist - 9.0, 0.0) * 0.03));
  gl_FragColor = vec4(col, 1.0);
}`;

// Light strips: instanced boxes, each with a palette role, a resting level and its own kick delay.
const STRIP_VERT = /* glsl */ `
attribute vec4 aStrip;      // palette role, resting level, kick delay (s), blinks per second (0 = steady)
uniform vec3 uRole[3];
uniform vec4 uKick;
uniform float uDim, uTime;
varying vec3 vColor;
${KICK_GLSL}
void main() {
  vec4 w = modelMatrix * instanceMatrix * vec4(position, 1.0);
  float blink = aStrip.w > 0.0 ? step(0.5, fract(uTime * aStrip.w)) : 1.0;
  float fade = exp(-max(distance(w.xyz, cameraPosition) - 9.0, 0.0) * 0.02);
  vColor = uRole[int(aStrip.x + 0.5)] * (aStrip.y * blink + 0.8 * kickFlash(uKick, aStrip.z, 4.5)) * uDim * fade;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
const STRIP_FRAG = /* glsl */ `
varying vec3 vColor;
void main() { gl_FragColor = vec4(vColor, 1.0); }`;

// Speaker cones of the line arrays: the cone swells with the sub-bass, its ring flashes on the kick.
const CONE_VERT = /* glsl */ `
attribute vec2 aCone;       // kick delay (s), palette role
uniform vec3 uRole[3];
uniform vec4 uKick;
varying vec2 vP;
varying vec3 vTint;
varying vec2 vK;            // kick flash, haze
${KICK_GLSL}
void main() {
  vP = uv * 2.0 - 1.0;
  vec4 w = modelMatrix * instanceMatrix * vec4(position, 1.0);
  vTint = uRole[int(aCone.y + 0.5)];
  vK = vec2(kickFlash(uKick, aCone.x, 5.0), 1.0 - exp(-max(distance(w.xyz, cameraPosition) - 9.0, 0.0) * 0.03));
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
const CONE_FRAG = /* glsl */ `
uniform vec3 uFog;
uniform float uSub, uDim;
varying vec2 vP;
varying vec3 vTint;
varying vec2 vK;
void main() {
  float r = length(vP);
  if (r > 1.0) discard;
  float rc = r * (1.0 + uSub * 0.1 + vK.x * 0.06);
  vec3 col = vec3(0.012, 0.014, 0.018);
  col = mix(col, vec3(0.022, 0.025, 0.032) * (0.35 + 0.65 * smoothstep(0.15, 0.8, rc)) * (0.8 + 0.2 * sin(rc * 46.0)), smoothstep(0.86, 0.82, r));
  col = mix(col, vec3(0.036, 0.04, 0.05), smoothstep(0.27, 0.24, rc));
  col += vTint * smoothstep(0.035, 0.012, abs(r - 0.9)) * (0.16 + 0.8 * vK.x) * uDim;
  col += vTint * smoothstep(0.82, 0.2, r) * (0.01 + 0.05 * vK.x + 0.03 * uSub) * uDim;
  gl_FragColor = vec4(mix(col, uFog, vK.y), 1.0);
}`;

// Three sheets of drifting haze between the layers.
const HAZE_VERT = /* glsl */ `
attribute float aLayer;
varying vec3 vL;
varying float vLayer;
void main() { vL = position; vLayer = aLayer; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const HAZE_FRAG = /* glsl */ `
uniform vec3 uPrimary, uSecondary;
uniform vec4 uKick;
uniform float uTime, uDim, uLevel;
varying vec3 vL;
varying float vLayer;
${NOISE}
${KICK_GLSL}
void main() {
  vec2 p = vL.xy * 0.11 + vec2(vLayer * 7.3 + uTime * (0.012 + vLayer * 0.006), vLayer * 3.1 - uTime * 0.004);
  float d = smoothstep(0.36, 0.8, fbm3(p) * 0.65 + fbm3(p * 2.3 + 5.0) * 0.35);
  float low = exp(-max(vL.y + 2.0, 0.0) * 0.09);
  vec3 tint = mix(uPrimary, uSecondary, smoothstep(-9.0, 9.0, vL.x)) * 0.6 + vec3(0.25, 0.3, 0.4);
  float k = kickFlash(uKick, 0.08 + vLayer * 0.07, 4.0);
  vec3 col = tint * d * (0.25 + 0.75 * low) * (0.014 + 0.008 * uLevel + 0.02 * k) * uDim;
  col *= smoothstep(48.0, 30.0, abs(vL.x)) * smoothstep(34.0, 20.0, vL.y);
  gl_FragColor = vec4(col, 1.0);
}`;

const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();

export class World {
  constructor({ quality = {} } = {}) {
    const fx = quality.fx ?? 2;
    this.group = new THREE.Group();
    const primary = new THREE.Color(), secondary = new THREE.Color(), accent = new THREE.Color();
    this.palette = { primary, secondary, accent };
    // One set of uniform objects shared by every material here.
    const u = (this.u = {
      uPrimary: { value: primary }, uSecondary: { value: secondary }, uAccent: { value: accent },
      uRole: { value: [primary, secondary, accent] }, uFog: { value: new THREE.Color(0x05070d) },
      uKick: { value: new THREE.Vector4(99, 0, 99, 0) },
      uTime: { value: 0 }, uDim: { value: 1 }, uLevel: { value: 0 }, uSub: { value: 0 },
      uDish: { value: new THREE.Vector4(DISH.x, DISH.y, DISH.r, 0) },
    });

    this.group.add(backdrop(WALL_FRAG, u, { size: [280, 130], center: [0, 30], z: WALL_Z, order: -100, transparent: false }));
    this.group.add(backdrop(FLOOR_FRAG, u, { size: [170, 46], center: [0, 17], y: FLOOR_Y, ground: true, order: -90, transparent: false, depthWrite: true }));
    this.group.add(backdrop(DISH_FRAG, u, { size: [DISH.r * 2, DISH.r * 2], center: [DISH.x, DISH.y], z: DISH.z, order: -80, transparent: false, depthWrite: true }));

    const boxes = [], strips = [], cones = [], glows = [], tubes = [];
    const box = (x, y, z, sx, sy, sz, rz = 0, ry = 0) => {
      boxes.push(new THREE.Matrix4().compose(_p.set(x, y, z), _q.setFromEuler(_e.set(0, ry, rz)), _s.set(sx, sy, sz)));
    };
    const strip = (x, y, z, sx, sy, sz, role, level, delay, blink = 0, ry = 0) => {
      strips.push({ m: new THREE.Matrix4().compose(_p.set(x, y, z), _q.setFromEuler(_e.set(0, ry, 0)), _s.set(sx, sy, sz)), a: [role, level, delay, blink] });
    };
    const glow = (x, y, z, role, size, delay, level) => glows.push({ p: [x, y, z], role, size, delay, level });
    // A cable sagging between two points.
    const cable = (a, b, sag, radius = 0.035) => {
      const pts = [];
      for (let i = 0; i <= 8; i++) {
        const t = i / 8;
        pts.push(new THREE.Vector3(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t - sag * 4 * t * (1 - t), a[2] + (b[2] - a[2]) * t));
      }
      tubes.push(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 20, radius, 5, false));
    };

    // ---- hangar ribs: portal frames marching away, each a beat later than the one before
    const ribs = fx >= 2 ? 7 : fx === 1 ? 5 : 4;
    for (let i = 0; i < ribs; i++) {
      const z = RIB_Z - i * RIB_STEP, delay = 0.05 + i * 0.06;
      for (const s of [-1, 1]) {
        box(s * 9, 4.15, z, 0.8, 13.5, 0.8);
        box(s * 18.5, 4.15, z, 0.8, 13.5, 0.8);
        box(s * 7.75, 9.75, z, 3.0, 0.32, 0.5, -s * 0.785);
        box(s * 9, -2.25, z, 1.5, 0.7, 1.5);
        strip(s * 8.75, 3.4, z + 0.42, 0.12, 7.6, 0.05, s < 0 ? 0 : 1, 0.7, delay);
        strip(s * 18.25, 3.4, z + 0.42, 0.12, 7.6, 0.05, s < 0 ? 1 : 0, 0.6, delay + 0.03);
        glow(s * 8.75, 3.4, z + 0.5, s < 0 ? 0 : 1, 2.6, delay, 0.05);
      }
      box(0, 11.1, z, 42, 0.9, 0.8);
      strip(0, 10.62, z + 0.42, 15, 0.04, 0.05, 2, 0.18, delay + 0.05);
    }

    // ---- line-array speaker stacks either side (a second pair further out for wide screens)
    const stacks = [[-7.3, -8.2, 0.16], [7.3, -8.2, -0.16]];
    if (fx >= 1) stacks.push([-14.5, -11.5, 0.22], [14.5, -11.5, -0.22]);
    for (const [x, z, yaw] of stacks) {
      for (let j = 0; j < 5; j++) {
        const y = -1.85 + j * 1.5;
        box(x, y, z, 1.45, 1.42, 1.0, 0, yaw);
        cones.push({
          m: new THREE.Matrix4().compose(_p.set(x + Math.sin(yaw) * 0.51, y, z + Math.cos(yaw) * 0.51), _q.setFromEuler(_e.set(0, yaw, 0)), _s.set(1.2, 1.2, 1)),
          a: [0.1 + j * 0.05, x < 0 ? 0 : 1],
        });
      }
      box(x, 5.75, z, 1.6, 0.14, 1.1, 0, yaw);
      box(x, 9.2, z, 0.08, 6.8, 0.08);
    }

    // ---- gantry arms clamped on the pauldrons, with their umbilicals
    for (const s of [-1, 1]) {
      box(s * 6.9, 1.9, -1.7, 0.55, 9.0, 0.55);
      box(s * 5.0, 0.62, -1.55, 3.6, 0.26, 0.32);
      box(s * 5.25, 1.8, -1.6, 3.86, 0.14, 0.2, s * 0.545);
      box(s * 3.3, 0.62, -1.35, 0.5, 1.0, 0.7);
      box(s * 3.04, 1.02, -0.95, 0.3, 0.16, 0.9);
      box(s * 3.04, 0.22, -0.95, 0.3, 0.16, 0.9);
      strip(s * 5.0, 0.77, -1.38, 2.2, 0.035, 0.03, 2, 0.5, 0.1);
      strip(s * 3.3, 1.17, -1.0, 0.1, 0.1, 0.08, 2, 1.1, 0, 1.1);
      strip(s * 6.9, 3.2, -1.41, 0.1, 4.0, 0.04, s < 0 ? 0 : 1, 0.8, 0.14);
      glow(s * 3.3, 1.17, -0.95, 2, 0.7, 0, 0.1);
      if (fx >= 1) {
        cable([s * 6.7, 3.2, -1.6], [s * 2.6, 0.95, -0.72], 0.9);
        cable([s * 6.7, 2.5, -1.8], [s * 2.45, 0.5, -0.8], 0.55, 0.028);
      }
    }

    // ---- overhead truss ring with six fixtures and hanging cable loops: what a tall screen sees above the dish
    if (fx >= 1) {
      const R = 4.7, cy = 7.0, cz = -1.0, n = 24, len = (TAU * R / n) * 1.03;
      for (let i = 0; i < n; i++) {
        const a = (i / n) * TAU, x = Math.cos(a) * R, z = cz + Math.sin(a) * R;
        box(x, cy, z, len, 0.16, 0.16, 0, Math.PI / 2 - a);
        box(x, cy + 0.55, z, len, 0.16, 0.16, 0, Math.PI / 2 - a);
        if (i % 2 === 0) box(x, cy + 0.275, z, 0.1, 0.5, 0.1);
        if (i % 6 === 3) box(x, cy + 5.0, z, 0.07, 9, 0.07);
      }
      for (let i = 0; i < 6; i++) {
        const a = ((i + 0.5) / 6) * TAU, x = Math.cos(a) * R, z = cz + Math.sin(a) * R;
        box(x, cy - 0.36, z, 0.42, 0.5, 0.42, 0, Math.PI / 2 - a);
        strip(x, cy - 0.64, z, 0.3, 0.05, 0.3, i % 2, 1.4, 0.06 * i, 0, Math.PI / 2 - a);
        glow(x, cy - 0.7, z, i % 2, 1.5, 0.06 * i, 0.12);
      }
      if (fx >= 2) {
        for (let i = 0; i < 6; i++) {
          const a0 = (i / 6) * TAU + 0.2, a1 = a0 + 0.75;
          cable([Math.cos(a0) * R, cy, cz + Math.sin(a0) * R], [Math.cos(a1) * R, cy, cz + Math.sin(a1) * R], 0.7 + (i % 3) * 0.35, 0.03);
        }
      }
    }

    const bay = (plain) => new THREE.ShaderMaterial({ vertexShader: BAY_VERT, fragmentShader: BAY_FRAG, uniforms: u, defines: plain ? { PLAIN: '' } : {} });
    const structure = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), bay(false), boxes.length);
    boxes.forEach((m, i) => structure.setMatrixAt(i, m));
    structure.frustumCulled = false;
    this.group.add(structure);

    const stripGeo = new THREE.BoxGeometry(1, 1, 1);
    const stripAttr = new Float32Array(strips.length * 4);
    strips.forEach((s, i) => stripAttr.set(s.a, i * 4));
    stripGeo.setAttribute('aStrip', new THREE.InstancedBufferAttribute(stripAttr, 4));
    const stripMesh = new THREE.InstancedMesh(stripGeo, new THREE.ShaderMaterial({ vertexShader: STRIP_VERT, fragmentShader: STRIP_FRAG, uniforms: u }), strips.length);
    strips.forEach((s, i) => stripMesh.setMatrixAt(i, s.m));
    stripMesh.frustumCulled = false;
    this.group.add(stripMesh);

    const coneGeo = new THREE.PlaneGeometry(1, 1);
    const coneAttr = new Float32Array(cones.length * 2);
    cones.forEach((c, i) => coneAttr.set(c.a, i * 2));
    coneGeo.setAttribute('aCone', new THREE.InstancedBufferAttribute(coneAttr, 2));
    const coneMesh = new THREE.InstancedMesh(coneGeo, new THREE.ShaderMaterial({ vertexShader: CONE_VERT, fragmentShader: CONE_FRAG, uniforms: u }), cones.length);
    cones.forEach((c, i) => coneMesh.setMatrixAt(i, c.m));
    coneMesh.frustumCulled = false;
    this.group.add(coneMesh);

    if (tubes.length) {
      const cables = new THREE.Mesh(mergeGeometries(tubes), bay(true));
      cables.frustumCulled = false;
      this.group.add(cables);
    }

    // soft halos round the strips and fixtures; they share the kick with everything else here
    this.glowDefs = glows;
    this.glows = new GlowField(glows.length, { size: 1, flash: 0.35, swell: 0.2, kick: { uniform: u.uKick } });
    this.group.add(this.glows);

    // haze sheets between the layers
    const sheets = (fx >= 1 ? [-3.4, -9, -17] : [-3.4, -12]).map((z, i) => {
      const g = new THREE.PlaneGeometry(100, 44).translate(0, 8, z);
      g.setAttribute('aLayer', new THREE.BufferAttribute(new Float32Array(4).fill(i), 1));
      return g;
    });
    const haze = new THREE.Mesh(mergeGeometries(sheets), new THREE.ShaderMaterial({
      vertexShader: HAZE_VERT, fragmentShader: HAZE_FRAG, uniforms: u, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    haze.frustumCulled = false;
    haze.renderOrder = 5;
    this.group.add(haze);
  }

  setPalette(p) {
    const g = p.glow ?? 1, { primary, secondary, accent } = this.palette;
    primary.set(p.primary).multiplyScalar(g);
    secondary.set(p.secondary).multiplyScalar(g);
    accent.set(p.accent).multiplyScalar(g);
    // the haze takes a little of both rim colours
    const fog = this.u.uFog.value.set(0x05070d);
    fog.r += (primary.r + secondary.r) * 0.012;
    fog.g += (primary.g + secondary.g) * 0.012;
    fog.b += (primary.b + secondary.b) * 0.012;
    const roles = [primary, secondary, accent];
    this.glowDefs.forEach((d, i) => this.glows.set(i, d.p, roles[d.role], { size: d.size, delay: d.delay, level: d.level }));
  }

  setPixelScale(heightPx) {
    this.glows.setPixelScale(heightPx);
  }

  update(dt, t, audio, perf) {
    const u = this.u;
    u.uKick.value.copy(perf.kick.uniform.value);
    u.uTime.value = t;
    u.uDim.value = perf.dim;
    u.uLevel.value = audio.level;
    u.uSub.value = audio.sub;
    u.uDish.value.w = audio.sub;
    this.glows.update(t, perf.dim);
  }
}
