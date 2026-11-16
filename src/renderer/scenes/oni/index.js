import { Stage } from '../../core/stage.js';
import { sdfCache } from '../../core/sdf.js';
import { Oni } from './character.js';
import { World, MOON } from './world.js';
import { LunarHalo } from './halo.js';
import { createSafeSignals, updateSafeSignals } from './signals.js';
import { Precinct } from './precinct.js';
import { Aura } from './aura.js';

// Oni: Midnight Kagura. A lacquered samurai-oni spirit chants in front of a giant moon.
// Light: a warm lantern key from high on the left (the helmet's peak throws its shadow across the
// brow), a cool moon rim from behind, the palette's second colour on the other shoulder, and the
// spirit flame lighting the face from below. Reflections come from a warm / cool environment.
export async function createScene(ctx) {
  const { scene, renderer, quality } = ctx;
  const stage = new Stage(renderer, scene, quality, {
    background: 0x010204, fog: { color: 0x11303a, density: 0.03 }, halo: false,
    dust: { count: Math.round((quality.dust ?? 1400) * 0.22), size: 26, colors: [0xbfd6ff, 'accent'], area: { x: [-7, 7], y: [-2, 6], z: [-6, 3] }, clear: { x: 1.3, z: -0.4 } },
    // Embers are thrown by the scene (the mouth, on loud syllables); nothing sprays by itself.
    sparks: { max: 140, burst: 0, rate: 0, color: 'primary', warm: 0.12, gravity: 0.5, gain: 2 },
    lights: {
      hemi: { sky: 0x35506e, ground: 0x24120c, intensity: 0.55 },
      key: { position: [-2.9, 6.6, 5.2], target: [0, 1.75, 0], intensity: 172, color: 0xffd6ac, beat: 16, angle: 0.36, penumbra: 0.7, distance: 18,
        shadow: { radius: 3, bias: -0.0006, normalBias: 0.035 } },
      rims: { left: [-3.3, 4.8, -3.4], right: [3.3, 4.4, -3.4], target: [0, 1.6, 0], intensity: 50, color: [0xa9c8ff, 'secondary'], beat: 22 },
      // The spirit's own light from below (the Stage's under light rides the overall level: too much fill here).
      under: false, core: false,
      extra: [{ type: 'point', color: 'primary', intensity: 0.9, position: [0, 0.25, 2.3], distance: 6, beat: 3.5 }],
    },
    env: {
      panels: [
        { color: 0xffb070, intensity: 2.6, size: [2.4, 3.4], position: [-6, 1.6, 3] },       // lanterns, front left
        { color: 0xff9a50, intensity: 1.8, size: [1.6, 2.6], position: [6, 0.4, 2.4] },     // lanterns, front right
        { color: 0xcfe2ff, intensity: 2.2, size: [5.5, 2.4], position: [1.5, 7, -2.5] },    // the moon, overhead and behind
        { color: 0x7fa4d8, intensity: 1.1, size: [9, 1.6], position: [0, 3.4, 7] },         // night sky in front
        { color: 'primary', intensity: 1, size: [0.6, 5], position: [-3, 0, -6] },
        { color: 'secondary', intensity: 1, size: [0.6, 5], position: [3.5, 0, -6] },
        { color: 0x5a1408, intensity: 0.8, size: [7, 3], position: [0, -5, 2] },            // warm bounce off the paving
      ],
      // A faint dome, so lacquer never mirrors a pure black void.
      build(env, palette, THREE) { env.add(new THREE.Mesh(new THREE.SphereGeometry(30, 16, 12), new THREE.MeshBasicMaterial({ color: 0x1a222c, side: THREE.BackSide }))); },
      intensity: 1, pulse: 0.2,
    },
    beams: { style: 'moon', positions: [[-3.4, 9.5, -6.5], [3.8, 9.5, -6.5]], wide: [[-9.5, 10, -7], [9.5, 10, -7]], tilt: 0.3, lean: 0.2, radius: 2.2, length: 13,
      intensity: 0.2, colors: [0xbfd6ff, 0xbfd6ff] },
  });
  const world = new World(scene, quality), precinct = new Precinct(scene, quality), halo = new LunarHalo(scene);
  await sdfCache.open(`oni:${quality.name}`);
  const oni = new Oni({ shadows: quality.shadows, quality });
  await sdfCache.close();
  scene.add(oni.group);
  const aura = new Aura(oni.body);
  const anchors = { head: oni.headWorld }, safe = createSafeSignals();
  // The look: a moonlit lacquer world. No scanlines, a restrained fringe, film halation round the
  // lanterns, teal shadows against warm highlights, a soft far field and shafts from the moon.
  const post = {
    scan: 0, aberration: 0.3, aberrationMax: 1.5, beatAberration: 0.5, grain: 0.04, vignette: 1.1,
    bloom: 0.85, bloomThreshold: 1.12, bloomRadius: 0.6, bloomFireflies: 0.5, halation: 0.25, beatBloom: 0.7,
    grade: { contrast: 1.08, saturation: 0.97, shadowsTint: '#12343a', highlightsTint: '#ffd9b0', tintAmount: 0.42, balance: 0.1 },
    dof: { range: 26, maxBlur: 5, bokeh: 0.5 },
    rays: { source: MOON, strength: 0.2, decay: 0.95, radius: 0.4 },
  };
  return {
    camera: { fov: 30, position: [0, 1.9, 8.75], target: [0, 1.74, 0], minAspect: 1.62,
      closeup: { position: [0.35, 1.95, 5.4], target: [0, 1.68, 0.25], mouth: [0, 1.33, 0.85] },
      life: { parallax: 1, drift: 1, punch: 0.8, intro: 1 } },
    post,
    setPalette(p) {
      stage.setPalette(p);
      if (scene.fog && p.fog) scene.fog.color.set(p.fog);
      post.grade.shadowsTint = p.shadows || '#12343a'; post.grade.highlightsTint = p.highlights || '#ffd9b0';
      world.setPalette(p); precinct.setPalette(p); aura.setPalette(p); halo.setPalette(p); oni.setPalette(p);
    },
    setView(view) { stage.setView(view); world.setView?.(view); precinct.setView?.(view); },
    setPixelScale(h) { stage.setPixelScale(h); world.setPixelScale?.(h); precinct.setPixelScale(h); },
    update(dt, t, a, perf) {
      updateSafeSignals(safe, perf, a, t);
      dt = Math.max(0, Math.min(0.1, dt));
      oni.update(dt, t, a, safe);
      for (let i = 0; i < oni.spit; i++) stage.spawnSpark(oni.mouthWorld, 0.3, 1, 1.5, 0.7, oni.forward);
      world.update(dt, t, a, safe); precinct.update(dt, t, a, safe, world.kick, ctx.camera); aura.update(dt, t, a, safe, world.kick); halo.update(dt, t, a, safe);
      stage.update(dt, t, a, safe, anchors);
    },
    debug(flags) {
      world.debug(flags); precinct.debug(flags);
      if (flags.has('nohalo')) halo.group.visible = false;
      if (flags.has('nobeams')) { aura.mesh.visible = false; for (const b of stage.beams) b.mesh.visible = false; stage._noBeams = true; }
      if (flags.has('nodust') && stage.dust) stage.dust.visible = false;
    },
  };
}
