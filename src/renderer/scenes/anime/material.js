// Aiko is 2.5D layered art, so nothing in three's light rig reaches her. These materials relight
// the painted layers instead:
//   artMaterial   a painted layer (colour map + aux map) with neon rim light from the city (the
//                 secondary colour on her right, the primary on her left), an ambient tint, a
//                 live hair sheen, the hair's sway / travelling wave / kick ripple and the head's
//                 shell warp (each head layer lies on its own ellipsoid cap, so a head turn
//                 slides the features over the face instead of rotating a cut-out)
//   wireMaterial  the EL-wire piping on the jacket: a kick runs from the collar down to the hem
//   ringMaterial  the LED ring on a headphone cup: 24 segments driven by the spectrum
// Every layer writes depth (always passing, the stack is ordered by renderOrder) so the depth of
// field treats her as the sharp subject.
import * as THREE from 'three';
import { KICK_GLSL } from '../../core/glow.js';

// Light state shared by every layer of the character (one set of uniform objects).
export function createLight() {
  return {
    uRimL: { value: new THREE.Color() }, uRimR: { value: new THREE.Color() },
    uAmbient: { value: new THREE.Color(1, 1, 1) },
    uDim: { value: 1 }, uSleep: { value: 0 }, uPitch: { value: 0 }, uTime: { value: 0 },
    uKick: { value: new THREE.Vector4(99, 0, 99, 0) },
  };
}

// Aux map of a layer without one: no edge, no strand parameter.
const FLAT = new THREE.DataTexture(new Uint8Array([128, 128, 0, 255]), 1, 1);
FLAT.needsUpdate = true;

// uShell = (radius x, radius y, centre y, depth): the layer bulges toward the camera by `depth`
// at the centre of an ellipse and falls back to its own plane at the rim.
export const SHELL_GLSL = /* glsl */ `
uniform vec4 uShell;
vec3 shell(vec3 p) {
  vec2 e = vec2(p.x / uShell.x, (p.y - uShell.z) / uShell.y);
  p.z += uShell.w * (sqrt(max(1.0 - dot(e, e), 0.02)) - 1.0);
  return p;
}`;

// The shade every painted or drawn part of her takes: ambient tint, standby dim, a cool cast asleep.
export const TINT_GLSL = /* glsl */ `
uniform vec3 uAmbient;
uniform float uDim, uSleep;
vec3 tint(vec3 c) {
  c *= uAmbient * uDim;
  return mix(c, c * vec3(0.74, 0.82, 1.08), uSleep * 0.6);
}`;

const ART_VERT = /* glsl */ `
uniform vec4 uSway;      // spring shear, shear gain, travelling wave amplitude, phase
uniform float uRipple;   // sideways push a kick sends down the hair
uniform float uTime;
uniform vec4 uKick;
varying vec2 vUv;
varying vec2 vP;
${SHELL_GLSL}
// A kick arriving 'delay' seconds late: a smooth push that peaks 0.11 s after it lands.
float ripple(vec4 k, float delay) {
  vec2 x = max(k.xz - delay, 0.0) * 9.0;
  return dot(k.yw, x * exp(1.0 - x));
}
void main() {
  vUv = uv;
  vec3 p = position;
  float fall = max(0.0, -p.y);
  p.x += uSway.x * fall * fall * uSway.y;
  float reach = min(fall, 2.4);
  p.x += uSway.z * reach * sin(uTime * 1.7 - fall * 2.6 + uSway.w + p.x * 2.0);
  p.x += uRipple * reach * ripple(uKick, 0.04 + fall * 0.11);
  p = shell(p);
  vP = p.xy;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}`;

const ART_FRAG = /* glsl */ `
uniform sampler2D map;
uniform sampler2D aux;   // rg: outward edge vector (length = how close to the silhouette), b: strand parameter
uniform vec3 uRimL, uRimR;
uniform vec4 uLook;      // rim gain, sheen gain, mirror (-1 for a mirrored layer), opacity
uniform float uBand2;    // a second, fainter sheen further down long hair
uniform float uFill;     // how much of the city's coloured light washes across the layer
uniform float uPitch, uTime;
varying vec2 vUv;
varying vec2 vP;
${TINT_GLSL}
void main() {
  vec4 c = texture2D(map, vUv);
  float alpha = c.a * uLook.w;
  if (alpha < 0.004) discard;
  vec4 a = texture2D(aux, vUv);
  vec2 n = (a.rg - 0.5) * 2.0;
  n.x *= uLook.z;
  float len = length(n), edge = smoothstep(0.06, 1.0, len);
  vec2 d = n / max(len, 1e-3);
  // Each side only catches its own light: cyan-side edges on her right half, pink-side edges on
  // her left, and upward edges a share of whichever is nearer.
  float hx = vP.x * uLook.z;
  float left = 1.0 - smoothstep(-0.15, 0.15, hx), right = 1.0 - left;
  float wl = clamp(-d.x * 1.2 + 0.05, 0.0, 1.0) * left;
  float wr = clamp(d.x * 1.2 + 0.05, 0.0, 1.0) * right;
  float wt = clamp(d.y, 0.0, 1.0) * 0.5;
  vec3 light = uRimL * (wl + wt * left) + uRimR * (wr + wt * right);
  float rim = pow(edge, 1.3) * uLook.x;
  vec3 col = tint(c.rgb);
  float peak = max(light.r, max(light.g, light.b));
  col = col * (1.0 - min(0.7, rim * peak * 0.7)) + light * rim;
  // The same two lights as a broad wash, cyan side to pink side, so fabric and skin take the
  // colour of the night and of every kick.
  float lum = dot(c.rgb, vec3(0.3333));
  float across = clamp(0.5 - hx * 0.4, 0.0, 1.0);
  col += (uRimL * across + uRimR * (1.0 - across)) * uFill * (0.06 + lum * 0.4);
  // Silky sheen: a band across the strands that slides along them as the head nods.
  float x = a.b - 0.5 - uPitch * 0.10 - 0.010 * sin(uTime * 0.6 + vP.x * 3.0);
  float band = exp(-x * x / 0.0046) + uBand2 * exp(-(x - 0.37) * (x - 0.37) / 0.012);
  col += (vec3(1.0, 0.85, 0.72) + (uRimL + uRimR) * 0.3) * band * uLook.y * (0.015 + lum * 2.2) * uDim;
  gl_FragColor = vec4(col, alpha);
}`;

const WIRE_FRAG = /* glsl */ `
uniform sampler2D map;
uniform vec3 uLedL, uLedR;
uniform vec4 uLevel;     // resting level, what a kick adds, cap, seconds a kick takes per unit of jacket
uniform vec4 uKick;
varying vec2 vUv;
varying vec2 vP;
${KICK_GLSL}
void main() {
  float a = texture2D(map, vUv).a;
  if (a < 0.004) discard;
  // The kick enters at the collar and runs down the wire to the hem.
  float level = min(uLevel.z, uLevel.x + kickFlash(uKick, max(0.0, 1.15 - vP.y) * uLevel.w, 4.5) * uLevel.y);
  gl_FragColor = vec4((vP.x < 0.0 ? uLedL : uLedR) * level * a, 1.0);
}`;

const RING_VERT = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

const RING_FRAG = /* glsl */ `
uniform vec3 uLed;
uniform vec4 uLevel;     // resting level, what a kick adds, cap, what a full spectrum bin adds
uniform float uSpec[12];
uniform float uVox;
uniform vec4 uKick;
varying vec2 vUv;
${KICK_GLSL}
void main() {
  vec2 p = (vUv - 0.5) * vec2(0.40, 0.60);
  const vec2 r = vec2(0.105, 0.195);
  vec2 e = p / r;
  float rad = length(e);
  float d = (rad - 1.0) * rad / max(length(e / r), 1e-3);   // distance to the ring's ellipse
  float aa = max(fwidth(d), 0.0008);
  // 24 segments, counted from the top down both sides: lows at the bottom, highs at the top.
  float s = (atan(e.x, -e.y) / 6.2831853 + 0.5) * 24.0;
  float id = min(floor(s), 23.0), fs = fract(s);
  float gap = smoothstep(0.07, 0.2, fs) * (1.0 - smoothstep(0.8, 0.93, fs));
  int bin = 11 - int(min(id, 23.0 - id));
  float flash = kickFlash(uKick, 0.0, 4.5) * uLevel.y;
  float seg = min(uLevel.z, uLevel.x * 0.7 + uSpec[bin] * uLevel.w + flash);
  float ring = (1.0 - smoothstep(0.0075 - aa, 0.0075 + aa, abs(d))) * gap * seg;
  // A hairline inside the segments and the driver's centre, which answers her voice.
  float line = (1.0 - smoothstep(0.0022 - aa, 0.0022 + aa, abs(d + 0.024))) * min(uLevel.z, uLevel.x * 0.45 + flash * 0.6);
  float hub = (1.0 - smoothstep(0.16, 0.24, rad)) * min(uLevel.z, uLevel.x * 0.3 + uVox * 0.9 + flash * 0.5);
  float halo = exp(-abs(d) * 46.0) * 0.2 * min(uLevel.z, uLevel.x + flash);
  gl_FragColor = vec4(uLed * (ring + line + hub + halo), 1.0);
}`;

// opts: { map, aux, rim, sheen, band2, fill, mirror, opacity, shell: [rx, ry, cy, depth], sway: { value: Vector4 }, ripple }
export function artMaterial(light, o) {
  return new THREE.ShaderMaterial({
    vertexShader: ART_VERT, fragmentShader: ART_FRAG,
    uniforms: {
      map: { value: o.map }, aux: { value: o.aux || FLAT },
      uLook: { value: new THREE.Vector4(o.rim ?? 1, o.sheen ?? 0, o.mirror ?? 1, o.opacity ?? 1) },
      uBand2: { value: o.band2 ?? 0 }, uFill: { value: o.fill ?? 0.5 },
      uShell: { value: new THREE.Vector4(...(o.shell || [1, 1, 0, 0])) },
      uSway: o.sway || { value: new THREE.Vector4() }, uRipple: { value: o.ripple ?? 0 },
      ...light,
    },
    transparent: true, depthWrite: true, depthFunc: THREE.AlwaysDepth, side: THREE.DoubleSide, toneMapped: false,
  });
}

export function wireMaterial(light, map) {
  return new THREE.ShaderMaterial({
    vertexShader: ART_VERT, fragmentShader: WIRE_FRAG,
    uniforms: {
      map: { value: map }, uLedL: { value: new THREE.Color() }, uLedR: { value: new THREE.Color() },
      uLevel: { value: new THREE.Vector4(0.6, 1.4, 2.4, 0.11) },
      uShell: { value: new THREE.Vector4(1, 1, 0, 0) }, uSway: { value: new THREE.Vector4() }, uRipple: { value: 0 },
      uTime: light.uTime, uKick: light.uKick,
    },
    transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending, toneMapped: false,
  });
}

export function ringMaterial(light) {
  return new THREE.ShaderMaterial({
    vertexShader: RING_VERT, fragmentShader: RING_FRAG,
    uniforms: {
      uLed: { value: new THREE.Color() }, uLevel: { value: new THREE.Vector4(0.6, 1.4, 2.4, 1.2) },
      uSpec: { value: new Float32Array(12) }, uVox: { value: 0 }, uKick: light.uKick,
    },
    transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending, toneMapped: false,
  });
}
