import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

const clamp01 = (v) => Math.min(1, Math.max(0, v));
function smoothstep(a, b, v) {
  const k = clamp01((v - a) / (b - a));
  return k * k * (3 - 2 * k);
}

// Shallow porcelain modelling. The eye apertures and painted ornament centers
// remain fixed in XY; softness comes from actual convex forehead and cheeks.
function relief(x, y) {
  const forehead = 0.051 * Math.exp(-(x * x / 0.43 + (y - 0.82) ** 2 / 0.30));
  const cheek = 0.031 * Math.exp(-((Math.abs(x) - 0.63) ** 2 / 0.09 + (y + 0.035) ** 2 / 0.09));
  const bridge = 0.016 * Math.exp(-(x * x / 0.034 + (y - 0.36) ** 2 / 0.15));
  // Preserve the recessed socket rim so the floral irises remain unobstructed.
  const socket = Math.sqrt(((Math.abs(x) - 0.39) / 0.282) ** 2 + ((y - 0.35) / 0.299) ** 2);
  const socketSoftening = 0.22 + 0.78 * smoothstep(1.02, 1.42, socket);
  return Math.min(0.054, (forehead + cheek + bridge) * socketSoftening);
}

const midpoint = (a, b) => [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5, (a[2] + b[2]) * 0.5];
const distance2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;

// Split only overlong edges. This avoids multiplying narrow ear-cut triangles
// by 256 simply because one edge crosses most of the forehead.
function tessellate(a, b, c, depth, maxEdge2, out) {
  const ab = distance2(a, b) > maxEdge2;
  const bc = distance2(b, c) > maxEdge2;
  const ca = distance2(c, a) > maxEdge2;
  if (depth === 4 || (!ab && !bc && !ca)) { out.push(a, b, c); return; }
  const next = depth + 1;
  if (ab && bc && ca) {
    const d = midpoint(a, b), e = midpoint(b, c), f = midpoint(c, a);
    tessellate(a, d, f, next, maxEdge2, out);
    tessellate(d, b, e, next, maxEdge2, out);
    tessellate(f, e, c, next, maxEdge2, out);
    tessellate(d, e, f, next, maxEdge2, out);
  } else if (ab && bc) {
    const d = midpoint(a, b), e = midpoint(b, c);
    tessellate(b, e, d, next, maxEdge2, out);
    tessellate(a, d, c, next, maxEdge2, out);
    tessellate(d, e, c, next, maxEdge2, out);
  } else if (bc && ca) {
    const e = midpoint(b, c), f = midpoint(c, a);
    tessellate(c, f, e, next, maxEdge2, out);
    tessellate(b, e, a, next, maxEdge2, out);
    tessellate(e, f, a, next, maxEdge2, out);
  } else if (ca && ab) {
    const f = midpoint(c, a), d = midpoint(a, b);
    tessellate(a, d, f, next, maxEdge2, out);
    tessellate(c, f, b, next, maxEdge2, out);
    tessellate(f, d, b, next, maxEdge2, out);
  } else if (ab) {
    const d = midpoint(a, b);
    tessellate(a, d, c, next, maxEdge2, out);
    tessellate(d, b, c, next, maxEdge2, out);
  } else if (bc) {
    const e = midpoint(b, c);
    tessellate(b, e, a, next, maxEdge2, out);
    tessellate(e, c, a, next, maxEdge2, out);
  } else {
    const f = midpoint(c, a);
    tessellate(c, f, b, next, maxEdge2, out);
    tessellate(f, a, b, next, maxEdge2, out);
  }
}

/** Return a sculpted copy of the translated skull ExtrudeGeometry.
 * Call after translating its positions by +.16 Z, before creating its mesh.
 * Construction only: no runtime geometry mutation or animation allocation.
 * Original geometry is left intact and remains owned by the caller.
 */
export function sculptPorcelain(geometry) {
  const source = geometry.index ? geometry.toNonIndexed() : geometry;
  const p = source.attributes.position;
  let frontZ = -Infinity;
  for (let i = 0; i < p.count; i++) frontZ = Math.max(frontZ, p.getZ(i));
  const faces = [], remainder = [];
  for (let i = 0; i < p.count; i += 3) {
    const a = [p.getX(i), p.getY(i), p.getZ(i)];
    const b = [p.getX(i + 1), p.getY(i + 1), p.getZ(i + 1)];
    const c = [p.getX(i + 2), p.getY(i + 2), p.getZ(i + 2)];
    if (a[2] > frontZ - 1e-5 && b[2] > frontZ - 1e-5 && c[2] > frontZ - 1e-5) faces.push(a, b, c);
    else remainder.push(a, b, c);
  }

  let threshold = 0.12, front = [];
  // The existing skull leaves ample headroom. The bound also makes this helper
  // safe if its caller later increases the source outline curve resolution.
  for (let attempt = 0; attempt < 8; attempt++) {
    front = [];
    for (let i = 0; i < faces.length; i += 3) tessellate(faces[i], faces[i + 1], faces[i + 2], 0, threshold * threshold, front);
    if ((front.length + remainder.length) / 3 < 35000) break;
    threshold *= 1.25;
  }
  const vertices = remainder.concat(front);
  const positions = new Float32Array(vertices.length * 3);
  const uvs = new Float32Array(vertices.length * 2);
  const cap = new Float32Array(vertices.length);
  let maxDisplacement = 0;
  for (let i = 0; i < vertices.length; i++) {
    const [x, y, z] = vertices[i];
    const weight = smoothstep(frontZ - 0.24, frontZ - 0.002, z);
    const offset = relief(x, y) * weight;
    maxDisplacement = Math.max(maxDisplacement, offset);
    positions[i * 3] = x; positions[i * 3 + 1] = y; positions[i * 3 + 2] = z + offset;
    uvs[i * 2] = (x + 1) / 2; uvs[i * 2 + 1] = (y + 1) / 2.4;
    cap[i] = z > frontZ - 1e-5 ? 1 : 0;
  }
  const buffer = new THREE.BufferGeometry();
  buffer.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  buffer.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  buffer.setAttribute('porcelainCap', new THREE.BufferAttribute(cap, 1));
  const result = mergeVertices(buffer, 1e-5);
  buffer.dispose();
  result.computeVertexNormals();

  // Exact smooth surface gradients on the front eliminate normal changes along
  // the original ear-cut diagonals. Bevel normals remain welded and averaged.
  const position = result.attributes.position, normal = result.attributes.normal;
  const flags = result.attributes.porcelainCap;
  const epsilon = 0.0001;
  for (let i = 0; i < position.count; i++) {
    if (flags.getX(i) < 0.5) continue;
    const x = position.getX(i), y = position.getY(i);
    const dx = (relief(x + epsilon, y) - relief(x - epsilon, y)) / (epsilon * 2);
    const dy = (relief(x, y + epsilon) - relief(x, y - epsilon)) / (epsilon * 2);
    const length = Math.sqrt(dx * dx + dy * dy + 1);
    normal.setXYZ(i, -dx / length, -dy / length, 1 / length);
  }
  result.deleteAttribute('porcelainCap');
  result.computeBoundingBox();
  result.computeBoundingSphere();
  result.userData.sculpt = {
    sourceTriangles: p.count / 3,
    triangles: result.index.count / 3,
    frontTriangles: front.length / 3,
    targetEdge: threshold,
    maxDisplacement,
  };
  if (source !== geometry) source.dispose();
  return result;
}
