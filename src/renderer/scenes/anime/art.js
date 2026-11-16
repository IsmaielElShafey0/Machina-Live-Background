// Original vector artwork, authored in scene units and painted once at load. A negative canvas Y
// transform lets the same coordinates describe the artwork and the rig.
//
// The character follows the reference portrait: long, wavy dark-brown hair with side-swept bangs
// parted on her right, pale blue eyes, a thin black choker, a black camisole with fine straps and
// an oversized navy denim jacket worn off her left shoulder (brass buttons, flap chest pockets).
// Over-ear headphones sit on her head: the band over the crown, the cups over her ears.
// Her colours are fixed: no painting here reads the palette (the neon is added by material.js).
//
// The light comes from the upper left of the frame, so forms shade toward the lower right.
import * as THREE from 'three';
import { Sheet, paintHair, softShadow, dropShadow, tone, scratch, composite, rng } from './hair.js';

// Paint `draw` into a canvas texture covering `bounds`. Returns { map, aux }: aux is a small data
// texture the art shader lights the layer with. Red / green hold the outward direction of the
// nearest silhouette edge, scaled by how close it is (from a blurred copy of the layer's alpha),
// blue holds the strand parameter paintHair wrote (hair only).
export function texture(bounds, draw, resolution, { scale = 1, hair = false, rim = .05, aux = true } = {}) {
  const [x0, y0, x1, y1] = bounds;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(32, Math.round(resolution * scale));
  canvas.height = Math.max(32, Math.round(canvas.width * (y1 - y0) / (x1 - x0)));
  const g = canvas.getContext('2d');
  const sx = canvas.width / (x1 - x0), sy = canvas.height / (y1 - y0);
  g.setTransform(sx, 0, 0, -sy, -x0 * sx, y1 * sy);
  g.lineJoin = 'round'; g.lineCap = 'round';
  g.pxPerUnit = sx;
  const aw = Math.max(32, Math.round(canvas.width / 4)), ah = Math.max(32, Math.round(canvas.height / 4));
  let strands = null;
  if (hair) {
    strands = document.createElement('canvas'); strands.width = aw; strands.height = ah;
    g.aux = strands.getContext('2d');
    g.aux.setTransform(aw / (x1 - x0), 0, 0, -ah / (y1 - y0), -x0 * aw / (x1 - x0), y1 * ah / (y1 - y0));
    g.aux.lineCap = 'round'; g.aux.lineJoin = 'round';
  }
  draw(g);
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = 4;
  const data = aux ? auxTexture(canvas, strands, aw, ah, rim * aw / (x1 - x0)) : null;
  // The canvas is only needed for the upload: hand its memory back once the GPU has the pixels
  // (after a lost context the app reloads the page, which paints everything again).
  map.onUpdate = () => { canvas.width = canvas.height = 1; map.onUpdate = null; };
  return { map, aux: data };
}
function auxTexture(canvas, strands, w, h, rimPx) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true });
  const sigma = Math.max(1, rimPx * .5), margin = Math.ceil(sigma * 2.5);
  g.filter = `blur(${sigma.toFixed(2)}px)`; g.drawImage(canvas, 0, 0, w, h); g.filter = 'none';
  const src = g.getImageData(0, 0, w, h).data;
  let t = null;
  if (strands) { g.clearRect(0, 0, w, h); g.drawImage(strands, 0, 0); t = g.getImageData(0, 0, w, h).data; }
  const out = new Uint8Array(w * h * 4);
  const A = (x, y) => src[(Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))) * 4 + 3] / 255;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const gx = A(x + 1, y) - A(x - 1, y), gy = A(x, y + 1) - A(x, y - 1), l = Math.hypot(gx, gy);
      // Full at the silhouette (blurred alpha one half), gone where the blur no longer reaches,
      // and nothing along the canvas border, where the art is merely cut off.
      const s = l > 1e-4 ? Math.min(1, (1 - A(x, y)) * 2) * Math.min(1, Math.min(x, w - 1 - x, y, h - 1 - y) / margin) / l : 0;
      const i = (y * w + x) * 4, o = ((h - 1 - y) * w + x) * 4;   // data textures start at the bottom row
      out[o] = 127.5 - 127.5 * gx * s;
      out[o + 1] = 127.5 + 127.5 * gy * s;
      out[o + 2] = t && t[i + 3] > 8 ? t[i + 2] : 0;
      out[o + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(out, w, h, THREE.RGBAFormat);
  tex.minFilter = tex.magFilter = THREE.LinearFilter; tex.needsUpdate = true;
  return tex;
}

export function path(g, d, fill, stroke = '#1a1416', width = .009) {
  const p = typeof d === 'string' ? new Path2D(d) : d;
  if (fill) { g.fillStyle = fill; g.fill(p); }
  if (stroke) { g.strokeStyle = stroke; g.lineWidth = width; g.stroke(p); }
}
export function ellipse(g, x, y, rx, ry, fill, stroke = null, width = .008, rot = 0) {
  g.beginPath(); g.ellipse(x, y, rx, ry, rot, 0, Math.PI * 2);
  if (fill) { g.fillStyle = fill; g.fill(); }
  if (stroke) { g.strokeStyle = stroke; g.lineWidth = width; g.stroke(); }
}
function grad(g, x0, y0, x1, y1, stops) { const v = g.createLinearGradient(x0, y0, x1, y1); for (const [at, c] of stops) v.addColorStop(at, c); return v; }
function radial(g, x, y, r0, r1, stops) { const v = g.createRadialGradient(x, y, r0, x, y, r1); for (const [at, c] of stops) v.addColorStop(at, c); return v; }
// Soft form shading: paint on the scratch canvas, then blur it into `clip` (blur in scene units).
function soft(g, clip, blur, draw, op = 'source-over', alpha = 1) {
  const t = scratch(g); draw(t); composite(g, t, clip, blur * g.pxPerUnit, op, alpha);
}
function strokes(t, color, width, list) { t.strokeStyle = color; t.lineWidth = width; for (const d of list) t.stroke(new Path2D(d)); }

// Fixed character colours from the reference.
const SKIN = { base: '#f7e4dc', shade: '#ecc6bd', ink: '#6b4048' };
const DENIM = { base: '#2b3552', dark: '#1a2037', light: '#3e4b6e', edge: '#55648c', stitch: '#c59a68' };
const BRASS = { base: '#b38b56', light: '#f3d9a8', dark: '#5e4426' };

// ---------------------------------------------------------------------------------------- hair
// Every piece of hair is one continuous sheet (hair.js): strands flow from the part and the crown
// to pointed locks cut from the same surface, so there are no stacked blocks and no gaps. Only the
// outer edge of each piece is inked. Coordinates are the head frame unless noted.
// The headphone band rests on the hair; its inner edge (accessoriesArt) casts a soft shadow.
const BAND_INNER = 'M -.78 .4 C -.86 .86 -.55 1.2 0 1.21 C .55 1.2 .86 .86 .78 .4';
const once = (make) => { let v = null; return () => (v ??= make()); };

// Crown: the hair over the skull, behind the face. Two sheets fan out from the part on her right
// (viewer's left): one down the near side, one over the top and down the far side. The silhouette
// stands a little proud of the headphone band all round.
const crownSheets = once(() => ({
  near: new Sheet({
    guides: [
      [[-.29, 1.25], [-.27, 1.0], [-.25, .7], [-.25, .35], [-.27, 0], [-.32, -.34]],
      [[-.3, 1.27], [-.5, 1.17], [-.66, .96], [-.74, .62], [-.76, .22], [-.74, -.34]],
      [[-.3, 1.29], [-.6, 1.21], [-.85, .97], [-.97, .58], [-.99, .14], [-.93, -.36]],
    ],
    tips: [[.2, 1], [.55, .98], [.88, 1]], notches: [1, .93, .92, .97], clump: .4,
  }),
  far: new Sheet({
    guides: [
      [[-.27, 1.25], [-.18, 1.02], [-.04, .74], [.1, .42], [.2, .06], [.26, -.3]],
      [[-.28, 1.29], [-.02, 1.24], [.28, 1.1], [.5, .84], [.64, .46], [.68, .06], [.68, -.32]],
      [[-.3, 1.31], [.04, 1.33], [.44, 1.27], [.76, 1.07], [.94, .74], [1.0, .36], [.99, -.02], [.93, -.36]],
    ],
    tips: [[.2, 1], [.55, .98], [.88, 1]], notches: [1, .93, .92, .97], clump: .4,
  }),
}));
export function crownArt(g) {
  const { near, far } = crownSheets();
  // Underlayer over the whole skull so nothing behind can show between the two sheets.
  const dome = new Path2D('M -.3 1.29 C -.62 1.22 -.88 .98 -.98 .58 C -1.02 .2 -.98 -.1 -.93 -.36 L .93 -.36 C .98 -.1 1.01 .2 .99 .36 C .96 .74 .78 1.06 .44 1.27 C .2 1.34 -.1 1.33 -.3 1.29 Z');
  g.fillStyle = tone(.3); g.fill(dome);
  const a = paintHair(g, near, { seed: 3, strands: 160, width: .014, sheenAt: .2, sheenAmp: .3, light: -.08, ao: .1, crease: .12 });
  const b = paintHair(g, far, { seed: 5, strands: 260, width: .014, sheenAt: .19, sheenAmp: .32, light: .04, ao: .08, crease: .12 });
  const all = new Path2D(); all.addPath(a.path); all.addPath(b.path);
  softShadow(g, all, BAND_INNER, .09, .55, .03 * g.pxPerUnit);
}

// Bangs: side-swept from the part, one smooth mass. A short sheet frames the face on her right;
// its inner edge tucks under the main sheet all the way down, so the parting shows no skin. The
// main sheet sweeps across the forehead to her left: its strands lengthen away from the part, so
// its lower edge runs as one diagonal from the brow down across the outer third of her left eye
// and on past the cheek, where the hair gathers into a broad tapering lock (joined to the temple
// hair beside it as far as the cheekbone). The tips along that edge differ by a few hundredths,
// never a wedge of forehead. Being one sheet, the lock has no outline of its own inside the
// fringe: only its free edges are inked.
export const BANGS_BOUNDS = [-.92, -.72, .92, 1.26];
export const bangsSheets = once(() => ({
  near: new Sheet({
    guides: [
      [[-.29, 1.19], [-.28, .98], [-.26, .8], [-.24, .62], [-.19, .44], [-.13, .28], [-.09, .17]],
      [[-.42, 1.16], [-.47, .96], [-.5, .72], [-.5, .5], [-.48, .32], [-.46, .16]],
      [[-.56, 1.07], [-.7, .87], [-.79, .57], [-.82, .25], [-.8, -.04], [-.75, -.2]],
    ],
    tips: [[.08, 1], [.3, .96], [.52, 1], [.72, .98], [.92, 1]],
    notches: [.97, .94, .93, .94, .93, 1], clump: .5, sharp: 1.3,
  }),
  sweep: new Sheet({
    guides: [
      [[-.31, 1.19], [-.31, .98], [-.3, .8], [-.27, .62], [-.22, .46], [-.17, .34], [-.13, .26]],
      [[-.15, 1.21], [-.08, 1.02], [0, .8], [.07, .6], [.12, .44], [.16, .3], [.19, .19]],
      [[.02, 1.22], [.11, 1.04], [.18, .83], [.24, .62], [.28, .42], [.315, .22], [.335, .03]],
      [[.17, 1.21], [.29, 1.03], [.37, .8], [.415, .56], [.44, .32], [.455, .08], [.475, -.16], [.485, -.38], [.475, -.56]],
      [[.4, 1.18], [.56, .99], [.65, .75], [.69, .48], [.69, .2], [.66, -.05], [.62, -.28]],
      [[.57, 1.1], [.72, .92], [.81, .64], [.85, .34], [.85, .04], [.81, -.18]],
    ],
    tips: [[.04, 1], [.13, .96], [.22, 1], [.31, .97], [.6, 1], [.8, .96], [.94, 1]],
    notches: [.97, .945, .935, .95, .93, .8, .9, .97], clump: .55, sharp: 1.2,
  }),
}));
export function bangsArt(g) {
  const { near, sweep } = bangsSheets();
  const a = paintHair(g, near, { seed: 7, strands: 190, width: .012, sheenAt: .24, sheenAmp: .32, light: -.1, ao: .12, crease: .12, sheen2At: .62, sheen2Amp: .16 });
  const b = paintHair(g, sweep, { seed: 11, strands: 400, width: .012, sheenAt: .22, sheenAmp: .35, light: -.07, ao: .1, crease: .12, fibers: 2.1, sheen2At: .64, sheen2Amp: .34 });
  const all = new Path2D(); all.addPath(a.path); all.addPath(b.path);
  softShadow(g, all, BAND_INNER, .09, .6, .03 * g.pxPerUnit);
}

// Front locks pour over the shoulders from under the headphone cups (their roots stay hidden).
const lockSheetL = once(() => new Sheet({
  guides: [
    [[-.6, .04], [-.61, -.35], [-.6, -.8], [-.63, -1.25], [-.62, -1.7]],
    [[-.72, .06], [-.76, -.3], [-.78, -.75], [-.86, -1.2], [-.93, -1.65], [-.9, -2.1]],
    [[-.84, .04], [-.88, -.32], [-.93, -.78], [-1.03, -1.25], [-1.1, -1.72], [-1.05, -2.2]],
  ],
  tips: [[.14, .9], [.5, 1], [.86, .97]], notches: [.84, .8, .82, .9], clump: .5,
  wave: { amp: .045, freq: 2.3, phase: .1, drift: .2 },
}));
const lockSheetR = once(() => new Sheet({
  guides: [
    [[.64, .02], [.67, -.42], [.71, -.92], [.75, -1.42], [.72, -1.88]],
    [[.8, .04], [.86, -.42], [.92, -.92], [1.0, -1.42], [1.02, -1.88], [.96, -2.12]],
  ],
  tips: [[.25, .95], [.75, 1]], notches: [.88, .8, .9], clump: .5,
  wave: { amp: .045, freq: 2.2, phase: .35, drift: .2 },
}));
export const LOCK_BOUNDS_L = [-1.25, -2.45, -.35, .8], LOCK_BOUNDS_R = [.4, -2.35, 1.25, .3];
export function lockArtL(g) { paintHair(g, lockSheetL(), { seed: 13, strands: 150, width: .013, sheenAt: .3, sheenAmp: .28, light: -.06, ao: .08, aoDepth: .15, crease: .35 }); }
export function lockArtR(g) { paintHair(g, lockSheetR(), { seed: 17, strands: 110, width: .013, sheenAt: .32, sheenAmp: .28, light: .04, ao: .08, aoDepth: .15, crease: .35 }); }

// One half of the back hair (x ≥ 0 side; mirrored for the other), in the frame of a root at the
// crown. Long waves fan out past the shoulders and end in loose pointed curls.
export const BACK_HAIR_BOUNDS = [-.2, -3.2, 1.75, .7];
const backSheet = once(() => new Sheet({
  guides: [
    [[-.16, .62], [-.14, -.1], [-.12, -.9], [-.1, -1.7], [-.12, -2.4], [-.08, -2.92]],
    [[.25, .64], [.4, .1], [.48, -.6], [.54, -1.35], [.6, -2.1], [.56, -2.88]],
    [[.55, .54], [.82, .1], [.95, -.55], [1.06, -1.25], [1.18, -1.95], [1.16, -2.68]],
    [[.78, .38], [1.0, -.05], [1.16, -.66], [1.34, -1.35], [1.52, -2.0], [1.5, -2.58]],
  ],
  tips: [[.1, 1], [.36, .97], [.62, 1], [.88, .97]], notches: [.95, .86, .85, .87, .97], clump: .5,
  wave: { amp: .06, freq: 2.2, phase: 0, drift: .25 },
}));
export function backHairArt(g) {
  // The centre edge overlaps its mirrored twin, so it gets no ink (and the root edge stays clean).
  const shape = paintHair(g, backSheet(), { seed: 19, strands: 320, width: .018, sheenAt: .16, sheenAmp: .25, light: .06, ao: .1, aoDepth: .2, crease: .4, base: .4, inkEdges: 'bottom,right' });
  // Behind the neck and shoulders the hair hangs in the head's shadow, which sets it back.
  soft(g, shape.path, .13, (t) => { t.fillStyle = 'rgba(6,3,5,.45)'; t.fillRect(-.3, -2.35, .78, 1.95); });
}

// ---------------------------------------------------------------------------------------- face
// A soft jaw with full cheeks and a small rounded chin.
const FACE = 'M -.535 .62 C -.6 .34 -.598 -.06 -.54 -.33 C -.485 -.555 -.25 -.775 -.07 -.838 Q 0 -.862 .07 -.838 C .25 -.775 .485 -.555 .54 -.33 C .598 -.06 .6 .34 .535 .62 C .35 .95 -.35 .95 -.535 .62 Z';
const JAW = 'M -.575 -.1 C -.57 -.2 -.555 -.27 -.54 -.33 C -.485 -.555 -.25 -.775 -.07 -.838 Q 0 -.862 .07 -.838 C .25 -.775 .485 -.555 .54 -.33 C .555 -.27 .57 -.2 .575 -.1';
export function faceArt(g) {
  const face = new Path2D(FACE);
  g.fillStyle = grad(g, -.42, .75, .46, -.8, [[0, '#fff3ec'], [.5, SKIN.base], [1, '#f3d5cc']]); g.fill(face);
  // Soft forms: the side planes of both cheeks (deeper away from the light), the eye sockets and
  // the turn of the jaw into the chin.
  soft(g, face, .05, (t) => {
    strokes(t, 'rgba(226,160,156,.6)', .16, ['M .61 .5 C .65 .1 .63 -.2 .57 -.38 C .51 -.6 .29 -.8 .05 -.89']);
    strokes(t, 'rgba(234,178,170,.32)', .11, ['M -.61 .5 C -.65 .1 -.63 -.2 -.57 -.38 C -.51 -.6 -.29 -.8 -.05 -.89']);
    for (const s of [-1, 1]) ellipse(t, s * .3, .1, .25, .1, 'rgba(238,176,172,.24)');
  });
  soft(g, face, .02, (t) => {
    ellipse(t, -.03, -.735, .075, .028, 'rgba(255,249,244,.28)');          // light on the chin
    ellipse(t, -.2, -.33, .13, .09, 'rgba(255,250,246,.4)');               // and on the lit cheek
  });
  // The bangs' shadow on the forehead: a wide soft fall and a crisp cel edge inside it.
  const { near, sweep } = bangsSheets(), bangs = new Path2D();
  bangs.addPath(near.outline().path); bangs.addPath(sweep.outline().path);
  dropShadow(g, face, bangs, .018, -.08, 'rgba(228,160,160,.6)', .03 * g.pxPerUnit);
  dropShadow(g, face, bangs, .009, -.032, 'rgba(216,140,144,.5)', .005 * g.pxPerUnit);
  g.save(); g.clip(face);
  // One cel shadow down the side away from the light, cheek to jaw, with a warm terminator.
  path(g, 'M .63 .4 C .63 .1 .61 -.14 .555 -.34 C .5 -.57 .28 -.78 .08 -.85 C .23 -.75 .375 -.61 .435 -.44 C .485 -.29 .5 -.05 .485 .14 C .475 .28 .5 .36 .63 .4 Z', '#eebfb5', null);
  g.globalAlpha = .28; path(g, 'M .08 -.85 C .23 -.75 .375 -.61 .435 -.44 C .485 -.29 .5 -.05 .485 .14', null, '#f0a092', .006); g.globalAlpha = 1;
  // Nose: a small shaded side plane, the tip's shadow and a light on the tip.
  path(g, 'M .012 -.235 Q .04 -.285 .03 -.312 Q .012 -.328 -.006 -.32 Q .016 -.3 .012 -.235 Z', 'rgba(232,168,164,.42)', null);
  path(g, 'M -.01 -.322 Q .012 -.336 .032 -.32', null, '#cf9697', .006);
  ellipse(g, -.012, -.288, .008, .01, 'rgba(255,251,247,.6)');
  g.restore();
  g.globalAlpha = .75; path(g, face, null, SKIN.ink, .007); g.globalAlpha = 1;
  path(g, JAW, null, SKIN.ink, .0105);
}

export const BLUSH_BOUNDS = [-.68, -.36, .68, -.13];
export function blushArt(g) {
  for (const s of [-1, 1]) {
    const x = s * .4, y = -.245;
    g.save(); g.translate(x, y); g.scale(1, .5);
    ellipse(g, 0, 0, .17, .17, radial(g, 0, 0, .01, .17, [[0, 'rgba(246,110,132,.66)'], [.55, 'rgba(246,118,138,.34)'], [1, 'rgba(246,120,140,0)']]));
    g.restore();
    for (let i = -1; i <= 1; i++) path(g, `M ${x + i * .05 + .018} ${y + .03} L ${x + i * .05 - .018} ${y - .03}`, null, 'rgba(238,92,116,.55)', .007);
  }
}

// --------------------------------------------------------------------------------------- body
// Body frame: neck, collarbones, choker, black camisole and the off-shoulder denim jacket.
// Jacket panels (body frame), shared by the jacket art and its EL-wire piping.
const JACKET = {
  jl: 'M -.5 .98 Q -.78 .98 -1.0 .9 Q -1.36 .78 -1.58 .42 Q -1.74 .0 -1.78 -.6 L -1.84 -1.65 L -.6 -1.65 Q -.6 -.6 -.56 0 Q -.53 .5 -.5 .98 Z',
  pl: 'M -1.22 -.08 L -.78 -.06 L -.8 -.26 Q -1.0 -.34 -1.2 -.26 Z',
  cl: 'M -.36 1.06 Q -.48 1.18 -.62 1.14 Q -.86 1.06 -1.04 .9 Q -.86 .86 -.7 .7 Q -.6 .6 -.5 .52 Q -.46 .8 -.36 1.06 Z',
  jr: 'M .6 .4 Q .78 .6 1.1 .6 Q 1.42 .5 1.6 .2 Q 1.76 -.2 1.8 -.7 L 1.86 -1.65 L .62 -1.65 Q .62 -.6 .6 .0 Z',
  pr: 'M .8 -.08 L 1.24 -.1 L 1.22 -.28 Q 1.02 -.36 .82 -.28 Z',
  cr: 'M .56 .44 Q .66 .66 .9 .72 Q 1.2 .74 1.5 .5 Q 1.36 .4 1.12 .44 Q .86 .46 .72 .32 Z',
};
export const BODY_BOUNDS = [-2.05, -1.6, 2.05, 1.45];
const HEAD_Y = 2.02;    // the head frame's origin in the body frame

// A band of constant width running just inside the edge of panel `d`, from `a` to `b` in from it.
function band(g, d, a, b, color, alpha = 1, blur = 0) {
  const shape = new Path2D(d), t = scratch(g);
  t.save(); t.clip(shape); t.strokeStyle = color;
  t.lineWidth = 2 * b; t.stroke(shape);
  t.globalCompositeOperation = 'destination-out'; t.lineWidth = 2 * Math.max(a, 1e-4); t.stroke(shape);
  t.restore();
  composite(g, t, shape, blur * g.pxPerUnit, 'source-over', alpha);
}
// Erase whatever lies under a panel that sits on top (collars and flaps cover the jacket body).
function cover(g, d) {
  g.save(); g.clip(new Path2D(d)); g.globalCompositeOperation = 'destination-out';
  g.fillStyle = '#000'; g.fillRect(-2.1, -1.7, 4.2, 3.2); g.restore();
}
// Where the EL wire runs: just inside the edge of every jacket panel, collar and pocket flap.
const WIRE = { panel: .034, collar: .027, flap: .021, width: .011 };

// Denim: a shaded fill, twill ribs at two scales and slubs along the warp.
function denim(g, d, gx0, gy0, gx1, gy1, seed) {
  const p = new Path2D(d), rand = rng(seed);
  g.fillStyle = grad(g, gx0, gy0, gx1, gy1, [[0, DENIM.light], [.4, DENIM.base], [1, DENIM.dark]]); g.fill(p);
  g.save(); g.clip(p);
  g.globalAlpha = .1; g.strokeStyle = '#93a3cf'; g.lineWidth = .0035; g.beginPath();
  for (let x = -3.7; x < 2.2; x += .016) { g.moveTo(x, -1.7); g.lineTo(x + 1.6, 1.5); }
  g.stroke();
  g.globalAlpha = .13; g.strokeStyle = '#070a15'; g.lineWidth = .003; g.beginPath();
  for (let x = -3.7; x < 2.2; x += .047) { g.moveTo(x + .008, -1.7); g.lineTo(x + 1.608, 1.5); }
  g.stroke();
  g.lineWidth = .003;
  for (let i = 0; i < 900; i++) {
    const x = -2 + rand() * 4, y = -1.65 + rand() * 2.7, l = .02 + .08 * rand();
    g.globalAlpha = .05 + .09 * rand(); g.strokeStyle = rand() > .5 ? '#a9b8e2' : '#04060e';
    g.beginPath(); g.moveTo(x, y); g.lineTo(x + .003, y - l); g.stroke();
  }
  g.restore(); g.globalAlpha = 1;
  return p;
}
// Felled seams: a dark groove, the worn light edge beside it and two rows of topstitching.
function seams(g, clip, list) {
  soft(g, clip, .004, (t) => strokes(t, 'rgba(150,170,222,.42)', .03, list), 'screen');
  const t = scratch(g);
  t.setLineDash([.021, .014]); t.lineCap = 'butt';
  strokes(t, DENIM.stitch, .03, list);
  t.globalCompositeOperation = 'destination-out'; t.setLineDash([]);
  strokes(t, '#000', .018, list);
  composite(g, t, clip, 0, 'source-over', .62);
  g.save(); g.clip(clip); for (const d of list) path(g, d, null, 'rgba(7,9,20,.85)', .006); g.restore();
}
function button(g, x, y, r = .046) {
  ellipse(g, x + .005, y - .009, r, r, 'rgba(4,6,14,.6)');
  ellipse(g, x, y, r, r, radial(g, x - r * .35, y + r * .35, r * .05, r * 1.1, [[0, BRASS.light], [.45, BRASS.base], [1, BRASS.dark]]), '#2a1d0f', .005);
  ellipse(g, x, y, r * .66, r * .66, null, 'rgba(70,46,20,.75)', .005);
  ellipse(g, x, y, r * .58, r * .58, null, 'rgba(255,236,190,.3)', .003);
  ellipse(g, x - r * .3, y + r * .32, r * .17, r * .12, 'rgba(255,251,238,.9)');
}
// A chest pocket: the stitched patch, then the flap with its shadow, wire casing and button.
function pocket(g, panel, patch, flap, bx, by, seed) {
  g.save(); g.clip(panel);
  g.globalAlpha = .28; path(g, patch, '#0a0d1b', null); g.globalAlpha = 1;
  g.restore();
  seams(g, panel, [patch]);
  dropShadow(g, panel, new Path2D(flap), .008, -.03, 'rgba(4,6,14,.6)', .012 * g.pxPerUnit);
  const f = denim(g, flap, bx - .25, by + .2, bx + .2, by - .1, seed);
  soft(g, f, .01, (t) => strokes(t, 'rgba(150,170,222,.4)', .02, [flap]), 'screen');
  path(g, f, null, '#0a0e1b', .01);
  band(g, flap, WIRE.flap - .003, WIRE.flap + WIRE.width + .003, '#080a13', .9);
  button(g, bx, by, .036);
}

export function bodyArt(g) {
  // Skin: neck, shoulders and upper chest down to the camisole's neckline.
  const skin = new Path2D('M -.17 1.45 L -.18 1.02 Q -.22 .92 -.46 .86 Q -.9 .8 -1.08 .62 Q -1.2 .45 -1.2 .1 L 1.2 .1 Q 1.22 .5 1.08 .66 Q .9 .82 .46 .86 Q .22 .92 .18 1.02 L .17 1.45 Z');
  g.fillStyle = grad(g, -.7, 1.3, .7, .1, [[0, '#fdeee7'], [.5, SKIN.base], [1, '#f0d2c9']]); g.fill(skin);
  soft(g, skin, .035, (t) => {
    strokes(t, 'rgba(224,160,156,.5)', .07, ['M .2 1.4 L .2 1.0']);                    // the neck turns away from the light
    strokes(t, 'rgba(228,170,164,.28)', .05, ['M -.2 1.4 L -.2 1.0']);
    ellipse(t, -.3, .905, .2, .03, 'rgba(228,166,160,.32)'); ellipse(t, .3, .905, .2, .03, 'rgba(228,166,160,.42)');   // hollows above the collarbones
    ellipse(t, 0, .58, .3, .12, 'rgba(230,172,166,.26)');                              // the chest falls away toward the neckline
    strokes(t, 'rgba(224,158,154,.55)', .1, ['M 1.02 .78 Q 1.2 .6 1.22 .2']);          // outer edge of the bare shoulder
    ellipse(t, .86, .665, .15, .08, 'rgba(255,251,247,.65)');                          // and the light on its cap
  });
  // The head's shadow on the neck: a crisp cel shape, softer and deepest right under the jaw.
  const neck = new Path2D('M -.21 1.46 L .21 1.46 L .21 .985 Q .13 1.015 .04 1.085 Q -.08 1.165 -.21 1.19 Z');
  soft(g, skin, .014, (t) => { t.translate(0, -.03); t.fillStyle = 'rgba(218,152,150,.45)'; t.fill(neck); });
  g.save(); g.clip(skin);
  g.fillStyle = SKIN.shade; g.fill(neck);
  g.globalAlpha = .55; path(g, 'M .21 .985 Q .13 1.015 .04 1.085 Q -.08 1.165 -.21 1.19', null, '#f2a598', .007); g.globalAlpha = 1;
  g.restore();
  soft(g, skin, .04, (t) => { t.fillStyle = 'rgba(206,134,138,.6)'; t.fillRect(-.3, 1.27, .6, .3); });
  g.save(); g.clip(skin);
  // Collarbones (a shadow line under a line of light) and the notch between them.
  for (const s of [-1, 1]) {
    path(g, `M ${s * .07} .8 Q ${s * .3} .845 ${s * .58} .81`, null, '#dcaaa6', .011);
    g.globalAlpha = .6; path(g, `M ${s * .1} .826 Q ${s * .3} .866 ${s * .54} .836`, null, '#fffaf5', .008); g.globalAlpha = 1;
  }
  path(g, 'M -.05 .78 Q 0 .74 .05 .78', null, '#d9a9a6', .008);
  g.restore();
  path(g, skin, null, SKIN.ink, .009);

  // Thin black choker with a satin edge, and its contact shadow.
  soft(g, skin, .008, (t) => strokes(t, 'rgba(196,124,130,.55)', .024, ['M -.19 1.04 Q 0 .986 .19 1.04']));
  path(g, 'M -.19 1.115 Q 0 1.062 .19 1.115 L .19 1.05 Q 0 .997 -.19 1.05 Z', '#131116', '#050405', .006);
  g.globalAlpha = .8; path(g, 'M -.165 1.099 Q 0 1.049 .165 1.099', null, '#5a536c', .006); g.globalAlpha = 1;

  // Black camisole: a straight neckline with a slim satin hem, fine straps over both shoulders.
  const cami = new Path2D('M -.56 .44 Q 0 .36 .56 .44 L .64 -1.65 L -.64 -1.65 Z');
  g.fillStyle = grad(g, 0, .45, 0, -1.6, [[0, '#23212a'], [.35, '#16151b'], [1, '#0c0b0f']]); g.fill(cami);
  soft(g, cami, .05, (t) => {
    t.fillStyle = grad(t, 0, .42, 0, -.6, [[0, 'rgba(104,100,138,.42)'], [.5, 'rgba(84,80,112,.16)'], [1, 'rgba(84,80,112,0)']]); t.fillRect(-.5, -.6, .95, 1.02);   // satin catching the light
    strokes(t, 'rgba(96,92,126,.3)', .04, ['M -.22 -.1 Q -.15 -.8 -.25 -1.6', 'M .1 -.2 Q .17 -.9 .08 -1.6', 'M .34 -.1 Q .3 -.8 .38 -1.6']);
    strokes(t, 'rgba(0,0,0,.5)', .1, ['M -.6 .42 Q -.63 -.6 -.62 -1.6', 'M .6 .42 Q .64 -.6 .63 -1.6']);        // shade inside the jacket
  });
  g.save(); g.clip(cami);
  path(g, 'M -.56 .425 Q 0 .345 .56 .425', null, '#3d394a', .024);
  path(g, 'M -.56 .409 Q 0 .329 .56 .409', null, '#09080b', .004);
  g.restore();
  path(g, cami, null, '#050406', .009);
  for (const s of [-1, 1]) {
    path(g, `M ${s * .38} .43 Q ${s * .42} .62 ${s * .5} .84`, null, '#121116', .024);
    g.globalAlpha = .7; path(g, `M ${s * .376} .43 Q ${s * .416} .62 ${s * .496} .84`, null, '#3d394a', .005); g.globalAlpha = 1;
  }

  // Jacket, her right side (viewer's left): on the shoulder, collar standing up by the neck. The
  // sleeve hangs from a dropped armhole seam; a yoke seam crosses the chest above the pocket.
  const jl = denim(g, JACKET.jl, -1.5, .9, -.7, -1.5, 5);
  soft(g, jl, .045, (t) => {
    t.fillStyle = 'rgba(8,11,24,.34)'; t.fill(new Path2D('M -1.26 .5 Q -1.3 -.2 -1.27 -1.7 L -1.9 -1.7 L -1.8 -.4 Q -1.72 .1 -1.56 .4 Z'));
    strokes(t, 'rgba(5,7,16,.62)', .1, ['M -.54 .7 Q -.62 0 -.62 -1.65']);
    strokes(t, 'rgba(5,7,16,.6)', .12, ['M -.5 .56 Q -.72 .66 -1.02 .86']);
    strokes(t, 'rgba(5,7,16,.45)', .07, ['M -1.02 .5 Q -1.0 0 -1.1 -.5', 'M -1.5 .1 Q -1.42 -.3 -1.56 -.75', 'M -1.36 -.55 Q -1.52 -.8 -1.44 -1.15', 'M -1.7 -.9 Q -1.5 -1.2 -1.62 -1.6', 'M -.92 -.75 Q -.98 -1.2 -.9 -1.65']);
    strokes(t, 'rgba(122,142,200,.5)', .06, ['M -.72 .9 Q -1.1 .84 -1.42 .52', 'M -1.6 0 Q -1.56 -.3 -1.66 -.7', 'M -1.3 -.62 Q -1.42 -.86 -1.36 -1.1', 'M -1.1 .3 Q -1.1 -.1 -1.18 -.45']);
  });
  seams(g, jl, ['M -1.0 .88 Q -1.24 .5 -1.25 -.1 Q -1.27 -.9 -1.24 -1.65', 'M -.6 -.01 Q -.9 -.035 -1.25 -.03', 'M -.725 .62 Q -.705 0 -.745 -1.65', 'M -.86 -.64 L -.83 -1.65', 'M -1.14 -.64 L -1.17 -1.65']);
  path(g, jl, null, '#0a0e1b', .013);
  band(g, JACKET.jl, WIRE.panel - .003, WIRE.panel + WIRE.width + .003, '#080a13', .9);
  pocket(g, jl, 'M -1.2 -.2 L -.8 -.2 L -.82 -.63 L -1.0 -.69 L -1.18 -.63 Z', JACKET.pl, -1.0, -.25, 23);
  for (const y of [.36, -.12, -.6, -1.08, -1.56]) button(g, -.66, y);
  dropShadow(g, jl, new Path2D(JACKET.cl), .012, -.04, 'rgba(4,6,14,.6)', .014 * g.pxPerUnit);
  const cl = new Path2D(JACKET.cl);
  g.fillStyle = grad(g, -.9, 1.1, -.5, .6, [[0, DENIM.edge], [.5, DENIM.light], [1, DENIM.base]]); g.fill(cl);
  soft(g, cl, .012, (t) => strokes(t, 'rgba(5,7,16,.5)', .06, ['M -.4 1.0 Q -.5 .8 -.52 .56']));
  seams(g, cl, ['M -.43 1.04 Q -.62 1.1 -.97 .9']);
  path(g, cl, null, '#0a0e1b', .012);
  band(g, JACKET.cl, WIRE.collar - .003, WIRE.collar + WIRE.width + .003, '#080a13', .9);

  // Jacket, her left side (viewer's right): slipped off the shoulder onto the upper arm, so the
  // denim bunches round the arm and the collar has fallen open.
  const jr = denim(g, JACKET.jr, 1.6, .5, .7, -1.4, 9);
  soft(g, jr, .045, (t) => {
    t.fillStyle = 'rgba(8,11,24,.36)'; t.fill(new Path2D('M 1.27 .5 Q 1.3 -.2 1.28 -1.7 L 1.9 -1.7 L 1.82 -.5 Q 1.74 0 1.58 .26 Z'));
    strokes(t, 'rgba(5,7,16,.62)', .1, ['M .62 .36 Q .68 -.3 .66 -1.65']);
    strokes(t, 'rgba(5,7,16,.6)', .12, ['M .6 .34 Q .86 .5 1.2 .52 Q 1.38 .48 1.52 .36']);
    strokes(t, 'rgba(5,7,16,.45)', .07, ['M 1.0 .3 Q 1.02 -.1 1.1 -.5', 'M 1.5 -.05 Q 1.4 -.4 1.54 -.8', 'M 1.34 -.6 Q 1.5 -.85 1.42 -1.2', 'M 1.7 -.95 Q 1.5 -1.25 1.62 -1.6', 'M .92 -.78 Q .98 -1.2 .92 -1.65', 'M 1.2 .42 Q 1.4 .2 1.62 .1']);
    strokes(t, 'rgba(122,142,200,.5)', .06, ['M 1.62 -.1 Q 1.58 -.4 1.68 -.75', 'M 1.3 -.66 Q 1.42 -.9 1.36 -1.14', 'M 1.1 .2 Q 1.1 -.15 1.18 -.45', 'M 1.3 .36 Q 1.46 .22 1.6 .02']);
  });
  seams(g, jr, ['M 1.16 .58 Q 1.28 .2 1.27 -.3 Q 1.28 -1.0 1.25 -1.65', 'M .62 -.02 Q .9 -.05 1.27 -.05', 'M .745 .36 Q .725 -.3 .765 -1.65', 'M .86 -.66 L .83 -1.65', 'M 1.16 -.66 L 1.19 -1.65']);
  // Bound buttonholes on this front edge.
  g.save(); g.clip(jr);
  for (const y of [.2, -.28, -.76, -1.24]) { path(g, `M .645 ${y} L .715 ${y}`, null, DENIM.stitch, .02); path(g, `M .65 ${y} L .71 ${y}`, null, '#070913', .008); }
  g.restore();
  path(g, jr, null, '#0a0e1b', .013);
  band(g, JACKET.jr, WIRE.panel - .003, WIRE.panel + WIRE.width + .003, '#080a13', .9);
  pocket(g, jr, 'M .82 -.22 L 1.22 -.22 L 1.2 -.65 L 1.02 -.71 L .84 -.65 Z', JACKET.pr, 1.02, -.27, 29);
  dropShadow(g, jr, new Path2D(JACKET.cr), .01, -.04, 'rgba(4,6,14,.6)', .014 * g.pxPerUnit);
  const cr = new Path2D(JACKET.cr);
  g.fillStyle = grad(g, 1.3, .7, .7, .35, [[0, DENIM.edge], [.5, DENIM.light], [1, DENIM.base]]); g.fill(cr);
  soft(g, cr, .012, (t) => strokes(t, 'rgba(5,7,16,.45)', .05, ['M .62 .44 Q .82 .5 1.1 .46 Q 1.3 .42 1.44 .46']));
  seams(g, cr, ['M .64 .5 Q .9 .68 1.4 .52']);
  path(g, cr, null, '#0a0e1b', .012);
  band(g, JACKET.cr, WIRE.collar - .003, WIRE.collar + WIRE.width + .003, '#080a13', .9);

  // The front locks' shadows, warm on her skin and deep on the denim.
  const locks = new Path2D(), up = new DOMMatrix().translate(0, HEAD_Y);
  locks.addPath(lockSheetL().outline().path, up); locks.addPath(lockSheetR().outline().path, up);
  dropShadow(g, skin, locks, .04, -.04, 'rgba(214,146,146,.5)', .03 * g.pxPerUnit);
  const coat = new Path2D(); for (const d of [JACKET.jl, JACKET.jr, JACKET.cl, JACKET.cr]) coat.addPath(new Path2D(d));
  dropShadow(g, coat, locks, .04, -.04, 'rgba(4,6,14,.42)', .03 * g.pxPerUnit);
}

// The EL wire's light: white, read through its alpha by wireMaterial, which colours each side,
// keeps both level with the headphone LEDs and runs every kick down it. A bright core in the
// casing bodyArt drew, and a soft spill that stays on the fabric.
export function trimArt(g) {
  const wire = (d, inset) => {
    band(g, d, Math.max(0, inset - WIRE.width * 2.5), inset + WIRE.width * 4, '#fff', .13, .012);
    band(g, d, inset, inset + WIRE.width, '#fff', 1, .0012);
  };
  wire(JACKET.jl, WIRE.panel); wire(JACKET.jr, WIRE.panel);
  for (const d of [JACKET.cl, JACKET.cr, JACKET.pl, JACKET.pr]) cover(g, d);
  wire(JACKET.cl, WIRE.collar); wire(JACKET.cr, WIRE.collar);
  wire(JACKET.pl, WIRE.flap); wire(JACKET.pr, WIRE.flap);
}

// Both LED colours at the same luminance: the brighter one is scaled down to the dimmer one, and
// `boost` (applied to the shared level) brings both back up, so neither side outshines the other.
// `cap` is the highest level at which neither colour clips to white.
const luminance = (c) => .2126 * c.r + .7152 * c.g + .0722 * c.b;
export function ledColors(p) {
  const left = new THREE.Color(p.secondary), right = new THREE.Color(p.primary);
  const ll = luminance(left), lr = luminance(right), lo = Math.max(1e-3, Math.min(ll, lr)), hi = Math.max(ll, lr);
  if (ll > lr) left.multiplyScalar(lo / ll); else right.multiplyScalar(lo / lr);
  const peak = Math.max(left.r, left.g, left.b, right.r, right.g, right.b);
  return { left, right, boost: Math.min(2.6, hi / lo), cap: 2.3 / Math.max(.2, peak) };
}

// ---------------------------------------------------------------------------------- headphones
// Over-ear headphones: a padded band over the crown, metal sliders, yokes and cups seated over
// the ears at the side of the head, cushions against the head. Each cup is turned a little
// toward the viewer, so its outer plate shows as an ellipse with a dark channel for the LED ring
// (lit by ringMaterial).
export const CUP = [.845, -.12];
export function accessoriesArt(g) {
  const band = new Path2D('M -.83 .44 C -.92 .9 -.6 1.27 0 1.29 C .6 1.27 .92 .9 .83 .44 L .755 .44 C .835 .86 .54 1.195 0 1.2 C -.54 1.195 -.835 .86 -.755 .44 Z');
  g.fillStyle = grad(g, 0, 1.3, 0, .4, [[0, '#5a6072'], [.12, '#2d313d'], [.6, '#191c25'], [1, '#11131a']]); g.fill(band);
  soft(g, band, .012, (t) => {
    strokes(t, 'rgba(196,206,232,.6)', .016, ['M -.7 1.02 C -.5 1.262 .5 1.262 .7 1.02']);                                  // light along the top
    strokes(t, 'rgba(0,0,0,.65)', .034, ['M -.765 .5 C -.82 .88 -.52 1.19 0 1.195 C .52 1.19 .82 .88 .765 .5']);            // the padded underside
  });
  g.globalAlpha = .4; path(g, 'M -.795 .5 C -.868 .885 -.565 1.228 0 1.24 C .565 1.228 .868 .885 .795 .5', null, '#7c8499', .004); g.globalAlpha = 1;
  path(g, band, null, '#07080c', .009);
  for (const s of [-1, 1]) {
    g.save(); g.scale(s, 1);
    // Metal slider with its notches, the band's end cap and the status LED's lens.
    path(g, 'M .758 .47 L .842 .47 L .832 .22 L .768 .22 Z', grad(g, .758, 0, .842, 0, [[0, '#8d96a8'], [.35, '#f0f3f8'], [.6, '#aab3c4'], [1, '#5f6778']]), '#22262f', .006);
    for (let k = 0; k < 4; k++) path(g, `M .773 ${.405 - k * .04} L .827 ${.405 - k * .04}`, null, 'rgba(70,78,94,.8)', .004);
    path(g, 'M .742 .5 L .858 .5 L .852 .43 L .748 .43 Z', '#1d202a', '#07080c', .006);
    ellipse(g, .8, .31, .013, .013, '#e6ecf6', '#39404f', .003);
    // Yoke: the fork that holds the cup.
    path(g, 'M .7 .235 Q .8 .315 .9 .235 L .945 0 L .905 -.01 L .875 .185 Q .8 .24 .725 .185 L .705 .03 L .665 .04 Z',
      grad(g, .66, .3, .95, 0, [[0, '#4d5364'], [.5, '#2a2e3a'], [1, '#151820']]), '#07080c', .007);
    g.globalAlpha = .6; path(g, 'M .716 .224 Q .8 .288 .884 .224', null, '#8c95aa', .006); g.globalAlpha = 1;
    // Ear cushion pressed against the side of the head.
    const cushion = new Path2D('M .615 .145 Q .55 -.12 .615 -.385 Q .665 -.42 .705 -.375 Q .665 -.12 .705 .135 Q .665 .18 .615 .145 Z');
    g.fillStyle = grad(g, .56, 0, .71, 0, [[0, '#08090d'], [.5, '#1e212b'], [1, '#0c0e13']]); g.fill(cushion);
    g.globalAlpha = .5; path(g, 'M .633 .1 Q .59 -.12 .633 -.34', null, '#4c5364', .007); g.globalAlpha = 1;
    path(g, cushion, null, '#040507', .006);
    // Cup shell: graphite, lit along its upper curve, dark underneath and against the cushion.
    const shell = new Path2D('M .665 .155 Q .8 .215 .935 .135 Q 1.012 -.11 .948 -.375 Q .8 -.465 .665 -.395 Q .628 -.12 .665 .155 Z');
    g.fillStyle = grad(g, .64, .1, 1.0, -.3, [[0, '#474e60'], [.4, '#282c37'], [1, '#0e1015']]); g.fill(shell);
    soft(g, shell, .014, (t) => {
      strokes(t, 'rgba(214,224,248,.55)', .022, ['M .7 .122 Q .8 .172 .91 .102']);
      strokes(t, 'rgba(0,0,0,.6)', .07, ['M .7 -.4 Q .82 -.46 .95 -.36']);
      strokes(t, 'rgba(0,0,0,.42)', .05, ['M .67 .12 Q .64 -.12 .67 -.37']);
    });
    path(g, shell, null, '#05060a', .011);
    // Outer plate: bevel, the LED channel and a brushed centre.
    ellipse(g, CUP[0], CUP[1], .128, .228, grad(g, .72, .1, .97, -.35, [[0, '#2c313d'], [1, '#12141a']]), '#565e74', .006);
    ellipse(g, CUP[0], CUP[1], .105, .195, null, '#030407', .024);
    ellipse(g, CUP[0], CUP[1], .074, .145, grad(g, .77, 0, .92, -.25, [[0, '#20242e'], [1, '#0c0e13']]), '#414859', .004);
    g.restore();
  }
}

function text(g, t, x, y, size, color) {
  g.save(); g.translate(x, y); g.scale(1, -1); g.font = `600 ${size}px "Segoe UI",sans-serif`; g.fillStyle = color; g.fillText(t, 0, 0); g.restore();
}
export const SLEEP_BOUNDS = [1, .2, 1.85, 1.10];
export function sleepArt(g, p) {
  text(g, 'z', 1.09, .29, .14, p.secondary);
  text(g, 'z', 1.29, .49, .2, p.secondary);
  text(g, 'Z', 1.51, .75, .25, p.primary);
}
