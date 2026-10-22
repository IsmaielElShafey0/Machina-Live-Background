import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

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
export function taper(geo, y0, y1, amount) {
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const k = clamp01((pos.getY(i) - y0) / (y1 - y0));
    pos.setX(i, pos.getX(i) * (1 - amount * k));
  }
  geo.computeVertexNormals();
  return geo;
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
// `keep`: meshes that must stay separate (animated, per-frame material, picked by name, …).
// Procedural models are built from hundreds of primitives; this usually cuts draw calls by 3–6×.
export function mergeStatic(root, movers, keep = new Set()) {
  const moverSet = new Set([root, ...movers]);
  root.updateMatrixWorld(true);
  const buckets = new Map();
  root.traverse((o) => {
    if (!o.isMesh || o.isInstancedMesh || o.isSkinnedMesh || keep.has(o) || o.children.length || o.morphTargetInfluences) return;
    let r = o.parent;
    while (r && !moverSet.has(r)) r = r.parent;
    if (!r) return;
    const key = `${r.uuid}|${o.material.uuid}|${o.castShadow}|${o.receiveShadow}|${o.renderOrder}`;
    if (!buckets.has(key)) buckets.set(key, { root: r, material: o.material, meshes: [] });
    buckets.get(key).meshes.push(o);
  });

  const rel = new THREE.Matrix4();
  for (const { root: r, material, meshes } of buckets.values()) {
    if (meshes.length < 2) continue;
    const inv = r.matrixWorld.clone().invert();
    const geos = meshes.map((m) => {
      const g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
      for (const name of Object.keys(g.attributes)) {
        if (name !== 'position' && name !== 'normal' && name !== 'uv') g.deleteAttribute(name);
      }
      g.clearGroups();
      g.applyMatrix4(rel.multiplyMatrices(inv, m.matrixWorld));
      return g;
    });
    // Mixed attribute sets (e.g. one geometry without uv) cannot merge; skip that bucket.
    const names = (g) => Object.keys(g.attributes).sort().join();
    if (geos.some((g) => names(g) !== names(geos[0]))) continue;
    const merged = mergeGeometries(geos);
    geos.forEach((g) => g.dispose());
    if (!merged) continue;
    const mesh = new THREE.Mesh(merged, material);
    mesh.castShadow = meshes[0].castShadow;
    mesh.receiveShadow = meshes[0].receiveShadow;
    mesh.renderOrder = meshes[0].renderOrder;
    r.add(mesh);
    for (const m of meshes) m.parent.remove(m);
  }
}
