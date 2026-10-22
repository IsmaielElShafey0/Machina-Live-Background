// Original vector artwork, authored in scene units. Textures are regenerated only on palette change.
// A negative canvas Y transform lets the same coordinates describe the artwork and the rig.
//
// The character follows the reference portrait: long, wavy dark-brown hair with side-swept bangs
// parted on her right, pale blue eyes, a thin black choker, a black camisole with fine straps and
// an oversized navy denim jacket worn off her left shoulder (brass buttons, flap chest pockets).
// Over-ear headphones sit on her head: the band over the crown, the cups over her ears.
import * as THREE from 'three';
import { Sheet, paintHair, softShadow, dropShadow, tone } from './hair.js';

export function texture(bounds, draw, palette, resolution = 1536) {
  const [x0, y0, x1, y1] = bounds;
  const canvas = document.createElement('canvas');
  canvas.width = resolution;
  canvas.height = Math.round(resolution * (y1 - y0) / (x1 - x0));
  const g = canvas.getContext('2d');
  g.setTransform(canvas.width / (x1 - x0), 0, 0, -canvas.height / (y1 - y0), -x0 * canvas.width / (x1 - x0), y1 * canvas.height / (y1 - y0));
  g.lineJoin = 'round'; g.lineCap = 'round';
  g.pxPerUnit = canvas.width / (x1 - x0);
  draw(g, palette);
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = 8;
  return map;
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
// Fixed character colours from the reference (palettes only tint the neon and the headphone LEDs).
const SKIN = { base: '#f7e4dc', shade: '#e8c3bb', deep: '#d4a3a2', ink: '#6b4048' };
const DENIM = { base: '#2b3552', dark: '#1a2037', deep: '#121729', light: '#3e4b6e', edge: '#55648c', stitch: '#b88d62' };
const BRASS = { base: '#b38b56', light: '#e2c08a', dark: '#5e4426' };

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
  const a = paintHair(g, near, { seed: 3, strands: 160, width: .014, sheenAt: .2, sheenAmp: .55, light: -.08, ao: .1, crease: .12 });
  const b = paintHair(g, far, { seed: 5, strands: 260, width: .014, sheenAt: .19, sheenAmp: .6, light: .04, ao: .08, crease: .12 });
  const all = new Path2D(); all.addPath(a.path); all.addPath(b.path);
  softShadow(g, all, BAND_INNER, .09, .55, .03 * g.pxPerUnit);
}

// Bangs: side-swept from the part. A short sheet frames the face on her right; the main sheet
// sweeps across the forehead to her left in pointed locks, with a fine lock between the eyes, one
// long lock over the outer part of her left eye and the temple hair beside her left cheek.
export const bangsSheets = once(() => ({
  near: new Sheet({
    guides: [
      [[-.3, 1.19], [-.31, .98], [-.33, .76], [-.36, .54], [-.39, .36], [-.4, .26]],
      [[-.42, 1.16], [-.5, .96], [-.57, .72], [-.61, .46], [-.63, .2], [-.6, -.02]],
      [[-.56, 1.07], [-.7, .87], [-.79, .57], [-.82, .25], [-.8, -.04], [-.75, -.2]],
    ],
    tips: [[.12, .98], [.5, 1], [.9, 1]], notches: [.95, .78, .8, 1], clump: .55,
  }),
  sweep: new Sheet({
    guides: [
      [[-.31, 1.19], [-.3, .98], [-.26, .74], [-.18, .5], [-.1, .28], [-.04, .07]],
      [[-.12, 1.21], [-.02, 1.02], [.1, .78], [.2, .54], [.25, .3], [.26, .12]],
      [[.1, 1.22], [.26, 1.05], [.42, .8], [.52, .52], [.54, .24], [.5, -.02], [.42, -.2]],
      [[.34, 1.19], [.52, 1.0], [.65, .74], [.72, .44], [.73, .14], [.7, -.1]],
      [[.55, 1.11], [.71, .92], [.8, .64], [.84, .34], [.84, .04], [.8, -.18]],
    ],
    tips: [[.03, 1], [.17, .84], [.32, .77], [.5, 1], [.7, .88], [.93, 1]],
    notches: [.86, .62, .6, .57, .55, .64, .96], clump: .6,
  }),
}));
export function bangsArt(g) {
  const { near, sweep } = bangsSheets();
  const a = paintHair(g, near, { seed: 7, strands: 150, width: .012, sheenAt: .24, sheenAmp: .6, light: -.1, ao: .12, crease: .3 });
  const b = paintHair(g, sweep, { seed: 11, strands: 300, width: .012, sheenAt: .22, sheenAmp: .65, light: -.14, ao: .1, crease: .32 });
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
export function lockArtL(g) { paintHair(g, lockSheetL(), { seed: 13, strands: 150, width: .013, sheenAt: .3, sheenAmp: .5, light: -.06, ao: .08, aoDepth: .15, crease: .35 }); }
export function lockArtR(g) { paintHair(g, lockSheetR(), { seed: 17, strands: 110, width: .013, sheenAt: .32, sheenAmp: .5, light: .04, ao: .08, aoDepth: .15, crease: .35 }); }
export const lockArt = lockArtL;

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
  paintHair(g, backSheet(), { seed: 19, strands: 320, width: .018, sheenAt: .16, sheenAmp: .45, light: .06, ao: .1, aoDepth: .2, crease: .4, base: .4, inkEdges: 'bottom,right' });
}
// Neon rim light just inside the outer edge of the back hair, painted white and tinted per side.
export function backHairGlowArt(g) {
  const s = backSheet(), { path } = s.outline(), edge = [];
  for (let i = 0; i <= 80; i++) edge.push(s.q(1, s.len(1) * i / 80));
  g.save(); g.clip(path);
  for (const [w, a] of [[.12, .18], [.045, .5], [.016, 1]]) {
    g.globalAlpha = a; g.strokeStyle = '#ffffff'; g.lineWidth = w;
    g.beginPath(); edge.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]))); g.stroke();
  }
  g.restore(); g.globalAlpha = 1;
}
export const tailArt = backHairArt;
export const tailGlowArt = backHairGlowArt;

// ---------------------------------------------------------------------------------------- face
export function faceArt(g, p) {
  const outline = 'M -.54 .6 C -.62 .3 -.6 -.1 -.52 -.36 C -.42 -.6 -.17 -.8 0 -.85 C .17 -.8 .42 -.6 .52 -.36 C .6 -.1 .62 .3 .54 .6 C .35 .95 -.35 .95 -.54 .6 Z';
  const skin = grad(g, -.4, .7, .45, -.8, [[0, '#fff3ec'], [.45, SKIN.base], [1, '#efcfc8']]);
  path(g, outline, skin, SKIN.ink, .011);
  g.save(); g.clip(new Path2D(outline));
  // Cel shadow on her right cheek (light from the left of the frame is the city's), jaw and under the bangs.
  path(g, 'M .58 .5 C .6 .2 .62 -.12 .52 -.36 Q .38 -.6 .12 -.76 Q .4 -.6 .5 -.4 C .58 -.2 .56 .2 .5 .52 Z', SKIN.shade, null);
  g.restore();
  // Soft shadow the bangs cast on the forehead (offset down and away from the key light).
  const { near, sweep } = bangsSheets(), shade = new Path2D();
  shade.addPath(near.outline().path); shade.addPath(sweep.outline().path);
  dropShadow(g, new Path2D(outline), shade, .018, -.05, 'rgba(206,138,140,.7)', .014 * g.pxPerUnit);
  // Small straight nose: a soft side line and a tiny tip shadow.
  path(g, 'M .012 -.2 Q .03 -.27 .014 -.305', null, '#d9a6a5', .006);
  path(g, 'M -.012 -.318 Q .01 -.33 .03 -.318', null, '#cf9a9b', .006);
  g.globalAlpha = .35; path(g, 'M -.05 -.68 Q 0 -.69 .05 -.68', null, '#fff0e8', .012); g.globalAlpha = 1;
}

export function blushArt(g) {
  for (const s of [-1, 1]) {
    ellipse(g, s * .4, -.24, .17, .07, radial(g, s * .4, -.24, .01, .17, [[0, 'rgba(240,120,140,.42)'], [1, 'rgba(240,120,140,0)']]));
  }
}

// --------------------------------------------------------------------------------------- body
// Body frame: neck, collarbones, choker, black camisole and the off-shoulder denim jacket.
// Jacket panels (body frame), shared by the jacket art and its neon piping.
const JACKET = {
  jl: 'M -.5 .98 Q -.78 .98 -1.0 .9 Q -1.36 .78 -1.58 .42 Q -1.74 .0 -1.78 -.6 L -1.84 -1.65 L -.6 -1.65 Q -.6 -.6 -.56 0 Q -.53 .5 -.5 .98 Z',
  pl: 'M -1.22 -.08 L -.78 -.06 L -.8 -.26 Q -1.0 -.34 -1.2 -.26 Z',
  cl: 'M -.36 1.06 Q -.48 1.18 -.62 1.14 Q -.86 1.06 -1.04 .9 Q -.86 .86 -.7 .7 Q -.6 .6 -.5 .52 Q -.46 .8 -.36 1.06 Z',
  jr: 'M .6 .4 Q .78 .6 1.1 .6 Q 1.42 .5 1.6 .2 Q 1.76 -.2 1.8 -.7 L 1.86 -1.65 L .62 -1.65 Q .62 -.6 .6 .0 Z',
  pr: 'M .8 -.08 L 1.24 -.1 L 1.22 -.28 Q 1.02 -.36 .82 -.28 Z',
  cr: 'M .56 .44 Q .66 .66 .9 .72 Q 1.2 .74 1.5 .5 Q 1.36 .4 1.12 .44 Q .86 .46 .72 .32 Z',
};
export const BODY_BOUNDS = [-2.05, -1.6, 2.05, 1.45];
function denimTwill(g, clip) {
  g.save(); g.clip(clip);
  g.globalAlpha = .07; g.strokeStyle = '#8c9bc4'; g.lineWidth = .004;
  g.beginPath();
  for (let x = -3.2; x < 3.2; x += .022) { g.moveTo(x, -1.7); g.lineTo(x + 1.6, 1.5); }
  g.stroke();
  g.globalAlpha = .1; g.strokeStyle = '#0b0f1d'; g.lineWidth = .003;
  g.beginPath();
  for (let x = -3.2; x < 3.2; x += .05) { g.moveTo(x + .01, -1.7); g.lineTo(x + 1.61, 1.5); }
  g.stroke();
  g.restore();
}
function stitch(g, d, alpha = .55) {
  g.save(); g.setLineDash([.022, .016]); g.globalAlpha = alpha;
  path(g, d, null, DENIM.stitch, .0055);
  g.restore();
}
function button(g, x, y, r = .042) {
  ellipse(g, x, y - .006, r, r, BRASS.dark);
  ellipse(g, x, y, r, r, radial(g, x - r * .3, y + r * .3, r * .1, r, [[0, BRASS.light], [.6, BRASS.base], [1, BRASS.dark]]), '#2f2112', .005);
  ellipse(g, x, y, r * .55, r * .55, null, 'rgba(60,40,20,.6)', .004);
}
export function bodyArt(g) {
  // Skin: neck, shoulders and upper chest down to the camisole's neckline.
  const skin = 'M -.17 1.45 L -.18 1.02 Q -.22 .92 -.46 .86 Q -.9 .8 -1.08 .62 Q -1.2 .45 -1.2 .1 L -.5 .1 L .5 .1 L 1.2 .1 Q 1.22 .5 1.08 .66 Q .9 .82 .46 .86 Q .22 .92 .18 1.02 L .17 1.45 Z';
  path(g, skin, grad(g, -.6, 1.2, .6, .2, [[0, '#fbebe4'], [.5, SKIN.base], [1, '#efd2ca']]), SKIN.ink, .01);
  g.save(); g.clip(new Path2D(skin));
  // Shadow under the jaw and on the neck's right side.
  path(g, 'M -.2 1.45 L .2 1.45 L .2 1.12 Q 0 1.04 -.2 1.14 Z', SKIN.shade, null);
  path(g, 'M .06 1.12 Q .14 1.0 .19 .98 L .2 1.45 L .12 1.45 Z', SKIN.deep, null);
  // Collarbones and the notch between them.
  path(g, 'M -.07 .8 Q -.3 .84 -.56 .81', null, '#d7a9a6', .012);
  path(g, 'M .07 .8 Q .3 .84 .56 .81', null, '#d7a9a6', .012);
  path(g, 'M -.05 .78 Q 0 .74 .05 .78', null, '#d7a9a6', .008);
  // Soft shading around the shoulders.
  g.globalAlpha = .5;
  path(g, 'M .82 .78 Q 1.06 .64 1.12 .3 L 1.25 .3 L 1.25 .9 Z', SKIN.shade, null);
  path(g, 'M -.82 .78 Q -1.06 .64 -1.12 .3 L -1.25 .3 L -1.25 .9 Z', SKIN.shade, null);
  g.globalAlpha = 1;
  g.restore();

  // Thin black choker.
  path(g, 'M -.19 1.11 Q 0 1.06 .19 1.11 L .19 1.05 Q 0 1.0 -.19 1.05 Z', '#141216', '#050405', .006);
  path(g, 'M -.17 1.095 Q 0 1.05 .17 1.095', null, '#4a4250', .006);

  // Black camisole: straight neckline, fine straps over both shoulders.
  const cami = 'M -.56 .44 Q 0 .36 .56 .44 L .62 -1.65 L -.62 -1.65 Z';
  path(g, cami, grad(g, 0, .45, 0, -1.6, [[0, '#1c1a1f'], [.4, '#121115'], [1, '#0b0a0d']]), '#050406', .01);
  g.save(); g.clip(new Path2D(cami));
  g.globalAlpha = .35; path(g, 'M -.5 .4 Q 0 .32 .5 .4', null, '#3a3540', .012); g.globalAlpha = 1;
  // Gentle drape folds.
  for (const [x, a] of [[-.2, .18], [.08, .14], [.3, .16]]) { g.globalAlpha = a; path(g, `M ${x} .3 Q ${x + .05} -.5 ${x - .02} -1.6`, null, '#3b3742', .02); }
  g.globalAlpha = 1;
  g.restore();
  for (const s of [-1, 1]) path(g, `M ${s * .38} .43 Q ${s * .42} .62 ${s * .5} .84`, null, '#0d0c0f', .022);

  // Jacket, her right side (viewer's left): on the shoulder, collar standing up by the neck.
  const jl = JACKET.jl;
  path(g, jl, grad(g, -1.6, .8, -.6, -1.4, [[0, DENIM.light], [.35, DENIM.base], [1, DENIM.dark]]), '#0b0f1c', .014);
  denimTwill(g, new Path2D(jl));
  g.save(); g.clip(new Path2D(jl));
  // Inner fold shadow along the front edge and under the arm, a highlight on the shoulder.
  path(g, 'M -.56 .6 Q -.66 0 -.7 -1.65 L -.6 -1.65 Q -.6 -.6 -.56 0 Z', DENIM.deep, null);
  g.globalAlpha = .55; path(g, 'M -1.5 .38 Q -1.62 -.2 -1.66 -1.65 L -1.84 -1.65 L -1.78 -.4 Z', DENIM.deep, null); g.globalAlpha = 1;
  g.globalAlpha = .45; path(g, 'M -1.05 .86 Q -1.36 .74 -1.5 .5 Q -1.3 .62 -1.0 .74 Z', DENIM.edge, null); g.globalAlpha = 1;
  for (const [x0, y0, x1, y1] of [[-1.3, -.55, -1.05, -.75], [-1.42, -.9, -1.18, -1.05], [-1.36, .1, -1.12, -.05]]) { g.globalAlpha = .4; path(g, `M ${x0} ${y0} Q ${(x0 + x1) / 2 + .03} ${(y0 + y1) / 2 + .05} ${x1} ${y1}`, null, DENIM.deep, .018); }
  g.globalAlpha = 1;
  // Shoulder yoke seam and placket stitching.
  stitch(g, 'M -.62 .62 Q -1.0 .55 -1.46 .3');
  stitch(g, 'M -.62 .58 Q -.58 0 -.64 -1.6');
  stitch(g, 'M -.69 .58 Q -.66 0 -.71 -1.6');
  g.restore();
  // Chest flap pocket with a button.
  const pl = JACKET.pl;
  path(g, 'M -1.2 -.2 L -.8 -.2 L -.82 -.62 L -1.18 -.62 Z', DENIM.dark, '#0b0f1c', .01);
  stitch(g, 'M -1.17 -.22 L -1.15 -.6 L -.85 -.6 L -.83 -.22', .45);
  path(g, pl, DENIM.base, '#0b0f1c', .01);
  stitch(g, 'M -1.19 -.1 L -.81 -.09 L -.82 -.24 Q -1.0 -.31 -1.18 -.24 Z', .5);
  button(g, -1.0, -.24, .033);
  // Front buttons down the placket.
  for (const y of [.36, -.12, -.6, -1.08, -1.56]) button(g, -.63, y, .038);
  // Standing collar by the neck.
  const cl = JACKET.cl;
  path(g, cl, grad(g, -.9, 1.1, -.5, .6, [[0, DENIM.edge], [.5, DENIM.light], [1, DENIM.base]]), '#0b0f1c', .012);
  stitch(g, 'M -.42 1.03 Q -.6 1.1 -.96 .9', .5);

  // Jacket, her left side (viewer's right): slipped down off the shoulder onto the upper arm.
  const jr = JACKET.jr;
  path(g, jr, grad(g, 1.6, .5, .7, -1.4, [[0, DENIM.light], [.35, DENIM.base], [1, DENIM.dark]]), '#0b0f1c', .014);
  denimTwill(g, new Path2D(jr));
  g.save(); g.clip(new Path2D(jr));
  path(g, 'M .6 .3 Q .7 -.4 .72 -1.65 L .62 -1.65 Q .62 -.6 .6 0 Z', DENIM.deep, null);
  g.globalAlpha = .55; path(g, 'M 1.55 .12 Q 1.66 -.4 1.7 -1.65 L 1.86 -1.65 L 1.8 -.6 Z', DENIM.deep, null); g.globalAlpha = 1;
  for (const [x0, y0, x1, y1] of [[1.3, -.5, 1.06, -.68], [1.44, -.92, 1.2, -1.08]]) { g.globalAlpha = .4; path(g, `M ${x0} ${y0} Q ${(x0 + x1) / 2 - .03} ${(y0 + y1) / 2 + .05} ${x1} ${y1}`, null, DENIM.deep, .018); }
  g.globalAlpha = 1;
  stitch(g, 'M .64 .3 Q .62 -.4 .66 -1.6');
  stitch(g, 'M .71 .3 Q .69 -.4 .73 -1.6');
  g.restore();
  const pr = JACKET.pr;
  path(g, 'M .82 -.22 L 1.22 -.22 L 1.2 -.64 L .84 -.64 Z', DENIM.dark, '#0b0f1c', .01);
  stitch(g, 'M .85 -.24 L .87 -.62 L 1.17 -.62 L 1.19 -.24', .45);
  path(g, pr, DENIM.base, '#0b0f1c', .01);
  stitch(g, 'M .82 -.11 L 1.21 -.12 L 1.2 -.26 Q 1.02 -.33 .84 -.26 Z', .5);
  button(g, 1.02, -.26, .033);
  // Buttonholes on this front edge.
  for (const y of [.2, -.28, -.76, -1.24]) path(g, `M .66 ${y} L .74 ${y}`, null, '#0d1120', .012);
  // The collar, fallen open around the upper arm.
  const cr = JACKET.cr;
  path(g, cr, grad(g, 1.3, .7, .7, .35, [[0, DENIM.edge], [.5, DENIM.light], [1, DENIM.base]]), '#0b0f1c', .012);
  stitch(g, 'M .64 .46 Q .9 .66 1.42 .5', .5);
}

// Neon piping sewn into the jacket: a thin light line set just inside the edges of each jacket
// panel, collar and pocket flap, clipped to the fabric so it never floats off the coat, with a soft
// glow that stays on the denim. Her right side uses the secondary colour and her left the primary,
// balanced to the same brightness as the headphone LEDs; the layer gain pulses it with the beat.
function piping(g, d, color, inset = .035, width = .014) {
  const shape = new Path2D(d);
  // Draw on a scratch canvas so cutting the inset band out does not touch other lines.
  const c = g.canvas, tmp = document.createElement('canvas');
  tmp.width = c.width; tmp.height = c.height;
  const t = tmp.getContext('2d');
  t.setTransform(g.getTransform()); t.lineJoin = 'round'; t.lineCap = 'round';
  t.save(); t.clip(shape); t.strokeStyle = color;
  t.globalAlpha = .18; t.lineWidth = 2 * (inset + width * 5); t.stroke(shape);
  t.globalAlpha = 1; t.lineWidth = 2 * (inset + width); t.stroke(shape);
  t.globalCompositeOperation = 'destination-out';
  t.lineWidth = 2 * inset; t.stroke(shape);
  t.restore();
  g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.drawImage(tmp, 0, 0); g.restore();
}
// Erase whatever lies under a panel that sits on top (collars and flaps cover the jacket body).
function cover(g, d) {
  g.save(); g.clip(new Path2D(d)); g.globalCompositeOperation = 'destination-out';
  g.fillStyle = '#000'; g.fillRect(-2.1, -1.7, 4.2, 3.2); g.restore();
}
export function trimArt(g, p) {
  const led = ledColors(p);
  piping(g, JACKET.jl, led.left);
  piping(g, JACKET.jr, led.right);
  for (const d of [JACKET.cl, JACKET.cr, JACKET.pl, JACKET.pr]) cover(g, d);
  piping(g, JACKET.cl, led.left, .028, .011);
  piping(g, JACKET.cr, led.right, .028, .011);
  piping(g, JACKET.pl, led.left, .022, .009);
  piping(g, JACKET.pr, led.right, .022, .009);
}

// Both LED colours at the same luminance: the brighter one is scaled down to the dimmer one in the
// texture, and `boost` (applied as the layer gain) brings both back up, so neither side outshines the other.
const luminance = (c) => .2126 * c.r + .7152 * c.g + .0722 * c.b;
export function ledColors(p) {
  const left = new THREE.Color(p.secondary), right = new THREE.Color(p.primary);
  const ll = luminance(left), lr = luminance(right), lo = Math.max(1e-3, Math.min(ll, lr)), hi = Math.max(ll, lr);
  if (ll > lr) left.multiplyScalar(lo / ll); else right.multiplyScalar(lo / lr);
  return { left: '#' + left.getHexString(), right: '#' + right.getHexString(), boost: Math.min(2.6, hi / lo), gainLeft: hi / Math.max(1e-3, ll), gainRight: hi / Math.max(1e-3, lr) };
}

// ---------------------------------------------------------------------------------- headphones
// Over-ear headphones: a padded band over the crown, sliders, yokes and cups seated over the ears
// at the side of the head (ears sit between eye and mouth level), cushions against the head.
export function accessoriesArt(g, p) {
  // Band: outer shell arc riding on top of the hair, with a padded underside.
  const band = 'M -.83 .44 C -.92 .9 -.6 1.27 0 1.29 C .6 1.27 .92 .9 .83 .44 L .76 .44 C .84 .86 .54 1.19 0 1.2 C -.54 1.19 -.84 .86 -.76 .44 Z';
  path(g, band, grad(g, 0, 1.3, 0, .4, [[0, '#4a4f5e'], [.25, '#262a35'], [1, '#14171f']]), '#07080c', .01);
  path(g, 'M -.6 1.1 C -.4 1.24 .4 1.24 .6 1.1', null, '#7a8194', .012);
  path(g, 'M -.74 .7 C -.76 .98 -.5 1.17 0 1.18 C .5 1.17 .76 .98 .74 .7', null, '#0c0e13', .02);
  for (const s of [-1, 1]) {
    g.save(); g.scale(s, 1);
    // Metal slider and fork.
    path(g, 'M .76 .46 L .84 .46 L .83 .24 L .77 .24 Z', grad(g, .76, 0, .84, 0, [[0, '#9aa3b4'], [.5, '#dfe5ee'], [1, '#6f7788']]), '#22262f', .006);
    for (let k = 0; k < 4; k++) path(g, `M .775 ${.42 - k * .05} L .835 ${.42 - k * .05}`, null, '#5d6575', .005);
    path(g, 'M .7 .22 Q .8 .3 .9 .22 L .91 .1 L .88 .1 L .87 .2 Q .8 .25 .73 .2 L .72 .1 L .69 .1 Z', '#2a2f3b', '#07080c', .007);
    // Cup: seen from the front it is a rounded, slightly tapered capsule at the side of the head.
    const cup = 'M .64 .12 Q .78 .16 .92 .1 Q .99 -.1 .93 -.34 Q .79 -.42 .64 -.36 Q .6 -.12 .64 .12 Z';
    path(g, cup, grad(g, .64, 0, .96, 0, [[0, '#1b1e27'], [.45, '#323846'], [.8, '#232733'], [1, '#121419']]), '#06070a', .012);
    // Ear cushion pressed against the side of the head.
    path(g, 'M .6 .1 Q .55 -.12 .6 -.34 Q .66 -.36 .68 -.32 Q .64 -.12 .68 .08 Q .65 .12 .6 .1 Z', '#0d0f14', '#050608', .006);
    g.globalAlpha = .4; path(g, 'M .615 .06 Q .58 -.12 .615 -.3', null, '#3c4250', .008); g.globalAlpha = 1;
    // Outer plate with the LED ring (lit in earGlowArt) and a brushed-metal centre.
    ellipse(g, .86, -.12, .052, .16, '#14171e', '#46506a', .008);
    ellipse(g, .875, -.12, .028, .1, grad(g, .85, 0, .9, 0, [[0, '#8f97a8'], [.5, '#d4dae4'], [1, '#5f6677']]), '#2a2e38', .004);
    // Highlights along the cup's upper edge.
    g.globalAlpha = .6; path(g, 'M .68 .1 Q .8 .14 .9 .08', null, '#6c7488', .01); g.globalAlpha = 1;
    g.restore();
  }
}
export function earGlowArt(g, p) {
  const led = ledColors(p);
  for (const s of [-1, 1]) {
    g.save(); g.scale(s, 1);
    ellipse(g, .86, -.12, .056, .166, null, s < 0 ? led.left : led.right, .014);
    path(g, 'M .94 .02 Q .97 -.12 .94 -.28', null, s < 0 ? led.left : led.right, .012);
    ellipse(g, .8, .31, .012, .012, p.accent);
    g.restore();
  }
}

// Painted key/rim layers along the face outline.
export function leftRimArt(g, p) {
  g.globalAlpha = .12;
  path(g, 'M -.6 .38 Q -.65 .02 -.53 -.38 Q -.36 -.66 -.05 -.79', null, p.secondary, .025);
  g.globalAlpha = .24;
  path(g, 'M -.6 .2 Q -.62 -.12 -.53 -.36 Q -.37 -.58 -.16 -.71', null, p.secondary, .007);
  g.globalAlpha = 1;
}
export function rightRimArt(g, p) {
  g.globalAlpha = .1;
  path(g, 'M .6 .34 Q .65 -.01 .53 -.37 Q .36 -.64 .05 -.79', null, p.primary, .028);
  g.globalAlpha = .26;
  path(g, 'M .6 .2 Q .6 -.15 .52 -.36 Q .31 -.65 .17 -.71', null, p.primary, .008);
  g.globalAlpha = 1;
}

function text(g, t, x, y, size, color, align = 'left') {
  g.save(); g.translate(x, y); g.scale(1, -1); g.font = `600 ${size}px "Segoe UI",sans-serif`; g.textAlign = align; g.fillStyle = color; g.fillText(t, 0, 0); g.restore();
}
export function sleepArt(g, p) {
  text(g, 'z', 1.09, .29, .14, p.secondary);
  text(g, 'z', 1.29, .49, .2, p.secondary);
  text(g, 'Z', 1.51, .75, .25, p.primary);
}
