import { polygonize, surfacePoint, ellipsoid, sphere, chain, roundCone, roundBox, torus, smin, smax, cellSize } from '../../core/sdf.js';

// La Voz's bones and clothes, sculpted from signed-distance fields.
//
// Head frame (the head group of character.js): x to the singer's left, y up, z towards the audience,
// the hinge of the jaw at (0, -0.16, 0.06). The skull is a sugar skull, so it is rounder and larger
// in the cranium than a real one, but it keeps the landmarks that make a skull read: brow ridges
// over deep orbits, a nasal aperture, cheekbones with zygomatic arches, temporal hollows, an
// alveolar ridge the teeth grow out of, and a mandible with a chin, an angle, a ramus and a condyle.
// The torso lives in the body frame (head pivot at y = 1.95).

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// The dental arch shared by the maxilla, the mandible, both tooth rows and the mouth lining: z of
// the row at x. It runs flat across the incisors and turns back along the molars.
export const arch = (x) => 0.66 - 0.5 * x * x - x * x * x * x;
const archSlope = (x) => -x - 4 * x * x * x;

// The painted icing wraps round the skull like a label round a jar (a planar projection smears it
// down the temples): u is the angle about a vertical axis behind the face, v the height.
// icing.js paints through the same mapping.
export const PAINT = { axis: 0.25, span: 1.75, y0: -0.9, height: 2.3 };
export const paintUv = (x, y, z) => [0.5 + Math.atan2(x, z + PAINT.axis) / (2 * PAINT.span), (y - PAINT.y0) / PAINT.height];

// Sockets and the nasal aperture are painted dark from the rim inwards (vertex colour × the map).
function hollows(x, y, z, nx, ny, nz, o) {
  const ax = Math.abs(x), ex = (ax - 0.39) / 0.285, ey = (y - 0.35) / 0.27;
  let k = ex * ex + ey * ey < 1.04 ? smooth(0.02, 0.13, 0.64 - 0.3 * ax - z) : 0;
  const hx = ax / 0.14, hy = (y - 0.05) / 0.17;
  if (hx * hx + hy * hy < 1) k = Math.max(k, smooth(0, 0.1, 0.56 - z));
  o.r = 1 - 0.8 * k; o.g = 1 - 0.86 * k; o.b = 1 - 0.78 * k;
}

export function skullHead(quality) {
  const cranium = ellipsoid(0, 0.5, -0.1, 0.84, 0.8, 0.76);
  const frontal = ellipsoid(0, 0.66, 0.2, 0.66, 0.34, 0.44);
  const occiput = ellipsoid(0, 0.3, -0.5, 0.6, 0.5, 0.42);
  const brow = chain([[0.1, 0.6, 0.6], [0.4, 0.69, 0.57], [0.68, 0.55, 0.44]], [0.05, 0.056, 0.045], 8);
  const nasal = roundCone(0, 0.44, 0.585, 0, 0.21, 0.655, 0.085, 0.058);
  const cheek = ellipsoid(0.56, 0.0, 0.4, 0.2, 0.125, 0.17);
  const zygoma = chain([[0.58, 0.03, 0.43], [0.77, 0.05, 0.2], [0.83, 0.1, -0.06], [0.74, 0.17, -0.34]], [0.08, 0.062, 0.055, 0.07], 10);   // the arch rejoins the cranium behind the temple
  const maxilla = ellipsoid(0, -0.13, 0.33, 0.44, 0.2, 0.33);
  const shelf = ellipsoid(0, -0.27, 0.3, 0.5, 0.07, 0.27);            // the hard palate, inside the arch
  const flank = ellipsoid(0.5, -0.17, 0.3, 0.2, 0.14, 0.2);           // sugar fills the hollow under each cheekbone
  const ridge = [];
  for (let i = -7; i <= 7; i++) ridge.push([i * 0.086, -0.262, arch(i * 0.086) - 0.012]);
  const alveolar = chain(ridge, [0.062, 0.062], 28);
  const temple = ellipsoid(0.93, 0.44, 0.12, 0.14, 0.3, 0.34);
  const orbit = ellipsoid(0.39, 0.35, 0.66, 0.285, 0.27, 0.36);
  const naris = ellipsoid(0.05, -0.01, 0.68, 0.072, 0.09, 0.3), apex = ellipsoid(0, 0.07, 0.68, 0.055, 0.12, 0.3);
  const vault = ellipsoid(0, -0.3, 0.3, 0.33, 0.085, 0.27);
  // Everything below the palate and in front of the spine is the mouth: the mandible fills it.
  const mouth = (x, y, z) => Math.max(y + 0.3, -(z - 0.08), Math.abs(x) - 0.7, -(y + 0.95));
  const sdf = (x, y, z) => {
    const ax = Math.abs(x);
    let d = smin(cranium(x, y, z), frontal(x, y, z), 0.2);
    d = smin(d, occiput(x, y, z), 0.25);
    d = smin(d, brow(ax, y, z), 0.07);
    d = smin(d, nasal(x, y, z), 0.09);
    d = smin(d, cheek(ax, y, z), 0.12);
    d = smin(d, zygoma(ax, y, z), 0.05);
    d = smin(d, maxilla(x, y, z), 0.14);
    d = smin(d, shelf(x, y, z), 0.05);
    d = smin(d, flank(ax, y, z), 0.08);
    d = smin(d, alveolar(x, y, z), 0.05);
    d = smax(d, -temple(ax, y, z), 0.09);
    d = smax(d, -orbit(ax, y, z), 0.035);
    d = smax(d, -Math.min(naris(ax, y, z), apex(x, y, z)), 0.02);
    d = smax(d, -mouth(x, y, z), 0.025);
    d = smax(d, -vault(x, y, z), 0.03);
    return d;
  };
  const geometry = polygonize(sdf, {
    min: [-0.98, -0.36, -0.96], max: [0.98, 1.36, 0.8], cell: cellSize(0.021, quality), relax: 1,
    ao: { dist: 0.1, strength: 1.15, floor: 0.3, attribute: 'aAO' }, thickness: { attribute: 'aThin', dist: 0.16 },
    color: hollows, uv: paintUv, key: 'skull-6',
  });
  return { sdf, geometry };
}

export function skullJaw(quality) {
  const side = [[0.6, -0.5, 0.2], [0.565, -0.545, 0.37], [0.47, -0.565, 0.5], [0.33, -0.572, 0.585], [0.17, -0.577, 0.63]];
  const body = chain([...side, [0, -0.578, 0.645], ...side.map(([x, y, z]) => [-x, y, z]).reverse()], [0.088, 0.105, 0.118, 0.105, 0.088], 22, 0.02);
  const chin = ellipsoid(0, -0.7, 0.6, 0.17, 0.115, 0.1);
  const bowl = ellipsoid(0, -0.6, 0.34, 0.43, 0.13, 0.3);              // a sugar skull is solid under the tongue
  const ramus = roundBox(0.615, -0.36, 0.215, 0.042, 0.255, 0.2, 0.04);
  const angle = ellipsoid(0.61, -0.56, 0.08, 0.06, 0.09, 0.1);
  const coronoid = roundCone(0.61, -0.26, 0.36, 0.61, -0.14, 0.39, 0.05, 0.034);
  const condyle = sphere(0.63, -0.13, 0.05, 0.065);
  const trough = ellipsoid(0, -0.45, 0.33, 0.4, 0.115, 0.27);
  const sdf = (x, y, z) => {
    const ax = Math.abs(x);
    let d = smin(body(x, y, z), chin(x, y, z), 0.09);
    d = smin(d, bowl(x, y, z), 0.05);
    d = smin(d, ramus(ax, y, z), 0.08);
    d = smin(d, angle(ax, y, z), 0.06);
    d = smin(d, coronoid(ax, y, z), 0.04);
    d = smin(d, condyle(ax, y, z), 0.04);
    // Open the top of the U between the rami, above the tooth line, and hollow the tongue's bed.
    d = smax(d, -Math.max(-(y + 0.44), ax - 0.5), 0.03);
    d = smax(d, -trough(x, y, z), 0.04);
    return d;
  };
  const geometry = polygonize(sdf, {
    min: [-0.78, -0.86, -0.1], max: [0.78, -0.02, 0.8], cell: cellSize(0.021, quality), relax: 1,
    ao: { dist: 0.08, strength: 1.1, floor: 0.35, attribute: 'aAO' }, thickness: { attribute: 'aThin', dist: 0.16 },
    color: () => {}, uv: paintUv, key: 'jaw-6',
  });
  return { sdf, geometry };
}

// Eight teeth a side: two incisors, the canine, two premolars, three molars (the last sits against the
// ramus and closes the row). [width, height, depth, corner radius]
const TEETH = [[0.104, 0.12, 0.07, 0.022], [0.088, 0.108, 0.07, 0.022], [0.086, 0.13, 0.086, 0.034],
  [0.08, 0.104, 0.098, 0.03], [0.08, 0.1, 0.104, 0.03], [0.106, 0.096, 0.118, 0.034], [0.1, 0.09, 0.114, 0.034], [0.09, 0.086, 0.108, 0.032]];
export const GOLD_TOOTH = 2;   // the upper canine on the singer's left is capped in gold

// The bite line: the rows meet a little higher towards the corners, the curve of a smile.
const bite = (x) => -0.376 + 0.07 * x * x;

function seat(lower) {
  // Walk the arch by arc length and seat each tooth on it, turned to face outwards.
  const k = lower ? 0.9 : 1, teeth = [];
  let x = 0, s = 0, edge = 0;
  const walk = (target) => { while (s < target) { x += 0.002; s += 0.002 * Math.hypot(1, archSlope(x)); } return x; };
  for (let i = 0; i < TEETH.length; i++) {
    const [w, h, d, r] = TEETH[i], cx = walk(edge + (w * k) / 2), a = Math.atan(archSlope(cx)), hh = h * (lower ? 0.92 : 1);
    edge += w * k;
    const tip = lower ? bite(cx) - 0.004 : bite(cx);
    teeth.push({ x: cx, y: lower ? tip - hh / 2 : tip + hh / 2, z: arch(cx) - (lower ? 0.014 : 0), c: Math.cos(a), s: Math.sin(a), w: (w * k) / 2, h: hh / 2, d: (d * k) / 2, r });
  }
  return teeth;
}

function toothField(teeth, pick) {
  return (x, y, z) => {
    const ax = Math.abs(x);
    let best = 9;
    for (let i = 0; i < teeth.length; i++) {
      if (!pick(i, x)) continue;
      const t = teeth[i], dx = ax - t.x, dz = z - t.z;
      const qx = Math.abs(dx * t.c + dz * t.s) - t.w + t.r, qy = Math.abs(y - t.y) - t.h + t.r, qz = Math.abs(dz * t.c - dx * t.s) - t.d + t.r;
      const mx = Math.max(qx, 0), my = Math.max(qy, 0), mz = Math.max(qz, 0);
      const d = Math.sqrt(mx * mx + my * my + mz * mz) + Math.min(Math.max(qx, qy, qz), 0) - t.r;
      // neighbours fuse at the gum and part towards the biting edge
      best = best > 8 ? d : smin(best, d, 0.012);
    }
    return best;
  };
}

// Both rows as fused arches of varied teeth (ivory, stained towards the root, the grooves between
// them darkened by baked occlusion), and the gold canine on its own.
export function toothRows(quality) {
  const cell = cellSize(0.0145, quality);
  const row = (lower) => {
    const teeth = seat(lower), root = lower ? [-0.5, -0.43] : [-0.26, -0.32];
    const sdf = toothField(teeth, (i, x) => lower || i !== GOLD_TOOTH || x < 0);
    return polygonize(sdf, {
      min: lower ? [-0.68, -0.52, 0.22] : [-0.7, -0.4, 0.22], max: lower ? [0.68, -0.34, 0.74] : [0.7, -0.24, 0.74], cell, relax: 1,
      ao: { dist: 0.05, strength: 1.25, floor: 0.3 },
      color: (x, y, z, nx, ny, nz, o) => { const k = smooth(root[0], root[1], y); o.r = 0.8 + 0.2 * k; o.g = 0.66 + 0.32 * k; o.b = 0.46 + 0.46 * k; },
      key: lower ? 'teeth-lower-3' : 'teeth-upper-3',
    });
  };
  const upper = seat(false), g = upper[GOLD_TOOTH];
  const gold = polygonize(toothField(upper, (i, x) => i === GOLD_TOOTH && x > 0), {
    min: [g.x - 0.1, g.y - 0.1, g.z - 0.1], max: [g.x + 0.1, g.y + 0.1, g.z + 0.1], cell: cell * 0.8, key: 'tooth-gold',
  });
  return { upper: row(false), lower: row(true), gold, goldAt: [g.x + 0.01, g.y - 0.01, g.z + 0.06] };
}

export function tongue(quality) {
  const body = ellipsoid(0, -0.47, 0.34, 0.25, 0.06, 0.21), tip = ellipsoid(0, -0.452, 0.5, 0.15, 0.045, 0.1);
  const groove = roundCone(0, -0.405, 0.2, 0, -0.4, 0.56, 0.02, 0.014);
  const sdf = (x, y, z) => smax(smin(body(x, y, z), tip(x, y, z), 0.08), -groove(x, y, z), 0.03);
  return polygonize(sdf, { min: [-0.3, -0.56, 0.08], max: [0.3, -0.38, 0.64], cell: cellSize(0.017, quality), key: 'tongue-2' });
}

// One eyebrow: a tapered stroke of icing lying along the brow ridge (the singer's left; mirror it).
export function eyebrow(quality) {
  const stroke = chain([[-0.17, -0.03, 0.01], [-0.06, 0.03, 0.02], [0.07, 0.035, 0.005], [0.19, -0.02, -0.05]], [0.013, 0.027, 0.024, 0.008], 10, 0.01);
  return polygonize(stroke, { min: [-0.23, -0.09, -0.1], max: [0.24, 0.09, 0.08], cell: cellSize(0.011, quality), key: 'brow-1' });
}

// ------------------------------------------------------------------ body frame

export const torsoUv = (x, y) => [(x + 2.1) / 4.2, (y + 1.65) / 2.65];

// A charro jacket over a ribcage: padded shoulders, the slope of the trapezius into a stand-up
// collar, and the rolled edges of the lapels (the embroidery is painted on in icing.js).
export function charroTorso(quality) {
  const chest = ellipsoid(0, -0.5, -0.06, 1.3, 1.3, 0.62);
  const shoulder = roundCone(0.7, 0.42, -0.1, 1.5, 0.32, -0.12, 0.4, 0.4);
  const arm = roundCone(1.54, 0.24, -0.12, 1.66, -1.6, -0.05, 0.4, 0.36);
  const trap = roundCone(0.2, 0.76, -0.14, 0.85, 0.58, -0.12, 0.2, 0.3);
  const collar = torus(0, 0.87, -0.08, 0.25, 0.075, 'y');
  const lapel = chain([[0.21, 0.85, 0.25], [0.56, 0.47, 0.31], [0.5, 0.0, 0.46], [0.3, -0.5, 0.55], [0.08, -0.9, 0.535]], [0.05, 0.055, 0.05], 14);
  const sdf = (x, y, z) => {
    const ax = Math.abs(x);
    let d = smin(chest(x, y, z), shoulder(ax, y, z), 0.25);
    d = smin(d, arm(ax, y, z), 0.2);
    d = smin(d, trap(ax, y, z), 0.18);
    d = smin(d, collar(x, y, z), 0.06);
    d = smin(d, lapel(ax, y, z), 0.035);
    return Math.max(d, -(y + 1.7));
  };
  const geometry = polygonize(sdf, {
    min: [-2.12, -1.74, -0.78], max: [2.12, 1.08, 0.74], cell: cellSize(0.044, quality),
    ao: { dist: 0.22, strength: 1.0, floor: 0.35, attribute: 'aAO' }, uv: (x, y) => torsoUv(x, y), key: 'torso-3',
  });
  return { sdf, geometry };
}

export function vertebra(quality) {
  const core = ellipsoid(0, 0, 0.02, 0.12, 0.07, 0.1), wing = roundCone(0.09, 0, -0.02, 0.21, 0.012, -0.06, 0.042, 0.03);
  const spine = roundCone(0, -0.005, -0.07, 0, -0.045, -0.2, 0.045, 0.028);
  const sdf = (x, y, z) => smin(smin(core(x, y, z), wing(Math.abs(x), y, z), 0.04), spine(x, y, z), 0.04);
  return polygonize(sdf, { min: [-0.27, -0.1, -0.26], max: [0.27, 0.1, 0.15], cell: cellSize(0.019, quality), key: 'vertebra-1' });
}

// The corazón: two lobes over a point, a little flattened.
export function corazon(quality) {
  const lobe = ellipsoid(0.085, 0.07, 0, 0.125, 0.125, 0.085), point = roundCone(0, 0.02, 0, 0, -0.21, 0, 0.14, 0.018);
  const sdf = (x, y, z) => smin(lobe(Math.abs(x), y, z), point(x, y, z * 1.5) / 1.5, 0.07);
  return polygonize(sdf, { min: [-0.26, -0.27, -0.13], max: [0.26, 0.23, 0.13], cell: cellSize(0.013, quality), key: 'corazon-1' });
}

// The moño: two pleated satin wings pinched into a knot, with two tails.
export function bowTie(quality) {
  const flat = (f, k) => (x, y, z) => f(x, y, z * k) / k;
  const wing = flat(roundCone(0.07, 0, 0, 0.48, 0.035, 0, 0.065, 0.21), 2.8);
  const knot = ellipsoid(0, 0, 0.03, 0.085, 0.105, 0.075);
  const tail = flat(roundCone(0.05, -0.06, -0.02, 0.2, -0.5, 0.0, 0.055, 0.1), 3.2);
  const sdf = (x, y, z) => {
    const ax = Math.abs(x), pleat = 0.011 * Math.cos(Math.atan2(y, ax - 0.02) * 10) * smooth(0.1, 0.3, ax);
    return Math.min(smin(wing(ax, y, z) + pleat, knot(x, y, z), 0.03), tail(ax, y, z));
  };
  return polygonize(sdf, { min: [-0.74, -0.66, -0.14], max: [0.74, 0.3, 0.16], cell: cellSize(0.019, quality), project: 2, key: 'bow-1' });
}

// ------------------------------------------------------------------ fitting helpers

// Project a decoration onto a sculpted surface: [x, y, z, nx, ny, nz], lifted off it by `lift`.
export function onSurface(sdf, x, y, z, lift = 0.004) {
  const p = surfacePoint(sdf, x, y, z);
  return p ? [p.x + p.nx * lift, p.y + p.ny * lift, p.z + p.nz * lift, p.nx, p.ny, p.nz] : [x, y, z, 0, 0, 1];
}

// The face as seen from the front: z of the surface at (x, y), read off the sculpted meshes
// themselves (their front-facing vertices), so the icing can be drawn in face coordinates and
// still land where the wrapped projection puts it.
export function frontGrid(geometries, { x0 = -1.02, x1 = 1.02, y0 = -0.94, y1 = 1.42, cell = 0.03 } = {}) {
  const nx = Math.ceil((x1 - x0) / cell) + 1, ny = Math.ceil((y1 - y0) / cell) + 1;
  let grid = new Float32Array(nx * ny).fill(-9);
  for (const geo of geometries) {
    const p = geo.attributes.position.array, n = geo.attributes.normal.array;
    for (let i = 0; i < p.length; i += 3) {
      if (n[i + 2] < 0.05) continue;
      const gx = Math.round((p[i] - x0) / cell), gy = Math.round((p[i + 1] - y0) / cell);
      if (gx < 0 || gy < 0 || gx >= nx || gy >= ny) continue;
      const k = gy * nx + gx;
      if (p[i + 2] > grid[k]) grid[k] = p[i + 2];
    }
  }
  // Cells no vertex fell in take the mean of their filled neighbours; what is left lies off the face.
  for (let pass = 0; pass < 6; pass++) {
    const next = grid.slice();
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      if (grid[j * nx + i] > -8) continue;
      let sum = 0, count = 0;
      for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) {
        const u = i + a, v = j + b;
        if (u < 0 || v < 0 || u >= nx || v >= ny || grid[v * nx + u] < -8) continue;
        sum += grid[v * nx + u]; count++;
      }
      if (count) next[j * nx + i] = sum / count;
    }
    grid = next;
  }
  const at = (i, j) => { const v = grid[Math.min(ny - 1, Math.max(0, j)) * nx + Math.min(nx - 1, Math.max(0, i))]; return v > -8 ? v : -0.1; };
  return (x, y) => {
    const fx = (x - x0) / cell, fy = (y - y0) / cell, i = Math.floor(fx), j = Math.floor(fy), a = fx - i, b = fy - j;
    return (at(i, j) * (1 - a) + at(i + 1, j) * a) * (1 - b) + (at(i, j + 1) * (1 - a) + at(i + 1, j + 1) * a) * b;
  };
}
