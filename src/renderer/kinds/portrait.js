import * as THREE from 'three';
import { createFx } from './fx.js';
import { openMedia, fitScale } from './sources.js';
import { glowSprite } from '../core/glow.js';

// Singing portrait (scene.json type "portrait"): a character drawn as pictures, made to sing like the
// built-in scenes. `layers` names the pictures, all the same size, transparent around the character:
//   idle (mouth closed) and talk (mouth open) are required; half (mouth half open), blink (eyes closed)
//   and talkBlink (mouth open, eyes closed) are optional; background is a picture or video behind it.
// Optional `head: [x, y]` says where the head is (fractions of the picture, from the top left) and
// `scale` how much of the screen height the character fills (0.9).
//
// The lip-sync swaps the mouth pictures, blinks swap the eyes; the character breathes, bobs and hops
// with the music, tilts with the head motion and turns a little toward the mouse. A neon outline and a
// glow behind the head flash on every kick; options.effects adds Machina's light show (fx.js).

const VERT = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
`;
const FRAG = /* glsl */ `
  uniform sampler2D uMap;
  uniform vec2 uTexel;  // outline width, in uv
  uniform vec3 uRim;    // outline color
  uniform float uRimAmt;
  uniform float uDim;
  varying vec2 vUv;
  void main() {
    vec4 c = texture2D(uMap, vUv);
    float a = 0.0;
    for (int i = 0; i < 12; i++) {
      float ang = float(i) * 0.5236;
      a = max(a, texture2D(uMap, vUv + vec2(cos(ang), sin(ang)) * uTexel).a);
    }
    float edge = clamp(a - c.a, 0.0, 1.0) * uRimAmt;
    gl_FragColor = vec4(c.rgb * uDim * c.a + uRim * edge, max(c.a, edge * 0.85));
  }
`;
const BACK_FRAG = /* glsl */ `
  uniform sampler2D uMap;
  uniform vec2 uScale;
  uniform float uDim;
  varying vec2 vUv;
  void main() {
    vec2 uv = (vUv - 0.5) * uScale + 0.5;
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) { gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
    gl_FragColor = vec4(texture2D(uMap, uv).rgb * uDim, 1.0);
  }
`;

const CAMERA_Z = 10;
const BACK_Z = -10;
const damp = (a, b, lambda, dt) => a + (b - a) * (1 - Math.exp(-lambda * dt));

export async function createScene(ctx) {
  const { scene, meta, options, renderer } = ctx;
  const level = options.effects || 'subtle';
  renderer.toneMapping = THREE.NoToneMapping;
  const layers = meta.layers || {};
  const head = Array.isArray(meta.head) ? meta.head : [0.5, 0.3];
  const scale = Number(meta.scale) > 0 ? Math.min(1.2, Number(meta.scale)) : 0.9;

  const pics = {};
  await Promise.all(['idle', 'talk', 'half', 'blink', 'talkBlink'].filter((k) => layers[k]).map(async (k) => {
    pics[k] = await openMedia(ctx.asset(layers[k]), layers[k]);
  }));
  const back = layers.background ? await openMedia(ctx.asset(layers.background), layers.background) : null;
  const fx = createFx(ctx, level, { halo: { follow: 1 } });

  // The character hangs from its feet: `rig` sits at the bottom centre and turns, `body` stretches.
  const rig = new THREE.Group();
  const body = new THREE.Group();
  rig.add(body);
  scene.add(rig);
  const aspect = pics.idle.aspect;
  const u = {
    uMap: { value: pics.idle.texture },
    uTexel: { value: new THREE.Vector2(0.006 / aspect, 0.006) },
    uRim: { value: new THREE.Color() },
    uRimAmt: { value: 0 },
    uDim: { value: 1 },
  };
  const sprite = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShaderMaterial({
    uniforms: u, vertexShader: VERT, fragmentShader: FRAG, transparent: true, premultipliedAlpha: true, depthWrite: false, fog: false,
  }));
  sprite.renderOrder = 5;
  body.add(sprite);
  const glow = glowSprite(1, 1);
  glow.position.z = -0.4;
  rig.add(glow);

  let backPlane = null;
  const bu = { uMap: { value: back && back.texture }, uScale: { value: new THREE.Vector2(1, 1) }, uDim: { value: 1 } };
  if (back) {
    backPlane = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShaderMaterial({
      uniforms: bu, vertexShader: VERT, fragmentShader: BACK_FRAG, depthWrite: false, fog: false,
    }));
    backPlane.position.z = BACK_Z;
    backPlane.renderOrder = -10;
    scene.add(backPlane);
  }

  // Layout for the screen shape: the character keeps its height (narrow screens shrink it to fit the
  // width), feet on the bottom edge; wider screens see more background.
  let size = { w: 1, h: 1, viewH: 1 };
  const layout = (fov, viewAspect) => {
    const viewH = 2 * CAMERA_Z * Math.tan(THREE.MathUtils.degToRad(fov / 2));
    let h = viewH * scale, w = h * aspect;
    if (w > viewH * viewAspect * 0.96) { w = viewH * viewAspect * 0.96; h = w / aspect; }
    size = { w, h, viewH };
    sprite.scale.set(w, h, 1);
    sprite.position.y = h / 2;
    rig.position.set(0, -viewH / 2, 0);
    const hx = (head[0] - 0.5) * w, hy = -viewH / 2 + (1 - head[1]) * h;
    glow.scale.setScalar(h * 0.85);
    glow.position.set(hx, (1 - head[1]) * h, -0.4);
    fx.anchors.head.set(hx, hy, 0);
    if (fx.stage && fx.stage.halo) fx.stage.halo.position.set(hx, hy, -2.2);
    fx.anchors.emitters = [new THREE.Vector3(-w * 0.32, -viewH / 2 + h * 0.25, 0.5), new THREE.Vector3(w * 0.32, -viewH / 2 + h * 0.25, 0.5)];
    if (backPlane) {
      const bh = 2 * (CAMERA_Z - BACK_Z) * Math.tan(THREE.MathUtils.degToRad(fov / 2));
      backPlane.scale.set(bh * viewAspect, bh, 1);
      bu.uScale.value.set(...fitScale(back.aspect, viewAspect, options.fit, 0.01));
    }
  };

  const palette = { primary: new THREE.Color(), secondary: new THREE.Color() };
  let talking = false, hop = 0, hopVel = 0, lastOpen = 0;
  return {
    // The character stands on the bottom edge in front of a background that fills the view exactly:
    // of the camera's own motion only the punch-in on kicks (a zoom, which shows no edge) fits.
    camera: { fov: 30, life: level === 'off' ? false : { parallax: 0, drift: 0, intro: 0 } },
    frame(camera, viewAspect) {
      camera.position.set(0, 0, CAMERA_Z);
      camera.lookAt(0, 0, 0);
      layout(camera.fov, viewAspect);
    },
    post: fx.post,
    setPalette(p) {
      fx.setPalette(p);
      palette.primary.set(p.primary).multiplyScalar(p.glow ?? 1);
      palette.secondary.set(p.secondary).multiplyScalar(p.glow ?? 1);
    },
    setView: fx.setView,
    setPixelScale: fx.setPixelScale,
    setRunning(on) {
      for (const p of Object.values(pics)) p.play(on);
      if (back) back.play(on);
    },
    update(dt, t, audio, perf) {
      fx.update(dt, t, audio, perf);
      const k = fx.kick.flash;
      // Mouth: open past a threshold (with a little hysteresis so it doesn't flicker), half open when
      // there is a picture for it. Eyes: closed pictures while blinking or asleep.
      const open = perf.mouth.open;
      if (talking ? open < 0.2 : open > 0.3) talking = !talking;
      const base = talking ? 'talk' : open > 0.12 && pics.half ? 'half' : 'idle';
      const shut = perf.eyeOpen < 0.45;
      const pick = shut && base === 'talk' && pics.talkBlink ? 'talkBlink' : shut && base !== 'talk' && pics.blink ? 'blink' : base;
      u.uMap.value = pics[pick].texture;
      // A hop on each new syllable, nods on the beat, breathing, sleepy droop.
      if (open - lastOpen > 0.18 && talking) hopVel += 1.4;
      lastOpen = open;
      hopVel += (-hop * 120 - hopVel * 14) * dt;
      hop += hopVel * dt;
      const { h } = size;
      body.position.y = (hop * 0.012 + perf.nod * 0.008 * (1 + perf.happy) - perf.sleep * 0.015) * h;
      body.scale.set(1 - perf.breathe * 0.003, 1 + perf.breathe * 0.006, 1);
      rig.rotation.z = damp(rig.rotation.z, perf.roll * 0.35 + perf.sleep * 0.03, 6, dt);
      rig.rotation.y = damp(rig.rotation.y, perf.yaw * 0.22, 4, dt);
      rig.position.x = damp(rig.position.x, perf.look.x * 0.012 * h, 3, dt);
      // Glow: outline and halo flash on every kick, brighter when singing; dimmer asleep.
      const awake = 1 - perf.sleep * 0.6;
      u.uDim.value = (1 - perf.sleep * 0.3) * (1 + perf.wake * 0.25);
      u.uRim.value.copy(palette.primary).lerp(palette.secondary, 0.5 + 0.5 * Math.sin(t * 0.7));
      u.uRimAmt.value = level === 'off' ? 0 : (0.25 + k * (level === 'full' ? 1.1 : 0.7) + fx.kick.vox * 0.3) * awake;
      glow.material.color.copy(palette.primary).multiplyScalar(level === 'off' ? 0 : (0.18 + k * 0.5 + audio.bass * 0.15) * awake);
      if (backPlane) bu.uDim.value = 1 - perf.sleep * 0.35;
    },
  };
}
