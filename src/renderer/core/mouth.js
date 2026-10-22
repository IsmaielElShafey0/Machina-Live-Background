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
// MouthCavity builds the sealed cavity for a hinged jaw from the character's own anatomy: the rim
// runs along the real upper and lower lips, the roof lines the palate, the floor rides the jaw, the
// cheek walls close the sides back to the throat, and nothing outside the mouth can show through.

const VERT = /* glsl */ `
varying vec2 vUv;
void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

const FRAG = /* glsl */ `
uniform vec3 uLip, uFlesh, uDeep, uGlow;
uniform float uGlowPower, uGlowFocus, uPower, uTime, uOpen, uSpots, uOutside;
varying vec2 vUv;
float mh(vec2 p){ vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
void main(){
  float d = 1. - vUv.y;
  float v = sin(vUv.x * 6.2831853);
  vec2 cellP = vec2(vUv.x * 22., vUv.y * 9.);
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
  col += uFlesh * (floorL * 1.4 + .22) * nearL;
  col += uLip * exp(-d * 12.) * (.35 + .65 * floorL);
  // Palate ridges catching a little light just behind the upper lip.
  col += uFlesh * smoothstep(.2, .8, v) * pow(.5 + .5 * sin(d * 36.), 5.) * smoothstep(.6, .05, d) * .5;
  // Wet sheen sliding along the floor.
  col += uLip * exp(-pow((v + .55) * 3., 2.)) * smoothstep(.6, .1, d) * (.18 + .1 * sin(uTime * .8 + d * 11. + v * 5.));
#ifdef CAVITY
  // Occlusion in the folds where the cheek walls meet the palate and the floor, and a gullet that
  // sinks into darkness behind the throat light.
  col *= 1. - .4 * exp(-pow((abs(v) - .6) * 7., 2.)) * smoothstep(.02, .2, d);
  col = mix(col, uDeep, smoothstep(.8, 1., d) * .7);
#endif
  // Throat light: a soft spot at the very back and a pool on the floor in front of it.
  float back = exp(-(1. - d) * uGlowFocus);
  float pool = floorL * exp(-pow((1. - d) * 3.5, 2.));
  col += uGlow * uGlowPower * (back * .8 + pool * .35) * side;
  // Optional bioluminescent dots scattered through the lining.
  if (uSpots > 0.) {
    vec2 ci = floor(cellP), cf = fract(cellP) - .5;
    float k = mh(ci);
    float dot_ = step(.72, k) * exp(-dot(cf, cf) * 40.) * smoothstep(.05, .3, d) * smoothstep(.8, .45, d);
    col += uGlow * dot_ * uSpots * (.6 + .4 * sin(uTime * 2. + k * 30.));
  }
  gl_FragColor = vec4(col * uPower * side, 1.);
#ifdef SIDES
  gl_FragColor = gl_FrontFacing ? vec4(0., 1., 0., 1.) : vec4(1., 0., 1., 1.);
#endif
}`;

// Snapshot review (--view=...,mouthsides): the cavity's two faces turn flat green and magenta, so a
// cavity seen from outside, or anything else showing through the mouth, stands out. For a
// MouthCavity, green is the inside.
const SIDES = typeof location !== 'undefined' && location.hash.slice(1).split(',').includes('mouthsides');

export function mouthMaterial({ cavity = false } = {}) {
  const c = (r, g, b) => ({ value: new THREE.Color(r, g, b) });
  return new THREE.ShaderMaterial({
    vertexShader: VERT, fragmentShader: FRAG, side: THREE.DoubleSide,
    defines: { ...(cavity ? { CAVITY: '' } : {}), ...(SIDES ? { SIDES: '' } : {}) },
    uniforms: {
      uLip: c(0.3, 0.06, 0.07), uFlesh: c(0.13, 0.025, 0.035), uDeep: c(0.02, 0.004, 0.006), uGlow: c(1, 0.4, 0.1),
      uGlowPower: { value: 0.3 }, uGlowFocus: { value: 9 }, uPower: { value: 1 }, uTime: { value: 0 }, uOpen: { value: 0 }, uSpots: { value: 0 },
      uOutside: { value: cavity ? 0.85 : 1 },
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
  constructor({ rows = 14, cols = 16, sides = 4, roof, floor, bulge = 0, follow = null, followUV = null, material }) {
    Object.assign(this, { rows, cols, sides, bulge });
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
      if (k && j) index.push(v, v - stride, v - 1, v - 1, v - stride, v - stride - 1);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(index);
    this.mesh = new THREE.Mesh(geo, material);
    this.mesh.frustumCulled = false;
    this.mesh.userData.noShadow = true;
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
      this._wall(p, base + cols * 3, fo, base + (cols + 1) * 3, -puff);
      this._wall(p, fo + cols * 3, base, base + (2 * cols + sides + 1) * 3, puff);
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
  }

  // After update: the point midway between roof and floor down the middle at depth t (written to the
  // Vector3 `out`), returning the gap there. For placing a throat flame or glow inside the mouth.
  centre(t, out) {
    const k = Math.round(t * this.rows), p = this.mesh.geometry.attributes.position.array, mid = this.cols >> 1;
    const r = (k * this.stride + mid) * 3, f = (k * this.stride + this.cols + this.sides + mid) * 3;
    out.set((p[r] + p[f]) / 2, (p[r + 1] + p[f + 1]) / 2, (p[r + 2] + p[f + 2]) / 2);
    return Math.hypot(p[r] - p[f], p[r + 1] - p[f + 1], p[r + 2] - p[f + 2]);
  }

  // sides - 1 points from vertex offset `from` to `to`, written from offset `out`, bowed along x.
  _wall(p, from, to, out, puff) {
    const n = this.sides;
    for (let s = 1; s < n; s++) {
      const f = s / n, o = out + (s - 1) * 3;
      p[o] = p[from] + (p[to] - p[from]) * f + puff * Math.sin(Math.PI * f);
      p[o + 1] = p[from + 1] + (p[to + 1] - p[from + 1]) * f;
      p[o + 2] = p[from + 2] + (p[to + 2] - p[from + 2]) * f;
    }
  }
}
