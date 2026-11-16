import * as THREE from 'three';

// Shared inside-of-the-mouth shading. A singing mouth must read as a lit, wet, fleshy cavity with
// depth (lips → gums → palate and floor → a glowing throat), never as a flat black hole.
//
//   const mat = mouthMaterial();                 // for a "bag": uv.y 0 at the throat → 1 at the lips,
//                                                //   uv.x around the ring (sin > 0 roof, < 0 floor)
//   const mat = mouthMaterial({ cavity: true }); // for a MouthCavity (below)
//   mat.uniforms.uLip / uFlesh / uDeep           // flesh colours from the lips inward
//   mat.uniforms.uGlow, uGlowPower, uGlowFocus   // throat light (palette colour); higher focus = smaller spot
//   mat.uniforms.uPower                          // overall level (include perf.dim)
//   mat.uniforms.uSpots                          // > 0: bioluminescent dots in the lining (they flash with it)
//   mat.uniforms.uOutside                        // level of a wall's outer face where it shows (MouthCavity: 0.85)
//
// Beyond that (all neutral unless set; see mouthMaterial): presets for mouths that are not flesh
// ('metal', 'bone'), ribs with their own frequency, a lit palate, a key light entering between the
// lips, a wet specular, a point light inside (a throat flame), dot density, and uOpen (set it to
// perf.mouth.open) to fade the lining of a closed mouth and to shade the floor of a narrow gap.
//
// MouthCavity builds the sealed cavity for a hinged jaw from the character's own anatomy: the rim
// runs along the real upper and lower lips, the roof lines the palate, the floor rides the jaw, the
// cheek walls close the sides back to the throat, and nothing outside the mouth can show through.

const VERT = /* glsl */ `
varying vec2 vUv;
#if defined(WET) || defined(LIT)
varying vec3 vViewPos, vNrm, vPos, vNrmLocal;
#endif
void main(){ vUv = uv;
#if defined(WET) || defined(LIT)
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vViewPos = mv.xyz; vNrm = normalMatrix * normal; vPos = position; vNrmLocal = normal;
  gl_Position = projectionMatrix * mv;
#else
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
#endif
}`;

const FRAG = /* glsl */ `
uniform vec3 uLip, uFlesh, uDeep, uGlow;
uniform float uGlowPower, uGlowFocus, uPower, uTime, uOpen, uSpots, uOutside;
uniform vec3 uPalate, uKey;
uniform vec4 uDots;
uniform float uRibs, uRibGain, uRibRound, uSheen, uFloorLight, uPalateLight, uCloseFade, uGapShade;
#if defined(WET) || defined(LIT)
uniform vec3 uKeyDir, uLight, uLightPos;
uniform vec2 uWet;
uniform float uLightRange;
varying vec3 vViewPos, vNrm, vPos, vNrmLocal;
#endif
varying vec2 vUv;
float mh(vec2 p){ vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
void main(){
  float d = 1. - vUv.y;
  float v = sin(vUv.x * 6.2831853);
  vec2 cellP = vec2(vUv.x * uDots.x, vUv.y * uDots.y);
  // Inner face: the lining as lit from the lips and the throat. Outer face (a cheek wall seen from
  // outside, through the side of an open jaw): lit from outside like the lining near the lips, so it
  // never reads as a dark plate, and kept out of the throat light.
  float side = gl_FrontFacing ? 1. : uOutside;
#ifdef CAVITY
  if (!gl_FrontFacing) d *= .45;
#endif
  // The lining is dark; light falling in through the open lips lands on the floor and lower walls
  // near the front, the inner lip edge is a thin wet rim, and the roof behind the upper lip is in
  // shadow. This reads as a cavity (never as a lit ball or a flat black hole).
#ifdef CAVITY
  float floorL = smoothstep(-.35, -.8, v);          // only the floor catches the light; cheeks stay in shade
#else
  float floorL = smoothstep(.35, -.85, v);          // 0 on the roof, 1 on the floor
#endif
  float nearL = 1. - smoothstep(.0, .75, d);         // fades with depth
  vec3 col = uDeep;
  col += uFlesh * (floorL * 1.4 * uFloorLight + .22) * nearL;
  col += uLip * exp(-d * 12.) * (.35 + .65 * floorL);
  // Ridges catching a little light: on the palate just behind the upper lip, or (uRibRound) rings
  // all the way round and down the gullet, as in a machined or cartilage throat.
  float ribZone = mix(smoothstep(.2, .8, v) * smoothstep(.6, .05, d), 1. - smoothstep(.8, 1., d), uRibRound);
  col += uFlesh * ribZone * pow(.5 + .5 * sin(d * uRibs), 5.) * uRibGain;
  // Wet sheen sliding along the floor.
  col += uLip * exp(-pow((v + .55) * 3., 2.)) * smoothstep(.6, .1, d) * (.18 + .1 * sin(uTime * .8 + d * 11. + v * 5.)) * uSheen;
  // A palate with its own colour and light, and the scene's key light reaching in between the lips.
  col += uPalate * uPalateLight * smoothstep(.15, .85, v) * (1. - smoothstep(.0, .8, d));
  col += uKey * exp(-d * 5.) * (.3 + .7 * floorL);
#ifdef CAVITY
  // Occlusion in the folds where the cheek walls meet the palate and the floor, and a gullet that
  // sinks into darkness behind the throat light.
  col *= 1. - .4 * exp(-pow((abs(v) - .6) * 7., 2.)) * smoothstep(.02, .2, d);
  col = mix(col, uDeep, smoothstep(.8, 1., d) * .7);
#endif
  // Throat light: a soft spot at the very back and a pool on the floor in front of it. A narrow gap
  // (uGapShade with uOpen) keeps the pool from flooding the floor of a nearly shut mouth.
  float back = exp(-(1. - d) * uGlowFocus);
  float pool = floorL * exp(-pow((1. - d) * 3.5, 2.)) * mix(1., smoothstep(.05, .5, uOpen), uGapShade);
  col += uGlow * uGlowPower * (back * .8 + pool * .35) * side;
  // Optional bioluminescent dots scattered through the lining.
  if (uSpots > 0.) {
    vec2 ci = floor(cellP), cf = fract(cellP) - .5;
    float k = mh(ci);
    float dot_ = step(uDots.w, k) * exp(-dot(cf, cf) * uDots.z) * smoothstep(.05, .3, d) * smoothstep(.8, .45, d);
    col += uGlow * dot_ * uSpots * (.6 + .4 * sin(uTime * 2. + k * 30.));
  }
#if defined(WET) || defined(LIT)
  // Shading normals: the geometry's own when it has them, else the facet's.
  vec3 N = dot(vNrm, vNrm) > 1e-8 ? normalize(vNrm) * (gl_FrontFacing ? 1. : -1.) : normalize(cross(dFdx(vViewPos), dFdy(vViewPos)));
#endif
#ifdef WET
  {
    // Saliva: a moving highlight of the light that comes in through the lips, and of the throat light deeper in.
    float spec = pow(max(dot(N, normalize(normalize(-vViewPos) + uKeyDir)), 0.), uWet.y) * (.75 + .25 * sin(uTime * 1.3 + d * 17. + v * 3.));
    col += ((uLip * 1.5 + uKey) * nearL + uGlow * uGlowPower * 2. * (1. - nearL)) * spec * uWet.x;
  }
#endif
#ifdef LIT
  {
    // A point light inside the mouth (a flame, a lantern), in the mesh's own space.
    vec3 Nl = dot(vNrmLocal, vNrmLocal) > 1e-8 ? normalize(vNrmLocal) * (gl_FrontFacing ? 1. : -1.) : normalize(cross(dFdx(vPos), dFdy(vPos)));
    vec3 L = uLightPos - vPos;
    float ld = length(L), fall = 1. / (1. + (ld * ld) / (uLightRange * uLightRange));
    col += uLight * (uFlesh * 3. + uLip) * max(dot(Nl, L / max(ld, 1e-4)), 0.) * fall;
  }
#endif
  gl_FragColor = vec4(col * uPower * side * mix(1., smoothstep(0., .18, uOpen), uCloseFade), 1.);
#ifdef SIDES
  gl_FragColor = gl_FrontFacing ? vec4(0., 1., 0., 1.) : vec4(1., 0., 1., 1.);
#endif
}`;

// Snapshot review (--view=...,mouthsides): the cavity's two faces turn flat green and magenta, so a
// cavity seen from outside, or anything else showing through the mouth, stands out. For a
// MouthCavity, green is the inside.
const SIDES = typeof location !== 'undefined' && location.hash.slice(1).split(',').includes('mouthsides');

// Linings that are not flesh. Each preset is a set of starting values for the uniforms; the scene
// still owns uGlow and may retint everything per palette.
const PRESETS = {
  flesh: {},
  // Machined throat: gunmetal, ribbed rings all the way down, a cool dry glint.
  metal: { uLip: [0.2, 0.21, 0.24], uFlesh: [0.05, 0.055, 0.065], uDeep: [0.006, 0.007, 0.01], uRibs: 64, uRibGain: 0.9, uRibRound: 1, uSheen: 0.35 },
  // Hollow skull: dry ivory at the teeth, falling off into a dark vault; faint growth ridges.
  bone: { uLip: [0.42, 0.36, 0.27], uFlesh: [0.12, 0.09, 0.06], uDeep: [0.012, 0.008, 0.005], uRibs: 22, uRibGain: 0.22, uSheen: 0 },
};

// Options:
//   cavity     true for a MouthCavity
//   preset     'flesh' (default) | 'metal' | 'bone'
//   wet        0..1 wet specular strength (also uniforms.uWet.x; uWet.y is its tightness, 28).
//              A MouthCavity then keeps smooth normals; other geometry uses its own.
//   lit        true: a point light inside the mouth, set through uLight (colour × intensity),
//              uLightPos (in the mesh's own space) and uLightRange
// Uniforms added to the long-standing ones (defaults leave the look as it was):
//   uRibs 36, uRibGain 0.5, uRibRound 0   rib frequency, strength, and 1 = rings all the way round
//   uSheen 1, uFloorLight 1               scale of the sliding wet sheen and of the light on the floor
//   uPalate, uPalateLight 0               colour and level of a lit palate (the roof is in shadow at 0)
//   uKey (black)                          key-light colour × level entering between the lips
//   uKeyDir                               view-space direction of that light, for the wet highlight
//   uDots (22, 9, 40, 0.72)               dots round the ring, dots in depth, sharpness, rarity (0..1)
//   uOpen, uCloseFade 0, uGapShade 0      mouth opening (set per frame); 1 fades the lining to black as
//                                         the mouth shuts / keeps the throat glow off a narrow gap's floor
export function mouthMaterial({ cavity = false, preset = 'flesh', wet = 0, lit = false } = {}) {
  const p = PRESETS[preset] || PRESETS.flesh;
  const c = (name, r, g, b) => ({ value: new THREE.Color(...(p[name] || [r, g, b])) });
  const f = (name, value) => ({ value: p[name] ?? value });
  return new THREE.ShaderMaterial({
    vertexShader: VERT, fragmentShader: FRAG, side: THREE.DoubleSide,
    defines: { ...(cavity ? { CAVITY: '' } : {}), ...(SIDES ? { SIDES: '' } : {}), ...(wet ? { WET: '' } : {}), ...(lit ? { LIT: '' } : {}) },
    uniforms: {
      uLip: c('uLip', 0.3, 0.06, 0.07), uFlesh: c('uFlesh', 0.13, 0.025, 0.035), uDeep: c('uDeep', 0.02, 0.004, 0.006), uGlow: c('uGlow', 1, 0.4, 0.1),
      uGlowPower: { value: 0.3 }, uGlowFocus: { value: 9 }, uPower: { value: 1 }, uTime: { value: 0 }, uOpen: { value: 0 }, uSpots: { value: 0 },
      uOutside: { value: cavity ? 0.85 : 1 },
      uRibs: f('uRibs', 36), uRibGain: f('uRibGain', 0.5), uRibRound: f('uRibRound', 0), uSheen: f('uSheen', 1), uFloorLight: { value: 1 },
      uPalate: c('uPalate', 0.3, 0.06, 0.07), uPalateLight: { value: 0 }, uKey: { value: new THREE.Color(0, 0, 0) },
      uKeyDir: { value: new THREE.Vector3(0.15, 0.55, 0.82).normalize() },
      uDots: { value: new THREE.Vector4(22, 9, 40, 0.72) }, uCloseFade: { value: 0 }, uGapShade: { value: 0 },
      uWet: { value: new THREE.Vector2(wet, 28) },
      uLight: { value: new THREE.Color(0, 0, 0) }, uLightPos: { value: new THREE.Vector3() }, uLightRange: { value: 0.4 },
    },
  });
}

const IDENTITY = new THREE.Matrix4();

export class MouthCavity {
  // Sealed mouth for a hinged jaw, described by two surfaces of the character's own anatomy:
  //   roof(u, t, out)   palate point in the cavity's parent frame (the head)
  //   floor(u, t, out)  tongue-bed point in the jaw's own frame with the jaw closed
  // u runs across the mouth from -1 to +1 (+1 on the +x side), t from the throat (0) to the lips (1).
  // At t = 1 the two curves are the upper and lower lips, so the rim of the cavity fills the opening
  // exactly; the cheek walls join the roof and floor edges, and the back closes at the throat.
  // The inside of the cavity is its front face. bulge puffs the cheek walls outward mid-depth;
  // follow(t) (0..1, default 1) is how much of the jaw's motion each depth takes, so a throat that
  // belongs to the head can stay put while the lips go with the jaw. followUV(u, t), if given,
  // replaces it per point: e.g. soft lip corners that stay closer to the upper lip than the centre.
  //
  // Optional shaping (off by default):
  //   cheek    { curve, pleats, pleatDepth }: curve rounds each cheek wall outward by that share of the
  //            gap it spans, so an open mouth has pouched cheeks, not a box; pleats folds the wall
  //            that many times along its depth, pleatDepth deep
  //   gape     { from, full }: an open-sided mouth (a long snout, a skull). The cheek walls stay whole
  //            behind depth `from`, thin to a web (the commissure membrane) between `from` and `full`,
  //            and are gone in front of `full`, where roof and floor end at the tooth rows
  //   normals  keep smooth vertex normals up to date (on by itself for a `wet` or `lit` material)
  constructor({ rows = 14, cols = 16, sides = 4, roof, floor, bulge = 0, follow = null, followUV = null, material, cheek = null, gape = null, normals = null }) {
    Object.assign(this, { rows, cols, sides, bulge });
    this.curve = cheek?.curve ?? 0;
    this.pleats = cheek?.pleats ?? 0;
    this.pleatDepth = cheek?.pleatDepth ?? 0;
    this.follow = new Float32Array(rows + 1).map((_, k) => (follow ? follow(k / rows) : 1));
    this.followW = null;
    if (followUV) {
      this.followW = new Float32Array((rows + 1) * (cols + 1));
      for (let k = 0; k <= rows; k++) for (let j = 0; j <= cols; j++) this.followW[k * (cols + 1) + j] = followUV(-1 + (2 * j) / cols, k / rows);
    }
    const ring = 2 * (cols + 1) + 2 * (sides - 1);
    const stride = ring + 1;             // + a copy of the first vertex, so uv.x runs on round the seam
    this.stride = stride;
    this.roofPts = new Float32Array((rows + 1) * (cols + 1) * 3);
    this.floorPts = new Float32Array((rows + 1) * (cols + 1) * 3);
    const o = { x: 0, y: 0, z: 0 };
    for (let k = 0; k <= rows; k++) for (let j = 0; j <= cols; j++) {
      const i = (k * (cols + 1) + j) * 3, t = k / rows;
      roof(1 - (2 * j) / cols, t, o);
      this.roofPts[i] = o.x; this.roofPts[i + 1] = o.y; this.roofPts[i + 2] = o.z;
      floor(-1 + (2 * j) / cols, t, o);
      this.floorPts[i] = o.x; this.floorPts[i + 1] = o.y; this.floorPts[i + 2] = o.z;
    }
    // How far each row's cheek walls have opened (gape): -1 = a whole wall, 0..1 = a web that has
    // parted by that share of its height, split at wall vertex `mid`.
    this.open = new Float32Array(rows + 1).fill(-1);
    this.mid = Math.ceil(sides / 2);
    if (gape) {
      const k0 = Math.round((gape.from ?? 0.3) * rows), k1 = Math.max(k0 + 1, Math.round((gape.full ?? 0.5) * rows));
      for (let k = k0; k <= rows; k++) this.open[k] = Math.min(1, Math.pow((k - k0) / (k1 - k0), 0.7));
    }
    // Ring order: roof from +x to -x, down the -x cheek, floor from -x to +x, up the +x cheek.
    // uv.x climbs once round the ring so that sin(2π uv.x) is +1 mid-roof and -1 mid-floor, as
    // mouthMaterial expects; uv.y is t.
    const c0 = Math.asin(0.6) / (2 * Math.PI);
    const around = new Float32Array(stride);
    let n = 0;
    for (let j = 0; j <= cols; j++) around[n++] = c0 + (0.5 - 2 * c0) * (j / cols);
    for (let s = 1; s < sides; s++) around[n++] = 0.5 - c0 + 2 * c0 * (s / sides);
    for (let j = 0; j <= cols; j++) around[n++] = 0.5 + c0 + (0.5 - 2 * c0) * (j / cols);
    for (let s = 1; s < sides; s++) around[n++] = 1 - c0 + 2 * c0 * (s / sides);
    around[n] = 1 + c0;
    const count = (rows + 1) * stride;
    const pos = new Float32Array(count * 3), uv = new Float32Array(count * 2), index = [];
    for (let k = 0; k <= rows; k++) for (let j = 0; j < stride; j++) {
      const v = k * stride + j;
      uv[v * 2] = around[j]; uv[v * 2 + 1] = k / rows;
      if (!k || !j) continue;
      // Wall quad s (1..sides) of this strip, or 0 for the roof and floor. A gaping strip loses the
      // quad across the split, and every wall quad once the row behind it has parted completely.
      const s = j > cols && j <= cols + sides ? j - cols : j > 2 * cols + sides ? j - 2 * cols - sides : 0;
      const back = this.open[k - 1];
      if (s && (back >= 1 || (back >= 0 && s === this.mid))) continue;
      index.push(v, v - stride, v - 1, v - 1, v - stride, v - stride - 1);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(index);
    this.normals = normals ?? !!(material && material.defines && ('WET' in material.defines || 'LIT' in material.defines));
    if (this.normals) geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(count * 3), 3).setUsage(THREE.DynamicDrawUsage));
    this.mesh = new THREE.Mesh(geo, material);
    this.mesh.frustumCulled = false;
    this.mesh.userData.noShadow = true;
    this.mesh.userData.noMerge = true;
    this.update();
  }

  // jawMatrix: the jaw's frame → the cavity's parent frame (e.g. jawPivot.matrix × jaw.matrix).
  // roofMatrix (optional): moves the roof with an upper lip that stretches or slides.
  update(jawMatrix = IDENTITY, roofMatrix = IDENTITY) {
    const { rows, cols, sides, stride, bulge } = this;
    const p = this.mesh.geometry.attributes.position.array;
    const J = jawMatrix.elements, R = roofMatrix.elements;
    const rp = this.roofPts, fp = this.floorPts;
    for (let k = 0; k <= rows; k++) {
      const base = k * stride * 3, row = k * (cols + 1) * 3;
      // roof, +x → -x
      for (let j = 0; j <= cols; j++) {
        const i = row + j * 3, x = rp[i], y = rp[i + 1], z = rp[i + 2], o = base + j * 3;
        p[o] = R[0] * x + R[4] * y + R[8] * z + R[12];
        p[o + 1] = R[1] * x + R[5] * y + R[9] * z + R[13];
        p[o + 2] = R[2] * x + R[6] * y + R[10] * z + R[14];
      }
      // floor, -x → +x (the jaw's frame matches the parent's with the jaw closed)
      const fo = base + (cols + sides) * 3, fw = this.followW;
      for (let j = 0; j <= cols; j++) {
        const i = row + j * 3, x = fp[i], y = fp[i + 1], z = fp[i + 2], o = fo + j * 3;
        const w = fw ? fw[k * (cols + 1) + j] : this.follow[k];
        p[o] = x + (J[0] * x + J[4] * y + J[8] * z + J[12] - x) * w;
        p[o + 1] = y + (J[1] * x + J[5] * y + J[9] * z + J[13] - y) * w;
        p[o + 2] = z + (J[2] * x + J[6] * y + J[10] * z + J[14] - z) * w;
      }
      // cheek walls: roof edge → floor edge on -x, floor edge → roof edge on +x
      const puff = bulge * Math.sin(Math.PI * (k / rows));
      this._wall(p, base + cols * 3, fo, base + (cols + 1) * 3, -puff, k, -1);
      this._wall(p, fo + cols * 3, base, base + (2 * cols + sides + 1) * 3, puff, k, 1);
      // seam copy
      const last = base + (stride - 1) * 3;
      p[last] = p[base]; p[last + 1] = p[base + 1]; p[last + 2] = p[base + 2];
    }
    // Close the back: the throat ring meets in its centre.
    let cx = 0, cy = 0, cz = 0;
    for (let j = 0; j < stride - 1; j++) { cx += p[j * 3]; cy += p[j * 3 + 1]; cz += p[j * 3 + 2]; }
    const inv = 1 / (stride - 1);
    for (let j = 0; j < stride; j++) { p[j * 3] = cx * inv; p[j * 3 + 1] = cy * inv; p[j * 3 + 2] = cz * inv; }
    this.mesh.geometry.attributes.position.needsUpdate = true;
    if (this.normals) this._normals(p);
  }

  // After update: the point midway between roof and floor down the middle at depth t (written to the
  // Vector3 `out`), returning the gap there. For placing a throat flame or glow inside the mouth.
  centre(t, out) {
    const k = Math.round(t * this.rows), p = this.mesh.geometry.attributes.position.array, mid = this.cols >> 1;
    const r = (k * this.stride + mid) * 3, f = (k * this.stride + this.cols + this.sides + mid) * 3;
    out.set((p[r] + p[f]) / 2, (p[r + 1] + p[f + 1]) / 2, (p[r + 2] + p[f + 2]) / 2);
    return Math.hypot(p[r] - p[f], p[r + 1] - p[f + 1], p[r + 2] - p[f + 2]);
  }

  // After update: the point of the lining at (u, t), on the roof or (lower = true) on the floor,
  // written to the Vector3 `out` in the cavity's parent frame; it follows the jaw exactly as the
  // lining does. `normal` (optional Vector3) receives the direction into the cavity there: down from
  // the roof, up from the floor. For seating teeth, gums and tongues on the moving surface.
  surface(u, t, lower, out, normal = null) {
    const { rows, cols, stride } = this, p = this.mesh.geometry.attributes.position.array;
    const jf = Math.min(cols, Math.max(0, ((lower ? u + 1 : 1 - u) / 2) * cols)), kf = Math.min(rows, Math.max(0, t * rows));
    const j = Math.min(cols - 1, Math.floor(jf)), k = Math.min(rows - 1, Math.floor(kf)), a = jf - j, b = kf - k;
    const o = (lower ? cols + this.sides : 0) + j;
    const i00 = (k * stride + o) * 3, i10 = i00 + 3, i01 = i00 + stride * 3, i11 = i01 + 3;
    const w00 = (1 - a) * (1 - b), w10 = a * (1 - b), w01 = (1 - a) * b, w11 = a * b;
    out.set(
      p[i00] * w00 + p[i10] * w10 + p[i01] * w01 + p[i11] * w11,
      p[i00 + 1] * w00 + p[i10 + 1] * w10 + p[i01 + 1] * w01 + p[i11 + 1] * w11,
      p[i00 + 2] * w00 + p[i10 + 2] * w10 + p[i01 + 2] * w01 + p[i11 + 2] * w11,
    );
    if (normal) {
      // Across the mouth (along the ring) × towards the lips, taken over the cell the point is in.
      const ax = p[i11] + p[i10] - p[i01] - p[i00], ay = p[i11 + 1] + p[i10 + 1] - p[i01 + 1] - p[i00 + 1], az = p[i11 + 2] + p[i10 + 2] - p[i01 + 2] - p[i00 + 2];
      const tx = p[i11] + p[i01] - p[i10] - p[i00], ty = p[i11 + 1] + p[i01 + 1] - p[i10 + 1] - p[i00 + 1], tz = p[i11 + 2] + p[i01 + 2] - p[i10 + 2] - p[i00 + 2];
      normal.set(ty * az - tz * ay, tz * ax - tx * az, tx * ay - ty * ax).normalize();
    }
    return out;
  }

  // The lip edge of the cavity: surface() at the lips. u = -1..1 across the mouth; lower = true for
  // the lower lip.
  rim(u, lower, out, normal = null) {
    return this.surface(u, 1, lower, out, normal);
  }

  // sides - 1 points from vertex offset `from` to `to`, written from offset `out`, bowed along x.
  _wall(p, from, to, out, puff, k, sign) {
    const n = this.sides, open = this.open[k], mid = this.mid;
    let bow = puff;
    if (this.curve || this.pleatDepth) {
      const gap = Math.hypot(p[to] - p[from], p[to + 1] - p[from + 1], p[to + 2] - p[from + 2]);
      bow += sign * (this.curve * gap + this.pleatDepth * (0.5 - 0.5 * Math.cos(2 * Math.PI * this.pleats * (k / this.rows))));
    }
    for (let s = 1; s < n; s++) {
      let f = s / n;
      // A parting web: the points above the split gather at the roof edge, those below at the floor edge.
      if (open >= 0) f = s < mid ? (s / (mid - 1)) * (1 - open) / 2 : 1 - ((n - s) / (n - mid)) * (1 - open) / 2;
      const o = out + (s - 1) * 3;
      p[o] = p[from] + (p[to] - p[from]) * f + bow * Math.sin(Math.PI * f);
      p[o + 1] = p[from + 1] + (p[to + 1] - p[from + 1]) * f;
      p[o + 2] = p[from + 2] + (p[to + 2] - p[from + 2]) * f;
    }
  }

  // Smooth normals facing into the cavity, from the grid itself: (towards the lips) × (along the ring).
  _normals(p) {
    const { rows, stride } = this, ring = stride - 1, nrm = this.mesh.geometry.attributes.normal.array;
    for (let k = 0; k <= rows; k++) {
      const k0 = Math.max(0, k - 1), k1 = Math.min(rows, k + 1);
      for (let j = 0; j < ring; j++) {
        const a = (k * stride + ((j + 1) % ring)) * 3, b = (k * stride + ((j + ring - 1) % ring)) * 3;
        const c = (k1 * stride + j) * 3, d = (k0 * stride + j) * 3;
        const ax = p[a] - p[b], ay = p[a + 1] - p[b + 1], az = p[a + 2] - p[b + 2];
        const tx = p[c] - p[d], ty = p[c + 1] - p[d + 1], tz = p[c + 2] - p[d + 2];
        let x = ty * az - tz * ay, y = tz * ax - tx * az, z = tx * ay - ty * ax;
        const l = Math.hypot(x, y, z);
        // The collapsed throat row has no ring direction: leave a zero normal (the shader falls back to the facet).
        if (l > 1e-12) { x /= l; y /= l; z /= l; } else { x = y = z = 0; }
        const o = (k * stride + j) * 3;
        nrm[o] = x; nrm[o + 1] = y; nrm[o + 2] = z;
      }
      const s = (k * stride + ring) * 3, f = k * stride * 3;
      nrm[s] = nrm[f]; nrm[s + 1] = nrm[f + 1]; nrm[s + 2] = nrm[f + 2];
    }
    this.mesh.geometry.attributes.normal.needsUpdate = true;
  }
}
