import * as THREE from 'three';
import { polygonize, surfacePoint, ellipsoid, roundCone, chain, smin, smax } from '../../core/sdf.js';

// The oni mask sculpted from signed-distance fields, in the head frame used by character.js: a
// hannya / menpo face with brows fused into a knotted frown, hooded slanted sockets, flared nose,
// bunched snarl cheeks, a muzzle the upper lip grows out of, and broad cheek guards that run down
// past the mouth corners, so the hinged chin works between them like the jaw of a real menpo.
// Fine carving (folds, frown lines, crow's feet, lid ridges) is laid onto the finished base
// surface, so it follows the form. The upper lip and the jaw stay separate meshes for the visemes.
//
// Every mesh carries the inputs of the urushi material: aAO (baked occlusion), aCurv (signed
// curvature: wear on edges, grime in creases), aGlow (how much eye light a point catches) and
// aBrow (how far a point rides with the brows).

// The lip line: the mouth is cut out of the face below it and the cavity's rim runs along it.
export const lipY = (x) => -0.13 - 0.07 * Math.min(1, (x / 0.46) ** 2);

// Eye centres (mirrored in x) and the slant of the sockets, shared with the eyeballs and lids.
export const EYE = { x: 0.365, y: 0.318, z: 0.715, slant: 0.28 };

// `fn` turned counter-clockwise by `angle` about z through (cx, cy): on the +x side a positive
// angle raises the outer end.
const tilt = (fn, angle, cx, cy) => {
  const c = Math.cos(angle), s = Math.sin(angle);
  return (x, y, z) => {
    const dx = x - cx, dy = y - cy;
    return fn(cx + dx * c + dy * s, cy - dx * s + dy * c, z);
  };
};

const BROW = [[0.05, 0.415, 0.90], [0.20, 0.50, 0.905], [0.40, 0.575, 0.83], [0.555, 0.57, 0.70], [0.615, 0.53, 0.57]];
const browRidge = chain(BROW, [0.07, 0.085, 0.082, 0.058, 0.04], 14, 0.02);

// The broad forms, without the carving.
function faceBase() {
  const cranium = ellipsoid(0, 0.30, 0.30, 0.68, 0.60, 0.55);
  const midface = ellipsoid(0, 0.0, 0.36, 0.62, 0.50, 0.50);
  const guard = ellipsoid(0.585, -0.27, 0.46, 0.105, 0.42, 0.38);
  // A blade at each mouth corner: it stands in front of the cavity's cheek wall, so a turned head
  // never shows the outside of the mouth between the lips and the guard.
  const flange = ellipsoid(0.515, -0.40, 0.66, 0.045, 0.36, 0.25);
  const cheekbone = tilt(ellipsoid(0.44, 0.115, 0.63, 0.23, 0.125, 0.20), 0.30, 0.44, 0.115);
  const cheekPad = ellipsoid(0.33, -0.045, 0.80, 0.15, 0.10, 0.10);
  const muzzle = ellipsoid(0, -0.07, 0.80, 0.36, 0.125, 0.20);
  const glabella = ellipsoid(0, 0.43, 0.915, 0.085, 0.075, 0.06);
  const bridge = roundCone(0, 0.40, 0.875, 0, 0.12, 0.985, 0.055, 0.08);
  const bulb = ellipsoid(0, 0.07, 0.985, 0.135, 0.095, 0.115);
  const ala = ellipsoid(0.145, 0.03, 0.925, 0.10, 0.072, 0.085);
  const nostril = tilt(ellipsoid(0.1, -0.03, 0.972, 0.042, 0.021, 0.04), 0.2, 0.1, -0.03);
  const socket = tilt(ellipsoid(EYE.x, EYE.y + 0.005, 0.865, 0.215, 0.10, 0.17), EYE.slant, EYE.x, EYE.y);
  return (x, y, z) => {
    const ax = Math.abs(x);
    let d = smin(cranium(x, y, z), midface(x, y, z), 0.12);
    d = smin(d, guard(ax, y, z), 0.13);
    d = smin(d, flange(ax, y, z), 0.05);
    // The cheekbone rolls into a chisel plane: a hard light-catching facet above a hollow cheek.
    const c = smax(cheekbone(ax, y, z), (z - 0.80 + (ax - 0.42) * 0.42 - (y - 0.06) * 0.30) / 1.13, 0.02);
    d = smin(d, c, 0.06);
    d = smin(d, cheekPad(ax, y, z), 0.05);
    d = smin(d, muzzle(x, y, z), 0.05);
    d = smin(d, browRidge(ax, y, z), 0.045);
    d = smin(d, glabella(x, y, z), 0.04);
    d = smin(d, bridge(x, y, z), 0.07);
    d = smin(d, smax(bulb(x, y, z), (z - 1.085 - (y - 0.05) * 0.24) / 1.028, 0.014), 0.05);
    d = smin(d, ala(ax, y, z), 0.034);
    d = smax(d, -socket(ax, y, z), 0.028);
    return smax(d, -nostril(ax, y, z), 0.015);
  };
}

export function maskFace(cell = 0.0135) {
  const base = faceBase();
  // Guide points dropped onto the base surface (and lifted or sunk along its normal).
  const on = (pts, lift = 0) => pts.map(([x, y, z]) => {
    const p = surfacePoint(base, x, y, z);
    return p ? [p.x + p.nx * lift, p.y + p.ny * lift, p.z + p.nz * lift] : [x, y, z];
  });
  const groove = (pts, r, segments = 8) => chain(on(pts), Array.isArray(r) ? r : [r, r], segments, 0.01);
  // Mirrored carving: the fold from the nostril wing to the mouth corner, two frown lines, crow's
  // feet, and the crease under the lower lid.
  const fold = groove([[0.215, 0.035, 0.94], [0.30, -0.05, 0.92], [0.40, -0.14, 0.86], [0.475, -0.205, 0.80]], [0.018, 0.024, 0.022, 0.016], 10);
  const frown = groove([[0.036, 0.35, 0.95], [0.048, 0.45, 0.98], [0.034, 0.535, 0.92]], [0.009, 0.013, 0.008]);
  const crowA = groove([[0.60, 0.375, 0.70], [0.665, 0.405, 0.55]], [0.011, 0.006], 4);
  const crowB = groove([[0.605, 0.325, 0.70], [0.675, 0.315, 0.55]], [0.011, 0.006], 4);
  const pouch = groove([[0.19, 0.215, 0.90], [0.35, 0.185, 0.86], [0.52, 0.225, 0.78]], [0.008, 0.013, 0.008]);
  // Across the bridge: the wrinkles of a snarl.
  const snarl = [0.33, 0.275, 0.222].map((y, i) => groove([[-0.085, y + 0.014, 0.9], [0, y, 0.95], [0.085, y + 0.014, 0.9]], [0.006, 0.011 - i * 0.001, 0.006], 6));
  const philtrum = groove([[0, -0.035, 1.0], [0, -0.1, 1.0]], [0.012, 0.016], 4);
  // Raised: the rim of the lower lid.
  const lid = chain(on([[0.185, 0.262, 0.86], [0.33, 0.238, 0.85], [0.48, 0.262, 0.80], [0.565, 0.31, 0.74]], -0.006), [0.014, 0.022, 0.02, 0.012], 10, 0.01);
  const mouthCut = (x, y, z) => Math.max(y - lipY(x), Math.abs(x) - 0.5, -(z - 0.3), -(y + 0.95));
  const sdf = (x, y, z) => {
    let d = base(x, y, z);
    // The carving only reaches a few centimetres into the field.
    if (d < 0.07 && d > -0.07) {
      const ax = Math.abs(x);
      d = smin(d, lid(ax, y, z), 0.02);
      d = smax(d, -fold(ax, y, z), 0.03);
      d = smax(d, -frown(ax, y, z), 0.014);
      d = smax(d, -crowA(ax, y, z), 0.012);
      d = smax(d, -crowB(ax, y, z), 0.012);
      d = smax(d, -pouch(ax, y, z), 0.016);
      for (const s of snarl) d = smax(d, -s(x, y, z), 0.012);
      d = smax(d, -philtrum(x, y, z), 0.014);
    }
    d = smax(d, -mouthCut(x, y, z), 0.03);
    return smax(d, 0.22 - z, 0.02);
  };
  const smooth = (w) => { w = Math.max(0, Math.min(1, w)); return w * w * (3 - 2 * w); };
  const geometry = polygonize(sdf, {
    min: [-0.78, -0.74, 0.16], max: [0.78, 0.94, 1.14], cell, relax: 2, project: 2, key: 'oni-face-6',
    ao: { attribute: 'aAO', dist: 0.11, strength: 1.7, floor: 0.12 },
    curvature: { attribute: 'aCurv', radius: 0.03, gain: 1.4 },
    attributes: {
      aGlow: (x, y, z) => smooth(1 - (Math.hypot(Math.abs(x) - EYE.x, y - EYE.y, (z - EYE.z - 0.1) * 0.8) - 0.1) / 0.2) ** 2,
      aBrow: (x, y, z) => smooth(1 - browRidge(Math.abs(x), y, z) / 0.1),
    },
  });
  return { sdf, geometry };
}

const PLAIN = { aGlow: () => 0, aBrow: () => 0 };

// Snarling upper lip: a pinched central bow and fuller canine wings with a chiselled front and a
// philtrum notch. It grows out of the face's muzzle, which hides its upper half.
export function maskUpperLip(cell = 0.012) {
  const lip = chain([[-0.48, -0.19, 0.78], [-0.31, -0.098, 0.89], [-0.145, -0.106, 0.98], [0, -0.135, 1.01], [0.145, -0.106, 0.98], [0.31, -0.098, 0.89], [0.48, -0.19, 0.78]],
    [0.034, 0.064, 0.048, 0.051, 0.048, 0.064, 0.034], 24, 0.02);
  const notch = roundCone(0, -0.075, 1.07, 0, -0.13, 1.078, 0.02, 0.013);
  const sdf = (x, y, z) => smax(smax(lip(x, y, z), (z - 1.046 + x * x * 0.94) / 1.08, 0.009), -notch(x, y, z), 0.012);
  return polygonize(sdf, {
    min: [-0.56, -0.28, 0.68], max: [0.56, -0.02, 1.09], cell, relax: 2, key: 'oni-lip-3',
    ao: { attribute: 'aAO', dist: 0.05, strength: 1.2, floor: 0.3 }, curvature: { attribute: 'aCurv', radius: 0.025, gain: 1.2 }, attributes: PLAIN,
  });
}

// Jaw: a square chin boss with a cleft and a rolled lower lip, open above the lip line for the
// teeth and the cavity floor. Its flanks slide inside the mask's cheek guards.
export function maskJaw(cell = 0.0145) {
  const chin = ellipsoid(0, -0.52, 0.45, 0.55, 0.32, 0.46);
  const lipSupport = ellipsoid(0, -0.66, 0.78, 0.2, 0.13, 0.12);
  const chinBoss = ellipsoid(0, -0.6, 0.76, 0.27, 0.17, 0.115);
  const lowerLip = chain([[-0.5, -0.29, 0.73], [-0.28, -0.31, 0.9], [0, -0.33, 0.99], [0.28, -0.31, 0.9], [0.5, -0.29, 0.73]], [0.05, 0.055, 0.058, 0.055, 0.05], 20, 0.03);
  const inner = ellipsoid(0, -0.33, 0.55, 0.42, 0.1, 0.36);
  const cleft = roundCone(0, -0.56, 0.905, 0, -0.74, 0.86, 0.012, 0.022);
  const mentalis = roundCone(0.16, -0.46, 0.93, 0.33, -0.52, 0.84, 0.012, 0.016);
  const sdf = (x, y, z) => {
    let d = smin(chin(x, y, z), chinBoss(x, y, z), 0.045);
    // Broad inclined chin face, chamfered sides and a level base. These planes end below the lip,
    // so the shelf the mouth floor is fitted to keeps its shape.
    d = smax(d, (z - 0.902 - (y + 0.51) * 0.24 + Math.max(0, Math.abs(x) - 0.18) * 0.38) / 1.098, 0.023);
    d = smax(d, -0.787 - y, 0.032);
    d = smax(d, -cleft(x, y, z), 0.02);
    d = smax(d, -mentalis(Math.abs(x), y, z), 0.016);
    // The cavity probes down into this upper shelf: keep its own field down to y = -0.49 and ease
    // into the chin below the tooth-bearing surface.
    const w = Math.max(0, Math.min(1, (-y - 0.49) / 0.12));
    const blend = w * w * (3 - 2 * w);
    d = smin(chin(x, y, z), lipSupport(x, y, z), 0.1) * (1 - blend) + d * blend;
    d = smax(d, y + 0.3, 0.03);
    d = smax(d, -inner(x, y, z), 0.04);
    d = smin(d, lowerLip(x, y, z), 0.04);
    return smax(d, 0.22 - z, 0.02);
  };
  const geometry = polygonize(sdf, {
    min: [-0.62, -0.9, 0.15], max: [0.62, -0.2, 1.06], cell, relax: 2, key: 'oni-jaw-3',
    ao: { attribute: 'aAO', dist: 0.08, strength: 1.4, floor: 0.2 }, curvature: { attribute: 'aCurv', radius: 0.03, gain: 1.2 }, attributes: PLAIN,
  });
  return { sdf, geometry };
}

// A gilt inlay: a flat, crowned ribbon laid on a sculpted surface and tapered to points, following
// the carving (each sample is dropped onto the field and lifted along its normal).
export function inlay(sdf, points, width, lift = 0.006) {
  const guide = [];
  for (const [x, y, z] of points) {
    const p = surfacePoint(sdf, x, y, z);
    if (p) guide.push(new THREE.Vector3(p.x, p.y, p.z));
  }
  if (guide.length < 2) return null;
  const curve = new THREE.CatmullRomCurve3(guide), n = Math.max(12, guide.length * 8);
  const pos = [], nor = [], uv = [], idx = [];
  const t = new THREE.Vector3(), side = new THREE.Vector3(), nn = new THREE.Vector3(), e = new THREE.Vector3();
  for (let i = 0; i <= n; i++) {
    const u = i / n, c = curve.getPoint(u);
    const p = surfacePoint(sdf, c.x, c.y, c.z) || { x: c.x, y: c.y, z: c.z, nx: 0, ny: 0, nz: 1 };
    curve.getTangent(u, t);
    nn.set(p.nx, p.ny, p.nz);
    side.crossVectors(nn, t).normalize();
    const w = width * (0.2 + 0.8 * Math.pow(Math.sin(Math.PI * u), 0.6));
    for (let k = -1; k <= 1; k++) {
      const h = lift + (k === 0 ? w * 0.45 : 0);
      pos.push(p.x + side.x * w * k + p.nx * h, p.y + side.y * w * k + p.ny * h, p.z + side.z * w * k + p.nz * h);
      e.copy(nn).addScaledVector(side, k * 0.7).normalize();
      nor.push(e.x, e.y, e.z);
      uv.push((k + 1) / 2, u);
    }
    if (i < n) {
      const a = i * 3;
      idx.push(a, a + 3, a + 1, a + 1, a + 3, a + 4, a + 1, a + 4, a + 2, a + 2, a + 4, a + 5);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

// An eyelid: a cap of a sphere a little larger than the eyeball, swung about the eye's x axis to
// blink. The upper lid hangs from the top pole, the lower one rises from the bottom pole.
export function lidGeometry(upper) {
  const g = upper ? new THREE.SphereGeometry(1.07, 28, 8, 0, Math.PI * 2, 0, 1.15)
    : new THREE.SphereGeometry(1.055, 28, 6, 0, Math.PI * 2, Math.PI - 1.0, 1.0);
  return g;
}
