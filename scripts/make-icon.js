// Renders the Machina logo: one white line on black that writes a looped "M", runs up the right side,
// circles the shoulder of a gear on top and ends in its hub. The line is drawn the way a pen plotter
// would: straight runs and circular arcs, each joining the next tangentially, in one even width.
// Writes
//   assets/icon.png  256 px, window icon
//   assets/icon.ico  16–256 px; 24 px and below show the gear alone, the loops can't be read that small
//   assets/logo.svg  the white mark alone (settings window header, store pages)
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ASSETS = path.join(__dirname, '..', 'assets');

// ---------------------------------------------------------------- geometry (drawing units, y down)

const LOGO = {
  width: 40, // line width
  hump: 65, // radius of each hump of the M
  loop: 44, // radius of the loop under each hump
  leg: 135, // straight drop from a hump into its loop
  slope: 45, // angle (°) of the strokes rising from one loop into the next hump
  lead: { slope: 65, drop: 150 }, // the first stroke, rising into the first hump from this far below
  // Out of the last loop: corner radius, distance of the right side from the last leg, radius of the
  // arc over the gear.
  exit: { corner: 60, gap: 150, sweep: 112 },
  // `shift` places the gear between the second and third humps; `curl` is the last bend into the hub.
  gear: { r: 120, depth: 36, tooth: 58, hub: 44, teeth: 8, clearance: 30, shift: 0.55, curl: { r: 92, angle: 62 } },
};

const deg = (a) => (a * Math.PI) / 180;
const dir = (a) => [Math.cos(deg(a)), Math.sin(deg(a))]; // heading in degrees: 0 east, 90 down

// A pen that moves straight on or turns along circular arcs (positive angles turn clockwise on screen).
function pen(x, y, heading) {
  const segs = [];
  let p = [x, y], h = heading;
  return {
    segs,
    get at() { return p; },
    line(len) {
      const [dx, dy] = dir(h), q = [p[0] + dx * len, p[1] + dy * len];
      segs.push({ line: [p, q] });
      p = q;
      return this;
    },
    turn(r, angle) {
      const side = angle > 0 ? 90 : -90, [cx, cy] = dir(h + side);
      const c = [p[0] + cx * r, p[1] + cy * r];
      h += angle;
      const [ex, ey] = dir(h - side), q = [c[0] + ex * r, c[1] + ey * r];
      segs.push({ arc: { c, r, from: p, to: q, sweep: angle } });
      p = q;
      return this;
    },
  };
}

// The stroke and the gear it ends in. The first hump's centre is the origin.
function buildMark(spec) {
  const { width, hump, loop, leg, slope, lead, exit, gear } = spec;
  const s = deg(slope);
  // From a loop to the next hump the rising stroke is this long (it meets both circles tangentially).
  const rise = (leg + (hump - loop) * Math.cos(s)) / Math.sin(s);
  // The first stroke starts lead.drop below the first hump's centre and meets it tangentially.
  const [tx, ty] = dir(90 - lead.slope).map((v) => -v * hump); // tangent point on the first hump
  const leadLen = (lead.drop - ty) / Math.sin(deg(lead.slope));
  const p = pen(tx - Math.cos(deg(lead.slope)) * leadLen, lead.drop, -lead.slope).line(leadLen).turn(hump, 90 + lead.slope);
  for (let k = 0; k < 3; k++) {
    p.line(leg);
    if (k < 2) p.turn(loop, 270 - slope).line(rise).turn(hump, 90 + slope);
  }
  // The last loop comes round to head right, crosses its leg and runs along to the right side.
  p.turn(loop, 270);
  const right = p.at[0] + loop + exit.gap;
  p.line(right - exit.corner - p.at[0]).turn(exit.corner, -90);
  // The gear sits above the humps, between the second and the third. The line climbs the right side,
  // sweeps over the gear's shoulder in one arc that turns it back down-left, dives in at the upper
  // right and curls into the hub, where it ends.
  const humps = p.segs.filter((sg) => sg.arc && sg.arc.r === hump).map((sg) => sg.arc.c[0]);
  const tip = gear.r + width / 2 + gear.depth;
  const centre = [humps[1] + (humps[2] - humps[1]) * gear.shift, -hump - width / 2 - gear.clearance - tip];
  const chord = pen(0, 0, 135).turn(gear.curl.r, gear.curl.angle).at;
  const start = [centre[0] - chord[0], centre[1] - chord[1]]; // where the curl begins
  // The sweep ends heading 135° (down-left), on the line through `start` (along it x + y is constant).
  const top = start[0] + start[1] + Math.SQRT2 * exit.sweep - (right - exit.sweep);
  p.line(p.at[1] - top).turn(exit.sweep, -135);
  const dive = ((start[0] - p.at[0]) * -1 + (start[1] - p.at[1])) / Math.SQRT2;
  if (dive < 0) throw new Error('logo: the sweep overshoots the gear; lower exit.sweep or raise exit.gap');
  p.line(dive).turn(gear.curl.r, gear.curl.angle);
  // Teeth all round, except where the line crosses the rim.
  const pts = samplePoints(p.segs);
  const cross = pts.find(([x, y], i) => i > pts.length / 2 && Math.hypot(x - centre[0], y - centre[1]) <= gear.r);
  const entry = (Math.atan2(cross[1] - centre[1], cross[0] - centre[0]) * 180) / Math.PI;
  const teeth = Array.from({ length: gear.teeth }, (_, k) => entry + (360 / gear.teeth) * k);
  return { spec, segs: p.segs, pts, gear: { ...gear, x: centre[0], y: centre[1] }, teeth };
}

function samplePoints(segs) {
  const pts = [segs[0].line[0]];
  for (const s of segs) {
    if (s.line) { pts.push(s.line[1]); continue; }
    const { c, r, from, sweep } = s.arc;
    const a0 = Math.atan2(from[1] - c[1], from[0] - c[0]);
    const steps = Math.max(4, Math.ceil(Math.abs(sweep) / 3));
    for (let k = 1; k <= steps; k++) {
      const a = a0 + (deg(sweep) * k) / steps;
      pts.push([c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)]);
    }
  }
  return pts;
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
  const { spec: { width }, gear, pts, teeth } = mark;
  const gx = x - gear.x, gy = y - gear.y, gr = Math.hypot(gx, gy);
  // The gear alone keeps only the part of the line inside its rim: the spoke into the hub.
  let d = gearOnly && gr > gear.r ? Infinity : polylineDistance(pts, x, y) - width / 2;
  d = Math.min(d, Math.abs(gr - gear.r) - width / 2, gr - gear.hub);
  const tip = gear.r + width / 2 + gear.depth;
  for (let k = 0; k < teeth.length; k++) {
    if (k === 0 && !gearOnly) continue; // the line comes in where this tooth would be
    const c = Math.cos(deg(teeth[k])), s = Math.sin(deg(teeth[k]));
    const u = gx * c + gy * s - (gear.r + tip) / 2, v = -gx * s + gy * c;
    d = Math.min(d, roundedBox(u, v, (tip - gear.r) / 2, gear.tooth / 2, 7));
  }
  return d;
}

// Bounds in drawing units, sampled around the stroke and the gear.
function bounds(mark, gearOnly) {
  const { gear, pts, spec: { width } } = mark;
  const tip = gear.r + width / 2 + gear.depth;
  const xs = pts.map((p) => p[0]).concat(gear.x - tip, gear.x + tip);
  const ys = pts.map((p) => p[1]).concat(gear.y - tip, gear.y + tip);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let y = Math.min(...ys) - width; y <= Math.max(...ys) + width; y += 2) {
    for (let x = Math.min(...xs) - width; x <= Math.max(...xs) + width; x += 2) {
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
  const { spec: { width }, gear, segs, teeth } = mark;
  const b = (mark.bounds ??= bounds(mark, false));
  const f = (v) => +v.toFixed(1);
  const pad = 4;
  let d = `M${segs[0].line[0].map(f)}`;
  for (const s of segs) {
    if (s.line) d += `L${s.line[1].map(f)}`;
    else d += `A${f(s.arc.r)},${f(s.arc.r)} 0 ${Math.abs(s.arc.sweep) > 180 ? 1 : 0} ${s.arc.sweep > 0 ? 1 : 0} ${s.arc.to.map(f)}`;
  }
  const tip = gear.r + width / 2 + gear.depth;
  const rects = teeth.slice(1).map((a) =>
    `<rect x="${f(gear.x + gear.r)}" y="${f(gear.y - gear.tooth / 2)}" width="${f(tip - gear.r)}" height="${gear.tooth}" rx="7" transform="rotate(${f(a)} ${f(gear.x)} ${f(gear.y)})"/>`).join('');
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${f(b.x0 - pad)} ${f(b.y0 - pad)} ${f(b.w + 2 * pad)} ${f(b.h + 2 * pad)}">`,
    `<g fill="none" stroke="#fff" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round">`,
    `<path d="${d}"/>`,
    `<circle cx="${f(gear.x)}" cy="${f(gear.y)}" r="${gear.r}"/>`,
    `</g>`,
    `<g fill="#fff">${rects}<circle cx="${f(gear.x)}" cy="${f(gear.y)}" r="${gear.hub}"/></g>`,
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
  // .machina packages show the app's icon in Explorer (electron-builder fileAssociations).
  fs.copyFileSync(path.join(ASSETS, 'icon.ico'), path.join(__dirname, '..', 'build', 'machina.ico'));
}

module.exports = { LOGO, buildMark, renderIcon, encodePng, logoSvg };
