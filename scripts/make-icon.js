// Renders the Machina logo: one white line on black that writes a looped "M", sweeps up the right
// side and spirals into a gear on top, ending in the gear's hub. Writes
//   assets/icon.png  256 px, window icon
//   assets/icon.ico  16–256 px; the small sizes get a bolder line so the tray icon stays readable
//   assets/logo.svg  the white mark alone (settings window header, store pages)
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ASSETS = path.join(__dirname, '..', 'assets');

// ---------------------------------------------------------------- the mark (drawing units, y down)

const LINE = 40; // line width
const GEAR = { x: 612, y: 108, r: 106, tooth: 54, depth: 34, hub: 33 };
const DOT = { x: 388, y: 210, r: 22 };
const deg = (a) => (a * Math.PI) / 180;
const onGear = (a, r) => [GEAR.x + r * Math.cos(deg(a)), GEAR.y + r * Math.sin(deg(a))];

// Points the line passes through; a Catmull-Rom curve smooths them.
function linePoints() {
  const pts = [[218, 492], [230, 430], [264, 364], [314, 318]];
  // Each arch comes down its right leg, curls back into a loop and rises across the leg to the next one.
  const arch = [[0, 0], [44, 18], [64, 70], [66, 132], [54, 194], [14, 238], [-28, 230], [-42, 190]];
  const rise = [[-20, 148], [28, 116], [110, 60], [150, 18]];
  for (let k = 0; k < 3; k++) {
    const x0 = 370 + 185 * k;
    for (const [x, y] of arch) pts.push([x0 + x, 300 + y]);
    if (k < 2) for (const [x, y] of rise) pts.push([x0 + x, 300 + y]);
  }
  // Out of the last loop along the baseline, up the right side and over the gear's shoulder...
  pts.push([722, 463], [755, 452], [790, 463], [832, 478], [872, 460], [914, 418], [942, 356], [948, 290], [930, 226]);
  for (const [a, r] of [[4, 282], [-8, 244], [-18, 206], [-27, 172]]) pts.push(onGear(a, r));
  // ...then down through the missing tooth and curling into the hub, where the line ends.
  pts.push(onGear(-32, 138), [GEAR.x + 90, GEAR.y - 50], [GEAR.x + 68, GEAR.y - 20], [GEAR.x + 40, GEAR.y - 4], [GEAR.x + 16, GEAR.y + 1], [GEAR.x, GEAR.y]);
  return pts;
}

// Teeth every 45°, leaving out the one where the line comes in.
const TEETH = [0, 45, 90, 135, 180, 225, 270];

// Uniform Catmull-Rom through the points as cubic Bézier segments [p0, c1, c2, p1].
function bezierSegments(pts) {
  const at = (i) => pts[Math.max(0, Math.min(pts.length - 1, i))];
  const segs = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    segs.push([b, [b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6], [c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6], c]);
  }
  return segs;
}

function sampleBezier([p0, c1, c2, p1], steps = 20) {
  const out = [];
  for (let k = 0; k <= steps; k++) {
    const t = k / steps, u = 1 - t;
    const w0 = u * u * u, w1 = 3 * u * u * t, w2 = 3 * u * t * t, w3 = t * t * t;
    out.push([w0 * p0[0] + w1 * c1[0] + w2 * c2[0] + w3 * p1[0], w0 * p0[1] + w1 * c1[1] + w2 * c2[1] + w3 * p1[1]]);
  }
  return out;
}

const CURVES = [bezierSegments(linePoints())];

// The curves as polylines, one chunk per Bézier segment with a bounding box to skip far chunks.
const CHUNKS = CURVES.flat().map((seg) => {
  const pts = sampleBezier(seg);
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  return { pts, x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
});

// Tray-sized icons can't show the loops: they keep the gear, whole, with the line's curl inside it.
const GEAR_CHUNKS = CHUNKS.filter((c) => c.pts.every(([x, y]) => Math.hypot(x - GEAR.x, y - GEAR.y) <= GEAR.r));

function lineDistance(x, y, chunks) {
  let best = Infinity; // squared
  for (const c of chunks) {
    const bx = Math.max(c.x0 - x, 0, x - c.x1), by = Math.max(c.y0 - y, 0, y - c.y1);
    if (bx * bx + by * by >= best) continue;
    const pts = c.pts;
    for (let i = 1; i < pts.length; i++) {
      const ax = pts[i - 1][0], ay = pts[i - 1][1];
      const vx = pts[i][0] - ax, vy = pts[i][1] - ay;
      const t = Math.max(0, Math.min(1, ((x - ax) * vx + (y - ay) * vy) / (vx * vx + vy * vy || 1)));
      const ex = x - ax - t * vx, ey = y - ay - t * vy;
      best = Math.min(best, ex * ex + ey * ey);
    }
  }
  return Math.sqrt(best);
}

// Signed distance (drawing units) from a point to the mark, or to the gear alone; negative inside.
function markDistance(x, y, gearOnly = false) {
  let d = lineDistance(x, y, gearOnly ? GEAR_CHUNKS : CHUNKS) - LINE / 2;
  const gx = x - GEAR.x, gy = y - GEAR.y, gr = Math.hypot(gx, gy);
  d = Math.min(d, Math.abs(gr - GEAR.r) - LINE / 2, gr - GEAR.hub);
  if (!gearOnly) d = Math.min(d, Math.hypot(x - DOT.x, y - DOT.y) - DOT.r);
  for (const a of gearOnly ? [...TEETH, 315] : TEETH) {
    // Tooth as a rounded box in the gear's frame: radial from the rim's middle out to the tip.
    const c = Math.cos(deg(a)), s = Math.sin(deg(a));
    const u = gx * c + gy * s - (GEAR.r + LINE / 2 + GEAR.depth / 2) + LINE / 4;
    const v = -gx * s + gy * c;
    d = Math.min(d, roundedBox(u, v, GEAR.depth / 2 + LINE / 4, GEAR.tooth / 2, 7));
  }
  return d;
}

function roundedBox(x, y, hx, hy, r) {
  const qx = Math.abs(x) - hx + r, qy = Math.abs(y) - hy + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

// Bounds in drawing units, sampled.
function bounds(gearOnly) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let y = -80; y <= 620; y += 2) {
    for (let x = 150; x <= 1060; x += 2) {
      if (markDistance(x, y, gearOnly) <= 0) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    }
  }
  return { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0 };
}
const BOUNDS = bounds(false);
const GEAR_BOUNDS = bounds(true);

// ---------------------------------------------------------------- raster

const GEAR_ONLY_MAX = 24; // icons up to this size show the gear alone

// RGBA pixels of the icon at `size` px: the mark in white on a black rounded square.
function renderIcon(size) {
  const gearOnly = size <= GEAR_ONLY_MAX;
  const box = gearOnly ? GEAR_BOUNDS : BOUNDS;
  const scale = (size * (gearOnly ? 0.8 : size <= 32 ? 0.86 : 0.74)) / Math.max(box.w, box.h); // px per drawing unit
  const cx = box.x0 + box.w / 2, cy = box.y0 + box.h / 2;
  const small = size <= 32;
  // Small sizes thicken every shape so the line stays at least ~1.5 px wide.
  const bolden = Math.max(0, (1.5 / scale - LINE) / 2);
  const inset = small ? 0 : size * 0.03;
  const half = size / 2 - inset, radius = size * 0.22;
  const ss = size <= 64 ? 4 : 2; // supersamples per axis
  const px = Buffer.alloc(size * size * 4);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      let ink = 0, cover = 0;
      for (let sj = 0; sj < ss; sj++) {
        for (let si = 0; si < ss; si++) {
          const x = i + (si + 0.5) / ss, y = j + (sj + 0.5) / ss;
          const bg = roundedBox(x - size / 2, y - size / 2, half, half, radius);
          cover += Math.max(0, Math.min(1, 0.5 - bg * ss));
          const d = (markDistance(cx + (x - size / 2) / scale, cy + (y - size / 2) / scale, gearOnly) - bolden) * scale;
          ink += Math.max(0, Math.min(1, 0.5 - d * ss));
        }
      }
      const o = (j * size + i) * 4;
      const v = Math.round((255 * ink) / (ss * ss));
      px[o] = px[o + 1] = px[o + 2] = v;
      px[o + 3] = Math.round((255 * cover) / (ss * ss));
    }
  }
  return px;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(td) >>> 0);
  return Buffer.concat([len, td, crc]);
}

function encodePng(px, width, height = width) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let j = 0; j < height; j++) {
    raw[j * (width * 4 + 1)] = 0;
    px.copy(raw, j * (width * 4 + 1) + 1, j * width * 4, (j + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// .ico with one PNG entry per size (PNG entries are supported since Windows Vista).
function encodeIco(pngs) {
  const header = Buffer.alloc(6 + 16 * pngs.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pngs.length, 4);
  let offset = header.length;
  pngs.forEach(({ size, png }, k) => {
    const e = 6 + 16 * k;
    header[e] = size >= 256 ? 0 : size;
    header[e + 1] = size >= 256 ? 0 : size;
    header.writeUInt16LE(1, e + 4);
    header.writeUInt16LE(32, e + 6);
    header.writeUInt32LE(png.length, e + 8);
    header.writeUInt32LE(offset, e + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...pngs.map((p) => p.png)]);
}

// ---------------------------------------------------------------- vector

function logoSvg() {
  const f = (v) => +v.toFixed(1);
  const pad = 4;
  const curve = (segs) => `M${segs[0][0].map(f)}` + segs.map(([, c1, c2, p1]) => `C${[...c1, ...c2, ...p1].map(f)}`).join('');
  const teeth = TEETH.map((a) => {
    const w = GEAR.depth + LINE / 2, x = GEAR.x + GEAR.r, y = GEAR.y - GEAR.tooth / 2;
    return `<rect x="${f(x)}" y="${f(y)}" width="${f(w)}" height="${GEAR.tooth}" rx="7" transform="rotate(${a} ${GEAR.x} ${GEAR.y})"/>`;
  }).join('');
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${f(BOUNDS.x0 - pad)} ${f(BOUNDS.y0 - pad)} ${f(BOUNDS.w + 2 * pad)} ${f(BOUNDS.h + 2 * pad)}">`,
    `<g fill="none" stroke="#fff" stroke-width="${LINE}" stroke-linecap="round" stroke-linejoin="round">`,
    ...CURVES.map((c) => `<path d="${curve(c)}"/>`),
    `<circle cx="${GEAR.x}" cy="${GEAR.y}" r="${GEAR.r}"/>`,
    `</g>`,
    `<g fill="#fff">${teeth}<circle cx="${GEAR.x}" cy="${GEAR.y}" r="${GEAR.hub}"/><circle cx="${DOT.x}" cy="${DOT.y}" r="${DOT.r}"/></g>`,
    `</svg>`,
    '',
  ].join('\n');
}

// ---------------------------------------------------------------- output

const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256];

if (require.main === module) {
  fs.mkdirSync(ASSETS, { recursive: true });
  const pngs = ICO_SIZES.map((size) => ({ size, png: encodePng(renderIcon(size), size) }));
  const write = (name, data) => {
    fs.writeFileSync(path.join(ASSETS, name), data);
    console.log('wrote', path.join(ASSETS, name));
  };
  write('icon.png', pngs.find((p) => p.size === 256).png);
  write('icon.ico', encodeIco(pngs));
  write('logo.svg', logoSvg());
}

module.exports = { renderIcon, encodePng, logoSvg };
