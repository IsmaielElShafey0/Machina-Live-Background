// Continuous, silky anime hair. Each piece of hair (crown, bangs, back hair, front locks) is one
// sheet: a surface P(u, t) spanned by guide curves, with u running across the piece and t from the
// root (0) to the tips (1). The tips are cut from that one surface (pointed locks whose strands
// gather into the point), so a piece is a single mass with no seams and no stacked blocks inside.
// It is painted as hundreds of overlapping strands whose tone follows the lock volume, a root
// shadow and a faint baked sheen, softened on a scratch canvas; only the outer edge gets ink. The
// bright sheen band is not baked: paintHair also writes where it sits along every strand into the
// layer's aux map, and the art shader (material.js) slides it as the head nods.

// Fixed character colours from the reference (palettes only tint the neon and the headphone LEDs).
export const HAIR = { dark: '#1d1517', base: '#33262a', mid: '#4a3734', light: '#6d524b', shine: '#9c7d70', ink: '#160e10' };

// Tone ramp from deep shadow to sheen, sampled into a table of CSS colours.
const RAMP = [[0, [16, 10, 12]], [.22, [36, 25, 28]], [.42, [56, 40, 40]], [.6, [80, 59, 54]], [.78, [112, 86, 75]], [.9, [148, 118, 103]], [1, [196, 165, 146]]];
const TONES = Array.from({ length: 96 }, (_, i) => {
  const v = i / 95; let k = 0;
  while (k < RAMP.length - 2 && v > RAMP[k + 1][0]) k++;
  const [a, ca] = RAMP[k], [b, cb] = RAMP[k + 1], f = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return `rgb(${ca.map((c, j) => Math.round(c + (cb[j] - c) * f)).join(',')})`;
});
export const tone = (v) => TONES[Math.max(0, Math.min(95, Math.round(v * 95)))];

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
export function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t ^= t + Math.imul(t ^ (t >>> 7), 61 | t); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const hash = (n) => { const s = Math.sin(n * 127.1) * 43758.5453; return s - Math.floor(s); };
const noise = (x) => { const i = Math.floor(x), f = x - i, u = f * f * (3 - 2 * f); return hash(i) * (1 - u) + hash(i + 1) * u; };

// Catmull-Rom through control points, then resampled to n points evenly spaced by arc length.
export function catmull(pts, n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1) * (pts.length - 1), k = Math.min(pts.length - 2, Math.floor(t)), f = t - k;
    const p0 = pts[Math.max(0, k - 1)], p1 = pts[k], p2 = pts[k + 1], p3 = pts[Math.min(pts.length - 1, k + 2)];
    const f2 = f * f, f3 = f2 * f;
    const c = (a, b, c_, d) => 0.5 * ((2 * b) + (-a + c_) * f + (2 * a - 5 * b + 4 * c_ - d) * f2 + (-a + 3 * b - 3 * c_ + d) * f3);
    out.push([c(p0[0], p1[0], p2[0], p3[0]), c(p0[1], p1[1], p2[1], p3[1])]);
  }
  return out;
}
function resample(pts, n) {
  const dense = catmull(pts, 240), acc = [0];
  for (let i = 1; i < dense.length; i++) acc.push(acc[i - 1] + Math.hypot(dense[i][0] - dense[i - 1][0], dense[i][1] - dense[i - 1][1]));
  const total = acc[acc.length - 1], out = [];
  for (let i = 0, k = 0; i < n; i++) {
    const want = total * i / (n - 1);
    while (k < dense.length - 2 && acc[k + 1] < want) k++;
    const f = (want - acc[k]) / Math.max(1e-9, acc[k + 1] - acc[k]);
    out.push([dense[k][0] + (dense[k + 1][0] - dense[k][0]) * f, dense[k][1] + (dense[k + 1][1] - dense[k][1]) * f]);
  }
  return out;
}

const NU = 97, NT = 81;
export class Sheet {
  // guides: control-point lists, ordered across the piece, each from root to tip.
  // tips: [[u, length], ...] lock points (length as a fraction of the guide, 0..1).
  // notches: lengths at u = 0, between each pair of tips, and at u = 1 (one more than tips).
  // clump: how much each lock's strands gather toward its point; sharp: tip pointedness.
  // wave: { amp, freq, phase, drift } an S-wave along the strands, coherent across the piece.
  constructor({ guides, tips, notches, clump = .55, sharp = 1.7, wave = null }) {
    const G = guides.map((g) => resample(g, NT));
    this.grid = new Float32Array(NU * NT * 2);
    for (let iu = 0; iu < NU; iu++) {
      const f = iu / (NU - 1) * (G.length - 1), k = Math.min(G.length - 2, Math.floor(f)), s = f - k;
      const a = G[Math.max(0, k - 1)], b = G[k], c = G[k + 1], d = G[Math.min(G.length - 1, k + 2)];
      const s2 = s * s, s3 = s2 * s;
      for (let it = 0; it < NT; it++) {
        for (let j = 0; j < 2; j++) {
          this.grid[(iu * NT + it) * 2 + j] = 0.5 * ((2 * b[it][j]) + (-a[it][j] + c[it][j]) * s + (2 * a[it][j] - 5 * b[it][j] + 4 * c[it][j] - d[it][j]) * s2 + (-a[it][j] + 3 * b[it][j] - 3 * c[it][j] + d[it][j]) * s3);
        }
      }
    }
    if (wave) {
      // Bend the strands sideways along their own normal; the phase drifts slowly across the
      // piece so neighbouring strands wave together, the way real hair does.
      const src = this.grid.slice(), { amp, freq = 2, phase = 0, drift = .3 } = wave;
      for (let iu = 0; iu < NU; iu++) {
        const u = iu / (NU - 1);
        for (let it = 0; it < NT; it++) {
          const t = it / (NT - 1), i0 = (iu * NT + Math.max(0, it - 1)) * 2, i1 = (iu * NT + Math.min(NT - 1, it + 1)) * 2;
          let tx = src[i1] - src[i0], ty = src[i1 + 1] - src[i0 + 1]; const l = Math.hypot(tx, ty) || 1; tx /= l; ty /= l;
          const w = amp * smooth(0, .3, t) * Math.sin((t * freq + phase + drift * u) * Math.PI * 2);
          this.grid[(iu * NT + it) * 2] += -ty * w; this.grid[(iu * NT + it) * 2 + 1] += tx * w;
        }
      }
    }
    this.tips = tips.map(([u, l]) => ({ u, l }));
    const nu = [0, ...tips.slice(1).map(([u], i) => (u + tips[i][0]) / 2), 1];
    this.notches = notches.map((l, i) => ({ u: nu[i], l }));
    this.clump = clump; this.sharp = sharp;
  }
  // Raw surface point (bilinear on the grid).
  p(u, t, out = [0, 0]) {
    const fu = Math.min(1, Math.max(0, u)) * (NU - 1), ft = Math.min(1, Math.max(0, t)) * (NT - 1);
    const iu = Math.min(NU - 2, Math.floor(fu)), it = Math.min(NT - 2, Math.floor(ft)), a = fu - iu, b = ft - it, g = this.grid;
    for (let j = 0; j < 2; j++) {
      const v00 = g[(iu * NT + it) * 2 + j], v01 = g[(iu * NT + it + 1) * 2 + j], v10 = g[((iu + 1) * NT + it) * 2 + j], v11 = g[((iu + 1) * NT + it + 1) * 2 + j];
      out[j] = (v00 * (1 - b) + v01 * b) * (1 - a) + (v10 * (1 - b) + v11 * b) * a;
    }
    return out;
  }
  // The lock containing u: its tip, the notch on u's side and how far u is from the tip (0..1).
  lock(u) {
    let i = 0;
    while (i < this.tips.length - 1 && u > this.notches[i + 1].u) i++;
    const tip = this.tips[i], side = u < tip.u ? this.notches[i] : this.notches[i + 1];
    const s = Math.min(1, Math.abs(u - tip.u) / Math.max(1e-6, Math.abs(side.u - tip.u)));
    return { tip, side, s };
  }
  len(u) { const { tip, side, s } = this.lock(u); return side.l + (tip.l - side.l) * Math.pow(1 - s, this.sharp); }
  // Surface point with the lock clumping applied: strands gather toward their lock's point.
  q(u, t, out = [0, 0]) {
    const { tip, side } = this.lock(u);
    const c = tip.l > side.l ? this.clump * smooth(side.l, tip.l, t) : 0;
    return this.p(u + (tip.u - u) * c, t, out);
  }
  // Silhouette path, plus `ink`: the edges that get an outline (default: all but the root edge).
  outline(edges = 'left,bottom,right') {
    const bottom = [], us = [];
    for (let i = 0; i <= 480; i++) us.push(i / 480);
    for (const { u } of this.tips) us.push(u);
    us.sort((a, b) => a - b);
    for (const u of us) bottom.push(this.q(u, this.len(u)));
    const right = [], left = [], top = [];
    for (let i = 0; i <= 60; i++) { right.push(this.q(1, this.len(1) * (1 - i / 60))); left.push(this.q(0, this.len(0) * i / 60)); }
    for (let i = 0; i <= 60; i++) top.push(this.q(1 - i / 60, 0));
    const ring = [...left, ...bottom, ...right, ...top];
    const path = new Path2D(); path.moveTo(ring[0][0], ring[0][1]);
    for (const p of ring) path.lineTo(p[0], p[1]);
    path.closePath();
    // Inked edges in ring order, as separate runs so a skipped edge leaves a gap.
    const ink = new Path2D(), want = new Set(edges.split(','));
    for (const [name, pts] of [['left', left], ['bottom', bottom], ['right', right], ['top', top]]) {
      if (!want.has(name)) continue;
      ink.moveTo(pts[0][0], pts[0][1]);
      for (const p of pts) ink.lineTo(p[0], p[1]);
    }
    return { path, ink };
  }
}

// A scratch canvas with the same mapping as `g`, composited back in one go (optionally blurred).
// One canvas per size is reused, so a painting never holds more than one scratch at a time:
// finish with composite() before asking for the next.
const POOL = new Map();
export function scratch(g) {
  const key = `${g.canvas.width}x${g.canvas.height}`;
  let t = POOL.get(key);
  if (!t) { const c = document.createElement('canvas'); c.width = g.canvas.width; c.height = g.canvas.height; t = c.getContext('2d'); POOL.set(key, t); }
  if (t.reset) t.reset(); else { t.setTransform(1, 0, 0, 1, 0, 0); t.globalAlpha = 1; t.globalCompositeOperation = 'source-over'; t.filter = 'none'; t.setLineDash([]); t.clearRect(0, 0, t.canvas.width, t.canvas.height); }
  t.setTransform(g.getTransform()); t.lineJoin = 'round'; t.lineCap = 'round'; t.pxPerUnit = g.pxPerUnit;
  return t;
}
export function releaseScratch() { POOL.clear(); }
export function composite(g, t, clip, blurPx = 0, op = 'source-over', alpha = 1) {
  g.save(); if (clip) g.clip(clip); g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalCompositeOperation = op; g.globalAlpha = alpha;
  if (blurPx > 0) g.filter = `blur(${blurPx.toFixed(2)}px)`;
  g.drawImage(t.canvas, 0, 0); g.restore();
}

// Paint a sheet as one continuous mass of silky hair.
// light: tone shift across the piece (-..+), sheenAt/sheenAmp: the highlight band, ao: root shadow
// length, edgeInk: outline width (0 for none), crease: dark lines up from the notches between locks.
export function paintHair(g, sheet, o = {}) {
  const { strands = 240, width = .011, sheenAt = .3, sheenAmp = .5, sheenWidth = .07, light = 0, ao = .14, aoDepth = .3, base = .44,
    seed = 1, inkEdges = 'left,bottom,right', edgeInk = .0065, crease = .3, tipShade = .06, volume = .2, fibers = 1.6, soft = .9,
    sheen2At = .6, sheen2Amp = 0, sheen2Width = .1 } = o;
  const rand = rng(seed * 9973), shape = sheet.outline(inkEdges), px = g.pxPerUnit || 1000, pt = [0, 0];
  const shade = (u, t, len, sheen) => {
    const { s } = sheet.lock(u);
    let v = base + volume * (.55 - s * s) + light * (u - .5) + .1 * (noise(u * 9 + seed) - .5);
    v -= aoDepth * (1 - smooth(0, ao, t));
    v -= tipShade * smooth(.7, 1, t / Math.max(1e-3, len));
    const tc = sheenAt + .03 * Math.sin(u * 41 + seed) + .025 * (noise(u * 23 + seed * 3) - .5);
    v += sheen * Math.exp(-(((t - tc) / sheenWidth) ** 2));
    // Long pieces can carry a second, broader band further down the strands.
    if (sheen2Amp > 0) v += sheen * sheen2Amp / Math.max(1e-3, sheenAmp) * Math.exp(-(((t - tc - sheen2At + sheenAt) / sheen2Width) ** 2));
    return v;
  };
  // Underlayer: the whole silhouette in a mid-dark tone, so nothing shows through between strands.
  g.fillStyle = tone(base - .12); g.fill(shape.path);
  // Body: wide overlapping strands, segment-shaded, then softened as one image.
  const body = scratch(g);
  const N = strands, T = 64;
  for (let j = 0; j < N; j++) {
    const u = Math.min(1, Math.max(0, (j + .5 + (rand() - .5) * .8) / N)), len = sheet.len(u) * 1.02;
    const sheen = sheenAmp * (.5 + .5 * rand()), w = width * (.75 + .5 * rand());
    let prev = sheet.q(u, 0, [0, 0]);
    for (let k = 1; k <= T; k++) {
      const t = len * k / T, p = sheet.q(u, t, pt);
      body.strokeStyle = tone(shade(u, t - len / T / 2, len, sheen));
      body.lineWidth = w * (1 - .55 * smooth(.75, 1.02, t / len));
      body.beginPath(); body.moveTo(prev[0], prev[1]); body.lineTo(p[0], p[1]); body.stroke();
      prev[0] = p[0]; prev[1] = p[1];
    }
  }
  composite(g, body, shape.path, soft);
  g.save(); g.clip(shape.path);
  // Fine fibres: thin strands slightly lighter or darker than the body, for the silky texture.
  for (let j = 0; j < N * fibers; j++) {
    const u = rand(), len = sheet.len(u), t0 = rand() * .25 * len, t1 = len * (.8 + .2 * rand()), dv = (rand() - .5) * .26;
    g.globalAlpha = .22 + .2 * rand(); g.lineWidth = .0018 + .0018 * rand();
    g.strokeStyle = tone(shade(u, (t0 + t1) / 2, len, sheenAmp * .4) + dv);
    g.beginPath();
    for (let k = 0; k <= 24; k++) { const p = sheet.q(u, t0 + (t1 - t0) * k / 24, pt); if (k) g.lineTo(p[0], p[1]); else g.moveTo(p[0], p[1]); }
    g.stroke();
  }
  // Sheen streaks: tapered light strokes along the strands across the highlight band.
  const streak = (at, amp, wide) => {
    const u = rand(), tc = at + .03 * Math.sin(u * 41 + seed) + .025 * (noise(u * 23 + seed * 3) - .5);
    const half = wide * (.5 + rand()), a = Math.max(0, tc - half * (.6 + .5 * rand())), b = Math.min(sheet.len(u), tc + half);
    if (b <= a) return;
    const strength = amp * (.4 + .6 * rand());
    // One tapered spindle per streak (stacked short strokes show as a ladder of beads).
    const n = 14, L = [], R = [];
    for (let k = 0; k <= n; k++) {
      const tk = a + (b - a) * k / n, p = sheet.q(u, tk, [0, 0]), p2 = sheet.q(u, tk + .004, pt);
      let tx = p2[0] - p[0], ty = p2[1] - p[1]; const l = Math.hypot(tx, ty) || 1; tx /= l; ty /= l;
      const hw = .0027 * Math.sin(Math.PI * k / n) * (.6 + .5 * strength);
      L.push([p[0] - ty * hw, p[1] + tx * hw]); R.push([p[0] + ty * hw, p[1] - tx * hw]);
    }
    g.globalAlpha = .5 * strength; g.fillStyle = tone(.93);
    g.beginPath(); g.moveTo(L[0][0], L[0][1]);
    for (let k = 1; k <= n; k++) g.lineTo(L[k][0], L[k][1]);
    for (let k = n; k >= 0; k--) g.lineTo(R[k][0], R[k][1]);
    g.closePath(); g.fill();
  };
  if (sheenAmp > 0) for (let j = 0; j < N * .7; j++) streak(sheenAt, sheenAmp, sheenWidth);
  if (sheen2Amp > 0) for (let j = 0; j < N * .6; j++) streak(sheen2At, sheen2Amp, sheen2Width);
  // Creases: soft dark lines running up from the notches, so the locks read without hard seams.
  if (crease > 0) {
    for (let i = 1; i < sheet.notches.length - 1; i++) {
      const { u, l } = sheet.notches[i], up = Math.min(l, crease);
      for (let k = 0; k < 14; k++) {
        const ta = l - up * k / 14, tb = l - up * (k + 1) / 14, f = 1 - k / 14;
        const p0 = sheet.p(u, ta, [0, 0]), p1 = sheet.p(u, tb, pt);
        g.globalAlpha = .5 * f; g.lineWidth = .006 * f + .001; g.strokeStyle = HAIR.ink;
        g.beginPath(); g.moveTo(p0[0], p0[1]); g.lineTo(p1[0], p1[1]); g.stroke();
      }
    }
  }
  g.restore(); g.globalAlpha = 1;
  if (edgeInk > 0) { g.strokeStyle = HAIR.ink; g.lineWidth = edgeInk; g.stroke(shape.ink); }
  // Aux map (blue): how far each point lies along its strand from the sheen line, 0.5 on the line.
  if (g.aux) {
    const a = g.aux, Na = Math.max(24, Math.round(N / 3)), e0 = sheet.p(0, .3, [0, 0]), e1 = sheet.p(1, .3, [0, 0]);
    a.save(); a.clip(shape.path);
    a.lineWidth = Math.hypot(e1[0] - e0[0], e1[1] - e0[1]) / Na * 3.5;
    for (let j = 0; j < Na; j++) {
      const u = (j + .5) / Na, len = sheet.len(u) * 1.02, tc = sheenAt + .03 * Math.sin(u * 41 + seed) + .025 * (noise(u * 23 + seed * 3) - .5);
      const prev = sheet.q(u, 0, [0, 0]);
      for (let k = 1; k <= 28; k++) {
        const t = len * k / 28, p = sheet.q(u, t, pt);
        a.strokeStyle = `rgb(0,0,${Math.round(255 * Math.min(1, Math.max(0, .5 + t - len / 56 - tc)))})`;
        a.beginPath(); a.moveTo(prev[0], prev[1]); a.lineTo(p[0], p[1]); a.stroke();
        prev[0] = p[0]; prev[1] = p[1];
      }
    }
    a.restore();
  }
  return shape;
}

// A soft shadow cast by something resting on the hair (the headphone band), clipped to `clip`.
export function softShadow(g, clip, d, width, alpha, blurPx) {
  const t = scratch(g);
  t.strokeStyle = `rgba(8,4,6,${alpha})`; t.lineWidth = width; t.stroke(new Path2D(d));
  composite(g, t, clip, blurPx);
}

// The shadow of `shape` cast onto a surface `clip`, offset by (dx, dy) and softened.
export function dropShadow(g, clip, shape, dx, dy, color, blurPx) {
  const t = scratch(g);
  t.translate(dx, dy); t.fillStyle = color; t.fill(shape);
  composite(g, t, clip, blurPx);
}
