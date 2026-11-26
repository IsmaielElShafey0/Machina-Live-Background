// The phone app's icons and launch screens, drawn by the desktop app's own logo renderer
// (scripts/make-icon.js: the white looped M and gear on black), at the sizes Android and iOS ask for.
//   node scripts/make-icons.js
// Writes into android/app/src/main/res and ios/App/App/Assets.xcassets when those projects exist.
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { renderIcon, encodePng } = require('../../scripts/make-icon.js');

const MOBILE = path.join(__dirname, '..');
const RES = path.join(MOBILE, 'android', 'app', 'src', 'main', 'res');
const XCASSETS = path.join(MOBILE, 'ios', 'App', 'App', 'Assets.xcassets');

const cache = new Map();
// The icon at `size` px (RGBA): the mark in white on a black rounded square.
function icon(size) {
  if (!cache.has(size)) cache.set(size, renderIcon(size));
  return cache.get(size);
}

// The mark alone, white on transparent, `width` px across, centred on a w x h canvas of `bg`
// (null for transparent). In renderIcon the mark spans 0.66 of the icon.
function markOn(w, h, width, bg = null) {
  const s = Math.max(40, Math.round(width / 0.66));
  const src = icon(s);
  const px = Buffer.alloc(w * h * 4);
  if (bg) for (let i = 0; i < w * h; i++) px.set(bg, i * 4);
  const ox = Math.round((w - s) / 2), oy = Math.round((h - s) / 2);
  for (let j = 0; j < s; j++) {
    const y = oy + j;
    if (y < 0 || y >= h) continue;
    for (let i = 0; i < s; i++) {
      const x = ox + i;
      if (x < 0 || x >= w) continue;
      const ink = src[(j * s + i) * 4] / 255; // the mark is white where it is drawn
      if (!ink) continue;
      const o = (y * w + x) * 4;
      if (bg) {
        for (let c = 0; c < 3; c++) px[o + c] = Math.round(px[o + c] * (1 - ink) + 255 * ink);
      } else {
        px[o] = px[o + 1] = px[o + 2] = 255;
        px[o + 3] = Math.round(255 * ink);
      }
    }
  }
  return px;
}

// A circle cut of the icon, for launchers that ask for a round one.
function round(size) {
  const px = Buffer.from(icon(size));
  const r = size / 2;
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const d = Math.hypot(i + 0.5 - r, j + 0.5 - r) - (r - 0.5);
      const cover = Math.max(0, Math.min(1, 0.5 - d));
      const o = (j * size + i) * 4;
      px[o + 3] = Math.round(px[o + 3] * cover);
    }
  }
  return px;
}

// iOS wants its icons without an alpha channel: RGB, black where the square's corners were.
function encodeRgb(rgba, w, h) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let j = 0; j < h; j++) {
    raw[j * (w * 3 + 1)] = 0;
    for (let i = 0; i < w; i++) {
      const s = (j * w + i) * 4, d = j * (w * 3 + 1) + 1 + i * 3;
      const a = rgba[s + 3] / 255;
      raw[d] = Math.round(rgba[s] * a);
      raw[d + 1] = Math.round(rgba[s + 1] * a);
      raw[d + 2] = Math.round(rgba[s + 2] * a);
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

const sizeOf = (file) => {
  const b = fs.readFileSync(file);
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
};

function write(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
  console.log(`make-icons: ${path.relative(MOBILE, file)}`);
}

const BLACK = [0, 0, 0, 255];

function android() {
  if (!fs.existsSync(RES)) return console.log('make-icons: no android project, skipped');
  const densities = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
  for (const [name, k] of Object.entries(densities)) {
    const legacy = Math.round(48 * k);
    write(path.join(RES, `mipmap-${name}`, 'ic_launcher.png'), encodePng(icon(legacy), legacy));
    write(path.join(RES, `mipmap-${name}`, 'ic_launcher_round.png'), encodePng(round(legacy), legacy));
    // Adaptive icon layer, 108 dp: the mark inside the 66 dp circle every launcher mask keeps.
    const layer = Math.round(108 * k);
    write(path.join(RES, `mipmap-${name}`, 'ic_launcher_foreground.png'), encodePng(markOn(layer, layer, layer * 0.46), layer));
  }
  // Launch screen before Android 12: the mark on black, at every size the template ships.
  for (const dir of fs.readdirSync(RES)) {
    const file = path.join(RES, dir, 'splash.png');
    if (!fs.existsSync(file)) continue;
    const [w, h] = sizeOf(file);
    write(file, encodePng(markOn(w, h, Math.min(w, h) * 0.3, BLACK), w, h));
  }
}

function ios() {
  if (!fs.existsSync(XCASSETS)) return console.log('make-icons: no ios project, skipped');
  const appIcon = path.join(XCASSETS, 'AppIcon.appiconset');
  for (const name of fs.readdirSync(appIcon).filter((f) => f.endsWith('.png'))) {
    const [w] = sizeOf(path.join(appIcon, name));
    write(path.join(appIcon, name), encodeRgb(icon(w), w, w));
  }
  const splash = path.join(XCASSETS, 'Splash.imageset');
  if (fs.existsSync(splash)) {
    for (const name of fs.readdirSync(splash).filter((f) => f.endsWith('.png'))) {
      const [w, h] = sizeOf(path.join(splash, name));
      write(path.join(splash, name), encodeRgb(markOn(w, h, Math.min(w, h) * 0.18, BLACK), w, h));
    }
  }
}

android();
ios();
