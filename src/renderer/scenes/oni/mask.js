import * as THREE from 'three';
import { polygonize, surfacePoint, ellipsoid, roundCone, chain, smin, smax } from '../../core/sdf.js';

// The oni mask sculpted from signed-distance fields, in the head frame used by character.js:
// a furrowed, scowling face with heavy brows, deep angry eye sockets, a flared nose,
// carved cheek planes and nasolabial creases. The mouth region is left open for the rig's teeth,
// tongue, throat cavity and flame; the upper lip and the jaw are separate meshes so the visemes
// can still stretch them. Gold inlay lines are laid onto the sculpted surface.

const lipY = (x) => -0.13 - 0.07 * Math.min(1, (x / 0.46) ** 2);

// Rotate (x, y) about z around (cx, cy).
const roll = (fn, angle, cx, cy) => {
  const c = Math.cos(angle), s = Math.sin(angle);
  return (x, y, z) => {
    const dx = x - cx, dy = y - cy;
    return fn(cx + dx * c - dy * s, cy + dx * s + dy * c, z);
  };
};

export function maskFace() {
  const face = ellipsoid(0, 0.15, 0.35, 0.72, 0.66, 0.5);
  const forehead = ellipsoid(0, 0.48, 0.42, 0.6, 0.3, 0.42);
  const cheek = ellipsoid(0.46, 0.055, 0.58, 0.215, 0.175, 0.205);
  const bridge = roundCone(0, 0.44, 0.84, 0, 0.13, 0.96, 0.05, 0.085);
  const bulb = ellipsoid(0, 0.074, 0.952, 0.148, 0.095, 0.116);
  const ala = ellipsoid(0.142, 0.028, 0.919, 0.096, 0.069, 0.082);
  const nostril = roll(ellipsoid(0.102, -0.014, 0.991, 0.047, 0.023, 0.043), -0.18, 0.102, -0.014);
  const philtrum = roundCone(0.038, -0.018, 0.994, 0.054, -0.097, 1.016, 0.018, 0.021);
  const philtrumCut = roundCone(0, -0.025, 1.031, 0, -0.092, 1.045, 0.015, 0.01);
  const furrow = roundCone(0.05, 0.5, 0.84, 0.03, 0.67, 0.78, 0.022, 0.016);
  const fold = roundCone(0.2, 0.0, 0.92, 0.43, -0.2, 0.78, 0.022, 0.018);
  // Angry eye sockets: outer corners raised; deep enough to reveal the glowing irises behind.
  const socket = roll(ellipsoid(0.377, 0.33, 0.84, 0.22, 0.118, 0.17), 0.22, 0.377, 0.33);
  const back = (x, y, z) => 0.22 - z;
  const mouthCut = (x, y, z) => Math.max(y - lipY(x), Math.abs(x) - 0.5, -(z - 0.3), -(y + 0.95));
  const sdf = (x, y, z) => {
    const ax = Math.abs(x);
    let d = smin(face(x, y, z), forehead(x, y, z), 0.2);
    // A high cheekbone rolls into two shallow chisel planes. Keeping these cuts on
    // the cheek volume leaves the eye well and mouth/cavity boundary undisturbed.
    let c = smax(cheek(ax, y, z), (z - 0.788 + (ax - 0.42) * 0.46 - (y - 0.04) * 0.34) / 1.151, 0.024);
    c = smax(c, (z - 0.78 - (ax - 0.42) * 0.30 - (y - 0.04) * 0.17) / 1.058, 0.016);
    d = smin(d, c, 0.055);
    d = smin(d, bridge(x, y, z), 0.08);
    const noseTip = smax(bulb(x, y, z), (z - 1.053 - (y - 0.05) * 0.24) / 1.028, 0.014);
    d = smin(d, noseTip, 0.055);
    d = smin(d, ala(ax, y, z), 0.034);
    d = smin(d, philtrum(ax, y, z), 0.024);
    d = smin(d, furrow(ax, y, z), 0.04);
    d = smax(d, -fold(ax, y, z), 0.03);
    d = smax(d, -socket(ax, y, z), 0.03);
    d = smax(d, -nostril(ax, y, z), 0.015);
    d = smax(d, -philtrumCut(x, y, z), 0.009);
    d = smax(d, -mouthCut(x, y, z), 0.03);
    return smax(d, back(x, y, z), 0.02);
  };
  const geometry = polygonize(sdf, {
    min: [-0.82, -0.6, 0.15], max: [0.82, 0.86, 1.12], cell: 0.017, ao: { dist: 0.07, strength: 1.3, floor: 0.3 },
  });
  return { sdf, geometry };
}

// Heavy brow ridge for one side (s = -1 | 1); lives in its own group so it can lift when happy.
export function maskBrow(s) {
  const ridge = chain([[0.07, 0.474, 0.88], [0.28, 0.57, 0.851], [0.46, 0.615, 0.765], [0.635, 0.615, 0.647]], [0.055, 0.082, 0.053, 0.018], 12, 0.018);
  const sdf = (x, y, z) => {
    const ax = x * s;
    // A broad upper crest and a thin outer tip keep the scowl, while the angled
    // front and undercut catch light like carved lacquer instead of a padded tube.
    let d = ridge(ax, y, z);
    d = smax(d, (0.417 + ax * 0.235 - y) / 1.027, 0.012);
    return smax(d, (z - 0.946 + ax * 0.13 + Math.max(0, ax - 0.3) * 0.52) / 1.12, 0.013);
  };
  return polygonize(sdf, {
    min: s > 0 ? [0.0, 0.36, 0.55] : [-0.72, 0.36, 0.55], max: s > 0 ? [0.72, 0.72, 0.98] : [0.0, 0.72, 0.98],
    cell: 0.013, ao: { dist: 0.04 },
  });
}

// Snarling upper lip: a pinched central bow and fuller canine wings, with a shallow
// carved front. The lower contour retains the existing tooth and cavity seating.
export function maskUpperLip() {
  const lip = chain([[-0.48, -0.19, 0.78], [-0.31, -0.098, 0.89], [-0.145, -0.106, 0.98], [0, -0.135, 1.01], [0.145, -0.106, 0.98], [0.31, -0.098, 0.89], [0.48, -0.19, 0.78]],
    [0.034, 0.064, 0.048, 0.051, 0.048, 0.064, 0.034], 24, 0.02);
  const sdf = (x, y, z) => smax(lip(x, y, z), (z - 1.046 + x * x * 0.94) / 1.08, 0.009);
  return polygonize(sdf, { min: [-0.56, -0.28, 0.68], max: [0.56, -0.02, 1.09], cell: 0.013, ao: { dist: 0.04 } });
}

// Jaw: a strong chin and a rolled lower lip, open above the lip line for the teeth and tongue.
export function maskJaw() {
  const chin = ellipsoid(0, -0.52, 0.45, 0.55, 0.32, 0.46);
  const lipSupport = ellipsoid(0, -0.66, 0.78, 0.2, 0.13, 0.12);
  const chinBoss = ellipsoid(0, -0.6, 0.76, 0.27, 0.17, 0.115);
  const lowerLip = chain([[-0.5, -0.29, 0.73], [-0.28, -0.31, 0.9], [0, -0.33, 0.99], [0.28, -0.31, 0.9], [0.5, -0.29, 0.73]], [0.05, 0.055, 0.058, 0.055, 0.05], 20, 0.03);
  const inner = ellipsoid(0, -0.33, 0.55, 0.42, 0.1, 0.36);
  const sdf = (x, y, z) => {
    let d = smin(chin(x, y, z), chinBoss(x, y, z), 0.045);
    // Broad inclined chin face, chamfered sides and a level base. These planes
    // terminate below the lip, preserving the SDF sampled by the mouth floor.
    d = smax(d, (z - 0.902 - (y + 0.51) * 0.24 + Math.max(0, Math.abs(x) - 0.18) * 0.38) / 1.098, 0.023);
    d = smax(d, -0.787 - y, 0.032);
    // The cavity probes down into this upper shelf. Retain its original field
    // through y=-0.49, easing into the new chin below the tooth-bearing surface.
    const w = Math.max(0, Math.min(1, (-y - 0.49) / 0.12));
    const blend = w * w * (3 - 2 * w);
    d = smin(chin(x, y, z), lipSupport(x, y, z), 0.1) * (1 - blend) + d * blend;
    d = smax(d, y + 0.3, 0.03);
    d = smax(d, -inner(x, y, z), 0.04);
    d = smin(d, lowerLip(x, y, z), 0.04);
    return smax(d, 0.22 - z, 0.02);
  };
  const geometry = polygonize(sdf, { min: [-0.62, -0.9, 0.15], max: [0.62, -0.2, 1.06], cell: 0.0155, ao: { dist: 0.06, strength: 1.2 } });
  return { sdf, geometry };
}

// A tube laid on a sculpted surface: each control point is projected onto the field and lifted
// slightly along the normal, so inlays follow the carving instead of floating or sinking.
export function inlay(sdf, points, radius, lift = 0.008) {
  const pts = [];
  for (const [x, y, z] of points) {
    const p = surfacePoint(sdf, x, y, z);
    if (p) pts.push(new THREE.Vector3(p.x + p.nx * lift, p.y + p.ny * lift, p.z + p.nz * lift));
  }
  if (pts.length < 2) return null;
  return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), Math.max(16, pts.length * 8), radius, 6, false);
}
