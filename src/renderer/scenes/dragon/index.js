import * as THREE from 'three';
import { RunicStage, RING } from './stage.js';
import { Wyrm } from './wyrm.js';
import { sdfCache } from '../../core/sdf.js';
import { DragonWorld } from './world.js';
import { DragonBreath } from './breath.js';
import { Eruptions } from './eruption.js';

export async function createScene(ctx) {
  const { quality } = ctx;
  const stage = new RunicStage(ctx.renderer, ctx.scene, quality);
  const world = new DragonWorld(ctx.scene, quality);
  // Each quality tier has its own mesh density, so each keeps its own cache.
  await sdfCache.open(`dragon:${quality.name}`);
  const dragon = new Wyrm({ shadows: quality.shadows, quality });
  await sdfCache.close();
  ctx.scene.add(dragon.group);
  const breath = new DragonBreath(ctx.scene, quality);
  const eruptions = new Eruptions(ctx.scene, quality);
  const anchors = { head: new THREE.Vector3(), mouth: new THREE.Vector3(), direction: new THREE.Vector3(), nostrils: [new THREE.Vector3(), new THREE.Vector3()], roll: 0 };
  ctx.log(`Draco: SDF-sculpted obsidian wyrm on its ledge (${Math.round(dragon.triangles / 1000)}k triangles), lava-seamed scutes, sealed singing jaw, furnace heart, volcanoes erupting on hard beats`);

  // The look of a lava world: no CRT finish, warm film halation round the fire, a firefly guard for
  // the glossy scutes, cool shadows against hot highlights, a soft far field, heat shimmering off
  // the valley behind the wyrm, and shafts from the corona behind its head.
  const post = {
    scan: 0, aberration: 0.3, aberrationMax: 1.5, beatAberration: 0.5, grain: 0.035, vignette: 1.1,
    bloom: 0.7, bloomThreshold: 1.05, bloomKnee: 0.6, bloomRadius: 0.62, bloomFireflies: 0.6, bloomTint: [1, 0.9, 0.8], beatBloom: 0.6, halation: 0.3,
    exposure: 1.0,
    grade: { contrast: 1.08, saturation: 1.04, vibrance: 0.15, shadowsTint: '#0f2a33', highlightsTint: '#ffb060', tintAmount: 0.4, balance: 0.05 },
    dof: { range: 34, maxBlur: 4.5, bokeh: 0.5 },
    rays: { source: [0, 2.6, RING.z], strength: 0.1, decay: 0.95, radius: 0.45 },
    heat: { amount: 4, y0: 0, y1: 0.5, behind: true },
  };

  return {
    camera: {
      fov: 30, position: [0, 2.3, 7.6], target: [0, 2.12, 0], minAspect: 1.62,
      closeup: { position: [0.6, 2.3, 6.1], target: [0, 2.3, 1.5], mouth: [0, 2.0, 2.6] },
      life: { parallax: 1, drift: 1, punch: 0.8, intro: 1 },
    },
    post,
    setPalette(p) {
      // Each palette is graded on its own: an ice world gets a cool glow and no warm film halation.
      const warm = p.warmth ?? 1;
      post.grade.shadowsTint = p.shadows ?? '#0f2a33';
      post.grade.highlightsTint = p.highlights ?? '#ffb060';
      post.halation = 0.3 * warm;
      post.bloomTint = warm > 0.5 ? [1, 0.9, 0.8] : [0.86, 0.94, 1];
      stage.setPalette(p); world.setPalette(p); dragon.setPalette(p); breath.setPalette(p); eruptions.setPalette(p);
    },
    setPixelScale(h) { stage.setPixelScale(h); world.setPixelScale(h); breath.setPixelScale(h); },
    setView(v) { stage.setView(v); world.setView(v); eruptions.setView(v); dragon.setView(v); },
    update(dt, t, a, p) {
      // The host clamps dt before audio/acting; a zero-delta frame must not reset them.
      if (!(dt > 0) || !Number.isFinite(dt)) return;
      if (a.level < 0 || p.mouth.open < 0) return;
      dragon.update(dt, t, a, p); dragon.anchors(anchors); anchors.roll = p.roll;
      stage.update(dt, t, a, p, anchors); world.follow(stage.halo); world.update(dt, t, a, p);
      breath.update(dt, t, a, p, anchors);
      // Hard beats set the volcanoes off; a big eruption flares the lava across the whole valley.
      eruptions.update(dt, t, a, p); world.hell.u.uFlash.value = Math.max(world.hell.u.uFlash.value, eruptions.flash);
    },
    debug(flags) {
      if (flags.has('nohalo')) stage.halo.visible = false;
      if (flags.has('nodust')) { stage.dust.visible = false; stage.sparks.visible = false; }
      world.debug(flags); breath.debug(flags); eruptions.debug(flags);
    },
  };
}
