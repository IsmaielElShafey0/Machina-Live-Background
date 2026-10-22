// A minimal Machina scene: a singing orb. Copy this folder to start your own (see SCENE-API.md).
import * as THREE from 'three';
import { Stage } from '../../core/stage.js';

const R = 0.9; // orb radius
const HEAD_Y = 1.3;

// A point just in front of the orb's surface, for the face parts.
const onShell = (mesh, x, y, lift = 0.06) => mesh.position.set(x, y, Math.sqrt(R * R - x * x - y * y) + lift);

export function createScene(ctx) {
  const { renderer, scene, quality } = ctx;

  // Lights, the spectrum halo with beat shockwaves, dust, sparks and light beams, all in the palette's colors.
  const stage = new Stage(renderer, scene, quality, { halo: { offset: [0, 0, -1.7] } });

  const head = new THREE.Group();
  head.position.y = HEAD_Y;
  scene.add(head);
  const shell = new THREE.Mesh(
    new THREE.SphereGeometry(R, 64, 32),
    new THREE.MeshStandardMaterial({ color: 0x1a1d26, metalness: 0.7, roughness: 0.35 }),
  );
  shell.castShadow = shell.receiveShadow = !!quality.shadows;
  head.add(shell);

  // Neon is unlit: color × intensity above ~1.1 blooms.
  const eyeMat = new THREE.MeshBasicMaterial({ toneMapped: false });
  const trimMat = new THREE.MeshBasicMaterial({ toneMapped: false });
  const mouthMat = new THREE.MeshBasicMaterial({ toneMapped: false });
  const eyes = [-0.3, 0.3].map((x) => {
    const eye = new THREE.Mesh(new THREE.CircleGeometry(0.11, 32), eyeMat);
    eye.userData.x = x;
    head.add(eye);
    return eye;
  });
  const trim = new THREE.Mesh(new THREE.TorusGeometry(R + 0.03, 0.015, 8, 96), trimMat);
  head.add(trim);
  // The open mouth shows a lit interior, never a hole.
  const mouth = new THREE.Mesh(new THREE.CircleGeometry(0.2, 48), mouthMat);
  onShell(mouth, 0, -0.32, 0.08);
  head.add(mouth);

  const anchors = { head: new THREE.Vector3(), roll: 0, emitters: [] };
  const primary = new THREE.Color();
  const secondary = new THREE.Color();
  const throat = new THREE.Color(0x5a0c18);

  return {
    camera: { fov: 30, position: [0, 1.4, 9], target: [0, HEAD_Y, 0], minAspect: 1.62 },

    setPalette(p) {
      stage.setPalette(p);
      primary.set(p.primary).multiplyScalar(p.glow);
      secondary.set(p.secondary).multiplyScalar(p.glow);
    },
    setView(view) { stage.setView(view); },
    setPixelScale(heightPx) { stage.setPixelScale(heightPx); },

    update(dt, t, audio, perf) {
      // Head: the performer's ready-made motion, a nod on every kick, and breathing.
      head.rotation.set(perf.pitch + perf.nod * 0.12, perf.yaw, perf.roll);
      head.position.y = HEAD_Y + perf.breathe * 0.02;

      // Eyes blink, follow the cursor and pop on waking.
      for (const eye of eyes) {
        onShell(eye, eye.userData.x + perf.look.x * 0.05, 0.2 - perf.look.y * 0.05);
        eye.scale.y = Math.max(0.06, perf.eyeOpen);
      }

      // Mouth: opens per syllable, wider for "ee", rounder for "oo".
      mouth.scale.set(1 + perf.mouth.wide * 0.4 - perf.mouth.round * 0.3, 0.06 + perf.mouth.open, 1);

      // Glow: the performer's multipliers already include beat flashes and standby dimming.
      eyeMat.color.copy(primary).multiplyScalar(3 * perf.glow.core);
      trimMat.color.copy(secondary).multiplyScalar(2 * perf.glow.trim);
      mouthMat.color.copy(throat).lerp(secondary, 0.25).multiplyScalar(0.6 + perf.glow.mouth);

      // The halo, shockwaves and sparks follow the head.
      head.getWorldPosition(anchors.head);
      anchors.roll = perf.roll;
      stage.update(dt, t, audio, perf, anchors);
    },
  };
}
