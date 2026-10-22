import * as THREE from 'three';

// Procedural surface detail for sculpted (SDF) meshes, which have no UVs. Patches a
// MeshStandardMaterial / MeshPhysicalMaterial so it gets, in object space:
//   - relief:  'scales' (cellular, overlapping-plate look), 'plates' (flat scales, crisp grooves),
//              'warts' (smooth skin with soft round bumps), 'skin' (soft pores and wrinkles),
//              'smooth' (fine pores only),
//              'bone' (fine grain) or 'none', applied as a bump on the lit normal;
//   - cracks:  emissive seams between the cells (lava, bioluminescence, circuitry), masked by a
//              slow noise and by an optional per-vertex `aGlow` attribute (0..1);
//   - rim:     a fresnel edge glow tinted by `rimColor`.
//
//   const mat = skinMaterial(new THREE.MeshPhysicalMaterial({ color, roughness, vertexColors: true }),
//     { relief: 'scales', scale: 9, bump: 1.4, cracks: { width: 0.07, coverage: 0.55 } });
//   mat.userData.skin.glow.value = 2.0;          // emissive strength, per frame
//   mat.userData.skin.glowColor.value.copy(c);   // emissive color
//
// The built-in reliefs carry exact (analytic) gradients, so the bump is smooth at any size and
// fades out where cells shrink below a few pixels. Screen-space derivatives (like three's
// bumpMap) break fine, high-contrast cells into 2×2-pixel blocks; only a custom relief string
// still uses them.

const PARS = /* glsl */ `
  varying vec3 vSkinPos;
  varying vec3 vSkinNrm;
  #ifdef SKIN_GLOW_ATTR
    varying float vSkinGlow;
  #endif
  uniform float uSkinScale;
  uniform float uSkinBump;
  uniform float uSkinTime;
  uniform float uSkinGlow;
  uniform vec3 uSkinGlowColor;
  uniform float uSkinCrackWidth;
  uniform float uSkinCrackScale;
  uniform float uSkinCoverage;
  uniform float uSkinFlow;
  uniform vec3 uSkinRimColor;
  uniform float uSkinRim;
  uniform float uSkinCrackleScale;
  uniform float uSkinCrackleWidth;
  uniform float uSkinCrackleDepth;
  uniform float uSkinWear;

  vec3 skinHash3(vec3 p) {
    p = vec3(dot(p, vec3(127.1, 311.7, 74.7)), dot(p, vec3(269.5, 183.3, 246.1)), dot(p, vec3(113.5, 271.9, 124.6)));
    return fract(sin(p) * 43758.5453123);
  }
  float skinNoise(vec3 p) {
    vec3 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float n000 = skinHash3(i).x, n100 = skinHash3(i + vec3(1, 0, 0)).x;
    float n010 = skinHash3(i + vec3(0, 1, 0)).x, n110 = skinHash3(i + vec3(1, 1, 0)).x;
    float n001 = skinHash3(i + vec3(0, 0, 1)).x, n101 = skinHash3(i + vec3(1, 0, 1)).x;
    float n011 = skinHash3(i + vec3(0, 1, 1)).x, n111 = skinHash3(i + vec3(1, 1, 1)).x;
    return mix(mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y), mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y), f.z);
  }
  // F1, F2 distances of a jittered 3D cell grid.
  vec2 skinCells(vec3 x) {
    vec3 p = floor(x), f = fract(x);
    float d1 = 8.0, d2 = 8.0;
    for (int k = -1; k <= 1; k++) for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
      vec3 b = vec3(float(i), float(j), float(k));
      vec3 r = b - f + skinHash3(p + b) * 0.85;
      float d = dot(r, r);
      if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) { d2 = d; }
    }
    return vec2(sqrt(d1), sqrt(d2));
  }
  vec2 skinCellsV(vec3 x, out vec3 r1, out vec3 r2) {
    vec3 p = floor(x), f = fract(x);
    float d1 = 8.0, d2 = 8.0;
    r1 = vec3(1.0); r2 = vec3(1.0);
    for (int k = -1; k <= 1; k++) for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
      vec3 b = vec3(float(i), float(j), float(k));
      vec3 r = b - f + skinHash3(p + b) * 0.85;
      float d = dot(r, r);
      if (d < d1) { d2 = d1; r2 = r1; d1 = d; r1 = r; } else if (d < d2) { d2 = d; r2 = r; }
    }
    return vec2(sqrt(d1), sqrt(d2));
  }
  vec4 skinNoiseD(vec3 p) {
    vec3 i = floor(p), f = fract(p);
    vec3 u = f * f * (3.0 - 2.0 * f), du = 6.0 * f * (1.0 - f);
    float a = skinHash3(i).x, b = skinHash3(i + vec3(1, 0, 0)).x, c = skinHash3(i + vec3(0, 1, 0)).x, d = skinHash3(i + vec3(1, 1, 0)).x;
    float e = skinHash3(i + vec3(0, 0, 1)).x, g = skinHash3(i + vec3(1, 0, 1)).x, h = skinHash3(i + vec3(0, 1, 1)).x, m = skinHash3(i + vec3(1, 1, 1)).x;
    float k1 = b - a, k2 = c - a, k3 = e - a, k4 = a - b - c + d, k5 = a - c - e + h, k6 = a - b - e + g, k7 = -a + b + c - d + e - g - h + m;
    float v = a + k1 * u.x + k2 * u.y + k3 * u.z + k4 * u.x * u.y + k5 * u.y * u.z + k6 * u.z * u.x + k7 * u.x * u.y * u.z;
    vec3 grad = du * vec3(k1 + k4 * u.y + k6 * u.z + k7 * u.y * u.z, k2 + k5 * u.z + k4 * u.x + k7 * u.z * u.x, k3 + k6 * u.x + k5 * u.y + k7 * u.x * u.y);
    return vec4(v, grad);
  }
  vec2 skinStep(float a, float b, float x) {
    float t = clamp((x - a) / (b - a), 0.0, 1.0);
    return vec2(t * t * (3.0 - 2.0 * t), 6.0 * t * (1.0 - t) / (b - a));
  }
  uniform mat3 normalMatrix;
  vec3 skinPerturb(vec3 surfPos, vec3 surfNorm, vec2 dHdxy, float faceDir) {
    vec3 sx = dFdx(surfPos), sy = dFdy(surfPos);
    vec3 r1 = cross(sy, surfNorm), r2 = cross(surfNorm, sx);
    float det = dot(sx, r1) * faceDir;
    vec3 grad = sign(det) * (dHdxy.x * r1 + dHdxy.y * r2);
    return normalize(abs(det) * surfNorm - grad);
  }
`;

// Each relief sets skinH (0..1) and its exact gradient skinG in cell space (q = position × scale).
// gF1/gF2 are the gradients of the distances to the nearest and second-nearest cell points.
const CELLS = 'vec3 skinR1, skinR2; vec2 skinC = skinCellsV(q, skinR1, skinR2); vec3 gF1 = -skinR1 / max(skinC.x, 1e-4), gF2 = -skinR2 / max(skinC.y, 1e-4); float skinE = skinC.y - skinC.x;';
const RELIEF = {
  none: 'skinH = 0.0; skinG = vec3(0.0);',
  scales: `${CELLS} vec2 s = skinStep(0.0, 0.42 + skinFw, skinE); vec4 n = skinNoiseD(q * 3.1);
    skinH = s.x * 0.85 + n.x * 0.15; skinG = s.y * 0.85 * (gF2 - gF1) + n.yzw * 3.1 * 0.15;`,
  skin: `${CELLS} vec4 n1 = skinNoiseD(q), n2 = skinNoiseD(q * 2.7); vec2 s = skinStep(0.0, 0.25 + skinFw, skinE);
    skinH = n1.x * 0.6 + n2.x * 0.3 + s.x * 0.25; skinG = n1.yzw * 0.6 + n2.yzw * 2.7 * 0.3 + s.y * 0.25 * (gF2 - gF1);`,
  bone: `vec3 k = vec3(1.0, 4.0, 1.0); vec4 n1 = skinNoiseD(q * k), n2 = skinNoiseD(q * 3.3);
    skinH = n1.x * 0.7 + n2.x * 0.3; skinG = n1.yzw * k * 0.7 + n2.yzw * 3.3 * 0.3;`,
  plates: `${CELLS} vec2 s = skinStep(0.0, 0.1 + skinFw * 1.5, skinE);
    skinH = s.x * 0.7 + (1.0 - skinC.x) * 0.3; skinG = s.y * 0.7 * (gF2 - gF1) - 0.3 * gF1;`,
  warts: `${CELLS} vec2 s = skinStep(0.45, 0.0, skinC.x); vec4 n = skinNoiseD(q * 2.3);
    skinH = s.x * 0.75 + n.x * 0.25; skinG = s.y * 0.75 * gF1 + n.yzw * 2.3 * 0.25;`,
  smooth: `vec4 n1 = skinNoiseD(q), n2 = skinNoiseD(q * 3.7);
    skinH = n1.x * 0.6 + n2.x * 0.4; skinG = n1.yzw * 0.6 + n2.yzw * 3.7 * 0.4;`,
};

export function skinMaterial(material, {
  relief = 'scales', scale = 8, bump = 1.2,
  cracks = null, // { width, scale (cell frequency, default 0.4 × relief scale), coverage (0..1 share of seams that glow), flow }
  crackle = null, // aged lacquer: { scale, width, depth (0..1 darkening of the crack lines), wear (0..1 patchy tone) }
  rim = null, // { color, strength }
  glowAttribute = false, // use the geometry's per-vertex aGlow mask
} = {}) {
  const u = {
    scale: { value: scale },
    bump: { value: bump },
    time: { value: 0 },
    glow: { value: cracks ? 1 : 0 },
    glowColor: { value: new THREE.Color(1, 0.4, 0.1) },
    crackWidth: { value: cracks?.width ?? 0.07 },
    crackScale: { value: cracks?.scale ?? scale * 0.4 },
    coverage: { value: cracks?.coverage ?? 0.5 },
    flow: { value: cracks?.flow ?? 0.05 },
    rimColor: { value: new THREE.Color(rim?.color ?? 0xffffff) },
    rim: { value: rim?.strength ?? 0 },
    crackleScale: { value: crackle?.scale ?? 10 },
    crackleWidth: { value: crackle?.width ?? 0.05 },
    crackleDepth: { value: crackle?.depth ?? 0.5 },
    wear: { value: crackle?.wear ?? 0 },
  };
  material.userData.skin = u;
  const analytic = relief in RELIEF;
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, {
      uSkinScale: u.scale, uSkinBump: u.bump, uSkinTime: u.time, uSkinGlow: u.glow, uSkinGlowColor: u.glowColor,
      uSkinCrackWidth: u.crackWidth, uSkinCrackScale: u.crackScale, uSkinCoverage: u.coverage, uSkinFlow: u.flow, uSkinRimColor: u.rimColor, uSkinRim: u.rim,
      uSkinCrackleScale: u.crackleScale, uSkinCrackleWidth: u.crackleWidth, uSkinCrackleDepth: u.crackleDepth, uSkinWear: u.wear,
    });
    if (crackle) shader.defines = { ...(shader.defines || {}), SKIN_CRACKLE: '' };
    if (glowAttribute) shader.defines = { ...(shader.defines || {}), SKIN_GLOW_ATTR: '' };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        varying vec3 vSkinPos;
        varying vec3 vSkinNrm;
        #ifdef SKIN_GLOW_ATTR
          attribute float aGlow;
          varying float vSkinGlow;
        #endif`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vSkinPos = position;
        vSkinNrm = normal;
        #ifdef SKIN_GLOW_ATTR
          vSkinGlow = aGlow;
        #endif`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${PARS}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        float skinCrackle = 0.0;
        vec3 skinCrackleG = vec3(0.0);
        #ifdef SKIN_CRACKLE
        {
          // Aged lacquer: a fine network of dark crazing lines and patchy, worn tone.
          vec3 c1, c2;
          vec2 ck = skinCellsV(vSkinPos * uSkinCrackleScale + 3.17, c1, c2);
          vec2 cs = skinStep(uSkinCrackleWidth * 0.25, uSkinCrackleWidth, ck.y - ck.x);
          skinCrackle = 1.0 - cs.x;
          skinCrackleG = -cs.y * (c1 / max(ck.x, 1e-4) - c2 / max(ck.y, 1e-4)) * uSkinCrackleScale;
          vec2 ck2 = skinCells(vSkinPos * uSkinCrackleScale * 2.1 + 11.3);
          skinCrackle = max(skinCrackle, (1.0 - smoothstep(uSkinCrackleWidth * 0.2, uSkinCrackleWidth * 0.7, ck2.y - ck2.x)) * 0.22);
          float w = skinNoise(vSkinPos * 3.1) * 0.65 + skinNoise(vSkinPos * 9.0) * 0.35;
          diffuseColor.rgb *= (1.0 - skinCrackle * uSkinCrackleDepth) * mix(1.0 - uSkinWear * 0.6, 1.0 + uSkinWear * 0.35, w);
        }
        #endif`)
      .replace('#include <normal_fragment_maps>', analytic ? `#include <normal_fragment_maps>
        {
          vec3 q = vSkinPos * uSkinScale;
          float skinFw = length(fwidth(q));
          float skinH; vec3 skinG;
          ${RELIEF[relief]}
          // Object-space gradient → view space (gradients transform by the normal matrix),
          // projected onto the surface; band-limited where the cells get too small to resolve.
          vec3 gv = normalMatrix * (skinG * uSkinScale - skinCrackleG * 0.12);
          gv -= dot(gv, normal) * normal;
          normal = normalize(normal - faceDirection * gv * uSkinBump * (1.0 - smoothstep(0.25, 0.7, skinFw)));
        }` : `#include <normal_fragment_maps>
        vec2 skinC = skinCells(vSkinPos * uSkinScale);
        float skinH = ${relief} - skinCrackle * 0.12;
        normal = skinPerturb(-vViewPosition, normal, vec2(dFdx(skinH), dFdy(skinH)) * uSkinBump, faceDirection);`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        {
          vec2 crackC = skinCells(vSkinPos * uSkinCrackScale + 7.31);
          float edge = crackC.y - crackC.x;
          float seam = 1.0 - smoothstep(uSkinCrackWidth * 0.3, uSkinCrackWidth, edge);
          seam += (1.0 - smoothstep(0.0, uSkinCrackWidth * 3.0, edge)) * 0.25;
          float flowN = skinNoise(vSkinPos * 1.7 + vec3(0.0, -uSkinTime * uSkinFlow, uSkinTime * uSkinFlow * 0.6));
          float mask = smoothstep(1.0 - uSkinCoverage - 0.12, 1.0 - uSkinCoverage + 0.12, flowN);
          #ifdef SKIN_GLOW_ATTR
            mask *= vSkinGlow;
          #endif
          float pulse = 0.75 + 0.25 * skinNoise(vSkinPos * 4.0 + uSkinTime * 0.7);
          totalEmissiveRadiance += uSkinGlowColor * uSkinGlow * seam * mask * pulse;
          float fres = pow(1.0 - clamp(dot(normalize(vViewPosition), normal), 0.0, 1.0), 3.0);
          totalEmissiveRadiance += uSkinRimColor * uSkinRim * fres;
        }`);
  };
  material.customProgramCacheKey = () => `skin|${relief}|${glowAttribute}|${!!crackle}`;
  return material;
}
