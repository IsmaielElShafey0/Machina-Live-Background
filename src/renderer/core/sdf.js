import * as THREE from 'three';

// Signed-distance sculpting for organic characters. Describe a form as a distance function built
// from the primitives and blends below, then turn it into a smooth mesh once at load time with
// `polygonize` (surface nets). Smooth unions give the "sculpted clay" continuity that assembled
// primitives cannot: skull flowing into brow, snout, cheekbones and horns.
//
//   const head = ellipsoid(0, 2, 0, 0.6, 0.5, 0.7);
//   const horn = chain([[0.3, 2.4, -0.2], [0.6, 2.9, -0.6], [0.7, 3.2, -1.1]], [0.16, 0.1, 0.02]);
//   const sdf = (x, y, z) => smin(head(Math.abs(x), y, z), horn(Math.abs(x), y, z), 0.08);
//   const geo = polygonize(sdf, { min: [-1, 1, -1.5], max: [1, 3.5, 1], cell: 0.022 });
//
// Every primitive is a factory returning (x, y, z) => distance, with shape constants precomputed.

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

// Build timings of every polygonize call (for profiling scene load).
export const sdfStats = [];

// ------------------------------------------------------------------ geometry cache
// Meshing a character takes a second or two, so results are kept in IndexedDB per scene:
//   await sdfCache.open('dragon');   // before building: loads this scene's cached meshes
//   … build (every polygonize call checks the cache) …
//   await sdfCache.close();          // stores any newly built meshes
// Each entry is keyed by a fingerprint of the distance function's source, the options and the
// field sampled at fixed points, so editing a shape rebuilds it automatically. Colour, uv and
// attribute callbacks are fingerprinted by their source only: when you change a constant they
// capture, pass a new `key` option (any string) to polygonize to rebuild. Throwaway profiles
// (snapshots) simply rebuild. Bump CACHE_VERSION when the mesher itself changes.
// A mesh built with a different cell size is a different entry, and only the entries used by the
// last build are kept: open the cache as `${scene}:${quality.name}` if each quality tier has its
// own cell sizes (see cellSize), so switching tiers does not rebuild every time.
const CACHE_VERSION = 1;
const cacheState = { scope: null, entries: null, fresh: null };

function openDb() {
  return new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') return resolve(null);
    const req = indexedDB.open('machina-sdf', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('scenes');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
}

export const sdfCache = {
  async open(scope) {
    cacheState.scope = scope;
    cacheState.entries = new Map();
    cacheState.fresh = new Map();
    cacheState.used = new Map();
    const db = await openDb();
    if (!db) return;
    const record = await new Promise((resolve) => {
      const req = db.transaction('scenes').objectStore('scenes').get(scope);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    });
    db.close();
    if (record?.version === CACHE_VERSION) for (const [k, v] of Object.entries(record.meshes)) cacheState.entries.set(k, v);
  },
  async close() {
    const { scope, fresh } = cacheState;
    cacheState.scope = null;
    if (!scope || !fresh?.size) return;
    // Keep only meshes used in this build, so stale entries do not pile up.
    const meshes = {};
    for (const [k, v] of cacheState.used) meshes[k] = v;
    const db = await openDb();
    if (!db) return;
    await new Promise((resolve) => {
      const tx = db.transaction('scenes', 'readwrite');
      tx.objectStore('scenes').put({ version: CACHE_VERSION, meshes }, scope);
      tx.oncomplete = tx.onerror = tx.onabort = () => resolve();
    });
    db.close();
  },
};

function fingerprint(sdf, opts) {
  let h = 2166136261;
  const mix = (str) => { for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } };
  mix(sdf.toString());
  // (JSON drops unset fields, so calls that use none of the newer options keep their old keys)
  mix(JSON.stringify({
    min: opts.min, max: opts.max, cell: opts.cell, ao: opts.ao, project: opts.project,
    relax: opts.relax || undefined, curvature: opts.curvature || undefined, thickness: opts.thickness || undefined, key: opts.key,
  }));
  if (opts.color) mix(opts.color.toString());
  if (opts.uv) mix(opts.uv.toString());
  if (opts.attributes) for (const [k, f] of Object.entries(opts.attributes)) mix(k + f.toString());
  // Field samples catch changes to the constants captured in closures.
  let seed = 12345;
  const rnd = () => ((seed = Math.imul(seed ^ (seed >>> 15), 2246822519) + 0x6b43a9b5) >>> 0) / 4294967296;
  for (let i = 0; i < 384; i++) {
    const x = opts.min[0] + rnd() * (opts.max[0] - opts.min[0]);
    const y = opts.min[1] + rnd() * (opts.max[1] - opts.min[1]);
    const z = opts.min[2] + rnd() * (opts.max[2] - opts.min[2]);
    mix(sdf(x, y, z).toFixed(5));
  }
  return (h >>> 0).toString(36);
}

function geometryFromEntry(e) {
  const geo = new THREE.BufferGeometry();
  for (const [name, { array, itemSize }] of Object.entries(e.attributes)) geo.setAttribute(name, new THREE.BufferAttribute(array, itemSize));
  geo.setIndex(new THREE.BufferAttribute(e.index, 1));
  geo.computeBoundingSphere();
  return geo;
}

export function sphere(cx, cy, cz, r) {
  return (x, y, z) => {
    const dx = x - cx, dy = y - cy, dz = z - cz;
    return Math.sqrt(dx * dx + dy * dy + dz * dz) - r;
  };
}

// Approximate ellipsoid distance (Quilez); accurate near the surface, which is all meshing needs.
export function ellipsoid(cx, cy, cz, rx, ry, rz) {
  const ix = 1 / rx, iy = 1 / ry, iz = 1 / rz;
  const ix2 = ix * ix, iy2 = iy * iy, iz2 = iz * iz;
  const rmin = Math.min(rx, ry, rz);
  return (x, y, z) => {
    const dx = x - cx, dy = y - cy, dz = z - cz;
    const k0 = Math.sqrt(dx * dx * ix2 + dy * dy * iy2 + dz * dz * iz2);
    if (k0 < 1e-6) return -rmin;
    const k1 = Math.sqrt(dx * dx * ix2 * ix2 + dy * dy * iy2 * iy2 + dz * dz * iz2 * iz2);
    return (k0 * (k0 - 1)) / k1;
  };
}

export function capsule(ax, ay, az, bx, by, bz, r) {
  return roundCone(ax, ay, az, bx, by, bz, r, r);
}

// Segment a→b with radius ra at a and rb at b (Quilez's exact round cone).
export function roundCone(ax, ay, az, bx, by, bz, ra, rb) {
  const bax = bx - ax, bay = by - ay, baz = bz - az;
  const l2 = bax * bax + bay * bay + baz * baz;
  const rr = ra - rb;
  const a2 = l2 - rr * rr;
  const il2 = 1 / l2;
  return (x, y, z) => {
    const pax = x - ax, pay = y - ay, paz = z - az;
    const yy = pax * bax + pay * bay + paz * baz;
    const zz = yy - l2;
    const qx = pax * l2 - bax * yy, qy = pay * l2 - bay * yy, qz = paz * l2 - baz * yy;
    const x2 = qx * qx + qy * qy + qz * qz;
    const y2 = yy * yy * l2;
    const z2 = zz * zz * l2;
    const k = Math.sign(rr) * rr * rr * x2;
    if (Math.sign(zz) * a2 * z2 > k) return Math.sqrt(x2 + z2) * il2 - rb;
    if (Math.sign(yy) * a2 * y2 < k) return Math.sqrt(x2 + y2) * il2 - ra;
    return (Math.sqrt(x2 * a2 * il2) + yy * rr) * il2 - ra;
  };
}

// A tapering tube through points (Catmull-Rom smoothed), radii interpolated along it: horns,
// claws, spines, tendrils. `segments` controls how finely the curve is followed.
export function chain(points, radii, segments = 10, k = 0) {
  const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)));
  const pts = curve.getSpacedPoints(segments);
  const radiusAt = (t) => {
    const f = t * (radii.length - 1);
    const i = Math.min(radii.length - 2, Math.floor(f));
    return radii[i] + (radii[i + 1] - radii[i]) * (f - i);
  };
  // Each segment keeps a bounding sphere: a sample farther than the best distance so far (plus the
  // blend radius) cannot change the result, so most segments are skipped without the exact test.
  const parts = [], bounds = [];
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < segments; i++) {
    const a = pts[i], b = pts[i + 1];
    const ra = Math.max(1e-3, radiusAt(i / segments)), rb = Math.max(1e-3, radiusAt((i + 1) / segments));
    parts.push(roundCone(a.x, a.y, a.z, b.x, b.y, b.z, ra, rb));
    bounds.push((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2, a.distanceTo(b) / 2 + Math.max(ra, rb));
    const r = Math.max(ra, rb);
    minX = Math.min(minX, a.x - r, b.x - r); maxX = Math.max(maxX, a.x + r, b.x + r);
    minY = Math.min(minY, a.y - r, b.y - r); maxY = Math.max(maxY, a.y + r, b.y + r);
    minZ = Math.min(minZ, a.z - r, b.z - r); maxZ = Math.max(maxZ, a.z + r, b.z + r);
  }
  const n = parts.length;
  const field = (x, y, z) => {
    // Whole-chain box test: outside it, the box distance is a valid lower bound.
    const dx = Math.max(minX - x, 0, x - maxX), dy = Math.max(minY - y, 0, y - maxY), dz = Math.max(minZ - z, 0, z - maxZ);
    const box = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (box > 0.06) return box;
    let d = Infinity;
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      const ex = x - bounds[o], ey = y - bounds[o + 1], ez = z - bounds[o + 2];
      const lb = Math.sqrt(ex * ex + ey * ey + ez * ez) - bounds[o + 3];
      if (lb > d + k) continue;
      const e = parts[i](x, y, z);
      d = k > 0 && d < Infinity ? smin(d, e, k) : Math.min(d, e);
    }
    return d === Infinity ? box : d;
  };
  // Where along the curve a point lies: 0 at the first point … 1 at the last (the nearest point of
  // the centre line). For attribute bakes: growth rings on a horn, a pulse travelling down a tendril.
  //   attributes: { aDist: (x, y, z) => horn.along(Math.abs(x), y, z) * horn.curveLength }
  field.along = (x, y, z) => {
    let best = Infinity, at = 0;
    for (let i = 0; i < n; i++) {
      const a = pts[i], b = pts[i + 1];
      const bx = b.x - a.x, by = b.y - a.y, bz = b.z - a.z, px = x - a.x, py = y - a.y, pz = z - a.z;
      const t = clamp((px * bx + py * by + pz * bz) / (bx * bx + by * by + bz * bz || 1), 0, 1);
      const ex = px - bx * t, ey = py - by * t, ez = pz - bz * t, d = ex * ex + ey * ey + ez * ez;
      if (d < best) { best = d; at = (i + t) / n; }
    }
    return at;
  };
  field.curveLength = curve.getLength();   // world length of the centre line
  return field;
}

export function roundBox(cx, cy, cz, bx, by, bz, r) {
  return (x, y, z) => {
    const qx = Math.abs(x - cx) - bx + r, qy = Math.abs(y - cy) - by + r, qz = Math.abs(z - cz) - bz + r;
    const mx = Math.max(qx, 0), my = Math.max(qy, 0), mz = Math.max(qz, 0);
    return Math.sqrt(mx * mx + my * my + mz * mz) + Math.min(Math.max(qx, qy, qz), 0) - r;
  };
}

// Box with flat 45° chamfers of width c along its edges: armour plates, machined blocks. Pair it
// with a small cell (a chamfer needs two or three cells to read) and creased normals.
export function chamferBox(cx, cy, cz, bx, by, bz, c) {
  const k = Math.SQRT1_2;
  return (x, y, z) => {
    const qx = Math.abs(x - cx) - bx, qy = Math.abs(y - cy) - by, qz = Math.abs(z - cz) - bz;
    const mx = Math.max(qx, 0), my = Math.max(qy, 0), mz = Math.max(qz, 0);
    const box = Math.sqrt(mx * mx + my * my + mz * mz) + Math.min(Math.max(qx, qy, qz), 0);
    return Math.max(box, (qx + qy + c) * k, (qy + qz + c) * k, (qz + qx + c) * k);
  };
}

// Torus in the plane perpendicular to `axis` ('x' | 'y' | 'z').
export function torus(cx, cy, cz, R, r, axis = 'y') {
  return (x, y, z) => {
    let a = x - cx, b = y - cy, c = z - cz;
    if (axis === 'x') [a, b] = [b, a];
    else if (axis === 'z') [b, c] = [c, b];
    const q = Math.sqrt(a * a + c * c) - R;
    return Math.sqrt(q * q + b * b) - r;
  };
}

// Half-space below the plane through point p with normal n (distance positive above).
export function plane(px, py, pz, nx, ny, nz) {
  const l = Math.hypot(nx, ny, nz);
  nx /= l; ny /= l; nz /= l;
  return (x, y, z) => (x - px) * nx + (y - py) * ny + (z - pz) * nz;
}

// Polynomial smooth min / max (k = blend radius).
export function smin(a, b, k) {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}
export function smax(a, b, k) {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.max(a, b) + h * h * k * 0.25;
}

// Smoothed 3D value noise in [-1, 1] for skin irregularity (cheap, deterministic).
export function noise3(x, y, z) {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const fx = x - ix, fy = y - iy, fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy), uz = fz * fz * (3 - 2 * fz);
  const h = (i, j, k) => {
    const n = Math.sin((ix + i) * 127.1 + (iy + j) * 311.7 + (iz + k) * 74.7) * 43758.5453;
    return (n - Math.floor(n)) * 2 - 1;
  };
  const a = h(0, 0, 0) + (h(1, 0, 0) - h(0, 0, 0)) * ux;
  const b = h(0, 1, 0) + (h(1, 1, 0) - h(0, 1, 0)) * ux;
  const c = h(0, 0, 1) + (h(1, 0, 1) - h(0, 0, 1)) * ux;
  const d = h(0, 1, 1) + (h(1, 1, 1) - h(0, 1, 1)) * ux;
  const e = a + (b - a) * uy;
  const f = c + (d - c) * uy;
  return e + (f - e) * uz;
}

// Field gradient (unit normal) at a point, written to out = { x, y, z }.
export function gradient(sdf, x, y, z, out, eps = 0.004) {
  const a = sdf(x + eps, y - eps, z - eps), b = sdf(x - eps, y - eps, z + eps);
  const c = sdf(x - eps, y + eps, z - eps), d = sdf(x + eps, y + eps, z + eps);
  let gx = a - b - c + d, gy = -a - b + c + d, gz = -a + b - c + d;
  const l = Math.sqrt(gx * gx + gy * gy + gz * gz) || 1;
  out.x = gx / l; out.y = gy / l; out.z = gz / l;
  return out;
}

// Move a point onto the surface along the gradient. Returns { x, y, z, nx, ny, nz } (position and
// outward normal) or null if it does not converge (e.g. too far away). For scattering details.
export function surfacePoint(sdf, x, y, z, iterations = 6) {
  const g = { x: 0, y: 0, z: 0 };
  for (let i = 0; i < iterations; i++) {
    const d = sdf(x, y, z);
    gradient(sdf, x, y, z, g);
    x -= g.x * d; y -= g.y * d; z -= g.z * d;
  }
  if (Math.abs(sdf(x, y, z)) > 0.01) return null;
  gradient(sdf, x, y, z, g);
  return { x, y, z, nx: g.x, ny: g.y, nz: g.z };
}

// Where the segment from (x0, y0, z0) to (x1, y1, z1) first enters the surface (the field drops from
// positive to zero), refined by bisection; returns that point's position along the segment in 0..1,
// or null if it never enters. For fitting rig parts to a sculpt, e.g. dropping a tooth onto a jaw.
export function segmentHit(sdf, x0, y0, z0, x1, y1, z1, steps = 96) {
  let prev = sdf(x0, y0, z0);
  for (let i = 1; i <= steps; i++) {
    const f = i / steps;
    const d = sdf(x0 + (x1 - x0) * f, y0 + (y1 - y0) * f, z0 + (z1 - z0) * f);
    if (prev > 0 && d <= 0) {
      let a = (i - 1) / steps, b = f;
      for (let j = 0; j < 20; j++) {
        const m = (a + b) / 2;
        if (sdf(x0 + (x1 - x0) * m, y0 + (y1 - y0) * m, z0 + (z1 - z0) * m) > 0) a = m; else b = m;
      }
      return (a + b) / 2;
    }
    prev = d;
  }
  return null;
}

// Signed curvature of the surface at a point on it, -1..1: positive on convex ridges and edges
// (where paint wears through), negative in creases and sockets (where dirt gathers). A feature
// whose radius of curvature is `radius` or tighter saturates.
export function curvature(sdf, x, y, z, radius = 0.06) {
  // The field's Laplacian is twice the mean curvature; six samples around a point on the surface.
  const sum = sdf(x + radius, y, z) + sdf(x - radius, y, z) + sdf(x, y + radius, z) + sdf(x, y - radius, z) + sdf(x, y, z + radius) + sdf(x, y, z - radius);
  return clamp(sum / (2 * radius), -1, 1);
}

// How thin the solid is behind a surface point with outward normal n: 1 for a membrane, 0 where it
// is thicker than about 2 × dist. For back-lit skin (fins, ears, wing membranes, nostrils).
export function thinness(sdf, x, y, z, nx, ny, nz, dist = 0.25, steps = 5) {
  let sum = 0;
  for (let i = 1; i <= steps; i++) {
    const s = (dist * i) / steps;
    // Deep inside a thick body the field reads -s; near the far side it rises towards zero.
    sum += clamp((s + sdf(x - nx * s, y - ny * s, z - nz * s)) / s, 0, 1);
  }
  return sum / steps;
}

// Soft visibility between two points, 0 (blocked) … 1 (clear): bake the shadow of a fixed light
// into vertex colours or an attribute on tiers without shadow maps. Higher softness = harder edge.
export function visibility(sdf, ax, ay, az, bx, by, bz, softness = 8, steps = 40) {
  const dx = bx - ax, dy = by - ay, dz = bz - az, len = Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (len < 1e-6) return 1;
  let res = 1, t = Math.min(0.02, len * 0.1);
  for (let i = 0; i < steps && t < len; i++) {
    const d = sdf(ax + (dx * t) / len, ay + (dy * t) / len, az + (dz * t) / len);
    if (d < 1e-4) return 0;
    res = Math.min(res, (softness * d) / t);
    t += Math.max(d, len / (steps * 2));
  }
  return clamp(res, 0, 1);
}

// Cell size for a quality tier: polygonize(sdf, { cell: cellSize(0.022, ctx.quality) }).
// Triangles grow with 1 / cell², so 'balanced' keeps about two thirds of the 'high' mesh and
// 'battery' under half, while 'ultra' adds a quarter. Pass your own factors to override.
export function cellSize(base, quality, factors = { ultra: 0.9, high: 1, balanced: 1.25, battery: 1.5 }) {
  return base * (factors[quality && quality.name] ?? 1);
}

const CORNERS = [];
for (let c = 0; c < 8; c++) CORNERS.push([c & 1, (c >> 1) & 1, (c >> 2) & 1]);
const EDGES = [];
for (let a = 0; a < 8; a++) for (let b = a + 1; b < 8; b++) {
  const d = (a ^ b);
  if (d === 1 || d === 2 || d === 4) EDGES.push([a, b]);
}

// Mesh the zero level set of `sdf` inside [min, max] with naive surface nets, then snap every
// vertex onto the surface along the gradient so curvature and creases stay crisp.
// Options:
//   cell        grid spacing (smaller = finer, cost grows with 1/cell³; space far from the surface
//               is skipped in 4³ blocks, so most of the box is cheap)
//   color(x, y, z, nx, ny, nz, out)  optional: write out.r/g/b to add a vertex color attribute
//   ao          true or { steps, dist, strength, floor }: bake ambient occlusion into vertex colors
//               give it `attribute: 'aAO'` to write the occlusion to that float attribute and
//               leave the colours alone (core/skin.js `ao` applies it as real ambient occlusion)
//   attributes  optional { name: (x, y, z, nx, ny, nz) => number } extra float attributes
//   uv          optional (x, y, z) => [u, v] texture coordinates (e.g. a planar projection)
//   project     gradient steps that snap each vertex onto the surface (default 1; 2–3 for fields that
//               are not true distances, such as heavy smooth blends)
//   relax       0..4 rounds of evening out the vertices along the surface before the final snap:
//               removes the stair-step terracing surface nets leave on lips, lids and socket rims
//   curvature   true or { attribute: 'aCurv', radius, gain }: bake signed curvature (see curvature())
//   thickness   true or { attribute: 'aThin', dist, steps }: bake thinness, 1 = membrane (see thinness())
//   key         any string: joins the cache key (bump it when a callback's captured constants change)
export function polygonize(sdf, opts = {}) {
  if (!cacheState.scope) return buildMesh(sdf, opts);
  const key = fingerprint(sdf, { cell: 0.025, project: 1, ...opts });
  (cacheState.used ||= new Map());
  const hit = cacheState.entries.get(key);
  if (hit) {
    cacheState.used.set(key, hit);
    return geometryFromEntry(hit);
  }
  const geo = buildMesh(sdf, opts);
  const entry = { attributes: {}, index: geo.index.array };
  for (const [name, attr] of Object.entries(geo.attributes)) entry.attributes[name] = { array: attr.array, itemSize: attr.itemSize };
  cacheState.fresh.set(key, entry);
  cacheState.used.set(key, entry);
  return geo;
}

function buildMesh(sdf, { min, max, cell = 0.025, color = null, ao = false, attributes = null, uv = null, project = 1, relax = 0, curvature: curv = null, thickness = null } = {}) {
  const tStart = performance.now();
  let tField = 0;
  const [x0, y0, z0] = min;
  const nx = Math.ceil((max[0] - x0) / cell) + 1;
  const ny = Math.ceil((max[1] - y0) / cell) + 1;
  const nz = Math.ceil((max[2] - z0) / cell) + 1;
  const field = new Float32Array(nx * ny * nz);
  const idx = (i, j, k) => i + nx * (j + ny * k);

  // Sample in 4³ blocks; a block whose center is far from the surface is filled without sampling.
  // Cells and edges inside a far block cannot cross the surface, so later passes visit near blocks only.
  const B = 4;
  const reach = cell * B * 0.87 * 1.6;
  const near = [];
  for (let bk = 0; bk < nz; bk += B) for (let bj = 0; bj < ny; bj += B) for (let bi = 0; bi < nx; bi += B) {
    const ci = Math.min(nx - 1, bi + B / 2), cj = Math.min(ny - 1, bj + B / 2), ck = Math.min(nz - 1, bk + B / 2);
    const dc = sdf(x0 + ci * cell, y0 + cj * cell, z0 + ck * cell);
    const far = Math.abs(dc) > reach;
    if (!far) near.push(bi, bj, bk);
    for (let k = bk; k < Math.min(nz, bk + B + 1); k++) for (let j = bj; j < Math.min(ny, bj + B + 1); j++) for (let i = bi; i < Math.min(nx, bi + B + 1); i++) {
      field[idx(i, j, k)] = far ? dc : sdf(x0 + i * cell, y0 + j * cell, z0 + k * cell);
    }
  }

  tField = performance.now() - tStart;
  const cx = nx - 1, cy = ny - 1, cz = nz - 1;
  const cellVert = new Int32Array(cx * cy * cz).fill(-1);
  const cidx = (i, j, k) => i + cx * (j + cy * k);
  const pos = [];
  const v = new Float32Array(8);
  for (let nb = 0; nb < near.length; nb += 3) {
  const bi = near[nb], bj = near[nb + 1], bk = near[nb + 2];
  for (let k = bk; k < Math.min(cz, bk + B); k++) for (let j = bj; j < Math.min(cy, bj + B); j++) for (let i = bi; i < Math.min(cx, bi + B); i++) {
    let mask = 0;
    for (let c = 0; c < 8; c++) {
      const o = CORNERS[c];
      v[c] = field[idx(i + o[0], j + o[1], k + o[2])];
      if (v[c] < 0) mask |= 1 << c;
    }
    if (mask === 0 || mask === 255) continue;
    let sx = 0, sy = 0, sz = 0, n = 0;
    for (const [a, b] of EDGES) {
      if (((mask >> a) & 1) === ((mask >> b) & 1)) continue;
      const t = v[a] / (v[a] - v[b]);
      const pa = CORNERS[a], pb = CORNERS[b];
      sx += pa[0] + (pb[0] - pa[0]) * t;
      sy += pa[1] + (pb[1] - pa[1]) * t;
      sz += pa[2] + (pb[2] - pa[2]) * t;
      n++;
    }
    cellVert[cidx(i, j, k)] = pos.length / 3;
    pos.push(x0 + (i + sx / n) * cell, y0 + (j + sy / n) * cell, z0 + (k + sz / n) * cell);
  }
  }

  // Faces: every grid edge whose ends straddle the surface becomes a quad joining the four cells
  // around it, wound so the normal points from inside (negative) to outside.
  const dims = [nx, ny, nz];
  const index = [];
  const q = [0, 0, 0], c = [0, 0, 0];
  const cellAt = (u, w, du, dw) => {
    c[0] = q[0]; c[1] = q[1]; c[2] = q[2];
    c[u] += du; c[w] += dw;
    return cellVert[cidx(c[0], c[1], c[2])];
  };
  for (let nb = 0; nb < near.length; nb += 3) {
  const bi = near[nb], bj = near[nb + 1], bk = near[nb + 2];
  for (let k = bk; k < Math.min(nz, bk + B); k++) for (let j = bj; j < Math.min(ny, bj + B); j++) for (let i = bi; i < Math.min(nx, bi + B); i++) {
    const in0 = field[idx(i, j, k)] < 0;
    q[0] = i; q[1] = j; q[2] = k;
    for (let d = 0; d < 3; d++) {
      const u = (d + 1) % 3, w = (d + 2) % 3;
      if (q[d] >= dims[d] - 1 || q[u] < 1 || q[w] < 1 || q[u] > dims[u] - 2 || q[w] > dims[w] - 2) continue;
      const next = d === 0 ? idx(i + 1, j, k) : d === 1 ? idx(i, j + 1, k) : idx(i, j, k + 1);
      if (in0 === (field[next] < 0)) continue;
      const a = cellAt(u, w, -1, -1), b = cellAt(u, w, 0, -1), e = cellAt(u, w, 0, 0), f = cellAt(u, w, -1, 0);
      if (a < 0 || b < 0 || e < 0 || f < 0) continue;
      if (in0) index.push(a, b, e, a, e, f);
      else index.push(a, e, b, a, f, e);
    }
  }
  }

  // Snap vertices onto the surface and take normals from the field gradient.
  const count = pos.length / 3;
  const P = new Float32Array(pos);
  const N = new Float32Array(count * 3);
  const eps = cell * 0.3;
  const snap = (vi, steps) => {
    let x = P[vi * 3], y = P[vi * 3 + 1], z = P[vi * 3 + 2];
    let gx = 0, gy = 0, gz = 0;
    for (let it = 0; it <= steps; it++) {
      const a = sdf(x + eps, y - eps, z - eps), b = sdf(x - eps, y - eps, z + eps);
      const cc = sdf(x - eps, y + eps, z - eps), dd = sdf(x + eps, y + eps, z + eps);
      gx = a - b - cc + dd;
      gy = -a - b + cc + dd;
      gz = -a + b - cc + dd;
      const gl = Math.sqrt(gx * gx + gy * gy + gz * gz) || 1;
      gx /= gl; gy /= gl; gz /= gl;
      if (it < steps) {
        const step = clamp(sdf(x, y, z), -cell * 0.6, cell * 0.6);
        x -= gx * step; y -= gy * step; z -= gz * step;
      }
    }
    P[vi * 3] = x; P[vi * 3 + 1] = y; P[vi * 3 + 2] = z;
    N[vi * 3] = gx; N[vi * 3 + 1] = gy; N[vi * 3 + 2] = gz;
  };
  for (let vi = 0; vi < count; vi++) snap(vi, project);
  if (relax > 0) {
    // Surface nets bunch their vertices along the grid planes, which shows as terraces on gentle
    // slopes. Slide every vertex towards the middle of its neighbours, along the surface only, and
    // snap it back on: the mesh keeps its shape and loses the stair pattern.
    const sum = new Float32Array(count * 3), links = new Uint16Array(count);
    for (let r = 0; r < relax; r++) {
      sum.fill(0); links.fill(0);
      for (let i = 0; i < index.length; i += 3) {
        for (let e = 0; e < 3; e++) {
          const a = index[i + e], b = index[i + ((e + 1) % 3)];
          sum[a * 3] += P[b * 3]; sum[a * 3 + 1] += P[b * 3 + 1]; sum[a * 3 + 2] += P[b * 3 + 2]; links[a]++;
        }
      }
      for (let vi = 0; vi < count; vi++) {
        if (!links[vi]) continue;
        const o = vi * 3, k = 1 / links[vi];
        let dx = sum[o] * k - P[o], dy = sum[o + 1] * k - P[o + 1], dz = sum[o + 2] * k - P[o + 2];
        const dn = dx * N[o] + dy * N[o + 1] + dz * N[o + 2];
        dx -= dn * N[o]; dy -= dn * N[o + 1]; dz -= dn * N[o + 2];
        P[o] += dx * 0.6; P[o + 1] += dy * 0.6; P[o + 2] += dz * 0.6;
      }
      for (let vi = 0; vi < count; vi++) snap(vi, Math.max(1, project));
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(P, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(N, 3));
  if (color || ao) {
    // Vertex color = paint × baked ambient occlusion (creases, sockets and folds darken), unless
    // the occlusion goes to an attribute of its own.
    const { steps = 4, dist = 0.14, strength = 1.1, floor = 0.22, attribute: aoName = null } = ao === true ? {} : ao || {};
    const C = color || !aoName ? new Float32Array(count * 3) : null;
    const O = aoName ? new Float32Array(count) : null;
    const out = { r: 1, g: 1, b: 1 };
    let wsum = 0;
    for (let s = 1, w = 1; s <= steps; s++, w *= 0.62) wsum += (dist * s / steps) * w;
    for (let vi = 0; vi < count; vi++) {
      const x = P[vi * 3], y = P[vi * 3 + 1], z = P[vi * 3 + 2];
      const nx_ = N[vi * 3], ny_ = N[vi * 3 + 1], nz_ = N[vi * 3 + 2];
      out.r = out.g = out.b = 1;
      if (color) color(x, y, z, nx_, ny_, nz_, out);
      let occ = 1;
      if (ao) {
        let o = 0;
        for (let s = 1, w = 1; s <= steps; s++, w *= 0.62) {
          const h = dist * s / steps;
          o += (h - Math.max(0, sdf(x + nx_ * h, y + ny_ * h, z + nz_ * h))) * w;
        }
        occ = clamp(1 - strength * (o / wsum), floor, 1);
      }
      if (O) { O[vi] = occ; occ = 1; }
      if (C) { C[vi * 3] = out.r * occ; C[vi * 3 + 1] = out.g * occ; C[vi * 3 + 2] = out.b * occ; }
    }
    if (C) geo.setAttribute('color', new THREE.BufferAttribute(C, 3));
    if (O) geo.setAttribute(aoName, new THREE.BufferAttribute(O, 1));
  }
  if (curv) {
    const { attribute = 'aCurv', radius = 0.06, gain = 1 } = curv === true ? {} : curv;
    const A = new Float32Array(count);
    for (let vi = 0; vi < count; vi++) A[vi] = clamp(curvature(sdf, P[vi * 3], P[vi * 3 + 1], P[vi * 3 + 2], radius) * gain, -1, 1);
    geo.setAttribute(attribute, new THREE.BufferAttribute(A, 1));
  }
  if (thickness) {
    const { attribute = 'aThin', dist = 0.25, steps = 5 } = thickness === true ? {} : thickness;
    const A = new Float32Array(count);
    for (let vi = 0; vi < count; vi++) A[vi] = thinness(sdf, P[vi * 3], P[vi * 3 + 1], P[vi * 3 + 2], N[vi * 3], N[vi * 3 + 1], N[vi * 3 + 2], dist, steps);
    geo.setAttribute(attribute, new THREE.BufferAttribute(A, 1));
  }
  if (uv) {
    const U = new Float32Array(count * 2);
    for (let vi = 0; vi < count; vi++) {
      const [u, v] = uv(P[vi * 3], P[vi * 3 + 1], P[vi * 3 + 2]);
      U[vi * 2] = u; U[vi * 2 + 1] = v;
    }
    geo.setAttribute('uv', new THREE.BufferAttribute(U, 2));
  }
  if (attributes) {
    for (const [name, fn] of Object.entries(attributes)) {
      const A = new Float32Array(count);
      for (let vi = 0; vi < count; vi++) A[vi] = fn(P[vi * 3], P[vi * 3 + 1], P[vi * 3 + 2], N[vi * 3], N[vi * 3 + 1], N[vi * 3 + 2]);
      geo.setAttribute(name, new THREE.BufferAttribute(A, 1));
    }
  }
  geo.setIndex(count > 65535 ? new THREE.Uint32BufferAttribute(index, 1) : new THREE.Uint16BufferAttribute(index, 1));
  geo.computeBoundingSphere();
  sdfStats.push({ ms: Math.round(performance.now() - tStart), fieldMs: Math.round(tField), points: nx * ny * nz, verts: count });
  return geo;
}
