import * as THREE from 'three';
import { Stage } from '../../core/stage.js';
import { Robot } from './robot.js';
import { World } from './world.js';

// Reference scene: MX-07 "Machina" in its docking bay. See docs/SCENES.md for the scene contract
// and README.md for how each required feature is done here.

// What the armour reflects: a dim studio round the bay (a soft top light, a horizon band in the
// two rim colours, a dark deck), so painted metal shows form and not only neon streaks.
function reflections(env, palette, T) {
  const geo = new T.SphereGeometry(40, 32, 16);
  const pos = geo.attributes.position, col = new Float32Array(pos.count * 3);
  const c = new T.Color(), side = new T.Color();
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i) / 40, x = pos.getX(i) / 40;
    const horizon = Math.exp(-((y - 0.05) ** 2) * 14);
    side.copy(x < 0 ? palette.primary : palette.secondary).multiplyScalar(0.09 * horizon * Math.min(1, Math.abs(x) * 2.5));
    c.setRGB(0.05, 0.06, 0.085).multiplyScalar(0.25 + 0.9 * horizon + 0.5 * Math.max(0, y)).add(side);
    if (y < -0.1) c.multiplyScalar(0.45);
    col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
  }
  geo.setAttribute('color', new T.BufferAttribute(col, 3));
  env.add(new T.Mesh(geo, new T.MeshBasicMaterial({ side: T.BackSide, vertexColors: true })));
}

export function createScene(ctx) {
  const { scene, renderer, quality } = ctx;
  const stage = new Stage(renderer, scene, quality, {
    fog: false, // the bay shades its own haze; scene fog would only grey the hero
    lights: {
      hemi: { intensity: 0.32 },
      // key from the upper left front, rims raking the cheeks from behind, a crown light that
      // carves the helmet and pauldron tops out of the dark, the reactor's glow under the chin
      key: { position: [-2.8, 4.8, 6.4], target: [0, 1.5, 0], intensity: 165, beat: 22 },
      rims: { left: [-4.6, 3.3, -3.6], right: [4.6, 3.3, -3.6], target: [0, 1.4, 0], intensity: 13, beat: 60, decay: 1 },
      under: false,
      core: { position: [0, 0.1, 1.3], intensity: 1.2, beat: 2 },
      extra: [{ type: 'spot', color: 0xcfe2ff, intensity: 42, position: [0, 6.6, -2.4], target: [0, 2.0, 0.2], angle: 0.42, penumbra: 0.8, distance: 12, beat: 20 }],
    },
    env: {
      intensity: 0.9, build: reflections,
      panels: [
        { color: 'primary', intensity: 4.5, size: [1.4, 8], position: [-7, 1.5, -2] },
        { color: 'secondary', intensity: 4.5, size: [1.4, 8], position: [7, 1.5, -2] },
        { color: 0xdfe8ff, intensity: 0.6, size: [12, 6], position: [-2, 8, 5] },
        { color: 0xffffff, intensity: 2.2, size: [8, 0.5], position: [0, 6.5, 2.5] },
        { color: 0x9fb4ff, intensity: 0.5, size: [5, 4], position: [5, 2, 7] },
        { color: 'accent', intensity: 0.7, size: [7, 0.35], position: [0, -5, 3] },
        { color: 'primary', intensity: 1.4, size: [0.3, 5], position: [-2.4, 0.5, 7] },
        { color: 'secondary', intensity: 1.4, size: [0.3, 5], position: [2.8, 0.5, 7] },
      ],
    },
    halo: { radius: 1.56, barWidth: 0.02, length: 0.9, flash: 0.4, minPixels: 1.5 },
    sparks: { streak: 0.05, gain: 1.3 },
    // shafts fall from the truss either side of the dish; an outer pair shows on screens wider than 2:1
    beams: {
      positions: [[-4.3, 7.0, -3.4], [4.3, 7.0, -3.4]], wide: [[-10.5, 7.6, -7], [10.5, 7.6, -7]],
      colors: ['primary', 'secondary', 'secondary', 'primary'], radius: 1.6, length: 11, intensity: 0.9,
    },
  });
  const world = new World({ quality });
  scene.add(world.group);
  const robot = new Robot({ shadows: quality.shadows });
  scene.add(robot.group);

  const anchors = { head: new THREE.Vector3(), roll: 0, emitters: [] };

  return {
    camera: {
      fov: 28,
      position: [0, 1.25, 9.4], // a little below the face, looking up at it
      target: [0, 1.5, 0],
      minAspect: 1.62, // narrower screens pull the camera back to keep the shoulders in frame
      closeup: { position: [0.95, 2.3, 4.7], target: [0, 2.02, 0.3], mouth: [0, 1.57, 0.78] },
      life: { parallax: 1, drift: 1, punch: 1, intro: 1 },
    },
    // A light cyber finish: thin scanlines and a touch of fringe, anamorphic streaks off the
    // hottest neon, cool shadows; the bay falls out of focus behind the dish.
    post: {
      bloom: 0.55, bloomThreshold: 1.25, bloomRadius: 0.4, beatBloom: 0.5, streak: 0.1, streakTint: 'primary',
      aberration: 0.3, beatAberration: 0.5, scan: 0.016, grain: 0.028,
      grade: { contrast: 1.06, saturation: 1.05, shadowsTint: '#101d36', highlightsTint: '#ffe9d6', tintAmount: 0.22 },
      dof: { range: 20, maxBlur: 6, bokeh: 0.6 },
    },
    setPalette(palette) {
      robot.setTheme(palette);
      world.setPalette(palette);
      stage.setPalette(palette);
    },
    setPixelScale(heightPx) {
      stage.setPixelScale(heightPx);
      world.setPixelScale(heightPx);
    },
    setView(view) {
      stage.setView(view);
    },
    update(dt, t, audio, perf) {
      robot.update(dt, t, audio, perf);
      robot.headWorldPosition(anchors.head);
      anchors.roll = perf.roll;
      robot.emitterPositions(anchors.emitters);
      world.update(dt, t, audio, perf);
      stage.update(dt, t, audio, perf, anchors);
    },
    debug(flags) {
      if (flags.has('nobeams')) { stage._noBeams = true; stage.beams?.forEach((b) => { b.mesh.visible = false; }); }
      if (flags.has('nohalo') && stage.halo) stage.halo.visible = false;
      if (flags.has('nodust')) { if (stage.dust) stage.dust.visible = false; if (stage.sparks) stage.sparks.visible = false; }
    },
  };
}
