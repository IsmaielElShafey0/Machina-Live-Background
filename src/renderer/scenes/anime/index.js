import * as THREE from 'three';
import { Aiko } from './character.js';
import { IdolWorld } from './world.js';

export function createScene(ctx) {
  const world = new IdolWorld(ctx.renderer, ctx.scene, ctx.quality);
  const idol = new Aiko(ctx.quality); ctx.scene.add(idol.group);
  const anchors = { head: new THREE.Vector3(), roll: 0, emitters: [] };
  ctx.log('AIKO: relit 2.5D layers, analytic eyes and mouth, pooled concert effects');
  return {
    camera: {
      fov: 30, position: [0, 1.35, 8.8], target: [0, 1.33, 0], minAspect: 1.62,
      closeup: { position: [.10, 2.11, 4.25], target: [0, 2.10, 0], mouth: [0, 1.54, .3] },
      life: { parallax: 1, drift: 1, punch: .8, intro: 1 },
    },
    // Painted art: the neutral curve keeps her authored colours, no CRT finish, and the lens
    // fringe (already none mid-frame) is kept low. The far city falls softly out of focus.
    post: {
      tonemap: 'neutral', exposure: 1.06, scan: 0, grain: .02, aberration: .35, beatAberration: .6, sharpen: .12,
      bloomRadius: .55, bloomThreshold: 1.02,
      dof: { range: 26, maxBlur: 3.8, bokeh: .55 },
    },
    setPalette(p) { idol.setPalette(p); world.setPalette(p); },
    setPixelScale(h) { world.setPixelScale(h); },
    setView(view) { if (world.setView) world.setView(view); },
    update(dt, t, audio, perf) { idol.update(dt, t, audio, perf); idol.headWorldPosition(anchors.head); anchors.roll = perf.roll; world.update(dt, t, audio, perf, anchors); },
    debug(flags) { world.debug(flags); idol.debug(flags); },
  };
}
