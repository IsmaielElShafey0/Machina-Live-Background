import { polygonize, surfacePoint, ellipsoid, chain, smin, smax } from '../../core/sdf.js';

// The calavera's skull, sculpted from signed-distance fields in the head frame used by
// singer.js. It keeps the painted sugar-skull layout (paint.js) by mapping the same planar
// projection, uv = ((x + 1) / 2, (y + 1) / 2.4), onto a real skull: a domed cranium with
// temporal hollows, round eye sockets at the painted rings, cheekbones and a maxilla that
// carries the upper teeth. The mandible is separate so it can hinge.

const paintUv = (x, y) => [(x + 1) / 2, (y + 1) / 2.4];

export function skullHead() {
  const cranium = ellipsoid(0, 0.48, 0.0, 0.86, 0.8, 0.62);
  const brow = ellipsoid(0, 0.62, 0.22, 0.7, 0.32, 0.42);
  const cheekbone = ellipsoid(0.6, -0.02, 0.36, 0.24, 0.18, 0.22);
  const zygoma = chain([[0.6, 0.0, 0.42], [0.76, 0.02, 0.18], [0.8, 0.06, -0.05]], [0.09, 0.07, 0.06], 8);
  const maxilla = ellipsoid(0, -0.14, 0.32, 0.5, 0.2, 0.32);
  const temple = ellipsoid(0.88, 0.48, 0.12, 0.13, 0.26, 0.3);
  const socket = ellipsoid(0.39, 0.35, 0.69, 0.3, 0.32, 0.23);
  const mouthCut = (x, y, z) => Math.max(y + 0.3, -(z - 0.08), Math.abs(x) - 0.62, -(y + 0.9));
  const sdf = (x, y, z) => {
    const ax = Math.abs(x);
    let d = smin(cranium(x, y, z), brow(x, y, z), 0.2);
    d = smin(d, cheekbone(ax, y, z), 0.14);
    d = smin(d, zygoma(ax, y, z), 0.06);
    d = smin(d, maxilla(x, y, z), 0.16);
    d = smax(d, -temple(ax, y, z), 0.08);
    d = smax(d, -socket(ax, y, z), 0.04);
    d = smax(d, -mouthCut(x, y, z), 0.03);
    return d;
  };
  const geometry = polygonize(sdf, {
    min: [-0.98, -0.42, -0.7], max: [0.98, 1.34, 0.72], cell: 0.022,
    ao: { dist: 0.09, strength: 1.1, floor: 0.35 }, uv: paintUv,
  });
  return { sdf, geometry };
}

export function skullJaw() {
  const chin = ellipsoid(0, -0.6, 0.4, 0.46, 0.17, 0.3);
  const mental = ellipsoid(0, -0.7, 0.6, 0.15, 0.07, 0.08);
  const ramus = chain([[0.36, -0.56, 0.45], [0.56, -0.48, 0.25], [0.64, -0.32, 0.08], [0.66, -0.15, 0.02]], [0.11, 0.1, 0.08, 0.07], 12, 0.03);
  const trough = ellipsoid(0, -0.42, 0.42, 0.38, 0.1, 0.22);
  const sdf = (x, y, z) => {
    const ax = Math.abs(x);
    let d = smin(chin(x, y, z), mental(x, y, z), 0.08);
    d = smin(d, ramus(ax, y, z), 0.1);
    // Open the top of the U between the rami (above the tooth line), keeping the chin below it.
    d = smax(d, -Math.max(-(y + 0.43), ax - 0.48), 0.03);
    d = smax(d, -trough(x, y, z), 0.04);
    return d;
  };
  const geometry = polygonize(sdf, { min: [-0.78, -0.82, -0.1], max: [0.78, -0.05, 0.76], cell: 0.02, ao: { dist: 0.07 } });
  return { sdf, geometry };
}

// Project a decoration's position onto a sculpted surface (keeps it from floating or sinking).
export function onSurface(sdf, x, y, z, lift = 0.004) {
  const p = surfacePoint(sdf, x, y, z + 0.2);
  return p ? [p.x + p.nx * lift, p.y + p.ny * lift, p.z + p.nz * lift] : [x, y, z];
}
