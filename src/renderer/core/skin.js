import * as THREE from 'three';

// Procedural surface detail for sculpted (SDF) meshes, which have no UVs. Patches a
// MeshStandardMaterial / MeshPhysicalMaterial so it gets, in object space:
//   - relief:  'scales' (cellular, overlapping-plate look), 'plates' (flat scales, crisp grooves),
//              'warts' (smooth skin with soft round bumps), 'skin' (soft pores and wrinkles),
//              'smooth' (fine pores only), 'bone' (fine grain),
//              'panels' (hard-surface armour: rectilinear plates, seams and rivets) or 'none',
//              applied as a bump on the lit normal;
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
//
// Everything below the first three is opt-in (see skinMaterial): the relief can also darken its
// grooves and vary roughness, wear its edges, pool light from `aGlow`, ramp its emission from a
// deep to a hot colour, carry a two-colour rim, let a back light through thin parts, send a pulse
// along its seams on each kick, glitter, and steady its own specular highlights. A material that
// already has an onBeforeCompile keeps it, and `extend(shader, uniforms)` runs after the skin's
// own edits for anything a scene wants to add.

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

// skinCellsV that also reports a 0..1 id of the nearest cell (per-cell colour / roughness variation).
const CELLS_ID_PARS = /* glsl */ `
  vec2 skinCellsVI(vec3 x, out vec3 r1, out vec3 r2, out float id) {
    vec3 p = floor(x), f = fract(x);
    float d1 = 8.0, d2 = 8.0;
    r1 = vec3(1.0); r2 = vec3(1.0); id = 0.5;
    for (int k = -1; k <= 1; k++) for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
      vec3 b = vec3(float(i), float(j), float(k));
      vec3 h = skinHash3(p + b), r = b - f + h * 0.85;
      float d = dot(r, r);
      if (d < d1) { d2 = d1; r2 = r1; d1 = d; r1 = r; id = fract(h.x * 7.31 + h.z * 3.17); } else if (d < d2) { d2 = d; r2 = r; }
    }
    return vec2(sqrt(d1), sqrt(d2));
  }
`;

// Rectilinear armour plates laid out like brickwork, some split in two, with bevelled seams and a
// rivet near each corner. p is in cell units; returns the height (0 in a seam, ~1 on a plate) and
// writes its exact 2D gradient and a 0..1 plate id.
const PANELS_PARS = /* glsl */ `
  uniform vec4 uSkinPanel;    // plate width, plate height, share of plates split in two, seam width
  uniform vec4 uSkinPanelB;   // bevel width, rivet radius, share of plates with rivets, rivet inset
  float skinPanels(vec2 p, float fw, out vec2 grad, out float id) {
    vec2 size = uSkinPanel.xy, g = p / size;
    float row = floor(g.y);
    g.x += fract(sin(row * 91.7) * 43758.5453) * 0.73;
    vec2 c = floor(g), f = (g - c) * size, lo = vec2(0.0), hi = size;
    vec3 h = skinHash3(vec3(c, 1.0 + c.x * 0.37));
    if (h.x < uSkinPanel.z) {
      float s = 0.3 + 0.4 * h.y;
      if (h.z < 0.5) { if (f.x < s * size.x) hi.x = s * size.x; else lo.x = s * size.x; }
      else { if (f.y < s * size.y) hi.y = s * size.y; else lo.y = s * size.y; }
    }
    id = fract(h.y * 7.13 + lo.x * 3.7 + lo.y * 5.3 + 0.31);
    vec2 d0 = f - lo, d1 = hi - f;
    float d = d0.x; grad = vec2(1.0, 0.0);
    if (d1.x < d) { d = d1.x; grad = vec2(-1.0, 0.0); }
    if (d0.y < d) { d = d0.y; grad = vec2(0.0, 1.0); }
    if (d1.y < d) { d = d1.y; grad = vec2(0.0, -1.0); }
    // Plates sit at slightly different heights, so neighbouring bevels catch the light differently.
    float lift = 0.8 + 0.2 * id;
    vec2 s = skinStep(uSkinPanel.w * 0.5, uSkinPanel.w * 0.5 + uSkinPanelB.x + fw, d);
    float hgt = s.x * lift;
    grad *= s.y * lift;
    if (uSkinPanelB.y > 0.0 && fract(id * 13.7) < uSkinPanelB.z) {
      vec2 inset = vec2(uSkinPanelB.w), corner = lo + mix(inset, hi - lo - inset, step((hi - lo) * 0.5, d0));
      vec2 rd = f - corner;
      float rl = length(rd);
      vec2 rs = skinStep(uSkinPanelB.y + fw, uSkinPanelB.y * 0.45, rl);
      hgt += rs.x * 0.35;
      grad += rs.y * 0.35 * rd / max(rl, 1e-4);
    }
    return hgt;
  }
`;

// Each relief sets skinH (0..1) and its exact gradient skinG in cell space (q = position × scale).
// gF1/gF2 are the gradients of the distances to the nearest and second-nearest cell points.
const CELLS = 'vec3 skinR1, skinR2; vec2 skinC = skinCellsV(q, skinR1, skinR2); vec3 gF1 = -skinR1 / max(skinC.x, 1e-4), gF2 = -skinR2 / max(skinC.y, 1e-4); float skinE = skinC.y - skinC.x;';
const CELLS_ID = CELLS.replace('skinCellsV(q, skinR1, skinR2)', 'skinCellsVI(q, skinR1, skinR2, skinId)');
const reliefs = (cells) => ({
  none: 'skinH = 0.0; skinG = vec3(0.0);',
  scales: `${cells} vec2 s = skinStep(0.0, 0.42 + skinFw, skinE); vec4 n = skinNoiseD(q * 3.1);
    skinH = s.x * 0.85 + n.x * 0.15; skinG = s.y * 0.85 * (gF2 - gF1) + n.yzw * 3.1 * 0.15;`,
  skin: `${cells} vec4 n1 = skinNoiseD(q), n2 = skinNoiseD(q * 2.7); vec2 s = skinStep(0.0, 0.25 + skinFw, skinE);
    skinH = n1.x * 0.6 + n2.x * 0.3 + s.x * 0.25; skinG = n1.yzw * 0.6 + n2.yzw * 2.7 * 0.3 + s.y * 0.25 * (gF2 - gF1);`,
  bone: `vec3 k = vec3(1.0, 4.0, 1.0); vec4 n1 = skinNoiseD(q * k), n2 = skinNoiseD(q * 3.3);
    skinH = n1.x * 0.7 + n2.x * 0.3; skinG = n1.yzw * k * 0.7 + n2.yzw * 3.3 * 0.3;`,
  plates: `${cells} vec2 s = skinStep(0.0, 0.1 + skinFw * 1.5, skinE);
    skinH = s.x * 0.7 + (1.0 - skinC.x) * 0.3; skinG = s.y * 0.7 * (gF2 - gF1) - 0.3 * gF1;`,
  warts: `${cells} vec2 s = skinStep(0.45, 0.0, skinC.x); vec4 n = skinNoiseD(q * 2.3);
    skinH = s.x * 0.75 + n.x * 0.25; skinG = s.y * 0.75 * gF1 + n.yzw * 2.3 * 0.25;`,
  smooth: `vec4 n1 = skinNoiseD(q), n2 = skinNoiseD(q * 3.7);
    skinH = n1.x * 0.6 + n2.x * 0.4; skinG = n1.yzw * 0.6 + n2.yzw * 3.7 * 0.4;`,
  // The plates lie in the plane the surface faces most (a box projection), so flat armour gets
  // straight seams without UVs.
  panels: `vec3 pn = abs(normalize(vSkinNrm)); vec2 pp, pg; vec3 pa, pb;
    if (pn.x > pn.y && pn.x > pn.z) { pp = q.zy; pa = vec3(0.0, 0.0, 1.0); pb = vec3(0.0, 1.0, 0.0); }
    else if (pn.y > pn.z) { pp = q.xz; pa = vec3(1.0, 0.0, 0.0); pb = vec3(0.0, 0.0, 1.0); }
    else { pp = q.xy; pa = vec3(1.0, 0.0, 0.0); pb = vec3(0.0, 1.0, 0.0); }
    skinH = skinPanels(pp, skinFw, pg, skinId); skinG = pa * pg.x + pb * pg.y;`,
});
const RELIEF = reliefs(CELLS);
const RELIEF_ID = reliefs(CELLS_ID);

const hash = (str) => {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36);
};

// Options (the first block is the long-standing set; everything after it is off unless given):
//   relief, scale, bump, cracks, crackle, rim { color, strength }, glowAttribute
//
//   relief        may also be { glsl, pars, key }: your own analytic relief. `glsl` sets skinH (0..1) and
//                 skinG (its gradient in cell space) from q; `pars` holds any functions it needs.
//   stretch       [x, y, z] multiplier on the relief's cell space (long scutes, wood-like grain)
//   reliefAttribute  name of a per-vertex float (0..1) that fades the relief (lips, lids, bellies)
//   curvatureAttribute  name of a baked signed curvature (sdf.js `curvature`): convex parts wear,
//                 concave parts count as cavities, on top of what the relief itself gives
//   cavity        { depth 0.6, tint 0x000000, width 0.5, roughness 0.2 }: grooves of the relief darken
//                 towards albedo × tint and get rougher (negative roughness: wetter)
//   variation     { color 0.12, roughness 0.15, scale 1.5 }: each cell / plate and broad patches differ
//   edgeWear      { color 0xb8b8b8, strength 0.6, roughness -0.15, metalness 0.3, noise 6, gain 0.12 }:
//                 the raised edges of the relief (and, with curvatureAttribute, convex edges of the
//                 mesh) rub through to this colour, in patches `noise` per unit wide
//   ao            { attribute 'aAO', strength 1, direct 0.35 }: baked occlusion as real ambient occlusion
//   pool          { strength 1, power 1.5, cavity 0.5 }: emission pooled where `aGlow` is high,
//                 gathered in the grooves; turns glowAttribute on
//   ramp          { deep, hot }: emissive colour runs deep → glowColor → hot with its own brightness
//                 (userData.skin.heat pushes it hotter, e.g. on a kick)
//   rim           also { color2, power 3, split [x, y, z], smooth }: a second rim colour, at the
//                 outermost edge or, with split (a view-space direction), on the opposite side of the
//                 silhouette; smooth takes the rim from the unbumped surface, so it outlines the form
//                 and stays out of the grooves of a strong relief
//   translucency  { color, strength 1, power 4, distortion 0.3, ambient 0.05, attribute 'aThin' | false,
//                 light [x, y, z], point false }: back light through thin parts (fins, ears, membranes)
//   pulse         { attribute 'aDist', speed 1.5, width 0.12, strength 2, decay 2.5, reveal 0.6, kick }:
//                 each kick sends a front along the seams, travelling `speed` units of the attribute
//                 per second (its own front per kick; pass a KickEnvelope or copy one's uniform into
//                 userData.skin.kick.value)
//   sparkle       { color 0xffffff, strength 1, scale 90, density 0.35, sharpness 40 }: glitter flakes
//                 (`scale` per unit) that flash where the surface is lit and a facet faces the eye
//   specularAA    true | strength: widen the highlight where the bumped normal varies inside a pixel
//   panels        { size [1, 0.62], split 0.45, seam 0.05, bevel 0.035, rivets 0.045, rivetShare 0.7,
//                 inset 0.13 }: layout of the 'panels' relief, in cell units
//   extend(shader, uniforms), key   your own shader edits after the skin's, and a cache key for them
export function skinMaterial(material, {
  relief = 'scales', scale = 8, bump = 1.2,
  cracks = null, // { width, scale (cell frequency, default 0.4 × relief scale), coverage (0..1 share of seams that glow), flow }
  crackle = null, // aged lacquer: { scale, width, depth (0..1 darkening of the crack lines), wear (0..1 patchy tone) }
  rim = null, // { color, strength }
  glowAttribute = false, // use the geometry's per-vertex aGlow mask
  stretch = null, reliefAttribute = null, curvatureAttribute = null, cavity = null, variation = null, edgeWear = null,
  ao = null, pool = null, ramp = null, translucency = null, pulse = null, sparkle = null, specularAA = false,
  panels = null, extend = null, key = '',
} = {}) {
  const custom = typeof relief === 'object' && relief !== null ? relief : null;
  const reliefName = custom ? `custom:${custom.key ?? hash(custom.glsl + (custom.pars || ''))}` : relief;
  const analytic = !!custom || relief in RELIEF;
  const thinAttr = translucency ? translucency.attribute ?? 'aThin' : null;
  const distAttr = pulse ? pulse.attribute ?? 'aDist' : null;
  const aoAttr = ao ? ao.attribute ?? 'aAO' : null;
  const rim2 = !!(rim && (rim.color2 !== undefined || rim.split));
  const rimNormal = rim?.smooth ? 'nonPerturbedNormal' : 'normal';
  const useId = analytic && (!!variation || relief === 'panels');
  if (pool) glowAttribute = true;
  const u = {
    scale: { value: scale },
    bump: { value: bump },
    time: { value: 0 },
    glow: { value: cracks || pool ? 1 : 0 },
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
    // --- opt-in terms
    stretch: { value: new THREE.Vector3(...(stretch || [1, 1, 1])) },
    cavity: { value: new THREE.Vector3(cavity?.depth ?? 0.6, cavity?.width ?? 0.5, cavity?.roughness ?? 0.2) },
    cavityTint: { value: new THREE.Color(cavity?.tint ?? 0x000000) },
    variation: { value: new THREE.Vector3(variation?.color ?? 0.12, variation?.roughness ?? 0.15, variation?.scale ?? 1.5) },
    edgeWear: { value: edgeWear?.strength ?? 0.6 },
    edgeColor: { value: new THREE.Color(edgeWear?.color ?? 0xb8b8b8) },
    edge: { value: new THREE.Vector4(edgeWear?.roughness ?? -0.15, edgeWear?.metalness ?? 0.3, edgeWear?.noise ?? 6, edgeWear?.gain ?? 0.12) },
    ao: { value: new THREE.Vector2(ao?.strength ?? 1, ao?.direct ?? 0.35) },
    pool: { value: new THREE.Vector3(pool?.strength ?? 1, pool?.power ?? 1.5, pool?.cavity ?? 0.5) },
    glowDeep: { value: new THREE.Color(ramp?.deep ?? 0x400800) },
    glowHot: { value: new THREE.Color(ramp?.hot ?? 0xfff0c0) },
    heat: { value: 1 },
    rimColor2: { value: new THREE.Color(rim?.color2 ?? 0xffffff) },
    rimPower: { value: rim?.power ?? 3 },
    rimSplit: { value: new THREE.Vector3(...(rim?.split || [1, 0, 0])).normalize() },
    backColor: { value: new THREE.Color(translucency?.color ?? 0xff6a3a) },
    back: { value: new THREE.Vector4(translucency?.strength ?? 1, translucency?.power ?? 4, translucency?.distortion ?? 0.3, translucency?.ambient ?? 0.05) },
    backLight: { value: new THREE.Vector4(...(translucency?.light || [0, 0.4, -1]), translucency?.point ? 1 : 0) },
    kick: pulse?.kick ? pulse.kick.uniform : { value: new THREE.Vector4(99, 0, 99, 0) },
    pulse: { value: new THREE.Vector4(pulse?.speed ?? 1.5, pulse?.width ?? 0.12, pulse?.strength ?? 2, pulse?.decay ?? 2.5) },
    pulseReveal: { value: pulse?.reveal ?? 0.6 },
    sparkle: { value: new THREE.Vector4(sparkle?.strength ?? 1, sparkle?.scale ?? 90, sparkle?.density ?? 0.35, sparkle?.sharpness ?? 40) },
    sparkleColor: { value: new THREE.Color(sparkle?.color ?? 0xffffff) },
    specAA: { value: specularAA === true ? 1 : Number(specularAA) || 0 },
    panel: { value: new THREE.Vector4(...(panels?.size || [1, 0.62]), panels?.split ?? 0.45, panels?.seam ?? 0.05) },
    panelB: { value: new THREE.Vector4(panels?.bevel ?? 0.035, panels?.rivets ?? 0.045, panels?.rivetShare ?? 0.7, panels?.inset ?? 0.13) },
  };
  material.userData.skin = u;

  // Per-vertex inputs: [attribute name, varying].
  const inputs = [
    [reliefAttribute, 'vSkinRelief'], [curvatureAttribute, 'vSkinCurv'], [aoAttr, 'vSkinAO'], [thinAttr, 'vSkinThin'], [distAttr, 'vSkinDist'],
  ].filter(([name]) => name);
  // One attribute may feed several inputs, and aGlow is declared by the glow mask itself.
  const attributes = [...new Set(inputs.map(([name]) => name))].filter((name) => !(glowAttribute && name === 'aGlow'));
  const vertPars = attributes.map((name) => `\n        attribute float ${name};`).join('') + inputs.map(([, v]) => `\n        varying float ${v};`).join('');
  const vertMain = inputs.map(([name, v]) => `\n        ${v} = ${name};`).join('');
  const optional = (on, glsl) => (on ? glsl : '');
  const fragPars = inputs.map(([, v]) => `\n  varying float ${v};`).join('')
    + optional(stretch, '\n  uniform vec3 uSkinStretch;')
    + optional(cavity, '\n  uniform vec3 uSkinCavity;\n  uniform vec3 uSkinCavityTint;')
    + optional(variation, '\n  uniform vec3 uSkinVariation;')
    + optional(edgeWear, '\n  uniform float uSkinEdgeWear;\n  uniform vec3 uSkinEdgeColor;\n  uniform vec4 uSkinEdge;')
    + optional(ao, '\n  uniform vec2 uSkinAO;')
    + optional(pool, '\n  uniform vec3 uSkinPool;')
    + optional(ramp, `\n  uniform vec3 uSkinGlowDeep;\n  uniform vec3 uSkinGlowHot;\n  uniform float uSkinHeat;
  vec3 skinRamp(float x) {
    x = clamp(x * uSkinHeat, 0.0, 1.0);
    return x < 0.5 ? mix(uSkinGlowDeep, uSkinGlowColor, x * 2.0) : mix(uSkinGlowColor, uSkinGlowHot, x * 2.0 - 1.0);
  }`)
    + optional(rim2, '\n  uniform vec3 uSkinRimColor2;\n  uniform vec3 uSkinRimSplit;')
    + optional(rim?.power !== undefined, '\n  uniform float uSkinRimPower;')
    + optional(translucency, '\n  uniform vec3 uSkinBackColor;\n  uniform vec4 uSkinBack;\n  uniform vec4 uSkinBackLight;')
    + optional(pulse, '\n  uniform vec4 uSkinKick;\n  uniform vec4 uSkinPulse;\n  uniform float uSkinPulseReveal;')
    + optional(sparkle, '\n  uniform vec4 uSkinSparkle;\n  uniform vec3 uSkinSparkleColor;')
    + optional(specularAA, '\n  uniform float uSkinSpecAA;')
    + optional(useId && relief !== 'panels', CELLS_ID_PARS)
    + optional(relief === 'panels', PANELS_PARS)
    + optional(custom?.pars, `\n${custom?.pars}`);

  // Surface terms that read the relief: they sit right after it, where the height and gradient are
  // in scope and before the lighting reads diffuseColor / roughnessFactor / metalnessFactor.
  const needsHeight = !!(cavity || edgeWear || pool);
  const surface = optional(cavity || variation || edgeWear, `
          {
            float skinCav = 1.0 - smoothstep(0.0, uSkinCavityW, skinH);
            float skinEdge = ${analytic ? 'clamp(length(skinG) * uSkinEdgeGain, 0.0, 1.0) * smoothstep(0.55, 0.9, skinH)' : '0.0'};
            skinCav *= skinDetail; skinEdge *= skinDetail;
            ${optional(curvatureAttribute, 'skinCav = max(skinCav, clamp(-vSkinCurv, 0.0, 1.0)); skinEdge = max(skinEdge, clamp(vSkinCurv, 0.0, 1.0));')}
            ${optional(variation, `float skinVar = (${useId ? '(skinId - 0.5) * 1.2 + ' : ''}skinNoise(vSkinPos * uSkinVariation.z) - 0.5) * skinDetailV;
            diffuseColor.rgb *= 1.0 + uSkinVariation.x * skinVar * 2.0;
            roughnessFactor = clamp(roughnessFactor + uSkinVariation.y * skinVar * 2.0, 0.04, 1.0);`)}
            ${optional(cavity, `diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * uSkinCavityTint, skinCav * uSkinCavity.x);
            roughnessFactor = clamp(roughnessFactor + uSkinCavity.z * skinCav, 0.04, 1.0);`)}
            ${optional(edgeWear, `float skinRub = clamp(skinEdge * (0.45 + 1.1 * skinNoise(vSkinPos * uSkinEdge.z)) * uSkinEdgeWear, 0.0, 1.0);
            diffuseColor.rgb = mix(diffuseColor.rgb, uSkinEdgeColor, skinRub);
            roughnessFactor = clamp(roughnessFactor + uSkinEdge.x * skinRub, 0.04, 1.0);
            metalnessFactor = clamp(metalnessFactor + uSkinEdge.y * skinRub, 0.0, 1.0);`)}
          }`)
    .replace(/uSkinCavityW/g, cavity ? 'uSkinCavity.y' : '0.5')
    .replace(/uSkinEdgeGain/g, edgeWear ? 'uSkinEdge.w' : '0.12')
    .replace(/skinDetailV/g, reliefAttribute ? 'vSkinRelief' : '1.0');
  const fade = `(1.0 - smoothstep(0.25, 0.7, skinFw))${optional(reliefAttribute, ' * vSkinRelief')}`;
  const glowColor = (level) => (ramp ? `skinRamp(${level})` : 'uSkinGlowColor');

  const previous = Object.hasOwn(material, 'onBeforeCompile') ? material.onBeforeCompile : null;
  const chained = previous && previous.skinHook ? previous.chained : previous;
  const hook = (shader, renderer) => {
    if (chained) chained(shader, renderer);
    Object.assign(shader.uniforms, {
      uSkinScale: u.scale, uSkinBump: u.bump, uSkinTime: u.time, uSkinGlow: u.glow, uSkinGlowColor: u.glowColor,
      uSkinCrackWidth: u.crackWidth, uSkinCrackScale: u.crackScale, uSkinCoverage: u.coverage, uSkinFlow: u.flow, uSkinRimColor: u.rimColor, uSkinRim: u.rim,
      uSkinCrackleScale: u.crackleScale, uSkinCrackleWidth: u.crackleWidth, uSkinCrackleDepth: u.crackleDepth, uSkinWear: u.wear,
      uSkinStretch: u.stretch, uSkinCavity: u.cavity, uSkinCavityTint: u.cavityTint, uSkinVariation: u.variation,
      uSkinEdgeWear: u.edgeWear, uSkinEdgeColor: u.edgeColor, uSkinEdge: u.edge, uSkinAO: u.ao, uSkinPool: u.pool,
      uSkinGlowDeep: u.glowDeep, uSkinGlowHot: u.glowHot, uSkinHeat: u.heat, uSkinRimColor2: u.rimColor2, uSkinRimPower: u.rimPower,
      uSkinRimSplit: u.rimSplit, uSkinBackColor: u.backColor, uSkinBack: u.back, uSkinBackLight: u.backLight, uSkinKick: u.kick,
      uSkinPulse: u.pulse, uSkinPulseReveal: u.pulseReveal, uSkinSparkle: u.sparkle, uSkinSparkleColor: u.sparkleColor,
      uSkinSpecAA: u.specAA, uSkinPanel: u.panel, uSkinPanelB: u.panelB,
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
        #endif${vertPars}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vSkinPos = position;
        vSkinNrm = normal;
        #ifdef SKIN_GLOW_ATTR
          vSkinGlow = aGlow;
        #endif${vertMain}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${PARS}${fragPars}`)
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
      .replace('#include <normal_fragment_maps>', analytic ? `#include <normal_fragment_maps>${optional(needsHeight, '\n        float skinHeight = 0.5;')}
        {
          vec3 q = vSkinPos * uSkinScale${optional(stretch, ' * uSkinStretch')};
          float skinFw = length(fwidth(q));
          float skinH; vec3 skinG;${optional(useId, '\n          float skinId = 0.5;')}
          ${custom ? custom.glsl : (useId ? RELIEF_ID : RELIEF)[relief]}${optional(stretch, '\n          skinG *= uSkinStretch;')}
          // Object-space gradient → view space (gradients transform by the normal matrix),
          // projected onto the surface; band-limited where the cells get too small to resolve.
          vec3 gv = normalMatrix * (skinG * uSkinScale - skinCrackleG * 0.12);
          gv -= dot(gv, normal) * normal;
          normal = normalize(normal - faceDirection * gv * uSkinBump * ${fade});${optional(surface, `
          float skinDetail = ${fade};${surface}`)}${optional(needsHeight, '\n          skinHeight = skinH;')}
        }` : `#include <normal_fragment_maps>
        vec2 skinC = skinCells(vSkinPos * uSkinScale);
        float skinH = ${relief} - skinCrackle * 0.12;
        normal = skinPerturb(-vViewPosition, normal, vec2(dFdx(skinH), dFdy(skinH)) * uSkinBump, faceDirection);${optional(needsHeight, '\n        float skinHeight = skinH;')}${optional(surface, `
        float skinDetail = ${optional(reliefAttribute, 'vSkinRelief * ')}1.0;${surface}`)}`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        {
          vec2 crackC = skinCells(vSkinPos * uSkinCrackScale + 7.31);
          float edge = crackC.y - crackC.x;
          float seam = 1.0 - smoothstep(uSkinCrackWidth * 0.3, uSkinCrackWidth, edge);
          seam += (1.0 - smoothstep(0.0, uSkinCrackWidth * 3.0, edge)) * 0.25;
          float flowN = skinNoise(vSkinPos * 1.7 + vec3(0.0, -uSkinTime * uSkinFlow, uSkinTime * uSkinFlow * 0.6));
          float mask = smoothstep(1.0 - uSkinCoverage - 0.12, 1.0 - uSkinCoverage + 0.12, flowN);${optional(pulse, `
          // One front per kick runs out along the seams and lights the ones the mask keeps dark.
          vec2 skinFront = (vSkinDist - uSkinKick.xz * uSkinPulse.x) / uSkinPulse.y;
          float skinWave = dot(exp(-skinFront * skinFront), uSkinKick.yw * exp(-uSkinKick.xz * uSkinPulse.w));
          mask = max(mask, min(1.0, skinWave) * uSkinPulseReveal);`)}
          #ifdef SKIN_GLOW_ATTR
            mask *= vSkinGlow;
          #endif
          float pulse = 0.75 + 0.25 * skinNoise(vSkinPos * 4.0 + uSkinTime * 0.7);
          totalEmissiveRadiance += ${glowColor('seam * mask * pulse')} * uSkinGlow * seam * mask * pulse${optional(pulse, ' * (1.0 + skinWave * uSkinPulse.z)')};${optional(pool, `
          float skinPool = pow(max(vSkinGlow, 0.0), uSkinPool.y) * mix(1.0, 1.0 - skinHeight, uSkinPool.z) * pulse;
          totalEmissiveRadiance += ${glowColor('skinPool')} * uSkinGlow * uSkinPool.x * skinPool${optional(pulse, ' * (1.0 + skinWave * uSkinPulse.z)')};`)}
          float fres = pow(1.0 - clamp(dot(normalize(vViewPosition), ${rimNormal}), 0.0, 1.0), ${rim?.power !== undefined ? 'uSkinRimPower' : '3.0'});
          totalEmissiveRadiance += ${rim2 ? `mix(uSkinRimColor2, uSkinRimColor, ${rim.split ? `clamp(0.5 + dot(${rimNormal}, uSkinRimSplit) * 0.9, 0.0, 1.0)` : '1.0 - smoothstep(0.15, 0.8, fres)'})` : 'uSkinRimColor'} * uSkinRim * fres;${optional(translucency, `
          // Light from behind shows through thin parts, strongest when looking towards the light.
          vec3 skinL = uSkinBackLight.w > 0.5 ? normalize((viewMatrix * vec4(uSkinBackLight.xyz, 1.0)).xyz + vViewPosition) : normalize((viewMatrix * vec4(uSkinBackLight.xyz, 0.0)).xyz);
          float skinBack = pow(clamp(dot(normalize(vViewPosition), -normalize(skinL + normal * uSkinBack.z)), 0.0, 1.0), uSkinBack.y) + uSkinBack.w;
          totalEmissiveRadiance += uSkinBackColor * uSkinBack.x * skinBack${optional(thinAttr, ' * clamp(vSkinThin, 0.0, 1.0)')};`)}
        }`);
    if (specularAA) {
      // Tokuyoshi & Kaplanyan: widen the lobe by the variance of the bumped normal inside the pixel,
      // which removes the white specular fireflies fine relief makes on glossy skin.
      shader.fragmentShader = shader.fragmentShader.replace('#include <lights_physical_fragment>', `#include <lights_physical_fragment>
        {
          vec3 skinNx = dFdx(normal), skinNy = dFdy(normal);
          float skinVariance = uSkinSpecAA * 0.25 * (dot(skinNx, skinNx) + dot(skinNy, skinNy));
          float skinAlpha = material.roughness * material.roughness;
          material.roughness = sqrt(sqrt(clamp(skinAlpha * skinAlpha + min(2.0 * skinVariance, 0.18), 0.0, 1.0)));
        }`);
    }
    if (sparkle) {
      // Glitter: tiny flakes with random facets flash when one faces the eye; lit like the surface.
      shader.fragmentShader = shader.fragmentShader.replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
        {
          vec3 skinFlake = vSkinPos * uSkinSparkle.y, skinFi = floor(skinFlake), skinFf = fract(skinFlake) - 0.5;
          vec3 skinFr = skinHash3(skinFi);
          vec3 skinFacet = normalize(normal + normalMatrix * (skinFr * 2.0 - 1.0) * 0.9);
          float skinGlint = pow(clamp(dot(skinFacet, normalize(vViewPosition)), 0.0, 1.0), uSkinSparkle.w)
            * step(1.0 - uSkinSparkle.z, fract(skinFr.x * 13.1 + skinFr.y * 7.7)) * exp(-dot(skinFf, skinFf) * 9.0);
          vec3 skinLit = (reflectedLight.directDiffuse + reflectedLight.indirectDiffuse) / max(material.diffuseColor, vec3(0.04));
          reflectedLight.directSpecular += uSkinSparkleColor * skinLit * skinGlint * uSkinSparkle.x * 6.0 * (1.0 - smoothstep(0.35, 0.9, length(fwidth(skinFlake))));
        }`);
    }
    if (ao) {
      shader.fragmentShader = shader.fragmentShader.replace('#include <aomap_fragment>', `#include <aomap_fragment>
        {
          float skinOcc = mix(1.0, clamp(vSkinAO, 0.0, 1.0), uSkinAO.x);
          reflectedLight.indirectDiffuse *= skinOcc;
          reflectedLight.indirectSpecular *= mix(1.0, skinOcc, 0.75);
          reflectedLight.directDiffuse *= mix(1.0, skinOcc, uSkinAO.y);
          #if defined( USE_CLEARCOAT )
            clearcoatSpecularIndirect *= mix(1.0, skinOcc, 0.75);
          #endif
        }`);
    }
    if (extend) extend(shader, u);
  };
  hook.skinHook = true;
  hook.chained = chained;
  material.onBeforeCompile = hook;

  // The program cache key names every choice that changes the shader text, including the edits of
  // a hook that was already on the material and of `extend`.
  const previousKey = Object.hasOwn(material, 'customProgramCacheKey') ? material.customProgramCacheKey : null;
  const chainedKey = previousKey && previousKey.skinKey ? previousKey.chained : previousKey;
  const extras = [
    stretch && 'stretch', reliefAttribute && `fade:${reliefAttribute}`, curvatureAttribute && `curv:${curvatureAttribute}`,
    cavity && 'cavity', variation && 'variation', edgeWear && 'wear', ao && `ao:${aoAttr}`, pool && 'pool', ramp && 'ramp',
    rim2 && (rim.split ? 'rim-split' : 'rim-edge'), rim?.power !== undefined && 'rim-power', rim?.smooth && 'rim-smooth',
    translucency && `thin:${thinAttr}`, pulse && `pulse:${distAttr}`, sparkle && 'sparkle', specularAA && 'specaa',
    extend && `extend:${key || hash(extend.toString())}`,
  ].filter(Boolean).join(',');
  const cacheKey = () => `${chainedKey ? `${chainedKey.call(material)}|` : chained ? `${hash(chained.toString())}|` : ''}skin|${reliefName}|${glowAttribute}|${!!crackle}${extras ? `|${extras}` : ''}`;
  cacheKey.skinKey = true;
  cacheKey.chained = chainedKey;
  material.customProgramCacheKey = cacheKey;
  return material;
}
