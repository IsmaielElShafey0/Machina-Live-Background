import * as THREE from 'three';
import { heightToNormal } from '../../core/textures.js';
import { PAINT, paintUv, torsoUv } from './anatomy.js';

// Everything painted by hand: the royal icing on the skull, the embroidery of the charro jacket,
// cut paper, tin, tiles and the flower sprites. All of it is drawn with canvas paths in code.
//
// The icing and the embroidery are "designs": lists of strokes and fills that are drawn four
// times, as colour, as height (piped icing and thread stand proud of the surface; it becomes a
// normal map), as surface (clear coat in R, roughness in G, metalness in B: gold leaf, metal thread, matt hollows) and as glow
// (what flashes with the kick). Only colour and glow depend on the palette.

const TAU = Math.PI * 2;
const FIXED = { ink: '#2b1236', gold: '#e8b552', silver: '#ddd6c8', white: '#fff4e2', dark: '#140a16', leaf: '#3d9d62', pleat: '#a89a84', shirt: '#cdbfa6' };

function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return [c, c.getContext('2d')];
}
function texture(c, srgb = true, anisotropy = 8) {
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = anisotropy;
  return t;
}

const ellipse = (cx, cy, rx, ry, rot = 0, n = 18) => {
  const c = Math.cos(rot), s = Math.sin(rot), pts = [];
  for (let i = 0; i < n; i++) { const a = (i / n) * TAU, x = Math.cos(a) * rx, y = Math.sin(a) * ry; pts.push([cx + x * c - y * s, cy + x * s + y * c]); }
  return pts;
};
const bezier = (a, b, c, d, n = 22) => {
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n, u = 1 - t, k0 = u * u * u, k1 = 3 * u * u * t, k2 = 3 * u * t * t, k3 = t * t * t;
    pts.push([a[0] * k0 + b[0] * k1 + c[0] * k2 + d[0] * k3, a[1] * k0 + b[1] * k1 + c[1] * k2 + d[1] * k3]);
  }
  return pts;
};
const spline = (points, n = 40) => new THREE.CatmullRomCurve3(points.map(([x, y]) => new THREE.Vector3(x, y, 0))).getPoints(n).map((p) => [p.x, p.y]);

class Design {
  // map: design coordinates → canvas pixels; unit: pixels per design unit (stroke widths)
  constructor(map, unit) { this.map = map; this.unit = unit; this.ops = []; }
  fill(points, role, o = {}) { this.ops.push({ pts: points.map(this.map), role, raise: 0.7, glow: 0, metal: 0, rough: 0.34, ...o }); }
  line(points, width, role, o = {}) { this.ops.push({ pts: points.map(this.map), role, width: Math.max(1.5, width * this.unit), raise: 1, glow: 0, metal: 0, rough: 0.34, ...o }); }
  dot(x, y, r, role, o = {}) { this.fill(ellipse(x, y, r, r, 0, 12), role, { raise: 1, ...o }); }
  // Five round petals and a centre: the small embroidered flower used everywhere.
  flower(x, y, r, role, centre, o = {}) {
    for (let i = 0; i < 5; i++) { const a = (i / 5) * TAU + 0.3; this.dot(x + Math.cos(a) * r, y + Math.sin(a) * r, r * 0.62, role, o); }
    this.dot(x, y, r * 0.5, centre, { metal: centre === 'gold' ? 1 : 0, rough: 0.3 });
  }
  // style(op) → { color, alpha } or null to skip; k scales the drawing for a smaller canvas
  paint(g, style, k = 1, widen = 1) {
    g.lineCap = g.lineJoin = 'round';
    for (const op of this.ops) {
      const s = style(op);
      if (!s) continue;
      g.beginPath();
      for (let i = 0; i < op.pts.length; i++) { const p = op.pts[i]; if (i) g.lineTo(p[0] * k, p[1] * k); else g.moveTo(p[0] * k, p[1] * k); }
      g.globalAlpha = s.alpha ?? 1;
      if (op.width) {
        if (op.closed) g.closePath();
        g.strokeStyle = s.color; g.lineWidth = op.width * k * widen; g.stroke();
      } else { g.closePath(); g.fillStyle = s.color; g.fill(); }
    }
    g.globalAlpha = 1;
  }
}

// The maps a design becomes. `base(g, palette, w, h)` paints the ground under the strokes.
function designMaps(design, w, h, { base, rough = 0.44, relief = 1.4 }) {
  const [colour, gc] = canvas(w, h), [height, gh] = canvas(w, h);
  const [surface, gs] = canvas(w >> 1, h >> 1), [glow, gg] = canvas(w >> 1, h >> 1);
  // Height: a soft skirt under each stroke and a narrower crest on top give it a domed section.
  gh.fillStyle = '#000'; gh.fillRect(0, 0, w, h);
  gh.shadowColor = '#fff'; gh.shadowBlur = Math.max(2, w / 600);
  design.paint(gh, (op) => (op.raise > 0 ? { color: '#fff', alpha: op.raise * 0.55 } : null));
  gh.shadowBlur = 0;
  design.paint(gh, (op) => (op.raise > 0 && op.width ? { color: '#fff', alpha: op.raise * 0.6 } : null), 1, 0.5);
  gs.fillStyle = `rgb(255,${Math.round(rough * 255)},0)`; gs.fillRect(0, 0, w >> 1, h >> 1);
  design.paint(gs, (op) => ({ color: `rgb(${Math.round((op.coat ?? 1) * 255)},${Math.round(op.rough * 255)},${Math.round(op.metal * 255)})` }), 0.5);
  const maps = {
    map: texture(colour), normalMap: heightToNormal(height, { strength: relief }), surfaceMap: texture(surface, false), emissiveMap: texture(glow),
    update(p) {
      const role = (r) => p[r] || FIXED[r] || p.extra?.[r] || '#ffffff';
      gc.globalAlpha = 1;
      base(gc, p, w, h);
      design.paint(gc, (op) => ({ color: role(op.role) }));
      gg.fillStyle = '#000'; gg.fillRect(0, 0, w >> 1, h >> 1);
      design.paint(gg, (op) => (op.glow > 0 ? { color: role(op.role), alpha: op.glow } : null), 0.5);
      maps.map.needsUpdate = maps.emissiveMap.needsUpdate = true;
    },
  };
  maps.normalMap.anisotropy = 8;
  return maps;
}

// ------------------------------------------------------------------ the sugar skull's icing

// frontZ(x, y): the sculpt's surface as seen from the front (anatomy.js frontGrid). Points are face
// coordinates [x, y]; a third element marks [angle, y] given straight in the wrapped projection
// (the temples, which face sideways).
export function faceIcing(frontZ, quality = {}) {
  const k = quality.textureScale ?? 1, W = Math.round((2048 * k) / 4) * 4, H = Math.round((1536 * k) / 4) * 4;
  const P = ([x, y, wrapped]) => {
    const uv = wrapped ? [0.5 + x / (2 * PAINT.span), (y - PAINT.y0) / PAINT.height] : paintUv(x, y, frontZ(x, y));
    return [uv[0] * W, (1 - uv[1]) * H];
  };
  const d = new Design(P, H / PAINT.height);
  const gold = { metal: 1, rough: 0.28 };
  for (const s of [-1, 1]) {
    const cx = s * 0.39, cy = 0.35;
    // Scalloped petals round the orbit, shorter towards the nose so the two rings do not collide.
    for (let i = 0; i < 14; i++) {
      const a = ((i + 0.5) / 14) * TAU, f = 1 - 0.42 * Math.max(0, -s * Math.cos(a)), r = 0.3 + 0.075 * f;
      d.fill(ellipse(cx + Math.cos(a) * r, cy + Math.sin(a) * r * 0.97, 0.05 * (0.6 + 0.4 * f), 0.098 * f, a - Math.PI / 2), i % 2 ? 'secondary' : 'primary', { glow: 0.55 });
      d.fill(ellipse(cx + Math.cos(a) * (r - 0.012), cy + Math.sin(a) * (r - 0.012), 0.016, 0.046 * f, a - Math.PI / 2), 'white', { raise: 1 });
      if (f > 0.85) d.dot(cx + Math.cos(a + TAU / 28) * 0.475, cy + Math.sin(a + TAU / 28) * 0.46, 0.013, 'accent', { glow: 0.9 });
    }
    d.fill(ellipse(cx, cy, 0.264, 0.25, 0, 36), 'dark', { raise: 0, rough: 0.9, coat: 0.1 });
    d.line(ellipse(cx, cy, 0.3, 0.287, 0, 44), 0.02, 'ink', { closed: true, raise: 0.6 });
    // Cheek arabesque with a gold echo, a row of pearls and a flower on the cheekbone.
    d.line([...bezier([s * 0.47, -0.17], [s * 0.72, -0.35], [s * 0.9, -0.03], [s * 0.69, 0.0]), ...bezier([s * 0.69, 0.0], [s * 0.57, -0.005], [s * 0.6, -0.15], [s * 0.705, -0.115], 12)], 0.024, 'secondary', { glow: 0.6 });
    d.line(bezier([s * 0.45, -0.215], [s * 0.6, -0.33], [s * 0.8, -0.26], [s * 0.83, -0.11]), 0.011, 'gold', gold);
    for (let i = 0; i < 6; i++) d.dot(s * (0.3 + i * 0.045), -0.215 - Math.sin(i * 0.6) * 0.03, 0.011, i % 2 ? 'accent' : 'white', { glow: i % 2 ? 0.8 : 0 });
    d.flower(s * 0.635, -0.055, 0.03, 'accent', 'gold', { glow: 0.8 });
    // Forehead vine curling over the brow, with leaves and gold seeds.
    d.line([...bezier([s * 0.1, 0.75], [s * 0.2, 1.0], [s * 0.5, 1.01], [s * 0.5, 0.87]), ...bezier([s * 0.5, 0.87], [s * 0.5, 0.79], [s * 0.38, 0.8], [s * 0.405, 0.875], 12)], 0.021, 'secondary', { glow: 0.6 });
    d.fill(ellipse(s * 0.25, 0.925, 0.021, 0.05, -s * 0.9), 'leaf');
    d.fill(ellipse(s * 0.37, 0.975, 0.019, 0.045, -s * 1.3), 'leaf');
    for (const [x, y, r] of [[0.6, 0.83, 0.016], [0.66, 0.74, 0.013], [0.2, 0.69, 0.012]]) d.dot(s * x, y, r, 'gold', gold);
    // The temples face sideways: a spiral and three pearls, drawn straight in the wrapped projection.
    const spiral = [];
    for (let i = 0; i < 30; i++) { const a = i * 0.34, r = 0.02 + i * 0.0048; spiral.push([s * (1.2 + (Math.cos(a) * r) / 0.85), 0.4 + Math.sin(a) * r, true]); }
    d.line(spiral, 0.019, 'primary', { glow: 0.55 });
    for (const [a, y] of [[1.42, 0.62], [1.47, 0.48], [1.42, 0.2]]) d.fill(ellipse(a, y, 0.02, 0.017, 0, 10).map(([x, v]) => [s * x, v, true]), 'accent', { raise: 1, glow: 0.8 });
    // Chin scrolls on the mandible.
    d.line(bezier([s * 0.1, -0.705], [s * 0.2, -0.735], [s * 0.33, -0.685], [s * 0.42, -0.6]), 0.017, 'accent', { glow: 0.75 });
    for (let i = 0; i < 4; i++) d.dot(s * (0.17 + i * 0.075), -0.625 + i * 0.014, 0.011, 'gold', gold);
    // Tooth roots: short piped strokes over each of the front teeth.
    for (const x of [0.052, 0.148, 0.235, 0.318]) d.line([[s * x, -0.195], [s * x, -0.238]], 0.011, 'ink', { raise: 0.35 });
  }
  // Forehead blossom, pearls down the bridge of the nose, the black nose, a marigold on the chin.
  for (let i = 0; i < 8; i++) { const a = (i / 8) * TAU; d.fill(ellipse(Math.sin(a) * 0.1, 0.83 + Math.cos(a) * 0.1, 0.034, 0.075, -a), i % 2 ? 'accent' : 'secondary', { glow: 0.6 }); }
  d.dot(0, 0.83, 0.044, 'gold', gold);
  d.dot(0, 0.53, 0.02, 'accent', { glow: 0.85 }); d.dot(0, 0.46, 0.014, 'gold', gold); d.dot(0, 0.405, 0.011, 'accent', { glow: 0.85 });
  const nose = [];
  for (let i = 0; i < 32; i++) { const t = (i / 32) * TAU, hx = 16 * Math.sin(t) ** 3, hy = 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t); nose.push([hx * 0.0086, 0.035 - hy * 0.0082]); }
  d.fill(nose, 'dark', { raise: 0, rough: 0.9, coat: 0.1 });
  for (let i = 0; i < 6; i++) { const a = (i / 6) * TAU; d.fill(ellipse(Math.sin(a) * 0.052, -0.668 + Math.cos(a) * 0.048, 0.023, 0.044, -a), 'primary', { glow: 0.6 }); }
  d.dot(0, -0.668, 0.021, 'gold', gold);

  return designMaps(d, W, H, {
    rough: 0.44,
    base(g, p, w, h) {
      // Sugar: ivory, a little cooler on the crown and warmer on the jaw, with airbrushed blush.
      const coat = g.createLinearGradient(0, 0, 0, h);
      coat.addColorStop(0, '#ece3df'); coat.addColorStop(0.45, '#f3e7d3'); coat.addColorStop(1, '#f5e0c0');
      g.fillStyle = coat; g.fillRect(0, 0, w, h);
      const unit = h / PAINT.height;
      for (const [x, y, r, a] of [[0.39, 0.35, 0.56, 0.2], [-0.39, 0.35, 0.56, 0.2], [0.62, -0.1, 0.28, 0.26], [-0.62, -0.1, 0.28, 0.26], [0, -0.66, 0.22, 0.14]]) {
        const [px, py] = P([x, y]), blush = g.createRadialGradient(px, py, 0, px, py, r * unit);
        blush.addColorStop(0, p.secondary); blush.addColorStop(1, 'rgba(0,0,0,0)');
        g.globalAlpha = a; g.fillStyle = blush; g.fillRect(px - r * unit, py - r * unit, 2 * r * unit, 2 * r * unit);
      }
      g.globalAlpha = 1;
    },
  });
}

// ------------------------------------------------------------------ the charro jacket

export function jacketEmbroidery(quality = {}) {
  const k = quality.textureScale ?? 1, W = Math.round((2048 * k) / 4) * 4, H = Math.round((1280 * k) / 4) * 4;
  const P = ([x, y]) => { const uv = torsoUv(x, y); return [uv[0] * W, (1 - uv[1]) * H]; };
  const d = new Design(P, H / 2.65);
  const gold = { metal: 1, rough: 0.34, glow: 0.3 }, silver = { metal: 1, rough: 0.3 }, thread = { rough: 0.62, glow: 0.5 };
  // Shirt front with pleats, under the bow and the corazón.
  d.fill([[-0.17, 0.98], [0.17, 0.98], [0.035, -0.88], [-0.035, -0.88]], 'shirt', { raise: 0.25, rough: 0.72 });
  for (const x of [-0.1, -0.05, 0.05, 0.1]) d.line([[x, 0.9], [x * 0.3, -0.7]], 0.008, 'pleat', { raise: 0.5, rough: 0.72 });
  for (const s of [-1, 1]) {
    // Satin lapel with gold piping and a row of silver beads.
    const edge = spline([[s * 0.19, 0.92], [s * 0.21, 0.85], [s * 0.56, 0.47], [s * 0.5, 0], [s * 0.3, -0.5], [s * 0.08, -0.9]]);
    d.fill([[s * 0.17, 0.98], ...edge, [s * 0.035, -0.88]], 'satin', { raise: 0.4, rough: 0.44 });
    d.line(edge, 0.028, 'gold', gold);
    d.line([[s * 0.17, 0.9], [s * 0.035, -0.86]], 0.013, 'gold', gold);
    for (let i = 0; i < 7; i++) { const e = edge[5 + i * 5]; d.dot(e[0] * 0.62 + s * 0.035, e[1], 0.017, 'silver', silver); }
    // A marigold rosette on each breast: thread petals round a gold boss, ringed in gold.
    const rx = s * 0.74, ry = -0.14;
    d.line(ellipse(rx, ry, 0.27, 0.27, 0, 40), 0.012, 'gold', { ...gold, closed: true });
    for (let i = 0; i < 12; i++) { const a = (i / 12) * TAU; d.fill(ellipse(rx + Math.cos(a) * 0.16, ry + Math.sin(a) * 0.16, 0.043, 0.09, a - Math.PI / 2), i % 2 ? 'secondary' : 'primary', thread); }
    for (let i = 0; i < 8; i++) { const a = ((i + 0.5) / 8) * TAU; d.fill(ellipse(rx + Math.cos(a) * 0.075, ry + Math.sin(a) * 0.075, 0.03, 0.05, a - Math.PI / 2), 'accent', thread); }
    d.dot(rx, ry, 0.045, 'gold', gold);
    // Vines climbing to the shoulder and down to the hem, with leaves and small flowers.
    const up = [...bezier([rx, ry + 0.27], [s * 0.78, 0.36], [s * 1.02, 0.5], [s * 1.2, 0.36]), ...bezier([s * 1.2, 0.36], [s * 1.28, 0.28], [s * 1.16, 0.2], [s * 1.12, 0.3], 12)];
    const down = [...bezier([rx, ry - 0.27], [s * 0.76, -0.7], [s * 0.6, -0.86], [s * 0.5, -1.12]), ...bezier([s * 0.5, -1.12], [s * 0.44, -1.25], [s * 0.6, -1.26], [s * 0.6, -1.16], 12)];
    const out = bezier([rx + s * 0.27, ry], [s * 1.12, -0.2], [s * 1.2, -0.5], [s * 1.1, -0.74]);
    for (const vine of [up, down, out]) {
      d.line(vine, 0.016, 'gold', gold);
      for (const i of [6, 13, 19]) { const p = vine[i], q = vine[i + 1], a = Math.atan2(q[1] - p[1], q[0] - p[0]); d.fill(ellipse(p[0] - Math.sin(a) * 0.04, p[1] + Math.cos(a) * 0.04, 0.022, 0.052, a + 0.5), 'leaf', { rough: 0.62, glow: 0.3 }); }
    }
    d.flower(s * 1.1, -0.74, 0.032, 'secondary', 'gold', thread);
    d.flower(s * 1.26, 0.06, 0.03, 'accent', 'gold', thread);
    d.flower(s * 0.44, -0.62, 0.026, 'accent', 'gold', thread);
    // Scallops and a braid along the shoulder seam, braid and conchos down the sleeve.
    const seam = (x) => 0.64 - (x - 0.75) * 0.2;
    d.line([[s * 0.72, seam(0.72)], [s * 1.6, seam(1.6)]], 0.018, 'gold', gold);
    for (let i = 0; i < 7; i++) { const x = 0.8 + i * 0.125, arc = []; for (let j = 0; j <= 10; j++) { const a = Math.PI + (j / 10) * Math.PI; arc.push([s * (x + Math.cos(a) * 0.058), seam(x) - 0.012 + Math.sin(a) * 0.07]); } d.line(arc, 0.012, i % 2 ? 'accent' : 'secondary', thread); }
    d.line([[s * 1.51, 0.4], [s * 1.61, -1.6]], 0.02, 'gold', gold);
    d.line([[s * 1.73, 0.3], [s * 1.83, -1.6]], 0.012, 'gold', gold);
    for (let i = 0; i < 7; i++) { const y = 0.1 - i * 0.24, x = s * (1.62 - (y - 0.3) * 0.053); d.dot(x, y, 0.052, 'silver', silver); d.dot(x, y, 0.02, 'primary', thread); }
  }
  return designMaps(d, W, H, {
    rough: 0.94, relief: 1.6,
    base(g, p, w, h) {
      const nap = g.createLinearGradient(0, 0, 0, h);
      nap.addColorStop(0, p.extra.velvetLight); nap.addColorStop(1, p.extra.velvet);
      g.fillStyle = nap; g.fillRect(0, 0, w, h);
    },
  });
}

// ------------------------------------------------------------------ cut paper, tin, tiles, sprites

// Four papel picado sheets in a 2 × 2 atlas: white is paper, black is cut away.
export function papelPicado(quality = {}) {
  const S = Math.round(512 * (quality.textureScale ?? 1)), [c, g] = canvas(S * 2, S * 2);
  g.fillStyle = '#000'; g.fillRect(0, 0, S * 2, S * 2);
  const hole = (x, y, rx, ry = rx, a = 0) => { g.beginPath(); g.ellipse(x, y, rx, ry, a, 0, TAU); g.fill(); };
  const motifs = [
    () => { // rosette
      hole(256, 236, 30);
      for (let i = 0; i < 8; i++) { const a = (i / 8) * TAU; hole(256 + Math.cos(a) * 78, 236 + Math.sin(a) * 78, 40, 17, a); hole(256 + Math.cos(a + 0.39) * 138, 236 + Math.sin(a + 0.39) * 138, 15, 10, a); }
    },
    () => { // calavera
      g.beginPath(); g.ellipse(256, 215, 104, 96, 0, 0, TAU); g.rect(196, 286, 120, 62); g.fill();
      g.fillStyle = '#fff'; hole(214, 214, 28, 31); hole(298, 214, 28, 31); hole(256, 262, 10, 15);
      for (let i = 0; i < 5; i++) g.fillRect(205 + i * 22, 300, 12, 40);
      g.fillStyle = '#000';
      for (let i = 0; i < 10; i++) { const a = (i / 10) * TAU; hole(256 + Math.cos(a) * 150, 228 + Math.sin(a) * 150, 13, 9, a); }
    },
    () => { // corazón with rays
      g.beginPath(); g.moveTo(256, 318);
      g.bezierCurveTo(150, 250, 150, 150, 210, 150); g.bezierCurveTo(240, 150, 256, 172, 256, 192);
      g.bezierCurveTo(256, 172, 272, 150, 302, 150); g.bezierCurveTo(362, 150, 362, 250, 256, 318); g.fill();
      for (let i = 0; i < 14; i++) { const a = (i / 14) * TAU; hole(256 + Math.cos(a) * 152, 232 + Math.sin(a) * 148, 24, 7, a); }
    },
    () => { // sun
      hole(256, 236, 44);
      for (let i = 0; i < 12; i++) { const a = (i / 12) * TAU; g.beginPath(); g.moveTo(256 + Math.cos(a - 0.12) * 62, 236 + Math.sin(a - 0.12) * 62); g.lineTo(256 + Math.cos(a) * (i % 2 ? 128 : 160), 236 + Math.sin(a) * (i % 2 ? 128 : 160)); g.lineTo(256 + Math.cos(a + 0.12) * 62, 236 + Math.sin(a + 0.12) * 62); g.fill(); }
    },
  ];
  motifs.forEach((motif, i) => {
    g.save();
    g.translate((i % 2) * S, Math.floor(i / 2) * S); g.scale(S / 512, S / 512);
    // The sheet: straight top, scalloped bottom edge, punched borders.
    g.fillStyle = '#fff'; g.beginPath(); g.moveTo(14, 10); g.lineTo(498, 10); g.lineTo(498, 452);
    for (let k = 5; k >= 0; k--) g.quadraticCurveTo(14 + k * 80.7 + 40, 512, 14 + k * 80.7, 452);
    g.closePath(); g.fill();
    g.fillStyle = '#000';
    for (let x = 44; x <= 470; x += 30.4) { hole(x, 42, 7, 8); hole(x, 432, 6, 7); }
    for (let y = 72; y < 420; y += 30) { hole(40, y, 7); hole(472, y, 7); }
    for (const x of [130, 256, 382]) { g.beginPath(); g.moveTo(x, 372); g.lineTo(x + 14, 394); g.lineTo(x, 416); g.lineTo(x - 14, 394); g.fill(); }
    motif();
    g.restore();
  });
  const t = texture(c, false, 4);
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

// Punched tin for the retablo's sunburst: a tiling height map of stamped dots and rules, as a normal map.
export function tinNormal() {
  const [c, g] = canvas(256, 256);
  g.fillStyle = '#808080'; g.fillRect(0, 0, 256, 256);
  g.fillStyle = '#fff';
  for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) { g.beginPath(); g.arc(32 + i * 64 + (j % 2) * 32, 32 + j * 64, 9, 0, TAU); g.fill(); }
  g.strokeStyle = '#303030'; g.lineWidth = 3;
  for (let j = 0; j <= 4; j++) { g.beginPath(); g.moveTo(0, j * 64); g.lineTo(256, j * 64); g.stroke(); }
  const height = texture(c, false);
  height.wrapS = height.wrapT = THREE.RepeatWrapping;
  return heightToNormal(height, { strength: 1.2 });
}

// Talavera: cobalt and ochre on cream, as a band for jars (tile = false) or a square tile.
export function talavera(tile = false) {
  const [c, g] = canvas(tile ? 256 : 512, 256);
  g.fillStyle = '#efe6d2'; g.fillRect(0, 0, c.width, 256);
  g.strokeStyle = g.fillStyle = '#1f3d9a';
  const bloom = (x, y, r) => {
    for (let k = 0; k < 8; k++) { const a = (k / 8) * TAU; g.beginPath(); g.ellipse(x + Math.cos(a) * r, y + Math.sin(a) * r, r * 0.62, r * 0.33, a, 0, TAU); g.fill(); }
    g.fillStyle = '#e8a23a'; g.beginPath(); g.arc(x, y, r * 0.45, 0, TAU); g.fill(); g.fillStyle = '#1f3d9a';
  };
  if (tile) {
    g.lineWidth = 10; g.strokeRect(5, 5, 246, 246);
    bloom(128, 128, 46);
    for (const [x, y] of [[40, 40], [216, 40], [40, 216], [216, 216]]) { g.beginPath(); g.arc(x, y, 16, 0, TAU); g.fill(); }
    g.fillStyle = '#e8a23a'; for (const [x, y] of [[128, 30], [128, 226], [30, 128], [226, 128]]) { g.beginPath(); g.arc(x, y, 9, 0, TAU); g.fill(); }
  } else {
    for (const y of [18, 34, 210, 228]) { g.lineWidth = y % 2 ? 3 : 6; g.beginPath(); g.moveTo(0, y); g.lineTo(512, y); g.stroke(); }
    for (let i = 0; i < 8; i++) { bloom(32 + i * 64, 122, 18); g.beginPath(); g.arc(64 + i * 64, 70, 6, 0, TAU); g.fill(); g.beginPath(); g.arc(64 + i * 64, 176, 6, 0, TAU); g.fill(); }
  }
  const t = texture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

// Pierced star pattern of the tin lanterns.
export function lanternStars() {
  const [c, g] = canvas(256, 384);
  g.fillStyle = '#000'; g.fillRect(0, 0, 256, 384);
  g.fillStyle = '#fff';
  const star = (x, y, r) => { g.beginPath(); for (let i = 0; i < 16; i++) { const a = (i / 16) * TAU, rr = i % 2 ? r * 0.45 : r; if (i) g.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr); else g.moveTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr); } g.fill(); };
  star(128, 160, 66);
  for (const [x, y] of [[48, 48], [208, 48], [48, 300], [208, 300], [128, 320], [128, 40]]) star(x, y, 18);
  for (let i = 0; i < 18; i++) { g.beginPath(); g.arc(20 + (i % 6) * 43.2, 240 + Math.floor(i / 6) * 20, 5, 0, TAU); g.fill(); }
  return texture(c);
}

// Flower sprites in a 2 × 2 atlas, drawn in greys so each instance can be tinted: a marigold
// pompom, a rose, a sprig of leaves and a soft lens disc (for what is out of focus near the camera).
// Cells are addressed in uv space: [0, 1] marigold, [1, 1] rose, [0, 0] leaves, [1, 0] disc.
export function flowerSprites(quality = {}) {
  const S = Math.round(256 * Math.max(0.5, quality.textureScale ?? 1)), [c, g] = canvas(S * 2, S * 2), u = S / 256;
  const lobes = (cx, cy, rings, base, step, lobe) => {
    for (let k = rings; k >= 1; k--) {
      const n = base + k * step, R = (k / rings) * 96 * u, r = (lobe + k * 2.2) * u, grey = 120 + Math.round(120 * (k / rings));
      for (let i = 0; i < n; i++) {
        const a = ((i + (k % 2) * 0.5) / n) * TAU;
        g.beginPath(); g.arc(cx + Math.cos(a) * R, cy + Math.sin(a) * R, r, 0, TAU);
        g.fillStyle = `rgb(${grey},${grey},${grey})`; g.fill();
        g.strokeStyle = 'rgba(0,0,0,0.42)'; g.lineWidth = 2.2 * u; g.stroke();
      }
    }
    g.beginPath(); g.arc(cx, cy, 13 * u, 0, TAU); g.fillStyle = '#6a6a6a'; g.fill();
  };
  lobes(S * 0.5, S * 0.5, 5, 5, 4, 15);            // marigold: many small ruffled petals
  lobes(S * 1.5, S * 0.5, 3, 3, 3, 30);            // rose: a few broad ones
  for (let i = 0; i < 7; i++) {                    // leaves
    const a = (i / 7) * TAU + 0.2;
    g.save(); g.translate(S * 0.5 + Math.cos(a) * 62 * u, S * 1.5 + Math.sin(a) * 62 * u); g.rotate(a);
    g.beginPath(); g.ellipse(0, 0, 54 * u, 21 * u, 0, 0, TAU); g.fillStyle = i % 2 ? '#bdbdbd' : '#8f8f8f'; g.fill();
    g.strokeStyle = 'rgba(0,0,0,0.35)'; g.lineWidth = 2.5 * u; g.beginPath(); g.moveTo(-50 * u, 0); g.lineTo(50 * u, 0); g.stroke();
    g.restore();
  }
  const disc = g.createRadialGradient(S * 1.5, S * 1.5, 0, S * 1.5, S * 1.5, 118 * u);
  disc.addColorStop(0, 'rgba(150,150,150,0.78)'); disc.addColorStop(0.72, 'rgba(190,190,190,0.8)'); disc.addColorStop(0.9, 'rgba(255,255,255,0.86)'); disc.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = disc; g.fillRect(S, S, S, S);
  return texture(c, true, 4);
}
