import * as THREE from 'three';

// Procedural canvas textures, so the app ships with zero image assets.

function canvas(w, h = w) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d')];
}

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function finish(c, { color = false, repeat = 1, aniso = 8 } = {}) {
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeat, repeat);
  t.anisotropy = aniso;
  if (color) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// Height map of armor paneling: seams, sub-panels, rivets, fine grain. Used as bump + roughness.
export function panelMaps(seed = 7) {
  const size = 1024;
  const [hc, h] = canvas(size);
  const [rc, r] = canvas(size);
  const rand = rng(seed);

  h.fillStyle = '#808080';
  h.fillRect(0, 0, size, size);
  r.fillStyle = '#7a7a7a';
  r.fillRect(0, 0, size, size);

  // Fine brushed grain.
  const img = h.getImageData(0, 0, size, size);
  const rimg = r.getImageData(0, 0, size, size);
  for (let y = 0; y < size; y++) {
    const streak = (rand() - 0.5) * 10;
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const n = (rand() - 0.5) * 14 + streak;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = 128 + n * 0.4;
      const rn = 110 + n * 2.2;
      rimg.data[i] = rimg.data[i + 1] = rimg.data[i + 2] = rn;
    }
  }
  h.putImageData(img, 0, 0);
  r.putImageData(rimg, 0, 0);

  // Recursive panel split.
  const panels = [];
  const split = (x, y, w, hh, depth) => {
    if (depth > 4 || (depth > 1 && rand() < 0.25) || w < 90 || hh < 90) {
      panels.push([x, y, w, hh]);
      return;
    }
    if (w > hh) {
      const s = w * (0.3 + rand() * 0.4);
      split(x, y, s, hh, depth + 1);
      split(x + s, y, w - s, hh, depth + 1);
    } else {
      const s = hh * (0.3 + rand() * 0.4);
      split(x, y, w, s, depth + 1);
      split(x, y + s, w, hh - s, depth + 1);
    }
  };
  split(0, 0, size, size, 0);

  for (const [x, y, w, hh] of panels) {
    const lift = (rand() - 0.5) * 24;
    h.fillStyle = `rgb(${128 + lift},${128 + lift},${128 + lift})`;
    h.fillRect(x + 4, y + 4, w - 8, hh - 8);
    // roughness variation per panel (some polished, some worn)
    const rv = 80 + rand() * 90;
    r.globalAlpha = 0.55;
    r.fillStyle = `rgb(${rv},${rv},${rv})`;
    r.fillRect(x + 4, y + 4, w - 8, hh - 8);
    r.globalAlpha = 1;

    // seams
    h.strokeStyle = '#2a2a2a';
    h.lineWidth = 5;
    h.strokeRect(x + 2, y + 2, w - 4, hh - 4);
    h.strokeStyle = '#b0b0b0';
    h.lineWidth = 1.5;
    h.strokeRect(x + 6, y + 6, w - 12, hh - 12);

    // rivets in corners
    if (rand() < 0.7) {
      h.fillStyle = '#d8d8d8';
      for (const [cx, cy] of [[x + 14, y + 14], [x + w - 14, y + 14], [x + 14, y + hh - 14], [x + w - 14, y + hh - 14]]) {
        h.beginPath();
        h.arc(cx, cy, 3.5, 0, Math.PI * 2);
        h.fill();
      }
    }
    // occasional vent slots
    if (rand() < 0.22 && w > 140 && hh > 120) {
      const n = 4 + Math.floor(rand() * 5);
      const sx = x + w * 0.2;
      const sw = w * 0.6;
      for (let k = 0; k < n; k++) {
        const sy = y + hh * 0.25 + k * 12;
        h.fillStyle = '#303030';
        h.fillRect(sx, sy, sw, 5);
      }
    }
    // scratches
    r.strokeStyle = 'rgba(40,40,40,0.5)';
    r.lineWidth = 1;
    for (let k = 0; k < 4; k++) {
      const sx = x + rand() * w;
      const sy = y + rand() * hh;
      r.beginPath();
      r.moveTo(sx, sy);
      r.lineTo(sx + (rand() - 0.5) * 80, sy + (rand() - 0.5) * 20);
      r.stroke();
    }
  }

  return { bump: finish(hc), roughness: finish(rc) };
}

// Yellow/black hazard chevrons with a worn edge.
export function hazardTexture() {
  const [c, g] = canvas(256, 64);
  g.fillStyle = '#e8c400';
  g.fillRect(0, 0, 256, 64);
  g.fillStyle = '#111';
  for (let x = -64; x < 320; x += 40) {
    g.beginPath();
    g.moveTo(x, 64);
    g.lineTo(x + 20, 64);
    g.lineTo(x + 84, 0);
    g.lineTo(x + 64, 0);
    g.closePath();
    g.fill();
  }
  const t = finish(c, { color: true });
  t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

// White-on-black glyphs for emissive decals (multiply by a material color).
export function decalTexture(lines, { w = 512, h = 128, font = 'bold 54px "Segoe UI", Arial', align = 'left' } = {}) {
  const [c, g] = canvas(w, h);
  g.fillStyle = '#000';
  g.fillRect(0, 0, w, h);
  g.fillStyle = '#fff';
  g.textBaseline = 'middle';
  g.textAlign = align;
  const step = h / lines.length;
  lines.forEach((line, i) => {
    g.font = typeof font === 'function' ? font(i) : font;
    g.fillText(line, align === 'left' ? 8 : align === 'center' ? w / 2 : w - 8, step * (i + 0.5));
  });
  const t = finish(c);
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

// Dashes that scroll along cables to read as data flow.
export function dashTexture() {
  const [c, g] = canvas(256, 16);
  g.fillStyle = '#000';
  g.fillRect(0, 0, 256, 16);
  // A few short pulses with soft tails, mostly dark.
  for (const [x, len] of [[20, 10], [110, 5], [170, 16]]) {
    const grad = g.createLinearGradient(x - 40, 0, x + len, 0);
    grad.addColorStop(0, 'rgba(255,255,255,0)');
    grad.addColorStop(0.85, 'rgba(255,255,255,0.6)');
    grad.addColorStop(1, 'rgba(255,255,255,1)');
    g.fillStyle = grad;
    g.fillRect(x - 40, 0, 40 + len, 16);
  }
  return finish(c);
}

// Perforated speaker grille (alpha mask + bump).
export function grilleTexture() {
  const [c, g] = canvas(256);
  g.fillStyle = '#fff';
  g.fillRect(0, 0, 256, 256);
  g.fillStyle = '#000';
  const step = 16;
  for (let y = 0; y < 256; y += step) {
    for (let x = (y / step) % 2 ? step / 2 : 0; x < 256; x += step) {
      g.beginPath();
      g.arc(x + step / 2, y + step / 2, 4.6, 0, Math.PI * 2);
      g.fill();
    }
  }
  return finish(c);
}

// Soft round sprite for particles.
export function spriteTexture() {
  const [c, g] = canvas(64);
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.25, 'rgba(255,255,255,0.6)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  return finish(c);
}

// ------------------------------------------------------------------ maps derived from height

// Tangent-space normal map from a height map (a canvas or image, or a texture made from one, such as
// panelMaps().bump), so a material can use normalMap in place of bumpMap: bump mapping takes
// screen-space derivatives, which break up into blocks on fine detail. The result tiles and
// repeats like its source. strength scales the slopes (1 suits panel seams and rivets).
export function heightToNormal(source, { strength = 1 } = {}) {
  const src = source.isTexture ? source.image : source;
  const w = src.width, h = src.height;
  // Read through a canvas of its own, made for reading back.
  const copy = document.createElement('canvas');
  copy.width = w; copy.height = h;
  const read = copy.getContext('2d', { willReadFrequently: true });
  read.drawImage(src, 0, 0);
  const height = read.getImageData(0, 0, w, h).data;
  const [c, g] = canvas(w, h);
  const img = g.createImageData(w, h), out = img.data;
  const at = (x, y) => height[(((y + h) % h) * w + ((x + w) % w)) * 4] / 255;
  const k = strength * 4;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // Sobel slopes; the canvas runs downwards while v runs upwards.
      const dx = (at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x - 1, y) - at(x - 1, y + 1)) / 8;
      const dy = (at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x, y - 1) - at(x + 1, y - 1)) / 8;
      const nx = -dx * k, ny = dy * k, l = Math.hypot(nx, ny, 1), i = (y * w + x) * 4;
      out[i] = (nx / l * 0.5 + 0.5) * 255; out[i + 1] = (ny / l * 0.5 + 0.5) * 255; out[i + 2] = (1 / l * 0.5 + 0.5) * 255; out[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  const t = finish(c);
  if (source.isTexture) {
    t.wrapS = source.wrapS; t.wrapT = source.wrapT; t.repeat.copy(source.repeat); t.anisotropy = source.anisotropy;
  }
  return t;
}

// Honeycomb grille: hexagonal holes (black) in a white sheet, for alpha masks, bump and emissive
// lattices. cells = holes across one tile; wall = share of each cell that is solid (0..1); the tile
// repeats seamlessly and is a little taller than wide (texture.userData.aspect = width / height):
// set repeat.y = repeat.x × aspect × (surface height / surface width) for regular hexagons.
export function hexGrilleTexture({ size = 256, cells = 8, wall = 0.18, soft = 1.2 } = {}) {
  const pitch = size / cells, rowH = pitch * Math.sqrt(3) / 2;
  const rows = Math.max(2, Math.round(size / rowH / 2) * 2), hgt = Math.round(rows * rowH);
  const [c, g] = canvas(size, hgt);
  const img = g.createImageData(size, hgt), out = img.data;
  const r = pitch / 2, hole = r * (1 - wall);
  for (let y = 0; y < hgt; y++) {
    const fy = ((y + 0.5) / hgt) * rows;           // in rows, so the tile closes exactly
    for (let x = 0; x < size; x++) {
      let best = 1e9;
      // Nearest centre: the row below or above (odd rows sit half a pitch across).
      for (let k = 0; k < 2; k++) {
        const row = Math.floor(fy) + k, off = row & 1 ? 0.5 : 0;
        const cx = (Math.round((x + 0.5) / pitch - off) + off) * pitch;
        const dx = Math.abs(x + 0.5 - cx), dy = Math.abs(fy - row) * rowH;
        best = Math.min(best, Math.max(dx, dx * 0.5 + dy * 0.8660254));
      }
      const v = Math.min(1, Math.max(0, (best - hole) / soft + 0.5)) * 255, i = (y * size + x) * 4;
      out[i] = out[i + 1] = out[i + 2] = v; out[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  const t = finish(c);
  t.userData.aspect = size / hgt;
  return t;
}

// Soft ring for shockwaves, halos and lens rings on an additive quad: a crisp bright leading edge
// at `radius` (share of the half-size) with light trailing off inside it over `tail`.
export function ringTexture({ size = 256, radius = 0.86, width = 0.035, tail = 0.3 } = {}) {
  const [c, g] = canvas(size);
  const img = g.createImageData(size, size), out = img.data, half = size / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const r = Math.hypot(x + 0.5 - half, y + 0.5 - half) / half, d = r - radius;
      const edge = Math.exp(-(d * d) / (width * width));
      const trail = d < 0 ? Math.exp(d / tail) * 0.35 : 0;
      // Nothing may reach the border of the quad, or the ring shows its square.
      const v = Math.min(1, edge + trail) * Math.min(1, Math.max(0, (1 - r) / 0.06)) * 255, i = (y * size + x) * 4;
      out[i] = out[i + 1] = out[i + 2] = v; out[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  const t = finish(c);
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

// Seamless noise tile for shader lookups (one texture fetch in place of a procedural fbm): four
// independent fractal value-noise fields in R, G, B and A. cells = lattice cells across the tile at
// the coarsest octave. Sample it with any integer repeat; it wraps without a seam.
export function noiseTexture({ size = 256, cells = 4, octaves = 4, seed = 1 } = {}) {
  const data = new Uint8Array(size * size * 4);
  const hash = (x, y, s) => {
    let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(s, 2147483647)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  for (let ch = 0; ch < 4; ch++) {
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        let v = 0, amp = 0.5, norm = 0;
        for (let o = 0; o < octaves; o++) {
          const n = cells << o, fx = (x / size) * n, fy = (y / size) * n;
          const ix = Math.floor(fx), iy = Math.floor(fy), tx = fx - ix, ty = fy - iy;
          const ux = tx * tx * (3 - 2 * tx), uy = ty * ty * (3 - 2 * ty), s = seed * 131 + ch * 17 + o;
          const a = hash(ix % n, iy % n, s), b = hash((ix + 1) % n, iy % n, s), c = hash(ix % n, (iy + 1) % n, s), d = hash((ix + 1) % n, (iy + 1) % n, s);
          v += (a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy) * amp;
          norm += amp; amp *= 0.5;
        }
        data[(y * size + x) * 4 + ch] = Math.round((v / norm) * 255);
      }
    }
  }
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}

// Colour ramp, one texel high, for look-ups by a 0..1 value (a deep-to-hot emission ramp, a sky
// gradient): stops are [position 0..1, colour] pairs, colour being a CSS string or a hex number.
export function rampTexture(stops, { size = 256 } = {}) {
  const [c, g] = canvas(size, 1);
  const grad = g.createLinearGradient(0, 0, size, 0);
  for (const [at, color] of stops) grad.addColorStop(at, typeof color === 'number' ? `#${color.toString(16).padStart(6, '0')}` : color);
  g.fillStyle = grad;
  g.fillRect(0, 0, size, 1);
  const t = finish(c, { color: true, aniso: 1 });
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

// Brushed metal: fine streaks along u, as a height / roughness map (pair it with
// material.anisotropy on a MeshPhysicalMaterial, or run it through heightToNormal).
export function brushedTexture({ size = 512, seed = 3, contrast = 0.5 } = {}) {
  const [c, g] = canvas(size);
  const img = g.createImageData(size, size), out = img.data, rand = rng(seed);
  for (let y = 0; y < size; y++) {
    // Each row is one scratch line: a level of its own with a slow drift along its length.
    const level = rand() - 0.5, phase = rand() * 6.283, freq = 1 + Math.floor(rand() * 3);
    for (let x = 0; x < size; x++) {
      const v = 0.5 + contrast * (level * 0.8 + Math.sin((x / size) * 6.2831853 * freq + phase) * 0.1 + (rand() - 0.5) * 0.12), i = (y * size + x) * 4;
      out[i] = out[i + 1] = out[i + 2] = Math.min(1, Math.max(0, v)) * 255; out[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  return finish(c);
}
