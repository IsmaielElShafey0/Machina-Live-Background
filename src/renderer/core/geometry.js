import * as THREE from 'three';
import { mergeGeometries, toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';

// Small procedural-modelling toolkit shared by scenes.

const clamp01 = (v) => Math.min(1, Math.max(0, v));

// Side profile (z, y) extruded across x, centered on x = 0.
export function profileGeometry(points, width, bevel = 0.04) {
  const shape = new THREE.Shape(points.map(([z, y]) => new THREE.Vector2(z, y)));
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: width, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 3, curveSegments: 16,
  });
  geo.rotateY(-Math.PI / 2);
  geo.translate(width / 2, 0, 0);
  return geo;
}

// Front outline (x, y) extruded along z, centered on z = 0.
export function frontGeometry(points, depth, bevel = 0.04, mirror = false) {
  let pts = points.map(([x, y]) => new THREE.Vector2(mirror ? -x : x, y));
  if (mirror) pts = pts.reverse();
  const shape = new THREE.Shape(pts);
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 3, curveSegments: 16,
  });
  geo.translate(0, 0, -depth / 2);
  return geo;
}

// Narrow x linearly with height between y0 (factor 1) and y1 (factor 1 - amount).
// crease (radians, optional): rebuild the normals smooth across edges flatter than this angle and
// hard across sharper ones, so a curved profile shades as a curve while panel edges stay crisp.
// Without it the faces stay flat-shaded, as extrusions are.
export function taper(geo, y0, y1, amount, crease = null) {
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const k = clamp01((pos.getY(i) - y0) / (y1 - y0));
    pos.setX(i, pos.getX(i) * (1 - amount * k));
  }
  if (crease !== null) return creased(geo, crease);
  geo.computeVertexNormals();
  return geo;
}

// Smooth normals with hard creases: faces meeting at less than `angle` (radians) blend, sharper
// edges stay sharp. For extrusions and other flat-shaded procedural parts. Returns the geometry
// (a non-indexed copy when the input was indexed).
export function creased(geo, angle = 0.7) {
  return toCreasedNormals(geo, angle);
}

export function roundedRectShape(w, h, r) {
  const s = new THREE.Shape();
  const x = -w / 2;
  const y = -h / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r);
  s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h);
  s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r);
  s.quadraticCurveTo(x, y, x + r, y);
  return s;
}

// A row of boxes merged into one geometry.
export function slats(count, size, spacing, axis = 'y') {
  const parts = [];
  for (let i = 0; i < count; i++) {
    const g = new THREE.BoxGeometry(...size);
    const o = (i - (count - 1) / 2) * spacing;
    g.translate(axis === 'x' ? o : 0, axis === 'y' ? o : 0, axis === 'z' ? o : 0);
    parts.push(g);
  }
  return mergeGeometries(parts);
}

// Bake every non-animated mesh under `root` into one mesh per (moving part, material, shadow flag).
// `movers`: Objects whose transform changes at runtime (their static descendants merge into them).
// `keep`: meshes that must stay separate (animated, per-frame material, picked by name, …); a mesh
// with userData.noMerge set stays separate too.
// `options.noShadow`: a Set of meshes, or (mesh) => boolean, for small trim that should neither cast
// nor receive shadows: it merges into a shadow-free bucket of its own (userData.noShadow on the result).
// Vertex colours and custom attributes survive when every mesh of a bucket carries them in the same
// layout; otherwise they are dropped, since position / normal / uv are all a merged mesh needs.
// Returns the merged meshes. Procedural models are built from hundreds of primitives; this usually
// cuts draw calls by 3–6×.
const MERGE_BASE = new Set(['position', 'normal', 'uv']);
export function mergeStatic(root, movers, keep = new Set(), { noShadow = null } = {}) {
  const moverSet = new Set([root, ...movers]);
  const bare = typeof noShadow === 'function' ? noShadow : noShadow ? (o) => noShadow.has(o) : () => false;
  root.updateMatrixWorld(true);
  const buckets = new Map();
  root.traverse((o) => {
    if (!o.isMesh || o.isInstancedMesh || o.isSkinnedMesh || keep.has(o) || o.children.length || o.morphTargetInfluences) return;
    if (o.userData.noMerge || Array.isArray(o.material)) return;
    let r = o.parent;
    while (r && !moverSet.has(r)) r = r.parent;
    if (!r) return;
    const trim = bare(o), cast = !trim && o.castShadow, receive = !trim && o.receiveShadow;
    const key = `${r.uuid}|${o.material.uuid}|${cast}|${receive}|${o.renderOrder}`;
    if (!buckets.has(key)) buckets.set(key, { root: r, material: o.material, cast, receive, meshes: [] });
    buckets.get(key).meshes.push(o);
  });

  const rel = new THREE.Matrix4();
  const out = [];
  for (const { root: r, material, cast, receive, meshes } of buckets.values()) {
    if (meshes.length < 2) continue;
    const inv = r.matrixWorld.clone().invert();
    const geos = meshes.map((m) => (m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone()));
    const first = geos[0].attributes;
    const shared = (name) => geos.every((g) => {
      const a = g.attributes[name], b = first[name];
      return a && a.itemSize === b.itemSize && a.normalized === b.normalized && a.array.constructor === b.array.constructor;
    });
    const kept = new Set(Object.keys(first).filter((name) => !MERGE_BASE.has(name) && shared(name)));
    geos.forEach((g, i) => {
      for (const name of Object.keys(g.attributes)) {
        if (!MERGE_BASE.has(name) && !kept.has(name)) g.deleteAttribute(name);
      }
      g.clearGroups();
      g.applyMatrix4(rel.multiplyMatrices(inv, meshes[i].matrixWorld));
    });
    // Mixed attribute sets (e.g. one geometry without uv) cannot merge; skip that bucket.
    const names = (g) => Object.keys(g.attributes).sort().join();
    if (geos.some((g) => names(g) !== names(geos[0]))) continue;
    const merged = mergeGeometries(geos);
    geos.forEach((g) => g.dispose());
    if (!merged) continue;
    const mesh = new THREE.Mesh(merged, material);
    mesh.castShadow = cast;
    mesh.receiveShadow = receive;
    mesh.renderOrder = meshes[0].renderOrder;
    if (meshes.every((m) => m.userData.noShadow || bare(m))) mesh.userData.noShadow = true;
    r.add(mesh);
    for (const m of meshes) m.parent.remove(m);
    out.push(mesh);
  }
  return out;
}

// Constant-width lines that hold up at any resolution (core/ribbon.js).
export { ribbon, ribbonGeometry, ribbonMaterial } from './ribbon.js';
