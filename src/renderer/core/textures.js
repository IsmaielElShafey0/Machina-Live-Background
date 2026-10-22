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
