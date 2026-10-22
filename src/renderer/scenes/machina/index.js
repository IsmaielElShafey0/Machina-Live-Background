import * as THREE from 'three';
import { Stage } from '../../core/stage.js';
import { Robot } from './robot.js';

// Reference scene: MX-07 "Machina". See docs/SCENES.md for the scene contract.
export function createScene(ctx) {
  const { scene, renderer, quality } = ctx;
  // An outer pair of light shafts shows on screens wider than 2:1 (see stage.setView).
  const stage = new Stage(renderer, scene, quality, {
    beams: { positions: [[-3.4, 6.5, -4.5], [3.4, 6.5, -4.5]], wide: [[-9.5, 7, -7], [9.5, 7, -7]], colors: ['primary', 'secondary', 'secondary', 'primary'] },
  });
  const robot = new Robot({ shadows: quality.shadows });
  scene.add(robot.group);

  const anchors = { head: new THREE.Vector3(), roll: 0, emitters: [] };

  return {
    camera: {
      fov: 30,
      position: [0, 1.38, 9.0],
      target: [0, 1.32, 0],
      minAspect: 1.62, // narrower screens pull the camera back to keep the shoulders in frame
      closeup: { position: [0.9, 2.0, 4.0], target: [0, 1.85, 0] },
    },
    setPalette(palette) {
      robot.setTheme(palette);
      stage.setPalette(palette);
    },
    setPixelScale(heightPx) {
      stage.setPixelScale(heightPx);
    },
    setView(view) {
      stage.setView(view);
    },
    update(dt, t, audio, perf) {
      robot.update(dt, t, audio, perf);
      robot.headWorldPosition(anchors.head);
      anchors.roll = perf.roll;
      robot.emitterPositions(anchors.emitters);
      stage.update(dt, t, audio, perf, anchors);
    },
    debug(flags) {
      if (flags.has('nobeams')) { stage._noBeams = true; stage.beams?.forEach((b) => { b.mesh.visible = false; }); }
      if (flags.has('nohalo') && stage.halo) stage.halo.visible = false;
      if (flags.has('nodust')) { if (stage.dust) stage.dust.visible = false; if (stage.sparks) stage.sparks.visible = false; }
    },
  };
}
