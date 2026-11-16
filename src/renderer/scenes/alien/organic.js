import * as THREE from 'three';

// Small shared helpers for the alien scene's organic geometry.

export const TAU = Math.PI * 2;
export const clamp01 = (v) => Math.min(1, Math.max(0, v));
export const damp = (a, b, lambda, dt) => a + (b - a) * (1 - Math.exp(-lambda * dt));
export const smooth = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
export const rand = (seed) => { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296); };

// A tube along a curve whose radius changes along its length (tapering ribs, vertebrae, filaments
// ending in a bulb). Writes `aTube` = (t along the curve, position around the ring, seed) and any
// extra float attributes: extra = { aName: (t, normal, point) => number }.
export function tube(points, { radius = 0.05, segments = 32, sides = 6, seed = 0, extra = null } = {}) {
  const curve = points.isCurve ? points : new THREE.CatmullRomCurve3(points.map((p) => (p.isVector3 ? p : new THREE.Vector3(...p))));
  const frames = curve.computeFrenetFrames(segments, false);
  const count = (segments + 1) * (sides + 1);
  const pos = new Float32Array(count * 3), nrm = new Float32Array(count * 3), tb = new Float32Array(count * 3);
  const names = extra ? Object.keys(extra) : [];
  const more = names.map(() => new Float32Array(count));
  const index = [];
  const P = new THREE.Vector3(), N = new THREE.Vector3();
  for (let i = 0; i <= segments; i++) {
    const t = i / segments, r = typeof radius === 'function' ? radius(t) : radius;
    curve.getPointAt(t, P);
    const n = frames.normals[i], b = frames.binormals[i];
    for (let j = 0; j <= sides; j++) {
      const v = (j / sides) * TAU, c = -Math.cos(v), s = Math.sin(v), o = i * (sides + 1) + j;
      N.set(c * n.x + s * b.x, c * n.y + s * b.y, c * n.z + s * b.z);
      pos[o * 3] = P.x + N.x * r; pos[o * 3 + 1] = P.y + N.y * r; pos[o * 3 + 2] = P.z + N.z * r;
      nrm[o * 3] = N.x; nrm[o * 3 + 1] = N.y; nrm[o * 3 + 2] = N.z;
      tb[o * 3] = t; tb[o * 3 + 1] = j / sides; tb[o * 3 + 2] = seed;
      for (let k = 0; k < names.length; k++) more[k][o] = extra[names[k]](t, N, P);
      if (i && j) {
        const a = (sides + 1) * (i - 1) + (j - 1), b2 = (sides + 1) * i + (j - 1), c2 = (sides + 1) * i + j, d = (sides + 1) * (i - 1) + j;
        index.push(a, b2, d, b2, c2, d);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  geo.setAttribute('aTube', new THREE.BufferAttribute(tb, 3));
  names.forEach((name, k) => geo.setAttribute(name, new THREE.BufferAttribute(more[k], 1)));
  geo.setIndex(index);
  return geo;
}

// Rotate a distance field about the z axis through (cx, cy) / about the x axis through (cy, cz).
export const rotZ = (fn, angle, cx, cy) => {
  const c = Math.cos(angle), s = Math.sin(angle);
  return (x, y, z) => { const dx = x - cx, dy = y - cy; return fn(cx + dx * c + dy * s, cy - dx * s + dy * c, z); };
};
export const rotX = (fn, angle, cy, cz) => {
  const c = Math.cos(angle), s = Math.sin(angle);
  return (x, y, z) => { const dy = y - cy, dz = z - cz; return fn(x, cy + dy * c - dz * s, cz + dy * s + dz * c); };
};

// The envoy's script: five strokes (fork, ladder, diamond, spine, chevron) as line segments in a
// unit cell about 0.09 wide and 0.14 tall. Used for the inscriptions on the suit and the gate arch.
export const GLYPHS = [
  [[0, -0.06], [0, 0.065], [-0.045, 0.025], [0, 0.065], [0.043, 0.025], [0, 0.065]],
  [[-0.038, -0.06], [-0.038, 0.06], [-0.038, 0.035], [0.036, 0.035], [-0.038, -0.02], [0.023, -0.02]],
  [[0, -0.07], [-0.04, 0], [-0.04, 0], [0, 0.068], [0, 0.068], [0.04, 0], [0.04, 0], [0, -0.07]],
  [[0, -0.06], [0, 0.065], [0, 0.03], [0.044, 0.03], [0, -0.026], [-0.044, -0.026]],
  [[-0.042, -0.046], [0, 0.02], [0, 0.02], [0.042, -0.046], [-0.025, 0.03], [0, 0.068], [0, 0.068], [0.025, 0.03]],
];
