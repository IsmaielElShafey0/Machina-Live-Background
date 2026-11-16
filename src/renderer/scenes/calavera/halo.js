import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Stage } from '../../core/stage.js';
import { tinNormal } from './icing.js';

// The retablo: the scene's light and the punched-tin sunburst behind the singer's head.
//
// Light: a cool moon key from high on the left (it casts the soft shadows), candlelight from
// below and from the altars either side, a moon rim on one shoulder and the palette's second
// colour on the other, a hemisphere of night sky over warm ground. Reflections come from a low
// sea of candles and the moonlit sky.
//
// Halo: the Stage's live spectrum (192 bars, peak caps, a ring pool for the kick's shockwaves),
// drawn as tapering petals of light, on a physical object: a hojalata sunburst of straight and
// wavy rays round a rolled rim, lit by the same lights and catching the singer's shadow.

const TAU = Math.PI * 2;
const RADIUS = 1.72;
export const HALO = [0, 2.48, -2.2];      // where the sunburst hangs (the head anchor moves it a little)

function sunburst(R) {
  const parts = [new THREE.RingGeometry(R - 0.3, R - 0.06, 96, 1), new THREE.TorusGeometry(R - 0.06, 0.035, 8, 96), new THREE.TorusGeometry(R - 0.3, 0.024, 8, 96)];
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * TAU, wavy = i % 2 === 1, L = wavy ? 0.5 : 0.78, w = wavy ? 0.085 : 0.075, n = wavy ? 14 : 1, left = [], right = [];
    for (let j = 0; j <= n; j++) {
      const t = j / n, c = wavy ? Math.sin(t * TAU * 1.5) * 0.06 * (1 - t) : 0, h = w * (1 - t);
      left.push(new THREE.Vector2(c - h, t * L)); right.unshift(new THREE.Vector2(c + h, t * L));
    }
    const ray = new THREE.ShapeGeometry(new THREE.Shape([...left, ...right.slice(1)]));
    parts.push(ray.rotateZ(-a).translate(Math.sin(a) * (R - 0.1), Math.cos(a) * (R - 0.1), -0.012 - (wavy ? 0.01 : 0)));
  }
  return mergeGeometries(parts);
}

export class Retablo extends Stage {
  constructor(renderer, scene, quality = {}) {
    super(renderer, scene, quality, {
      background: 0x010205,
      fog: { color: 0x0a1020, density: 0.012 },
      lights: {
        hemi: { sky: 0x2b3f6b, ground: 0x3a1a08, intensity: 0.42 },
        key: { position: [-2.8, 5.8, 5.0], target: [0, 2.2, 0], intensity: 70, color: 0xd6e2ff, beat: 8, angle: 0.4, penumbra: 0.8, distance: 18,
          shadow: { focus: 0.85, radius: 2.5, bias: -0.0005, normalBias: 0.035 } },
        rims: { left: [-3.4, 4.2, -4.0], right: [3.4, 3.4, -4.0], target: [0, 2.0, 0], intensity: 36, color: [0x9fbcff, 'secondary'], beat: 28, angle: 0.4, penumbra: 0.7 },
        under: false, core: false,
        extra: [
          { type: 'point', color: 0xff9a3c, intensity: 4.5, position: [0, -0.9, 2.6], distance: 9, beat: 3 },        // the candles in front, from below
          { type: 'point', color: 0xffa040, intensity: 5.5, position: [-3.0, -0.3, 0.8], distance: 8, beat: 3 },     // the altar on the left
          { type: 'point', color: 0xffa040, intensity: 4, position: [3.0, -0.3, 0.8], distance: 8, beat: 2.5 },
        ],
      },
      env: {
        panels: [
          { color: 0xff9440, intensity: 2.4, size: [10, 1.4], position: [0, -3.2, 4] },       // the sea of candles, low in front
          { color: 0xffa860, intensity: 1.6, size: [2, 2.6], position: [-6, 0.2, 2.5] },
          { color: 0xffa860, intensity: 1.3, size: [2, 2.6], position: [6, 0.2, 2.5] },
          { color: 0xcfe0ff, intensity: 2.0, size: [5, 2.6], position: [-1.5, 7, 3] },        // moonlight, overhead on the key's side
          { color: 0x6f8fd8, intensity: 1.0, size: [9, 3], position: [0, 6, -4] },            // the night sky behind
          { color: 'primary', intensity: 0.9, size: [0.6, 5], position: [-4, 1, -6] },
          { color: 'secondary', intensity: 0.9, size: [0.6, 5], position: [4, 1, -6] },
        ],
        // A faint dome, so glaze and metal never mirror a pure black void.
        build(env, palette, T) { env.add(new T.Mesh(new T.SphereGeometry(30, 16, 12), new T.MeshBasicMaterial({ color: 0x10141c, side: T.BackSide }))); },
        intensity: 0.75, pulse: 0.15,
      },
      halo: {
        radius: RADIUS, offset: [HALO[0], HALO[1] - 2.4, HALO[2]], bars: 192, barWidth: 0.05, length: 0.85, arcs: false, follow: 0.2, waves: true,
        waveCount: 8, waveLife: 1.2, waveScale: 0.9, waveThreshold: 0.3, waveSoft: 1, waveDepth: -0.04, gradient: [0.45, 1.5], taper: 0.9, flash: 0.5,
      },
      dust: { count: Math.round((quality.dust ?? 2000) * 0.16), size: 24, colors: [0xffc98f, 'primary'], area: { x: [-8, 8], y: [-1.5, 6], z: [-7, 3] }, clear: { x: 1.3, z: -0.4 } },
      // Embers off the altar candles: they rise, and a hard kick throws a few more.
      sparks: { max: 160, gravity: 0.35, rate: 0.35, burst: 3, color: 0xffb060, warm: 0.6, ember: 0xff4010, streak: 0.03, gain: 1.6 },
      beams: { style: 'moon', positions: [[-4.4, 9.5, -7]], wide: [[-11, 10, -8], [10, 10, -8]], tilt: 0.34, lean: 0.2, radius: 2.4, length: 13, intensity: 0.22, colors: [0xbcd2ff] },
    });
    // The tin itself, behind the bars of light.
    this.tin = new THREE.MeshStandardMaterial({ color: 0x827c76, metalness: 0.9, roughness: 0.42, normalMap: tinNormal(), normalScale: new THREE.Vector2(0.8, 0.8), emissive: 0x000000, side: THREE.DoubleSide });
    this.tin.normalMap.repeat.set(5, 5);
    const frame = new THREE.Mesh(sunburst(RADIUS), this.tin);
    frame.position.z = -0.03; frame.receiveShadow = !!quality.shadows;
    this.halo.add(frame);
    this.innerRing.geometry = new THREE.TorusGeometry(RADIUS - 0.05, 0.014, 6, 160);
  }

  setPalette(p) {
    super.setPalette(p);
    this.tin.emissive.copy(this.palette.primary);
  }

  update(dt, t, audio, perf, anchors) {
    super.update(dt, t, audio, perf, anchors);
    const f = perf.kick ? perf.kick.flash : audio.beat;
    // Candlelight is never still: each of the warm lights flickers to its own rhythm.
    for (let i = 0; i < this.extra.length; i++) this.extra[i].light.intensity *= 1 + 0.07 * Math.sin(t * 10.7 + i * 2.1) + 0.05 * Math.sin(t * 17.3 + i * 4.7);
    this.tin.emissiveIntensity = (0.008 + f * 0.09) * perf.dim;
    this.bars.material.color.setScalar(0.62);
    this.innerRing.material.color.multiplyScalar(0.3);       // the petals glow rather than burn: they keep their hue
  }
}
