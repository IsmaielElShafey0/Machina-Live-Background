import * as THREE from 'three';
import { createFx } from './fx.js';
import { openMedia, fitScale } from './sources.js';

// Player for a video or picture someone added (scene.json type "video" or "image", file in `media`).
// The picture fills any screen shape (options.fit: "cover" crops, "contain" shows all of it), pulses
// with the kick and drifts a little with the mouse, under as much of Machina's light show as
// options.effects asks for (fx.js). Colors stay true to the file: no tone mapping.

const VERT = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
`;
const FRAG = /* glsl */ `
  uniform sampler2D uMap;
  uniform vec2 uScale;  // fit to the screen, around the centre
  uniform vec2 uShift;  // mouse parallax
  uniform float uPulse; // zoom on kicks
  uniform float uFlash; // brightness on kicks
  uniform float uDim;   // standby
  varying vec2 vUv;
  void main() {
    vec2 uv = (vUv - 0.5) * uScale / (1.0 + uPulse) + 0.5 + uShift;
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) { gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
    vec3 c = texture2D(uMap, uv).rgb * uDim * (1.0 + uFlash);
    gl_FragColor = vec4(c, 1.0);
  }
`;

const DISTANCE = 20; // camera to picture
const PARALLAX = 0.006;

export async function createScene(ctx) {
  const { scene, meta, options, renderer } = ctx;
  const level = options.effects || 'subtle';
  renderer.toneMapping = THREE.NoToneMapping;
  const fx = createFx(ctx, level);
  const media = await openMedia(ctx.asset(meta.media), meta.media);

  const u = {
    uMap: { value: media.texture },
    uScale: { value: new THREE.Vector2(1, 1) },
    uShift: { value: new THREE.Vector2() },
    uPulse: { value: 0 },
    uFlash: { value: 0 },
    uDim: { value: 1 },
  };
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShaderMaterial({
    uniforms: u, vertexShader: VERT, fragmentShader: FRAG, depthWrite: false, fog: false,
  }));
  plane.position.z = 10 - DISTANCE;
  plane.renderOrder = -10;
  scene.add(plane);

  const moving = level !== 'off';
  // The mouse drifts the picture only when it fills the screen (in Fit mode an edge would show).
  const parallax = moving && options.fit !== 'contain' ? PARALLAX : 0;
  let fov = 30;
  const fit = (aspect) => {
    const h = 2 * DISTANCE * Math.tan(THREE.MathUtils.degToRad(fov / 2));
    plane.scale.set(h * aspect, h, 1);
    u.uScale.value.set(...fitScale(media.aspect, aspect, options.fit, parallax * 1.5));
  };

  return {
    // The picture fills the view exactly and has its own pulse and drift (below): a camera that
    // moves would show its edges.
    camera: { fov, life: false },
    frame(camera, aspect) {
      fov = camera.fov;
      camera.position.set(0, 0, 10);
      camera.lookAt(0, 0, 0);
      fit(aspect);
    },
    post: fx.post,
    setPalette: fx.setPalette,
    setView: fx.setView,
    setPixelScale: fx.setPixelScale,
    setRunning: (on) => media.play(on),
    update(dt, t, audio, perf) {
      fx.update(dt, t, audio, perf);
      if (!moving) return;
      const k = fx.kick.flash;
      u.uPulse.value = k * (level === 'full' ? 0.016 : 0.009);
      u.uFlash.value = k * (level === 'full' ? 0.2 : 0.1);
      u.uDim.value = 1 - 0.3 * perf.sleep;
      u.uShift.value.set(perf.look.x * parallax, -perf.look.y * parallax);
    },
  };
}
