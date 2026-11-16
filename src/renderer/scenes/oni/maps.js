import * as THREE from 'three';

// Generated surface maps (plain typed arrays, so they also build outside a browser):
//   lameMaps()  one laced armour lame (kebiki-odoshi): a row of lacquered scale heads over dense
//               columns of braided silk. `map` is data, not colour: R = silk, G = shade, B = gold dust.
//   hairMaps()  a sheet of hair for the strand cards: RGB = strand tone, A = coverage, with the sheet
//               breaking up into separate tapering strands toward the tip.

const clamp01 = (x) => Math.max(0, Math.min(1, x));
const sstep = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const hash = (x, y) => { const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return n - Math.floor(n); };

function dataTexture(data, w, h, { srgb = false, repeat = false } = {}) {
  const tex = new THREE.DataTexture(data, w, h, THREE.RGBAFormat);
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

export const LAME_COLUMNS = 8;   // braid columns in one tile of the lame map

export function lameMaps(scale = 1) {
  const W = scale < 0.75 ? 256 : 512, H = W / 2;
  const mask = new Uint8Array(W * H * 4), height = new Float32Array(W * H);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const cu = (i + 0.5) / W * LAME_COLUMNS, col = Math.floor(cu), cx = cu - col - 0.5, a = Math.abs(cx);
    const top = 1 - (j + 0.5) / H;                    // 0 at the lame's upper edge … 1 at its lower edge
    const round = Math.cos(cx * Math.PI);              // 1 mid-column … 0 between columns
    const edge = 0.3 + 0.05 * Math.sqrt(Math.max(0, round));   // scalloped scale heads
    let silk = 0, shade, gold = 0, h;
    if (top < edge) {
      const joint = sstep(0.5, 0.43, a);               // dark joint between neighbouring scales
      const roll = sstep(0, 0.05, top), lip = 1 - 0.55 * sstep(edge - 0.035, edge, top);
      shade = (0.72 + 0.28 * round) * (0.3 + 0.7 * joint);
      h = (0.62 + 0.3 * round) * (0.35 + 0.65 * joint) * (0.55 + 0.45 * roll) * lip;
      gold = hash(i >> 1, j >> 1) > 0.975 ? 1 : 0;     // nashiji: gold dust under the lacquer
    } else {
      const bw = 0.45, braid = sstep(bw, bw - 0.05, a);
      const ph = top * 9 + a * 1.6 + (col % 2) * 0.5;
      const stitch = 0.5 + 0.5 * Math.cos((ph - Math.floor(ph)) * Math.PI * 2);   // chevron weave
      const bulge = Math.cos(Math.min(1, a / bw) * Math.PI / 2), spine = sstep(0, 0.04, a);
      const under = sstep(edge, edge + 0.08, top), tuck = sstep(0.9, 1, top);
      silk = braid;
      shade = (braid * (0.38 + 0.62 * stitch) * (0.55 + 0.45 * bulge) * (0.7 + 0.3 * spine) + (1 - braid) * 0.2)
        * (0.4 + 0.6 * under) * (1 - 0.55 * tuck);
      h = (braid * (0.3 + 0.36 * bulge + 0.26 * stitch) * (0.85 + 0.15 * spine) + (1 - braid) * 0.08) * (1 - 0.5 * tuck);
    }
    const o = (j * W + i) * 4;
    mask[o] = silk * 255; mask[o + 1] = clamp01(shade) * 255; mask[o + 2] = gold * 255; mask[o + 3] = 255;
    height[j * W + i] = h;
  }
  const normal = new Uint8Array(W * H * 4), strength = 6 * W / 512;
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const l = height[j * W + (i + W - 1) % W], r = height[j * W + (i + 1) % W];
    const d = height[Math.max(0, j - 1) * W + i], u = height[Math.min(H - 1, j + 1) * W + i];
    const nx = (l - r) * strength, ny = (d - u) * strength, k = 1 / Math.hypot(nx, ny, 1), o = (j * W + i) * 4;
    normal[o] = (nx * k * 0.5 + 0.5) * 255; normal[o + 1] = (ny * k * 0.5 + 0.5) * 255; normal[o + 2] = (k * 0.5 + 0.5) * 255; normal[o + 3] = 255;
  }
  return { map: dataTexture(mask, W, H, { repeat: true }), normalMap: dataTexture(normal, W, H, { repeat: true }) };
}

export function hairMaps() {
  const W = 128, H = 512, N = 44, data = new Uint8Array(W * H * 4);
  let seed = 9173;
  const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  const strands = Array.from({ length: N }, () => ({
    x: 0.05 + rnd() * 0.9, w: 0.014 + rnd() * 0.032, end: 0.62 + rnd() * 0.38, drift: (rnd() - 0.5) * 0.1, ph: rnd() * 6.28, tone: 0.66 + rnd() * 0.34,
  }));
  const sx = new Float32Array(N), sw = new Float32Array(N);
  for (let j = 0; j < H; j++) {
    const t = (j + 0.5) / H;                           // 0 at the root … 1 at the tip
    for (let k = 0; k < N; k++) {
      const s = strands[k];
      sx[k] = s.x + s.drift * t * t + Math.sin(t * 5 + s.ph) * 0.012 * t;
      sw[k] = t < s.end ? s.w * Math.pow(1 - t / s.end, 0.35) : 0;
    }
    // The solid sheet: full width at the root, drawing in, gone by four fifths of the length.
    const half = 0.5 * (1 - 0.3 * sstep(0.25, 0.8, t)), sheet = sstep(0.86, 0.56, t);
    for (let i = 0; i < W; i++) {
      const u = (i + 0.5) / W;
      let alpha = sstep(half, half - 0.07, Math.abs(u - 0.5)) * sheet, tone = 0.8, best = 0;
      for (let k = 0; k < N; k++) {
        if (sw[k] <= 0) continue;
        const c = sstep(sw[k], sw[k] * 0.3, Math.abs(u - sx[k]));
        if (c > best) { best = c; tone = 0.8 + (strands[k].tone - 0.8) * c; }
      }
      alpha = Math.max(alpha, best);
      const o = (j * W + i) * 4, g = clamp01(tone * (0.94 + 0.06 * hash(i, j >> 3))) * 255;
      data[o] = data[o + 1] = data[o + 2] = g; data[o + 3] = clamp01(alpha) * 255;
    }
  }
  return dataTexture(data, W, H, { srgb: true });
}
