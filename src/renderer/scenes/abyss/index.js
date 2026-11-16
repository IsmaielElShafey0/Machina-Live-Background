import * as THREE from 'three';
import { sdfCache } from '../../core/sdf.js';
import { KickEnvelope } from '../../core/glow.js';
import { Angler } from './angler.js';
import { Ocean } from './ocean.js';
import { Fins } from './fins.js';

export async function createScene(ctx) {
  // One kick envelope for the whole scene: the fish, its fins, the stage and the trench flash together.
  const kick = new KickEnvelope(3.6);
  const ocean = new Ocean(ctx, kick);
  await sdfCache.open(`abyss:${ctx.quality.name}`);
  const hero = new Angler(ctx, kick);
  await sdfCache.close();
  const fins = new Fins(hero.body, kick);
  ctx.scene.add(hero.group, hero.fx);
  const anchors = { head: new THREE.Vector3(), mouth: new THREE.Vector3(), roll: 0, lantern: hero.lantern, gills: hero.gills };
  // Optional local probes used by the snapshot review; normal playback uses perf unchanged.
  const probe = {}, probeLook = { x: 0, y: 0 };
  const gaze = ctx.debug.has('gazeleft') ? -1 : ctx.debug.has('gazeright') ? 1 : 0;
  const wakeProbe = ctx.debug.has('wake');
  ctx.log(`abyss: SDF-sculpted anglerfish lit by its own lantern (${hero.stats})`);
  return {
    camera: {
      fov: 34, position: [0, 1.9, 8.2], target: [0, 1.38, 0], minAspect: 1.62,
      closeup: { position: [0.3, 1.9, 6.3], target: [-0.25, 1.7, 0.4], mouth: [-0.45, 1.0, 1.0] },
      life: { parallax: 1.2, drift: 1.2, punch: 0.6, intro: 1 },
    },
    // Deep water: no CRT finish, a wide soft glow, cool shadows against the lantern's warm highlights,
    // a soft far field, faint shafts from the lantern and a slow refraction wobble behind the fish.
    post: {
      scan: 0, aberration: 0.3, beatAberration: 0.4, grain: 0.03, vignette: 1.15,
      bloom: 1.05, bloomThreshold: 0.85, bloomKnee: 0.6, bloomRadius: 0.8, bloomSaturated: 0.4, halation: 0.25,
      grade: { gain: [0.95, 1, 1.05], saturation: 0.96, vibrance: 0.25, contrast: 1.06, shadowsTint: '#0a2a44', highlightsTint: 'accent', tintAmount: 0.4, balance: -0.1 },
      dof: { range: 14, maxBlur: 7, bokeh: 0.5 },
      rays: { source: [-0.7, 2.5, 1.85], strength: 0.3, decay: 0.95, radius: 0.35, tint: 'accent' },
      heat: { amount: 1.5, y0: 0, y1: 3, speed: 0.3, scale: 3, behind: true },
    },
    setPalette(p) { hero.setPalette(p); fins.setPalette(p); ocean.setPalette(p); },
    setPixelScale(h) { ocean.setPixelScale(h); hero.beads.setPixelScale(h); },
    setView(view) { ocean.setView(view); },
    update(dt, t, audio, perf) {
      if (gaze || wakeProbe) {
        Object.assign(probe, perf);
        if (gaze) { probeLook.x = gaze; probeLook.y = -0.2; probe.look = probeLook; probe.eye = probeLook; probe.yaw = gaze * 0.34; probe.pitch = -0.035; }
        if (wakeProbe) { probe.wake = 1; probe.eyeOpen = 1.12; probe.sleep = 0; probe.dim = 1; }
        perf = probe;
      }
      kick.update(dt, t, audio, perf);
      hero.update(dt, t, audio, perf);
      fins.update(dt, t, audio, perf, kick, hero.lantern);
      hero.head.getWorldPosition(anchors.head);
      hero.mouthAnchor.getWorldPosition(anchors.mouth);
      anchors.roll = perf.roll;
      ocean.update(dt, t, audio, perf, anchors);
    },
    debug(flags) { ocean.debug(flags); },
  };
}
