import * as THREE from 'three';
import { SHELL_GLSL, TINT_GLSL } from './material.js';

// Aiko's eyes, brows and mouth are analytic drawings in the fragment shader: they stay sharp in
// the face camera, the lids really close over iris and sclera, and the mouth is a continuous
// shape through every viseme. Both quads lie on the face's shell (material.js), so they slide
// over the cheeks with it when the head turns. Colours are written as sRGB and decoded by S().
const VERT = /* glsl */ `
varying vec2 vUv;
${SHELL_GLSL}
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(shell(position), 1.0);
}`;

const INK = /* glsl */ `
float coverage(float d) {
  float aa = max(fwidth(d), 0.00055);
  return 1.0 - smoothstep(-aa, aa, d);
}
// A stroke from a to b whose radius runs from ra to rb.
float taper(vec2 p, vec2 a, vec2 b, float ra, float rb) {
  vec2 ab = b - a;
  float h = clamp(dot(p - a, ab) / dot(ab, ab), 0.0, 1.0);
  return length(p - a - ab * h) - mix(ra, rb, h);
}
void paint(inout vec4 ink, vec3 col, float alpha) {
  alpha = clamp(alpha, 0.0, 1.0);
  ink.rgb = col * alpha + ink.rgb * (1.0 - alpha);
  ink.a = alpha + ink.a * (1.0 - alpha);
}
float ellipse(vec2 p, vec2 r) {
  return (length(p / r) - 1.0) * min(r.x, r.y);
}
vec3 S(float r, float g, float b) { return pow(vec3(r, g, b), vec3(2.2)); }
`;

export const EYE_QUAD = [1.3, 0.9, 0.06];   // width, height, centre y (head frame)

const EYES = /* glsl */ `
uniform vec3 uEye, uHair, uRimL, uRimR;
uniform vec2 uGaze;
uniform vec4 uLids;      // open, joy, sleep, wake
uniform vec4 uMood;      // happy, brow, kick, highs
uniform float uOverlay;  // 1: only the lashes and brows, drawn faintly over the bangs
varying vec2 vUv;
${INK}
${TINT_GLSL}
const float W = 0.222;   // half the eye's width
float gOpen, gJoy;
// Upper and lower lid lines. Closed, they meet on a downward arc (asleep) or an upward one (joy).
float lidClosed(float n, float a) {
  return mix(-0.058 + (1.0 - a) * 0.034 + n * 0.009, 0.10 * a - 0.04 + n * 0.006, gJoy);
}
float lidTop(float x) {
  float n = clamp(x / W, -1.0, 1.0), a = 1.0 - n * n;
  return mix(lidClosed(n, a), 0.156 * sqrt(a) + n * 0.022, gOpen);
}
float lidBottom(float x) {
  float n = clamp(x / W, -1.0, 1.0), a = 1.0 - n * n;
  return mix(lidClosed(n, a), -0.112 * pow(a, 0.68) + n * 0.022, gOpen);
}
// Distance to a lid line, so a band along it keeps its width where the line turns steep.
float toLine(float y, float f, float f1, float f0) {
  float s = clamp((f1 - f0) / 0.008, -4.0, 4.0);
  return (y - f) / sqrt(1.0 + s * s);
}

void main() {
  vec2 p = (vUv - 0.5) * vec2(${EYE_QUAD[0].toFixed(3)}, ${EYE_QUAD[1].toFixed(3)});
  p.y += ${EYE_QUAD[2].toFixed(3)};
  float side = p.x < 0.0 ? -1.0 : 1.0;
  // q: this eye's own frame, +x toward the ear.
  vec2 q = vec2((p.x - side * 0.30) * side, p.y + 0.015);
  float nx = q.x / W;
  gJoy = uLids.y;
  gOpen = clamp(uLids.x, 0.0, 1.15) * (1.0 - gJoy);
  float open = gOpen;
  float top = lidTop(q.x), bottom = lidBottom(q.x);
  float dTop = toLine(q.y, top, lidTop(q.x + 0.004), lidTop(q.x - 0.004));
  float dBot = toLine(q.y, bottom, lidBottom(q.x + 0.004), lidBottom(q.x - 0.004));
  float inX = coverage(abs(q.x) - W);
  vec4 ink = vec4(0.0);

  if (uOverlay < 0.5) {
    float inEye = coverage(max(abs(q.x) - W, max(q.y - top, bottom - q.y))) * smoothstep(0.02, 0.09, open);
    // Sclera: warm white, cooler in the shadow the lid and lashes cast across its top.
    float lidShade = 1.0 - smoothstep(0.0, 0.075, top - q.y);
    vec3 white = mix(S(0.99, 0.975, 0.97), S(0.93, 0.91, 0.94), 1.0 - smoothstep(-0.10, 0.03, q.y));
    white = mix(white, S(0.70, 0.68, 0.82), lidShade * 0.8);
    paint(ink, white, inEye);

    // Iris: deep under the lid, bright at the bottom, a dark limbal ring, fine fibres, and the
    // city's neon as a crescent of reflected light that flares on the kick.
    vec2 ip = q - vec2(uGaze.x * side * 0.034, 0.028 - uGaze.y * 0.026);
    vec2 ir = vec2(0.122, 0.155) * (1.0 + uLids.w * 0.05);
    vec2 ie = ip / ir;
    float rad = length(ie);
    float iris = coverage((rad - 1.0) * ir.x) * inEye;
    float v = clamp(0.5 - ie.y * 0.5, 0.0, 1.0);          // 0 at the top of the iris, 1 at the bottom
    float th = atan(ie.y, ie.x);
    vec3 col = mix(uEye * 0.22 + vec3(0.004, 0.008, 0.03), uEye * 0.8, smoothstep(0.0, 0.55, v));
    col = mix(col, uEye * 1.15 + vec3(0.06, 0.10, 0.10), smoothstep(0.5, 1.0, v));
    float fibres = 0.5 + 0.5 * sin(th * 38.0 + sin(th * 7.0) * 2.0);
    col *= 1.0 + (fibres - 0.5) * 0.3 * smoothstep(0.3, 0.6, rad) * (1.0 - smoothstep(0.85, 1.0, rad));
    col += uEye * 0.3 * exp(-pow((rad - 0.47) / 0.07, 2.0)) * v;
    col = mix(col, vec3(0.006, 0.010, 0.035), smoothstep(0.76, 0.98, rad) * 0.9);
    float pupil = coverage(ellipse(ip - vec2(0.0, 0.008), vec2(0.046, 0.060) * (1.0 + uMood.z * 0.07)));
    col = mix(col, vec3(0.003, 0.004, 0.014), pupil * 0.97);
    col *= mix(0.36, 1.0, smoothstep(0.0, 0.09, top - q.y));
    float crescent = smoothstep(0.62, 0.88, rad) * (1.0 - smoothstep(0.92, 1.0, rad)) * smoothstep(0.6, 0.98, v);
    col += (p.x < 0.0 ? uRimL : uRimR) * crescent * 0.26;
    paint(ink, col, iris);

    // Catch-lights sit on the cornea: both eyes carry them on the side of the key light, and
    // they lag the iris a little as it moves.
    vec2 cp = ip + vec2(uGaze.x * side * 0.008, -uGaze.y * 0.006);
    vec2 c1 = cp - vec2(-0.046 * side, 0.060);
    paint(ink, vec3(1.0, 0.995, 0.98), coverage(ellipse(c1, vec2(0.033, 0.041))) * iris * 0.97);
    paint(ink, vec3(0.96, 0.99, 1.0), coverage(ellipse(cp - vec2(0.048 * side, -0.066), vec2(0.016, 0.018))) * iris * 0.85);
    paint(ink, vec3(1.0), coverage(ellipse(cp - vec2(-0.004 * side, 0.012), vec2(0.008, 0.009))) * iris * 0.7);
    // A four-point sparkle on the main catch-light for the highs, and a star in each eye on waking.
    float star = exp(-abs(c1.x * c1.y) * 5200.0) * exp(-dot(c1, c1) * 260.0);
    paint(ink, vec3(1.0), star * iris * min(1.0, uMood.w * 0.7 + uLids.w * 1.5));
    vec2 wp = ip - vec2(0.0, 0.01);
    float wake = exp(-abs(wp.x * wp.y) * 1500.0) * exp(-dot(wp, wp) * 60.0);
    paint(ink, vec3(1.25, 1.15, 0.9), wake * iris * uLids.w);
  }

  // Upper lash line: heavier toward the outer corner, ending in a wing; two clumps flick up from
  // it. With the lids shut it is the whole eye, so the lashes turn down along the closed line.
  vec3 lash = vec3(0.020, 0.010, 0.017);
  float shut = 1.0 - smoothstep(0.08, 0.5, open);
  float thick = (0.013 + 0.020 * smoothstep(-0.3, 0.95, nx)) * mix(0.62, 1.0, 1.0 - shut);
  float upper = coverage(abs(dTop - thick * 0.3) - thick * 0.5) * inX;
  float lift = mix(-0.6, 1.0, 1.0 - shut);            // lashes point up from an open lid, down from a closed one
  vec2 w0 = vec2(W - 0.035, lidTop(W - 0.035) + thick * 0.25);
  float wing = coverage(taper(q, w0, vec2(W + 0.046, lidTop(W) + 0.016 + 0.040 * lift), thick * 0.72, 0.0016));
  vec2 k0 = vec2(W * 0.84, lidTop(W * 0.84) + thick * 0.45), k1 = vec2(W * 0.64, lidTop(W * 0.64) + thick * 0.5);
  float clumps = min(taper(q, k0, k0 + vec2(0.034, 0.028 * lift), 0.011, 0.0012), taper(q, k1, k1 + vec2(0.022, 0.030 * lift), 0.0095, 0.0012));
  paint(ink, lash, max(upper, max(wing, coverage(clumps))));
  // Lower lid: a fine line under the outer half and two small lashes; it fades as the eye shuts.
  float lower = coverage(abs(dBot) - 0.0034) * inX * smoothstep(-0.55, 0.35, nx);
  vec2 l0 = vec2(W * 0.74, lidBottom(W * 0.74)), l1 = vec2(W * 0.5, lidBottom(W * 0.5));
  float lowLash = coverage(min(taper(q, l0, l0 + vec2(0.020, -0.020), 0.0045, 0.0008), taper(q, l1, l1 + vec2(0.012, -0.017), 0.0038, 0.0008)));
  paint(ink, mix(lash, S(0.62, 0.36, 0.38), 0.45), max(lower * 0.8, lowLash * 0.9) * (1.0 - shut));
  // Lid crease above the lashes.
  float crease = coverage(abs(dTop - 0.046 - 0.012 * (1.0 - nx * nx)) - 0.0022) * (1.0 - smoothstep(0.6, 0.86, abs(nx + 0.04)));
  paint(ink, S(0.74, 0.50, 0.50), crease * (1.0 - shut) * 0.55);

  // Brows: full at the inner end, tapering to the tail. They rise with bright notes and knit
  // with effort (uMood.y), and lift a little when she is happy.
  vec2 b = vec2(q.x, p.y - 0.268 - uMood.x * 0.012 - max(uMood.y, 0.0) * 0.026 + uLids.z * 0.014);
  float bx = (b.x - 0.012) / 0.168;
  float by = 0.026 * (1.0 - bx * bx) - bx * 0.010 + uMood.y * 0.017 * max(0.0, -bx);
  float bw = mix(0.0135, 0.0026, smoothstep(-0.9, 1.0, bx)) * (1.0 - smoothstep(0.85, 1.0, abs(bx)));
  float brow = coverage(abs(b.y - by) - bw) * coverage(abs(bx) - 1.0);
  paint(ink, mix(lash, uHair, 0.85) * 1.5, brow * 0.9);

  if (ink.a < 0.002) discard;
  gl_FragColor = vec4(tint(ink.rgb / max(ink.a, 0.0001)), ink.a * mix(1.0, 0.4, uOverlay));
}`;

const MOUTH = /* glsl */ `
uniform vec4 uShape;     // open, wide, round, smile
uniform vec3 uRimL, uRimR;
uniform float uSides;    // review: paint the inside of the mouth flat green
varying vec2 vUv;
${INK}
${TINT_GLSL}

void main() {
  vec2 p = (vUv - 0.5) * vec2(0.7, 0.5);
  float o = clamp(uShape.x, 0.0, 1.0), w = clamp(uShape.y, 0.0, 1.0), r = clamp(uShape.z, 0.0, 1.0);
  float rx = (0.139 + o * 0.037 + w * 0.042) * (1.0 - r * 0.34);
  float h = 0.003 + o * (0.139 - w * 0.037) + r * o * 0.008;
  float nx = p.x / rx, n2 = min(nx * nx, 1.0);
  float arch = pow(1.0 - n2, mix(0.60, 0.50, r));
  float smile = (0.005 + uShape.w * 0.014) * (1.0 - r * 0.78) * n2;
  // A singing mouth opens mainly downward. The upper lip stays anchored to the face; round
  // vowels purse both corners continuously.
  float top = 0.007 + smile + h * mix(0.40, 0.82, r) * arch;
  float bottom = 0.007 + smile - h * mix(1.38, 1.10, r) * arch;
  // Signed distance to the opening. Past a corner it is the distance to the corner itself, so
  // the inked line ends in a round point instead of a square tick.
  float past = abs(p.x) - rx;
  float d = past > 0.0 ? length(vec2(past, p.y - top)) : max(p.y - top, bottom - p.y);
  float mask = coverage(d);
  float closed = 1.0 - smoothstep(0.01, 0.11, o);
  float mid = 1.0 - smoothstep(0.55, 1.0, abs(nx));
  vec4 ink = vec4(0.0);

  // Lips: a soft rose tint, thin above with a dip at the cupid's bow, fuller below, with a small
  // light on the lower lip and the shadow it casts on the chin.
  float upT = (0.012 + 0.005 * o) * sqrt(1.0 - n2) * (1.0 - 0.42 * exp(-nx * nx * 28.0));
  float up = step(top, p.y) * (1.0 - smoothstep(upT * 0.45, upT + 0.003, p.y - top)) * step(past, 0.0);
  paint(ink, S(0.90, 0.56, 0.58), up * 0.5);
  float loT = (0.022 + 0.008 * o) * pow(1.0 - n2, 0.7);
  float lo = step(p.y, bottom) * (1.0 - smoothstep(loT * 0.5, loT + 0.004, bottom - p.y)) * step(past, 0.0);
  float under = step(p.y, bottom - loT) * (1.0 - smoothstep(0.0, 0.022, bottom - loT - p.y)) * mid * step(past, 0.0);
  paint(ink, S(0.86, 0.60, 0.59), under * 0.34);
  paint(ink, S(0.94, 0.60, 0.61), lo * 0.56);
  vec2 hl = (p - vec2(-rx * 0.12, bottom - loT * 0.48)) / vec2(rx * 0.26, max(loT * 0.2, 0.002));
  paint(ink, vec3(1.0, 0.95, 0.94), exp(-dot(hl, hl) * 1.6) * lo * 0.6);

  // The inside: lit at the lips, deepening toward the throat, never a flat black hole.
  float depth = clamp(-d / max(h * 0.9, 0.004), 0.0, 1.0);
  float roof = clamp((p.y - bottom) / max(top - bottom, 1e-4), 0.0, 1.0);    // 0 at the lower lip, 1 at the upper
  vec3 cav = mix(S(0.62, 0.21, 0.26), S(0.33, 0.07, 0.12), smoothstep(0.0, 0.8, depth));
  cav *= 1.0 - 0.28 * roof;
  vec2 tq = (p - vec2(0.0, mix(bottom, top, 0.6))) / vec2(rx * 0.5, max(h * 0.5, 0.004));
  cav = mix(cav, S(0.22, 0.04, 0.085), exp(-dot(tq, tq) * 1.5) * 0.7);
  cav += mix(uRimL, uRimR, smoothstep(-rx, rx, p.x)) * 0.035 * (1.0 - depth);   // the neon reaches in a little
  paint(ink, cav, mask);

  // Tongue: rises from the floor, rounded off at the sides, with a centre groove and a wet light.
  vec2 tp = p - vec2(rx * 0.04, -h * mix(1.28, 1.00, r) + 0.008);
  vec2 tr = vec2(rx * 0.69, max(0.008, h * 0.51));
  float tongue = coverage(ellipse(tp, tr)) * mask * smoothstep(0.12, 0.38, o);
  vec3 tc = mix(S(0.80, 0.30, 0.37), S(0.97, 0.53, 0.56), smoothstep(-0.6, 0.9, tp.y / tr.y));
  tc *= 1.0 - 0.3 * smoothstep(0.45, 1.0, abs(tp.x) / tr.x);
  tc *= 1.0 - 0.24 * exp(-pow(tp.x / (tr.x * 0.07), 2.0)) * smoothstep(-0.3, 0.8, tp.y / tr.y);
  vec2 th = (tp - vec2(-tr.x * 0.3, tr.y * 0.42)) / vec2(tr.x * 0.26, tr.y * 0.2);
  tc += 0.2 * exp(-dot(th, th));
  paint(ink, tc, tongue);

  // Upper teeth: one clean ribbon under the lip, shaded where the lip overhangs it, casting a
  // soft shadow on whatever lies behind. No outlined individual teeth.
  float teeth = (0.011 + o * 0.020) * (1.0 - r * 0.82);
  float toothArch = sqrt(max(0.0, 1.0 - p.x * p.x / (rx * rx * 0.86 * 0.86)));
  float edge = top - teeth * toothArch;
  float show = mask * smoothstep(0.045, 0.20, o);
  float shadow = step(p.y, edge) * (1.0 - smoothstep(0.0, 0.024, edge - p.y)) * coverage(abs(p.x) - rx * 0.86);
  paint(ink, S(0.24, 0.045, 0.09), shadow * show * 0.5 * (1.0 - r * 0.8));
  float teethD = max(abs(p.x) - rx * 0.86, max(p.y - top + 0.003, edge - p.y));
  float lit = clamp((top - p.y) / max(top - edge, 1e-4), 0.0, 1.0);
  paint(ink, mix(S(0.84, 0.77, 0.82), S(1.0, 0.985, 0.97), smoothstep(0.0, 0.6, lit)), coverage(teethD) * show);
  // Lower teeth: a low row that shows on wide vowels.
  float lowT = (0.004 + o * 0.011) * smoothstep(0.3, 0.75, w) * (1.0 - r);
  float lowD = max(abs(p.x) - rx * 0.66, max(p.y - (bottom + lowT * toothArch), bottom + 0.002 - p.y));
  paint(ink, S(0.93, 0.89, 0.90), coverage(lowD) * mask * smoothstep(0.25, 0.45, o) * step(0.002, lowT));
  // A wet line just inside the lower lip.
  float wet = step(bottom, p.y) * (1.0 - smoothstep(0.0, 0.009, p.y - bottom)) * mask * smoothstep(0.1, 0.3, o) * mid;
  paint(ink, S(1.0, 0.80, 0.80), wet * 0.4);

  if (uSides > 0.5) paint(ink, vec3(0.0, 1.0, 0.0), mask);

  // The inked line round the opening: firm along the upper lip, lighter along the lower.
  float lw = mix(0.0024, 0.0042, smoothstep(0.03, 0.18, o));
  float upperHalf = smoothstep(-0.004, 0.004, p.y - mix(bottom, top, 0.5));
  paint(ink, S(0.50, 0.16, 0.21), coverage(abs(d) - lw) * mix(0.5, 0.95, upperHalf) * (1.0 - closed));
  // At rest the opening collapses to a small upturned smile whose line thins toward its ends.
  float lineY = 0.007 + (0.005 + uShape.w * 0.014) * n2;
  float lineW = 0.0034 * (1.0 - 0.6 * smoothstep(0.45, 1.0, abs(nx)));
  float line = past > 0.0 ? length(vec2(past, p.y - lineY)) - lineW : abs(p.y - lineY) - lineW;
  paint(ink, S(0.48, 0.15, 0.20), coverage(line) * closed);

  if (ink.a < 0.002) discard;
  gl_FragColor = vec4(tint(ink.rgb / max(ink.a, 0.0001)), ink.a);
}`;

function featureMaterial(fragmentShader, uniforms, light, shell) {
  return new THREE.ShaderMaterial({
    vertexShader: VERT, fragmentShader,
    uniforms: { ...uniforms, uShell: { value: new THREE.Vector4(...shell) }, uRimL: light.uRimL, uRimR: light.uRimR,
      uAmbient: light.uAmbient, uDim: light.uDim, uSleep: light.uSleep },
    transparent: true, depthWrite: false, depthTest: false, toneMapped: false, side: THREE.DoubleSide,
  });
}

export class IdolFace {
  // light: the character's shared light uniforms; shell: the face layer's shell; z: its plane.
  constructor(light, shell, z) {
    this.group = new THREE.Group();
    const eyes = () => ({
      uEye: { value: new THREE.Color('#86b6e2') }, uHair: { value: new THREE.Color('#33262a') },
      uGaze: this._gaze, uLids: this._lids, uMood: this._mood, uOverlay: { value: 0 },
    });
    this._gaze = { value: new THREE.Vector2() }; this._lids = { value: new THREE.Vector4(1, 0, 0, 0) }; this._mood = { value: new THREE.Vector4() };
    this.eyes = featureMaterial(EYES, eyes(), light, shell);
    // The same drawing again above the bangs, lashes and brows only: the anime convention that
    // keeps her expression readable through her fringe.
    this.overlay = featureMaterial(EYES, eyes(), light, shell);
    this.overlay.uniforms.uOverlay.value = 1;
    this.mouth = featureMaterial(MOUTH, { uShape: { value: new THREE.Vector4() }, uSides: { value: 0 } }, light, shell);
    const eyeGeo = new THREE.PlaneGeometry(EYE_QUAD[0], EYE_QUAD[1], 24, 14).translate(0, EYE_QUAD[2], 0);
    this.eyeMesh = new THREE.Mesh(eyeGeo, this.eyes);
    this.overlayMesh = new THREE.Mesh(eyeGeo, this.overlay);
    this.mouthMesh = new THREE.Mesh(new THREE.PlaneGeometry(0.7, 0.5, 14, 10).translate(0, -0.48, 0), this.mouth);
    this.eyeMesh.position.z = this.mouthMesh.position.z = z + 0.004;
    this.overlayMesh.position.z = z + 0.008;
    this.group.add(this.eyeMesh, this.mouthMesh, this.overlayMesh);
    this._joy = 0;
  }

  setPalette(p) {
    for (const m of [this.eyes, this.overlay]) {
      m.uniforms.uEye.value.set(p.eye || '#86b6e2');
      m.uniforms.uHair.value.set(p.hair || '#33262a');
    }
  }

  debug(flags) { this.mouth.uniforms.uSides.value = flags.has('mouthsides') ? 1 : 0; }

  update(dt, t, audio, perf) {
    // A held ^ ^ smile is an acting accent at the end of every other phrase;
    // the detailed irises remain visible during most of the performance.
    const phrase = Math.sin(t * 1.37 + 0.6);
    const joyful = perf.happy > 0.72 && phrase > 0.73 ? (perf.happy - 0.72) / 0.12 : 0;
    this._joy += (Math.min(1, joyful) - this._joy) * (1 - Math.exp(-dt * 14));
    // Lids: blinks and standby from the Performer, squeezed further on a pushed note.
    const open = perf.eyeOpen * (1 - 0.14 * perf.effort) * (1 - Math.max(0, (perf.sleep - 0.65) / 0.35));
    this._lids.value.set(open, this._joy * (1 - perf.sleep) * (1 - perf.wake), perf.sleep, perf.wake);
    this._mood.value.set(perf.happy, perf.brow, Math.min(1, perf.kick.flash), audio.high);
    this._gaze.value.set(perf.eye.x, perf.eye.y);
    this.mouth.uniforms.uShape.value.set(perf.mouth.open, perf.mouth.wide, perf.mouth.round, Math.max(perf.happy, perf.smile));
  }
}
