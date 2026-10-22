// Renders the Machina logo: one white line on black that draws an "M", runs along the baseline, up the
// right side and into the hub of a gear that sits on top. Straight strokes and circular arcs only, in
// one line weight. Writes
//   assets/icon.png  256 px, window icon
//   assets/icon.ico  16–256 px; 24 px and below show the gear alone, the M can't be read that small
//   assets/logo.svg  the white mark alone (settings window header, store pages)
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ASSETS = path.join(__dirname, '..', 'assets');

// ---------------------------------------------------------------- geometry (drawing units, y down)

// `line` lists the vertices of the one continuous stroke as [x, y, corner radius]; it ends in the hub
// of `gear`, entering through the slot of a tooth that is left out.
const LOGO = {
  width: 64,
  line: [[110, 800], [110, 470, 30], [320, 680, 30], [530, 470, 30], [530, 800, 60], [700, 800, 96], [700, 196, 96], [330, 196]],
  gear: { x: 330, y: 196, r: 118, teeth: 8, toothWidth: 62, depth: 42, hub: 38 },
};

const deg = (a) => (a * Math.PI) / 180;

// Straight runs between the vertices, each corner rounded into a circular arc of its radius.
function filletSegments(vertices) {
  const segs = [];
  let cur = vertices[0].slice(0, 2);
  for (let i = 1; i < vertices.length - 1; i++) {
    const [ax, ay] = vertices[i - 1], [bx, by, radius = 0] = vertices[i], [cx, cy] = vertices[i + 1];
    const l1 = Math.hypot(bx - ax, by - ay), l2 = Math.hypot(cx - bx, cy - by);
    const u1 = [(bx - ax) / l1, (by - ay) / l1], u2 = [(cx - bx) / l2, (cy - by) / l2];
    const turn = Math.acos(Math.max(-1, Math.min(1, u1[0] * u2[0] + u1[1] * u2[1]))); // 0 = straight on
    if (!radius || turn < 1e-6) {
      segs.push({ line: [cur, [bx, by]] });
      cur = [bx, by];
      continue;
    }
    const t = Math.min(radius * Math.tan(turn / 2), l1 / 2, l2 / 2);
    const r = t / Math.tan(turn / 2);
    const p1 = [bx - u1[0] * t, by - u1[1] * t], p2 = [bx + u2[0] * t, by + u2[1] * t];
    const cw = u1[0] * u2[1] - u1[1] * u2[0] > 0; // clockwise on screen
    const n = cw ? [-u1[1], u1[0]] : [u1[1], -u1[0]]; // toward the arc's center
    const c = [p1[0] + n[0] * r, p1[1] + n[1] * r];
    segs.push({ line: [cur, p1] }, { arc: { c, r, from: p1, to: p2, cw } });
    cur = p2;
  }
  segs.push({ line: [cur, vertices[vertices.length - 1].slice(0, 2)] });
  return segs;
}

function samplePoints(segs) {
  const pts = [segs[0].line ? segs[0].line[0] : segs[0].arc.from];
  for (const s of segs) {
    if (s.line) { pts.push(s.line[1]); continue; }
    const { c, r, from, to, cw } = s.arc;
    let a0 = Math.atan2(from[1] - c[1], from[0] - c[0]), a1 = Math.atan2(to[1] - c[1], to[0] - c[0]);
    if (cw && a1 < a0) a1 += 2 * Math.PI;
    if (!cw && a1 > a0) a1 -= 2 * Math.PI;
    const steps = Math.max(4, Math.ceil(Math.abs(a1 - a0) / deg(3)));
    for (let k = 1; k <= steps; k++) {
      const a = a0 + ((a1 - a0) * k) / steps;
      pts.push([c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)]);
    }
  }
  return pts;
}

// The logo's shapes: the stroke as a polyline, the gear's rim, teeth and hub.
function buildMark(spec) {
  const { gear } = spec;
  const segs = filletSegments(spec.line);
  const pts = samplePoints(segs);
  const [px, py] = spec.line[spec.line.length - 2];
  const entry = Math.atan2(py - gear.y, px - gear.x) * (180 / Math.PI); // where the line comes in
  const step = 360 / gear.teeth;
  const teeth = Array.from({ length: gear.teeth }, (_, k) => entry + step * k);
  return { spec, segs, pts, teeth, entry };
}

function roundedBox(x, y, hx, hy, r) {
  const qx = Math.abs(x) - hx + r, qy = Math.abs(y) - hy + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

function polylineDistance(pts, x, y) {
  let best = Infinity; // squared
  for (let i = 1; i < pts.length; i++) {
    const ax = pts[i - 1][0], ay = pts[i - 1][1];
    const vx = pts[i][0] - ax, vy = pts[i][1] - ay;
    const t = Math.max(0, Math.min(1, ((x - ax) * vx + (y - ay) * vy) / (vx * vx + vy * vy || 1)));
    const ex = x - ax - t * vx, ey = y - ay - t * vy;
    best = Math.min(best, ex * ex + ey * ey);
  }
  return Math.sqrt(best);
}

// Signed distance (drawing units) from a point to the mark, or to the gear alone; negative inside.
function markDistance(mark, x, y, gearOnly = false) {
  const { spec: { width, gear }, pts, teeth } = mark;
  const gx = x - gear.x, gy = y - gear.y, gr = Math.hypot(gx, gy);
  // The gear alone keeps only the part of the line inside its rim: the spoke into the hub.
  let d = gearOnly && gr > gear.r ? Infinity : polylineDistance(pts, x, y) - width / 2;
  d = Math.min(d, Math.abs(gr - gear.r) - width / 2, gr - gear.hub);
  const tip = gear.r + width / 2 + gear.depth;
  for (let k = 0; k < teeth.length; k++) {
    if (k === 0 && !gearOnly) continue; // the line takes this tooth's place
    const c = Math.cos(deg(teeth[k])), s = Math.sin(deg(teeth[k]));
    const u = gx * c + gy * s - (gear.r + tip) / 2, v = -gx * s + gy * c;
    d = Math.min(d, roundedBox(u, v, (tip - gear.r) / 2, gear.toothWidth / 2, 8));
  }
  return d;
}

// Bounds in drawing units, sampled.
function bounds(mark, gearOnly) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let y = -100; y <= 1100; y += 2) {
    for (let x = -100; x <= 1100; x += 2) {
      if (markDistance(mark, x, y, gearOnly) <= 0) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    }
  }
  return { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0 };
}

// ---------------------------------------------------------------- raster

const GEAR_ONLY_MAX = 24; // icons up to this size show the gear alone

// RGBA pixels of the icon at `size` px: the mark in white on a black rounded square.
function renderIcon(size, mark = MARK) {
  const gearOnly = size <= GEAR_ONLY_MAX;
  mark.bounds ??= bounds(mark, false);
  mark.gearBounds ??= bounds(mark, true);
  const box = gearOnly ? mark.gearBounds : mark.bounds;
  const scale = (size * (gearOnly ? 0.8 : size <= 32 ? 0.8 : 0.66)) / Math.max(box.w, box.h); // px per drawing unit
  const cx = box.x0 + box.w / 2, cy = box.y0 + box.h / 2;
  const small = size <= 32;
  // Small sizes thicken every shape so the line stays at least ~1.5 px wide.
  const bolden = Math.max(0, (1.5 / scale - mark.spec.width) / 2);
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
          const d = (markDistance(mark, cx + (x - size / 2) / scale, cy + (y - size / 2) / scale, gearOnly) - bolden) * scale;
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

function logoSvg(mark = MARK) {
  const { spec: { width, gear }, segs, teeth } = mark;
  const b = (mark.bounds ??= bounds(mark, false));
  const f = (v) => +v.toFixed(1);
  const pad = 4;
  let d = `M${segs[0].line[0].map(f)}`;
  for (const s of segs) {
    if (s.line) d += `L${s.line[1].map(f)}`;
    else d += `A${f(s.arc.r)},${f(s.arc.r)} 0 0 ${s.arc.cw ? 1 : 0} ${s.arc.to.map(f)}`;
  }
  const tip = gear.r + width / 2 + gear.depth;
  const rects = teeth.slice(1).map((a) =>
    `<rect x="${f(gear.x + gear.r)}" y="${f(gear.y - gear.toothWidth / 2)}" width="${f(tip - gear.r)}" height="${gear.toothWidth}" rx="8" transform="rotate(${f(a)} ${gear.x} ${gear.y})"/>`).join('');
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${f(b.x0 - pad)} ${f(b.y0 - pad)} ${f(b.w + 2 * pad)} ${f(b.h + 2 * pad)}">`,
    `<g fill="none" stroke="#fff" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round">`,
    `<path d="${d}"/>`,
    `<circle cx="${gear.x}" cy="${gear.y}" r="${gear.r}"/>`,
    `</g>`,
    `<g fill="#fff">${rects}<circle cx="${gear.x}" cy="${gear.y}" r="${gear.hub}"/></g>`,
    `</svg>`,
    '',
  ].join('\n');
}

// ---------------------------------------------------------------- output

const MARK = buildMark(LOGO);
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

module.exports = { LOGO, buildMark, renderIcon, encodePng, logoSvg };
