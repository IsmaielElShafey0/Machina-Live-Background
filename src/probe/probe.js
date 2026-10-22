'use strict';

// Hidden helper page: opens a newly added video, picture or portrait, draws its preview (thumb.jpg)
// and picks the colors for its "From the wallpaper" palette. The job arrives in the URL hash:
// { type, media | layers: { idle, background }, base } with file names relative to `base`.

const W = 640, H = 360;

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`can't open ${url}`));
    img.src = url;
  });
}

function loadVideoFrame(url) {
  return new Promise((resolve, reject) => {
    const v = document.createElement('video');
    v.muted = true;
    v.preload = 'auto';
    v.onerror = () => reject(new Error(`can't play ${url}`));
    v.onloadedmetadata = () => { v.currentTime = Math.min(1.5, (v.duration || 3) / 3); };
    // The frame at the seek point may not be drawable yet: wait until it has been presented.
    v.onseeked = () => {
      let done = false;
      const ready = () => { if (!done) { done = true; resolve(v); } };
      if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(ready);
      setTimeout(ready, 700);
    };
    v.src = url;
  });
}

// True when the canvas is (almost) all black.
function blank(canvas) {
  const c = document.createElement('canvas');
  c.width = 32;
  c.height = 18;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(canvas, 0, 0, 32, 18);
  const px = g.getImageData(0, 0, 32, 18).data;
  for (let i = 0; i < px.length; i += 4) if (px[i] + px[i + 1] + px[i + 2] > 24) return false;
  return true;
}

const size = (el) => [el.videoWidth || el.naturalWidth || el.width, el.videoHeight || el.naturalHeight || el.height];

function cover(ctx, el, w, h) {
  const [iw, ih] = size(el);
  const s = Math.max(w / iw, h / ih);
  ctx.drawImage(el, (w - iw * s) / 2, (h - ih * s) / 2, iw * s, ih * s);
}

// Hue histogram of the saturated, bright pixels → up to three vivid colors.
function pickColors(canvas) {
  const small = document.createElement('canvas');
  small.width = 64;
  small.height = 36;
  const sx = small.getContext('2d', { willReadFrequently: true });
  sx.drawImage(canvas, 0, 0, 64, 36);
  const px = sx.getImageData(0, 0, 64, 36).data;
  const bins = new Float64Array(36);
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3] < 128) continue;
    const r = px[i] / 255, g = px[i + 1] / 255, b = px[i + 2] / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    const s = max ? d / max : 0;
    if (s < 0.22 || max < 0.2) continue;
    let h = max === r ? (g - b) / d : max === g ? 2 + (b - r) / d : 4 + (r - g) / d;
    h = ((h * 60) + 360) % 360;
    bins[Math.floor(h / 10) % 36] += s * max * s;
  }
  const smooth = bins.map((v, i) => v + 0.5 * (bins[(i + 35) % 36] + bins[(i + 1) % 36]));
  const order = [...smooth.keys()].sort((a, b) => smooth[b] - smooth[a]).filter((i) => smooth[i] > 0);
  const picked = [];
  for (const i of order) {
    if (picked.every((j) => Math.min(Math.abs(i - j), 36 - Math.abs(i - j)) >= 5)) picked.push(i);
    if (picked.length === 3) break;
  }
  const hex = (h, s, v) => {
    const f = (n) => { const k = (n + h / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
    return '#' + [f(5), f(3), f(1)].map((c) => Math.round(c * 255).toString(16).padStart(2, '0')).join('');
  };
  if (!picked.length) return null;
  const hue = (i) => i * 10 + 5;
  const primary = hue(picked[0]);
  const secondary = picked[1] !== undefined ? hue(picked[1]) : (primary + 150) % 360;
  const accent = picked[2] !== undefined ? hue(picked[2]) : (primary + 40) % 360;
  return { primary: hex(primary, 0.85, 1), secondary: hex(secondary, 0.8, 1), accent: hex(accent, 0.45, 1) };
}

async function run() {
  const job = JSON.parse(decodeURIComponent(location.hash.slice(1)));
  const url = (f) => new URL(f.split('/').map(encodeURIComponent).join('/'), job.base).href;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  let info = {};
  const open = (f) => (/\.(mp4|webm|mov|m4v|ogv)$/i.test(f) ? loadVideoFrame(url(f)) : loadImage(url(f)));

  if (job.type === 'portrait') {
    const g = ctx.createRadialGradient(W / 2, H * 0.45, 10, W / 2, H * 0.45, W * 0.6);
    g.addColorStop(0, '#1a1d33');
    g.addColorStop(1, '#030308');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    if (job.layers.background) cover(ctx, await open(job.layers.background), W, H);
    const idle = await loadImage(url(job.layers.idle));
    const [iw, ih] = size(idle);
    const s = Math.min((H * 0.92) / ih, (W * 0.9) / iw);
    const layer = document.createElement('canvas');
    layer.width = W;
    layer.height = H;
    layer.getContext('2d').drawImage(idle, (W - iw * s) / 2, H - ih * s, iw * s, ih * s);
    ctx.drawImage(layer, 0, 0);
    info = { width: iw, height: ih, colors: pickColors(layer) };
  } else {
    const el = await open(job.media);
    cover(ctx, el, W, H);
    // A video can still hand over an empty frame; give it a moment and draw again.
    for (let i = 0; i < 4 && el.tagName === 'VIDEO' && blank(canvas); i++) {
      await new Promise((r) => setTimeout(r, 300));
      cover(ctx, el, W, H);
    }
    const [w, h] = size(el);
    info = { width: w, height: h, duration: el.duration || 0, colors: pickColors(canvas) };
  }
  return { ...info, thumb: canvas.toDataURL('image/jpeg', 0.86) };
}

run().then((r) => window.probe.done(r), (err) => window.probe.done({ error: String(err && err.message || err) }));
