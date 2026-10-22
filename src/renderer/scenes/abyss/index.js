import * as THREE from 'three';
import { Angler } from './angler.js';
import { sdfCache } from '../../core/sdf.js';
import { Ocean } from './ocean.js';
import { Fins } from './fins.js';

export async function createScene(ctx) {
  const ocean = new Ocean(ctx);
  await sdfCache.open('abyss');
  const hero = new Angler({ shadows: ctx.quality.shadows });
  await sdfCache.close();
  const fins = new Fins(hero.body, hero.head);
  // Pectoral fins sit on the flanks of the new body; the old head crest is replaced by spines.
  fins.pectoral.forEach((f, k) => f.position.set((k ? 1 : -1) * 1.45, 0.35, -0.5));
  fins.crest.forEach((c) => { c.visible = false; });
  ctx.scene.add(hero.group);
  const anchors = { head: new THREE.Vector3(), mouth: new THREE.Vector3(), roll: 0, emitters: [] };
  // Optional local probes used by the snapshot review; normal playback uses perf unchanged.
  const probe = {}, probeLook = { x: 0, y: 0 };
  const gaze = ctx.debug.has('gazeleft') ? -1 : ctx.debug.has('gazeright') ? 1 : 0;
  const wakeProbe = ctx.debug.has('wake');
  ctx.log('abyss: SDF-sculpted anglerfish, underbite needle teeth, sealed mouth, lantern lure, photophores');
  return {
    camera: { fov: 34, position: [0, 1.55, 8.6], target: [0, 1.4, 0], minAspect: 1.62,
      closeup: { position: [0.25, 1.95, 6.5], target: [0, 1.8, 0.25], mouth: [0, 1.05, 0.9] } },
    setPalette(p) { hero.setPalette(p); fins.setPalette(p); ocean.setPalette(p); },
    setPixelScale(h) { ocean.setPixelScale(h); },
    update(dt, t, audio, perf) {
      if (gaze || wakeProbe) {
        Object.assign(probe, perf);
        if(gaze) { probeLook.x=gaze; probeLook.y=-.2; probe.look=probeLook; probe.yaw=gaze*.34; probe.pitch=-.035; }
        if(wakeProbe) { probe.wake=1; probe.eyeOpen=1.12; probe.sleep=0; probe.dim=1; }
        perf=probe;
      }
      hero.update(dt, t, audio, perf);
      fins.update(dt, t, audio, perf);
      hero.head.getWorldPosition(anchors.head);
      hero.mouthAnchor.getWorldPosition(anchors.mouth);
      anchors.roll = perf.roll;
      ocean.update(dt, t, audio, perf, anchors);
    },
    debug(flags) { ocean.debug(flags); },
  };
}


