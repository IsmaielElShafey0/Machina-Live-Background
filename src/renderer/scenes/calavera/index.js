import * as THREE from 'three';
import { sdfCache } from '../../core/sdf.js';
import { Calavera } from './character.js';
import { Retablo, HALO } from './halo.js';
import { Plaza } from './plaza.js';
import { Ofrenda } from './ofrenda.js';

// Calavera: La Voz. A sugar-skull singer serenades a candle-lit courtyard on the Día de Muertos.
// The picture is built on two lights that never mix: cool moonlight from above and behind (the
// moon sits behind the skull, inside a punched-tin sunburst) and warm candlelight from below.
export async function createScene(ctx) {
  const { scene, renderer, quality, camera } = ctx;
  const stage = new Retablo(renderer, scene, quality);
  await sdfCache.open(`calavera:${quality.name}`);
  const singer = new Calavera(quality);
  await sdfCache.close();
  scene.add(singer.group);
  // The shader-side twin of perf.kick, shared by every field of lights (copied from it each frame).
  const kick = { uniform: { value: new THREE.Vector4(99, 0, 99, 0) } };
  const plaza = new Plaza(scene, quality, kick, camera), ofrenda = new Ofrenda(scene, quality, kick);
  const anchors = { head: singer.headWorld, roll: 0, emitters: ofrenda.emitters };
  // The look: candle-lit film. No scanlines, a restrained fringe, a bloom that starts above the
  // glazed highlights, warm halation round the flames, warm highlights over cool shadows, a soft
  // far field, and a glory of rays from the sunburst behind the head.
  const post = {
    scan: 0, aberration: 0.25, aberrationMax: 1.2, beatAberration: 0.4, grain: 0.04, vignette: 1.15,
    bloom: 0.9, bloomThreshold: 1.15, bloomKnee: 0.55, bloomRadius: 0.62, bloomTint: [1, 0.88, 0.74], bloomFireflies: 0.4, halation: 0.5, beatBloom: 0.7,
    exposure: 1.05,
    grade: { contrast: 1.06, gain: [1.03, 1, 0.95], saturation: 1.04, vibrance: 0.15, shadowsTint: '#182848', highlightsTint: '#ffcf9a', tintAmount: 0.4, balance: 0.05 },
    dof: { range: 22, maxBlur: 4.5, bokeh: 0.7 },
    rays: { source: HALO, strength: 0.3, decay: 0.95, radius: 0.45, tint: [1, 0.86, 0.66] },
  };
  ctx.log('Calavera: sculpted sugar skull, raised icing, candle and moon light.');
  return {
    camera: {
      fov: 30, position: [0, 1.38, 9.6], target: [0, 1.32, 0], minAspect: 1.62,
      closeup: { position: [0.32, 2.15, 5.1], target: [0, 2.13, 0.25], mouth: [0, 1.55, 0.55] },
      life: { parallax: 1, drift: 1, punch: 0.7, intro: 1 },
    },
    post,
    setPalette(p) {
      post.grade.shadowsTint = p.shadows || '#182848'; post.grade.highlightsTint = p.highlights || '#ffcf9a';
      stage.setPalette(p); singer.setPalette(p); plaza.setPalette(p); ofrenda.setPalette(p);
    },
    setView(view) { stage.setView(view); plaza.setView(view); ofrenda.setView(view); },
    setPixelScale(h) { stage.setPixelScale(h); plaza.setPixelScale(h); ofrenda.setPixelScale(h); },
    update(dt, t, audio, perf) {
      // A first frame can arrive with a negative or huge step: keep it out of the springs.
      dt = Number.isFinite(dt) ? Math.max(0, Math.min(0.1, dt)) : 0;
      if (perf.kick) kick.uniform.value.copy(perf.kick.uniform.value);
      singer.update(dt, t, audio, perf);
      anchors.roll = perf.roll;
      plaza.update(dt, t, audio, perf);
      ofrenda.update(dt, t, audio, perf);
      stage.update(dt, t, audio, perf, anchors);
    },
    debug(flags) {
      if (flags.has('nohalo')) stage.halo.visible = false;
      if (flags.has('nobeams')) { for (const b of stage.beams || []) b.mesh.visible = false; stage._noBeams = true; }
      if (flags.has('nodust') && stage.dust) stage.dust.visible = false;
      plaza.debug(flags); ofrenda.debug(flags);
    },
  };
}
