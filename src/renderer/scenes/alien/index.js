import * as THREE from 'three';
import { AlienStage } from './chamber.js';
import { Suit } from './suit.js';
import { Envoy } from './envoy.js';
import { sdfCache } from '../../core/sdf.js';
import { Nexus } from './nexus.js';
import { KickEnvelope, Spring } from '../../core/glow.js';
import { Biome } from './biome.js';

export async function createScene(ctx) {
  const { scene, renderer, quality } = ctx;
  // One kick envelope for the whole scene: every light, shader and ripple reads the same beat.
  const kick = new KickEnvelope(3.6);
  const stage = new AlienStage(renderer, scene, quality, kick);
  const nexus = new Nexus(scene, quality, kick), biome = new Biome(scene, quality, kick);
  const body = new THREE.Group();
  scene.add(body);
  await sdfCache.open(`alien:${quality.name ?? 'high'}`);
  const suit = new Suit({ quality, kick }), head = new Envoy({ quality, kick });
  await sdfCache.close();
  body.add(suit.group, head.group);
  const anchors = { head: new THREE.Vector3(), roll: 0, emitters: suit.emitters.map(() => new THREE.Vector3()) };
  const bounce = new Spring({ stiffness: 90, damping: 9 });
  // The look: no CRT finish on an organic world. Wide soft bloom spent on emissives only, a hint of
  // lens fringe, streaks off the eyes, the far vault out of focus and rays from the shaft behind
  // the envoy (the last two on the high and ultra tiers).
  const post = {
    scan: 0, aberration: 0.3, beatAberration: 0.5, grain: 0.03, vignette: 1.15,
    bloom: 0.9, bloomThreshold: 0.95, bloomKnee: 0.6, bloomRadius: 0.7, bloomSaturated: 0.5, beatBloom: 0.8,
    streak: 0.1, streakTint: 'primary',
    grade: { contrast: 1.06, saturation: 1.04, vibrance: 0.2, shadowsTint: '#062a30', highlightsTint: 'accent', tintAmount: 0.3, balance: -0.1 },
    dof: { range: 11, maxBlur: 9, bokeh: 0.6 },
    rays: { source: [0, 6.5, -16], strength: 0.5, decay: 0.965, radius: 0.7, tint: 'primary' },
  };
  const tris = (mesh) => Math.round(mesh.geometry.index.count / 3000);
  ctx.log(`Xeno: head ${tris(head.headMesh)}k, carapace ${tris(suit.shell)}k, vault ${tris(nexus.ribs)}k triangles`);
  return {
    camera: { fov: 30, position: [0, 1.56, 9.6], target: [0, 1.43, 0], minAspect: 1.62, closeup: { position: [0.28, 2.08, 4.75], target: [0, 2.16, 0.08], mouth: [0, 1.52, 0.56] }, life: { parallax: 1, drift: 1, punch: 0.8, intro: 1 } },
    post,
    setPalette(p) {
      if (p.shadow) post.grade.shadowsTint = p.shadow;
      stage.setPalette(p); suit.setPalette(p); head.setPalette(p); nexus.setPalette(p); biome.setPalette(p);
    },
    setView(view) { stage.setView(view); nexus.setView(view); biome.setView(view); },
    setPixelScale(h) { stage.setPixelScale(h); },
    update(dt, t, audio, perf) {
      kick.update(dt, t, audio, perf);
      nexus.update(dt, t, audio, perf, kick);
      biome.update(dt, t, audio, perf, kick);
      // The bust breathes and dips on the kick, then springs back.
      if (perf.beatHit) bounce.kick(-0.5 * perf.awake);
      body.position.y = perf.breathe * 0.015 + bounce.update(dt, 0) * 0.035;
      head.update(dt, t, audio, perf, kick);
      suit.update(dt, t, audio, perf, kick);
      body.updateWorldMatrix(true, true);
      anchors.head.setFromMatrixPosition(head.group.matrixWorld);
      anchors.roll = perf.roll;
      for (let i = 0; i < suit.emitters.length; i++) anchors.emitters[i].setFromMatrixPosition(suit.emitters[i].matrixWorld);
      stage.update(dt, t, audio, perf, anchors);
    },
    debug(flags) { stage.debug(flags); biome.debug(flags); },
  };
}
