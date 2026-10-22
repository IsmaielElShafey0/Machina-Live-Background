import * as THREE from 'three';
import { Stage } from '../core/stage.js';
import { KickEnvelope } from '../core/glow.js';

// Machina's light show for wallpapers people add (videos, pictures, portraits). The wallpaper's
// `effects` option picks how much of it plays:
//   off     the picture alone
//   subtle  drifting light motes, sparks on the kick, a soft glow pulse
//   full    all of that plus the spectrum halo with its shockwaves, light shafts and the scanline finish
// The picture itself is drawn by the wallpaper; fx only adds light around it.

export const POST = {
  off: { bloom: 0, aberration: 0, scan: 0, grain: 0, vignette: 0 },
  subtle: { bloom: 0.75, aberration: 0.4, scan: 0, grain: 0.018, vignette: 0.35 },
  full: { bloom: 1, aberration: 0.9, scan: 0.022, grain: 0.03, vignette: 0.7 },
};

// head: where the halo sits (world units; the camera looks at the origin from z = 10). emitters:
// where sparks rise from.
export function createFx(ctx, level, { head = [0, 0, 0], halo = {}, emitters } = {}) {
  const { renderer, scene, quality } = ctx;
  const kick = new KickEnvelope(5);
  scene.background = new THREE.Color(0x000000);
  if (level === 'off') {
    return {
      kick, level, post: POST.off, anchors: { head: new THREE.Vector3(...head), roll: 0, emitters: [] },
      setPalette() {}, setView() {}, setPixelScale() {},
      update(dt, t, audio, perf) { kick.update(dt, t, audio, perf); },
    };
  }
  const full = level === 'full';
  const haloOpts = full ? { radius: 1.2, offset: [0, 0, -2.2], follow: 0, ...halo } : false;
  const stage = new Stage(renderer, scene, quality, {
    fog: false,
    env: false,
    lights: { key: false, rims: false, under: false, core: false },
    halo: haloOpts,
    beams: full ? { positions: [[-4.6, 7, -5], [4.6, 7, -5]], wide: [[-11, 7.5, -7], [11, 7.5, -7]], intensity: 0.8, colors: ['primary', 'secondary', 'secondary', 'primary'] } : false,
    dust: { count: Math.round((quality.dust ?? 2000) * (full ? 0.8 : 0.45)), area: { x: [-11, 11], y: [-6.5, 6.5], z: [-8, 3] }, clear: false, size: full ? 42 : 34 },
    sparks: { max: full ? 420 : 220, burst: full ? 7 : 4, rate: full ? 1 : 0.5 },
  });
  const anchors = {
    head: new THREE.Vector3(...head),
    roll: 0,
    emitters: emitters || [new THREE.Vector3(-5, -4.6, 0), new THREE.Vector3(5, -4.6, 0), new THREE.Vector3(0, -5, 1)],
  };
  // Start the halo where it belongs instead of letting it glide there from the default height.
  if (stage.halo) stage.halo.position.set(head[0] + haloOpts.offset[0], head[1] + haloOpts.offset[1], haloOpts.offset[2]);
  return {
    kick, level, stage, anchors, post: full ? POST.full : POST.subtle,
    setPalette: (p) => stage.setPalette(p),
    setView: (v) => stage.setView(v),
    setPixelScale: (h) => stage.setPixelScale(h),
    update(dt, t, audio, perf) {
      kick.update(dt, t, audio, perf);
      anchors.roll = perf.roll * 0.3;
      stage.update(dt, t, audio, perf, anchors);
    },
  };
}
