// Opaque, backlit washi for the existing spherical lanterns. Keep the material's
// original uniforms so its palette, kick envelope, standby and flicker still work.
export const LANTERN_FRAG = `
uniform float uTime;
uniform float uIntensity;
uniform vec3 uColor;
varying vec2 vUv;

const float PI = 3.14159265359;
const float TAU = 6.28318530718;

float paperHash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

float paperNoise(vec2 p) {
  vec2 cell = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(paperHash(cell), paperHash(cell + vec2(1.0, 0.0)), f.x),
             mix(paperHash(cell + vec2(0.0, 1.0)),
                 paperHash(cell + vec2(1.0, 1.0)), f.x), f.y);
}

float paperFiber(vec2 p) {
  // Fade unresolved fibers instead of letting them shimmer as the lantern sways.
  vec2 pixel = fwidth(p);
  float resolved = 1.0 - smoothstep(0.65, 1.8, max(pixel.x, pixel.y));
  return (pow(paperNoise(p), 3.0) - 0.18) * resolved;
}

void main() {
  float angle = vUv.x * TAU;
  float height = 0.5 - 0.5 * cos(vUv.y * PI);
  float belly = pow(max(0.0, sin(vUv.y * PI)), 0.42);

  // Small variations in pulp thickness stay still on the paper. The cylindrical
  // coordinates make the broad illumination continuous at the sphere's UV seam.
  vec2 pulpUv = vec2(sin(angle) * 3.7 + cos(angle) * 1.9, height * 9.0);
  float pulp = paperNoise(pulpUv);
  float cloud = paperNoise(pulpUv * 2.7 + vec2(4.1, 7.3));
  float paper = 0.88 + (pulp - 0.5) * 0.13 + (cloud - 0.5) * 0.055;
  vec2 fiberUv = vec2(vUv.x + vUv.y * 0.12, vUv.y);
  paper -= paperFiber(fiberUv * vec2(86.0, 17.0)) * 0.10;
  paper -= paperFiber(vec2(vUv.x - vUv.y * 0.19, vUv.y)
                      * vec2(157.0, 28.0) + vec2(11.2, 9.6)) * 0.055;

  // Eighteen close bamboo ribs follow the actual height, with soft contact
  // shadows and a small lip of transmitted light below each rib.
  float ribCoord = height * 18.0 + sin(angle * 3.0 + height * 7.0) * 0.028;
  float ribWidth = fwidth(ribCoord);
  float ribAA = max(0.015, ribWidth * 0.5);
  float ribDist = abs(fract(ribCoord + 0.5) - 0.5);
  float rib = 1.0 - smoothstep(0.035 - ribAA, 0.083 + ribAA, ribDist);
  float ribShadow = 1.0 - smoothstep(0.055 - ribAA, 0.18 + ribAA,
                                   abs(fract(ribCoord + 0.41) - 0.5));
  float ribLip = 1.0 - smoothstep(0.02 - ribAA, 0.07 + ribAA,
                                abs(fract(ribCoord + 0.62) - 0.5));
  float ribResolved = 1.0 - smoothstep(0.65, 1.25, ribWidth);
  paper *= 1.0 - (rib * 0.24 + ribShadow * 0.07) * ribResolved;
  paper += ribLip * ribResolved * 0.026;

  // Overlapping sheets form quiet vertical joins, not a heavy wire grid.
  float seamCoord = vUv.x * 12.0;
  float seamAA = max(0.008, fwidth(seamCoord) * 0.5);
  float seam = 1.0 - smoothstep(0.012 - seamAA, 0.035 + seamAA,
                              abs(fract(seamCoord + 0.5) - 0.5));
  paper *= 1.0 - seam * 0.085;

  // A charcoal flower crest printed on opposite faces. Its thin border and
  // softly absorbed ink remain legible without looking like a black sticker.
  vec2 p = vec2(fract(vUv.x * 2.0) - 0.5, (vUv.y - 0.50) * 0.97);
  float radius = length(p);
  float inkGrain = paperNoise(p * 105.0 + vec2(8.0, 17.0));
  float crestAA = max(0.0012, fwidth(radius) * 0.65);
  float printRadius = radius + (inkGrain - 0.5) * 0.0012;
  float disc = 1.0 - smoothstep(0.119 - crestAA, 0.119 + crestAA, printRadius);
  float rim = (1.0 - smoothstep(0.154 - crestAA, 0.154 + crestAA, printRadius))
              * smoothstep(0.145 - crestAA, 0.145 + crestAA, printRadius);
  float petals = 0.0;
  for (int i = 0; i < 3; i++) {
    float a = float(i) * TAU / 3.0;
    vec2 d = p - vec2(sin(a), cos(a)) * 0.049;
    petals = max(petals, 1.0 - smoothstep(0.042 - crestAA, 0.042 + crestAA, length(d)));
  }
  float crest = clamp(disc * (1.0 - petals) + rim, 0.0, 1.0);
  float ink = crest * (0.79 + inkGrain * 0.055);

  // Warm ivory retains a little of each selected palette. Narrowing the peak
  // response leaves the ribs visible on a kick, while zero intensity stays dark.
  float colorPeak = max(max(uColor.r, uColor.g), uColor.b);
  vec3 paletteTint = uColor / max(0.0001, colorPeak);
  vec3 ivory = mix(paletteTint, vec3(1.0, 0.80, 0.57), 0.66);
  float flicker = 0.955 + 0.03 * sin(uTime * 3.2 + height * 1.4)
                         + 0.015 * sin(uTime * 7.7 + 1.1);
  float energy = max(0.0, uIntensity) * colorPeak * flicker;
  energy /= 1.0 + energy * 0.24;
  float transmission = (0.36 + belly * 0.64) * (0.97 + pulp * 0.03);
  vec3 paperColor = ivory * paper * transmission;
  vec3 inkColor = ivory * vec3(0.14, 0.13, 0.115) * paper * transmission;
  gl_FragColor = vec4(mix(paperColor, inkColor, ink) * energy, 1.0);
}
`;
