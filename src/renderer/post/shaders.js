import { ShaderChunk } from 'three';

// GLSL for the post chain (src/renderer/post.js). Every pass is one triangle that covers the
// screen; sources are raw GLSL ES 3.00.

export const VERT = /* glsl */ `
precision highp float;
in vec3 position;
out vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

// textureLod everywhere: the targets have no mip chain, and an explicit level keeps samples legal
// inside the loops and branches below (fxc rejects implicit gradients there).
const HEAD = /* glsl */ `
precision highp float;
precision highp sampler2D;
in vec2 vUv;
out vec4 fragColor;
#define tex(s, uv) textureLod(s, uv, 0.0)
// Guard for the HDR scene buffer: a hot specular can overflow half-float to Inf or NaN. max() comes
// first because under HLSL (ANGLE) max(NaN, 0) is 0, so a NaN never reaches min() to become 40.
vec3 safe(vec3 c) { return min(max(c, vec3(0.0)), vec3(40.0)); }
// Interleaved gradient noise: blue-ish and free of clumps, for dither and jittered sampling.
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
`;

// Camera-space distance from a depth-buffer value (perspective camera).
const DEPTH = /* glsl */ `
uniform sampler2D tDepth;
uniform vec2 uClip;   // camera near, far
float viewZ(vec2 uv) {
  return uClip.x * uClip.y / (uClip.y - tex(tDepth, uv).r * (uClip.y - uClip.x));
}`;

// ------------------------------------------------------------------ bloom

// Scene -> quarter resolution, keeping only what glows. Each tap is a bilinear 2x2 average and is
// thresholded on its own, so thin neon keeps its glow; the 16 taps form a smooth 8x8 kernel that
// holds its energy as bright detail drifts across pixels.
export const PREFILTER = HEAD + /* glsl */ `
uniform sampler2D tScene;
uniform vec2 uTexel;
uniform vec4 uCurve;   // threshold, threshold + knee, weight of the brightest channel, firefly guard
vec4 tap(vec2 o, float k) {
  vec3 c = safe(tex(tScene, vUv + o * uTexel).rgb);
  // Soft knee on luminance or a share of the brightest channel, whichever is higher: saturated
  // reds, blues and violets are not left out the way a pure luminance key leaves them. The whole
  // pixel is scaled, which keeps its hue.
  float bright = max(dot(c, vec3(0.2126, 0.7152, 0.0722)), uCurve.z * max(c.r, max(c.g, c.b)));
  float knee = smoothstep(uCurve.x, uCurve.y, bright);
  c *= knee * knee;
  // Optional firefly guard (Karis): a hot tap among dark ones counts for less, so a flickering
  // specular pixel cannot pulse the glow. It also thins the glow of fine neon, hence opt-in.
  float w = k / (1.0 + uCurve.w * max(c.r, max(c.g, c.b)));
  return vec4(c * w, w);
}
void main() {
#if PREFILTER_TAPS == 16
  vec4 s = vec4(0.0);
  for (int j = 0; j < 4; j++) {
    for (int i = 0; i < 4; i++) {
      float k = ((i == 0 || i == 3) ? 1.0 : 3.0) * ((j == 0 || j == 3) ? 1.0 : 3.0);
      s += tap(vec2(float(i), float(j)) * 2.0 - 3.0, k);
    }
  }
#else
  vec4 s = tap(vec2(-1.0, -1.0), 1.0) + tap(vec2(1.0, -1.0), 1.0) + tap(vec2(-1.0, 1.0), 1.0) + tap(vec2(1.0, 1.0), 1.0);
#endif
  fragColor = vec4(s.rgb / s.a, 1.0);
}`;

// Halve a level: the 13-tap filter of Jimenez (SIGGRAPH 2014), which does not pulse or shimmer.
export const DOWN = HEAD + /* glsl */ `
uniform sampler2D tMap;
uniform vec2 uTexel;
void main() {
  vec2 t = uTexel;
  vec3 a = tex(tMap, vUv + t * vec2(-2.0, 2.0)).rgb;
  vec3 b = tex(tMap, vUv + t * vec2(0.0, 2.0)).rgb;
  vec3 c = tex(tMap, vUv + t * vec2(2.0, 2.0)).rgb;
  vec3 d = tex(tMap, vUv + t * vec2(-2.0, 0.0)).rgb;
  vec3 e = tex(tMap, vUv).rgb;
  vec3 f = tex(tMap, vUv + t * vec2(2.0, 0.0)).rgb;
  vec3 g = tex(tMap, vUv + t * vec2(-2.0, -2.0)).rgb;
  vec3 h = tex(tMap, vUv + t * vec2(0.0, -2.0)).rgb;
  vec3 i = tex(tMap, vUv + t * vec2(2.0, -2.0)).rgb;
  vec3 j = tex(tMap, vUv + t * vec2(-1.0, 1.0)).rgb;
  vec3 k = tex(tMap, vUv + t * vec2(1.0, 1.0)).rgb;
  vec3 l = tex(tMap, vUv + t * vec2(-1.0, -1.0)).rgb;
  vec3 m = tex(tMap, vUv + t * vec2(1.0, -1.0)).rgb;
  fragColor = vec4((e + j + k + l + m) * 0.125 + (a + c + g + i) * 0.03125 + (b + d + f + h) * 0.0625, 1.0);
}`;

// Walk back up: a 3x3 tent of the level below plus this level's own share of the glow. The top
// step also takes the light rays and the streaks, so they ride on the bloom and share its smoothing.
export const UP = HEAD + /* glsl */ `
uniform sampler2D tLow;
uniform sampler2D tHigh;
uniform vec2 uTexel;   // of tLow
uniform vec3 uLow;     // the deepest level's share on the first step, 1 afterwards
uniform vec3 uHigh;    // this level's share
#ifdef RAYS
uniform sampler2D tRays;
uniform vec3 uRays;
#endif
#ifdef STREAK
uniform sampler2D tStreak;
uniform vec3 uStreak;
#endif
void main() {
  vec3 d = vec3(uTexel, 0.0);
  vec3 s = tex(tLow, vUv).rgb * 4.0
    + (tex(tLow, vUv - d.xz).rgb + tex(tLow, vUv + d.xz).rgb + tex(tLow, vUv - d.zy).rgb + tex(tLow, vUv + d.zy).rgb) * 2.0
    + tex(tLow, vUv - d.xy).rgb + tex(tLow, vUv + d.xy).rgb + tex(tLow, vUv + vec2(d.x, -d.y)).rgb + tex(tLow, vUv + vec2(-d.x, d.y)).rgb;
  vec3 col = s * 0.0625 * uLow + tex(tHigh, vUv).rgb * uHigh;
#ifdef RAYS
  col += tex(tRays, vUv).rgb * uRays;
#endif
#ifdef STREAK
  col += tex(tStreak, vUv).rgb * uStreak;
#endif
  fragColor = vec4(col, 1.0);
}`;

// Four bilinear taps half a texel out: a 3x3 tent on the texel grid. Smooths a buffer in place or
// doubles its size without the diamond pattern plain bilinear magnification leaves.
export const SOFT = HEAD + /* glsl */ `
uniform sampler2D tMap;
uniform vec2 uTexel;
void main() {
  vec4 o = uTexel.xyxy * vec4(0.5, 0.5, -0.5, 0.5);
  fragColor = 0.25 * (tex(tMap, vUv + o.xy) + tex(tMap, vUv - o.xy) + tex(tMap, vUv + o.zw) + tex(tMap, vUv - o.zw));
}`;

// Light rays: every pixel marches towards the light's place on screen through the glow buffer.
// Only bright pixels live there, so the dark character between the light and the viewer blocks
// the march and the shafts fan out around its silhouette.
export const RAYS = HEAD + /* glsl */ `
uniform sampler2D tMap;
uniform vec2 uSource;   // the light, in uv
uniform vec4 uRays;     // reach along the way to the light, decay per tap, light radius, aspect
void main() {
  vec2 stride = (uSource - vUv) * (uRays.x / float(RAY_TAPS));
  vec2 uv = vUv + stride * ign(gl_FragCoord.xy);
  vec3 sum = vec3(0.0);
  float w = 1.0;
  for (int i = 0; i < RAY_TAPS; i++) {
    // Only light near the source throws shafts; a bright sign across the frame must not smear.
    vec2 o = (uv - uSource) * vec2(uRays.w, 1.0);
    sum += tex(tMap, uv).rgb * (w * (1.0 - smoothstep(0.0, uRays.z, length(o))));
    w *= uRays.y;
    uv += stride;
  }
  fragColor = vec4(sum / float(RAY_TAPS), 1.0);
}`;

// Anamorphic streaks, step 1: keep the hottest highlights and squeeze the buffer to a quarter of
// its width.
export const STREAK_CUT = HEAD + /* glsl */ `
uniform sampler2D tMap;
uniform vec2 uTexel;
uniform vec2 uCut;
vec3 hot(float x) {
  vec3 c = tex(tMap, vUv + vec2(x * uTexel.x, 0.0)).rgb;
  return c * smoothstep(uCut.x, uCut.y, max(c.r, max(c.g, c.b)));
}
void main() {
  fragColor = vec4((hot(-3.0) + hot(3.0)) * 0.125 + (hot(-1.0) + hot(1.0)) * 0.375, 1.0);
}`;

// Step 2 (run twice): a long horizontal blur with an exponential tail.
export const STREAK_BLUR = HEAD + /* glsl */ `
uniform sampler2D tMap;
uniform vec2 uTexel;
uniform float uStep;
void main() {
  vec3 s = tex(tMap, vUv).rgb;
  float sum = 1.0;
  for (int i = 1; i <= 7; i++) {
    float x = float(i) * 2.0 - 0.5;
    float w = exp(-x * 0.2);
    vec2 o = vec2(x * uStep * uTexel.x, 0.0);
    s += (tex(tMap, vUv + o).rgb + tex(tMap, vUv - o).rgb) * w;
    sum += 2.0 * w;
  }
  fragColor = vec4(s / sum, 1.0);
}`;

// ------------------------------------------------------------------ depth of field

// How far behind the focus plane a pixel is, 0..1.
const COC = DEPTH + /* glsl */ `
uniform vec3 uDof;   // focus distance, 1 / range, extra
float coc(vec2 uv) {
  float t = clamp((viewZ(uv) - uDof.x) * uDof.y, 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}`;

// Far field at half resolution: colour times weight in rgb, weight in alpha. The weight is the
// smallest blur of the four pixels under the texel, so a texel that touches the in-focus hero
// carries nothing and the hero's colour can never be gathered into the blur around it.
export const DOF_PRE = HEAD + COC + /* glsl */ `
uniform sampler2D tScene;
uniform vec2 uTexel;
void main() {
  vec2 h = uTexel * 0.5;
  float c = min(min(coc(vUv - h), coc(vUv + vec2(h.x, -h.y))), min(coc(vUv + vec2(-h.x, h.y)), coc(vUv + h)));
  vec3 col = safe(tex(tScene, vUv).rgb);
  // Bright points weigh more, so lanterns and windows open into discs instead of fading out.
  float w = c * (1.0 + uDof.z * max(col.r, max(col.g, col.b)));
  fragColor = vec4(col * w, w);
}`;

// Gather over a golden-angle disc sized by the pixel's own blur. The buffer is premultiplied by
// weight, so in-focus samples add nothing and a plain average is the weighted one.
export const DOF_BLUR = HEAD + /* glsl */ `
uniform sampler2D tMap;
uniform vec2 uTexel;
uniform vec2 uBlur;   // largest radius in texels, highlight weight
void main() {
  vec4 c = tex(tMap, vUv);
  float own = c.a / (1.0 + uBlur.y * max(c.r, max(c.g, c.b)) / max(c.a, 1e-4));
  float radius = own * uBlur.x;
  if (radius < 0.5) { fragColor = c; return; }
  float turn = ign(gl_FragCoord.xy) * 6.2831853;
  for (int i = 0; i < DOF_TAPS; i++) {
    float a = float(i) * 2.39996323 + turn;
    c += tex(tMap, vUv + vec2(cos(a), sin(a)) * (sqrt((float(i) + 0.5) / float(DOF_TAPS)) * radius) * uTexel);
  }
  fragColor = c / float(DOF_TAPS + 1);
}`;

// ------------------------------------------------------------------ composite

// One pass from linear HDR to the display: depth of field, bloom, vignette, exposure, tone map,
// grade, sRGB, dither. Alpha carries luma for the anti-aliasing that follows.
export const COMPOSITE = HEAD + ShaderChunk.tonemapping_pars_fragment + /* glsl */ `
uniform sampler2D tScene;
uniform int uToneMap;
uniform vec3 uVig;      // amount, how far the frame stretches beyond 16:9 (x, y)
uniform float uJitter;
#ifdef BLOOM
uniform sampler2D tBloom;
uniform float uBloom;
#endif
#ifdef DOF
${COC}
uniform sampler2D tDof;
#elif defined(HEAT_DEPTH)
${DEPTH}
#endif
#ifdef HEAT
uniform vec4 uHeat;       // y0, y1, phase, distance the haze starts behind
uniform vec4 uHeatWave;   // wobble frequency x, y; reach in uv x, y
#endif
#ifdef GRADE
uniform vec3 uLift;
uniform vec3 uGain;
uniform vec3 uInvGamma;
uniform vec4 uGrade;      // saturation, vibrance, contrast curve, balance
uniform vec3 uShadows;
uniform vec3 uHighlights;
#endif

vec3 toDisplay(vec3 c) {
  return mix(pow(max(c, 0.0), vec3(0.41666)) * 1.055 - 0.055, c * 12.92, vec3(lessThanEqual(c, vec3(0.0031308))));
}

void main() {
  vec2 uv = vUv;
#ifdef HEAT
  // Heat haze: a rising ripple, full strength at y0 and gone at y1.
  float haze = clamp((vUv.y - uHeat.y) / (uHeat.x - uHeat.y), 0.0, 1.0);
  haze *= haze * (3.0 - 2.0 * haze);
  #ifdef HEAT_DEPTH
  haze *= smoothstep(uHeat.w, uHeat.w + 1.0, viewZ(vUv));
  #endif
  vec2 p = vUv * uHeatWave.xy;
  uv += haze * uHeatWave.zw * vec2(
    sin(p.y - uHeat.z * 1.3 + 1.7 * sin(p.x * 0.7 + uHeat.z * 0.6)),
    sin(p.x * 0.9 + p.y * 0.5 - uHeat.z + 1.3 * sin(p.y * 0.8 - uHeat.z * 0.4)));
#endif
  vec3 col = safe(tex(tScene, uv).rgb);
#ifdef DOF
  // Far field only. The mix follows this pixel's own depth, so the hero's outline stays pixel
  // sharp; where the blur buffer is thin (right against the hero) the sharp pixel stays too.
  float c = coc(uv);
  vec4 bg = tex(tDof, uv);
  float blurred = clamp(c * uDof.z, 0.0, 1.0) * smoothstep(0.0, 0.5, bg.a / max(c, 1e-3));
  col = mix(col, bg.rgb / max(bg.a, 1e-4), blurred);
#endif
#ifdef BLOOM
  col += tex(tBloom, uv).rgb * uBloom;
#endif

  // Vignette in linear light, before the tone curve, so neon near the edge dims without greying
  // (the exponent matches the old display-space falloff on dark and mid tones). On a 16:9 frame
  // it is the classic oval. Wider and taller screens keep that oval's ends and leave the extra
  // middle clear, so every screen shape gets the same edges and corners.
  vec2 e = max(abs(vUv - 0.5) * 2.0 * uVig.yz - (uVig.yz - 1.0), 0.0);
  float v = 1.0 - smoothstep(0.25, 0.95, 0.5 * length(e * vec2(1.0, 1.15)));
  col *= pow(max(mix(1.0, v, uVig.x), 0.0), 1.3);

  if (uToneMap == 4) col = ACESFilmicToneMapping(col);
  else if (uToneMap == 6) col = AgXToneMapping(col);
  else if (uToneMap == 7) col = NeutralToneMapping(col);
  else if (uToneMap == 1) col = LinearToneMapping(col);
  else if (uToneMap == 2) col = ReinhardToneMapping(col);
  else if (uToneMap == 3) col = CineonToneMapping(col);
  else col *= toneMappingExposure;
  col = toDisplay(clamp(col, 0.0, 1.0));

#ifdef GRADE
  // Display-referred grade. Lift, gain, gamma per channel...
  col = pow(max(col * uGain + uLift * (1.0 - col), 0.0), uInvGamma);
  col = clamp(col, 0.0, 1.0);
  // ...contrast as a blend with an S-curve, which leaves black and white where they are...
  col = mix(col, col * col * (3.0 - 2.0 * col), uGrade.z);
  // ...saturation, with vibrance lifting the muted colours more than the vivid ones...
  float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
  float chroma = max(col.r, max(col.g, col.b)) - min(col.r, min(col.g, col.b));
  col = mix(vec3(l), col, uGrade.x * (1.0 + uGrade.y * (1.0 - chroma)));
  // ...and a split tone as a soft-light blend, so pure black and pure white are never tinted.
  vec3 tone = mix(uShadows, uHighlights, smoothstep(0.0, 1.0, l + uGrade.w));
  col = clamp(col, 0.0, 1.0);
  col = (1.0 - 2.0 * tone) * col * col + 2.0 * tone * col;
#endif

  // Half an 8-bit step of noise against banding in the long dark gradients; none on pure black.
  col += (ign(gl_FragCoord.xy + uJitter) - 0.5) / 255.0 * min(vec3(1.0), col * 510.0);
  col = clamp(col, 0.0, 1.0);
#ifdef OPAQUE
  fragColor = vec4(col, 1.0);
#else
  fragColor = vec4(col, dot(col, vec3(0.299, 0.587, 0.114)));
#endif
}`;

// ------------------------------------------------------------------ display passes

// Works on the display-referred image: FXAA and contrast-adaptive sharpening, or the upscale from
// the internal resolution, then the lens and film finish at the canvas's own pixels.
export const DISPLAY = HEAD + /* glsl */ `
uniform sampler2D tMap;   // sRGB-encoded, luma in alpha when it comes from the composite
uniform vec2 uTexel;
uniform float uSharp;
#ifdef FINISH
uniform vec4 uLens;       // fringe in px, centre-to-corner scale (x, y), dither offset
uniform vec2 uPixel;      // 1 / canvas size
uniform vec4 uFilm;       // scanline depth, scanline angular step per px, grain, grain cell px
uniform float uSeed;
const vec3 SPECTRUM[6] = vec3[6](
  vec3(0.0, 0.0, 0.4), vec3(0.0, 0.15, 0.4), vec3(0.05, 0.35, 0.15),
  vec3(0.15, 0.35, 0.05), vec3(0.4, 0.15, 0.0), vec3(0.4, 0.0, 0.0));
uint pcg(uint v) {
  uint s = v * 747796405u + 2891336453u;
  uint w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}
float hash(vec2 cell) {
  return float(pcg(uint(cell.x) + pcg(uint(cell.y) + uint(uSeed))) >> 8u) * (1.0 / 16777216.0);
}
#endif

#if UPSCALE == 2
// Bicubic in five bilinear taps (the corners of the 4x4 footprint are dropped). uSharp is the
// cubic's C: 0.5 is Catmull-Rom, higher is crisper.
vec3 upscale(vec2 uv) {
  vec2 pos = uv / uTexel - 0.5;
  vec2 f = fract(pos);
  vec2 base = floor(pos) + 0.5;
  float C = uSharp;
  vec2 w0 = f * (-C + f * (2.0 * C - C * f));
  vec2 w1 = 1.0 + f * f * ((C - 3.0) + (2.0 - C) * f);
  vec2 w2 = f * (C + f * ((3.0 - 2.0 * C) - (2.0 - C) * f));
  vec2 w3 = f * f * (C * f - C);
  vec2 w12 = w1 + w2;
  vec2 t0 = (base - 1.0) * uTexel;
  vec2 t3 = (base + 2.0) * uTexel;
  vec2 t12 = (base + w2 / w12) * uTexel;
  vec3 mid = tex(tMap, t12).rgb;
  vec3 a = tex(tMap, vec2(t12.x, t0.y)).rgb;
  vec3 b = tex(tMap, vec2(t0.x, t12.y)).rgb;
  vec3 c = tex(tMap, vec2(t3.x, t12.y)).rgb;
  vec3 d = tex(tMap, vec2(t12.x, t3.y)).rgb;
  vec4 k = vec4(w12.x * w0.y, w0.x * w12.y, w3.x * w12.y, w12.x * w3.y);
  float km = w12.x * w12.y;
  vec3 col = (mid * km + a * k.x + b * k.y + c * k.z + d * k.w) / (km + k.x + k.y + k.z + k.w);
  // The negative lobes may not ring past what is really there.
  return clamp(col, min(mid, min(min(a, b), min(c, d))), max(mid, max(max(a, b), max(c, d))));
}
#endif

#ifdef AA
const float EDGE_STEPS[6] = float[6](1.0, 1.5, 2.0, 2.0, 2.0, 4.0);
#endif

// The pixel, anti-aliased or sharpened. \`plain\` is the untouched sample.
vec3 resolve(out vec3 plain) {
#if UPSCALE == 2
  plain = tex(tMap, vUv).rgb;
  vec3 col = upscale(vUv);
#else
  vec4 m = tex(tMap, vUv);
  plain = m.rgb;
  vec3 col = m.rgb;
  #if defined(AA) || defined(SHARP)
  vec4 n = tex(tMap, vUv + vec2(0.0, uTexel.y));
  vec4 e = tex(tMap, vUv + vec2(uTexel.x, 0.0));
  vec4 s = tex(tMap, vUv - vec2(0.0, uTexel.y));
  vec4 w = tex(tMap, vUv - vec2(uTexel.x, 0.0));
  #endif
  #ifdef AA
  // FXAA (after NVIDIA's 3.11 as written up by Jasper Flick; three's FXAAShader is the same
  // algorithm), reading luma from alpha and leaving after five taps wherever there is no edge.
  float hi = max(max(max(n.a, e.a), max(s.a, w.a)), m.a);
  float lo = min(min(min(n.a, e.a), min(s.a, w.a)), m.a);
  float contrast = hi - lo;
  if (contrast >= max(0.0312, 0.1 * hi)) {
    float ne = tex(tMap, vUv + uTexel).a;
    float nw = tex(tMap, vUv + vec2(-uTexel.x, uTexel.y)).a;
    float se = tex(tMap, vUv + vec2(uTexel.x, -uTexel.y)).a;
    float sw = tex(tMap, vUv - uTexel).a;
    float fine = clamp(abs((2.0 * (n.a + e.a + s.a + w.a) + ne + nw + se + sw) / 12.0 - m.a) / contrast, 0.0, 1.0);
    fine = fine * fine * (3.0 - 2.0 * fine);
    float pixelBlend = fine * fine * SUBPIXEL;
    float across = abs(n.a + s.a - 2.0 * m.a) * 2.0 + abs(ne + se - 2.0 * e.a) + abs(nw + sw - 2.0 * w.a);
    float along = abs(e.a + w.a - 2.0 * m.a) * 2.0 + abs(ne + nw - 2.0 * n.a) + abs(se + sw - 2.0 * s.a);
    bool level = across >= along;
    float pl = level ? n.a : e.a;
    float nl = level ? s.a : w.a;
    float pg = abs(pl - m.a);
    float ng = abs(nl - m.a);
    float side = level ? uTexel.y : uTexel.x;
    float other = pl;
    float gradient = pg;
    if (pg < ng) { side = -side; other = nl; gradient = ng; }
    vec2 edge = vUv;
    vec2 walk;
    if (level) { edge.y += side * 0.5; walk = vec2(uTexel.x, 0.0); }
    else { edge.x += side * 0.5; walk = vec2(0.0, uTexel.y); }
    float edgeLuma = (m.a + other) * 0.5;
    float limit = gradient * 0.25;
    vec2 puv = edge + walk * EDGE_STEPS[0];
    float pd = tex(tMap, puv).a - edgeLuma;
    bool pEnd = abs(pd) >= limit;
    for (int i = 1; i < 6 && !pEnd; i++) {
      puv += walk * EDGE_STEPS[i];
      pd = tex(tMap, puv).a - edgeLuma;
      pEnd = abs(pd) >= limit;
    }
    if (!pEnd) puv += walk * 8.0;
    vec2 nuv = edge - walk * EDGE_STEPS[0];
    float nd = tex(tMap, nuv).a - edgeLuma;
    bool nEnd = abs(nd) >= limit;
    for (int i = 1; i < 6 && !nEnd; i++) {
      nuv -= walk * EDGE_STEPS[i];
      nd = tex(tMap, nuv).a - edgeLuma;
      nEnd = abs(nd) >= limit;
    }
    if (!nEnd) nuv -= walk * 8.0;
    float pDist = level ? puv.x - vUv.x : puv.y - vUv.y;
    float nDist = level ? vUv.x - nuv.x : vUv.y - nuv.y;
    bool positive = pDist <= nDist ? pd >= 0.0 : nd >= 0.0;
    float edgeBlend = positive == (m.a - edgeLuma >= 0.0) ? 0.0 : 0.5 - min(pDist, nDist) / (pDist + nDist);
    float blend = max(pixelBlend, edgeBlend);
    col = tex(tMap, level ? vec2(vUv.x, vUv.y + side * blend) : vec2(vUv.x + side * blend, vUv.y)).rgb;
  } else
  #endif
  {
  #ifdef SHARP
  // Contrast-adaptive sharpening (after AMD's CAS) on the four neighbours already fetched: it
  // backs off where the neighbourhood is close to clipping, so it adds no halos.
  vec3 mn = min(m.rgb, min(min(n.rgb, e.rgb), min(s.rgb, w.rgb)));
  vec3 mx = max(m.rgb, max(max(n.rgb, e.rgb), max(s.rgb, w.rgb)));
  vec3 k = sqrt(clamp(min(mn, 1.0 - mx) / max(mx, vec3(1e-4)), 0.0, 1.0)) * uSharp;
  col = clamp((m.rgb + (n.rgb + e.rgb + s.rgb + w.rgb) * k) / (1.0 + 4.0 * k), 0.0, 1.0);
  #endif
  }
#endif
  return col;
}

void main() {
  vec3 plain;
  vec3 col = resolve(plain);
#ifdef FINISH
  // Lens fringe: a six-tap spectral smear along the radius, measured in pixels, growing with the
  // square of the distance and absent from the middle of the frame, where the face is.
  vec2 q = (vUv - 0.5) * uLens.yz;
  float r = length(q);
  float edge = clamp((r - 0.25) / 0.75, 0.0, 1.0);
  float px = uLens.x * edge * edge;
  if (px > 0.05) {
    vec2 dir = q / r * px * uPixel;
    vec3 smear = vec3(0.0);
    for (int i = 0; i < 6; i++) smear += tex(tMap, vUv + dir * (float(i) * 0.4 - 1.0)).rgb * SPECTRUM[i];
    col = max(col + smear - plain, 0.0);
  }
  // Scanlines counted in device pixels with a whole-number period, so they cannot moire.
  col *= 1.0 - uFilm.x * (0.5 + 0.5 * sin(gl_FragCoord.y * uFilm.y));
  // Film grain in two sizes, reseeded 24 times a second, strongest in the shadows and absent
  // from pure black, which has to stay black behind desktop icons.
  vec2 cell = floor(gl_FragCoord.xy / uFilm.w);
  float g = hash(cell) + hash(floor(cell * 0.5) + 4096.0) - 1.0;
  float l = dot(col, vec3(0.299, 0.587, 0.114));
  col += g * uFilm.z * (0.4 + 0.6 * (1.0 - l)) * smoothstep(0.0, 0.06, l);
  col = clamp(col, 0.0, 1.0);
  col += (ign(gl_FragCoord.xy + uLens.w) - 0.5) / 255.0 * min(vec3(1.0), col * 510.0);
#endif
  fragColor = vec4(col, 1.0);
}`;
