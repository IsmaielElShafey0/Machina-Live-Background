import * as THREE from 'three';
import { Stage } from '../../core/stage.js';
import { random } from '../../core/random.js';

// Where the spectrum ring hangs behind the head (world.js draws its runes and corona on it).
export const RING = { radius: 2.4, lift: 0.3, z: -2.45 };

const _o = new THREE.Vector3();

/**
 * The volcanic stage. The light rig is built around the lava: a warm key focused on the face, a
 * lava-coloured rim against a cool one from the sky, sky above and furnace glow below in every
 * reflection (the bounce lights themselves are the vent lights in eruption.js). The spectrum is a
 * corona of tapered shards round an eclipsed disc; embers rise off the lava at the sides.
 */
export class RunicStage extends Stage {
  constructor(renderer, scene, quality = {}) {
    // Per-palette colours the shared stage has no role for (set in setPalette before the capture).
    const look = { sky: new THREE.Color(0x1b5263), rim: new THREE.Color(0x3fb6c8) };
    super(renderer, scene, quality, {
      background: 0x010103,
      fog: { color: 0x04060a, density: 0.02 },
      lights: {
        hemi: { sky: 0x2a7f96, ground: 0x7a2a08, intensity: 0.9 },
        key: {
          position: [-2.8, 5.8, 5.4], target: [0, 2.35, 0.7], intensity: 150, color: 0xffe9cf, beat: 14,
          angle: 0.34, penumbra: 0.9, distance: 18, shadow: { radius: 2.5 },
        },
        // Narrow cones from far behind: they catch horns, jaw line, neck and wing arms without
        // putting hot spots on the wing tips next to them.
        rims: {
          left: [-5.4, 4.4, -4.6], right: [5.4, 4.4, -4.6], target: [0, 2.25, -0.1], intensity: 120,
          color: ['primary', 0x3fb6c8], beat: 35, angle: 0.36, penumbra: 0.8, distance: 20,
        },
        under: false, core: false,
      },
      env: {
        panels: [
          { color: 'primary', intensity: 2.4, size: [14, 3], position: [0, -5.5, 3] },        // the lava field below
          { color: 'primary', intensity: 1.4, size: [2.5, 5], position: [-7.5, -1.5, -1] },
          { color: 'primary', intensity: 1.4, size: [2.5, 5], position: [7.5, -1.5, -1] },
          { color: 0xfff0dc, intensity: 2.4, size: [3.4, 2.4], position: [-3.5, 5, 6] },      // the key, as a soft box
        ],
        build(env, palette, T) {
          const add = (geo, color, pos) => {
            const m = new T.Mesh(geo, new T.MeshBasicMaterial({ color, side: T.DoubleSide }));
            if (pos) { m.position.set(...pos); m.lookAt(0, 0, 0); }
            env.add(m);
          };
          add(new T.SphereGeometry(30, 16, 12), look.sky.clone().multiplyScalar(0.5));            // never a black void
          add(new T.PlaneGeometry(12, 3), look.rim.clone().multiplyScalar(0.9), [0, 8, -2]);      // cool sky overhead
          add(new T.PlaneGeometry(1.4, 5), look.rim.clone().multiplyScalar(1.3), [7, 3, -4.5]);   // the cool rim
        },
        intensity: 0.65, pulse: 0.25,
      },
      halo: {
        radius: RING.radius, offset: [0, RING.lift, RING.z], bars: 192, barWidth: 0.034, length: 0.8, arcs: false, follow: 0.4, waves: true,
        waveCount: 8, waveLife: 1.2, waveScale: 1.1, waveSoft: 0.7, gradient: [0.55, 1.4], mirror: 0.1, taper: 0.9, minPixels: 1.5, flash: 0.45,
      },
      // Rising motes of ash and ember; the near ones open into bokeh discs.
      dust: {
        count: Math.min(quality.dust ?? 1200, 1200),
        area: { x: [-7, 7], y: [-1.5, 6.5], z: [-7, 3] },
        clear: { x: 1.5, z: -1 }, size: 34, colors: ['primary', 'accent'], bokeh: 1.2, drift: 1.2,
      },
      // No emitters on the wyrm: sparks are embers off the lava (update), never across the face.
      sparks: { max: 200, gravity: 0.35, rate: 0, burst: 0, color: 'primary', warm: 0, streak: 0.05, gain: 1.5 },
      beams: false,
    });
    this.look = look;
    this._emberAcc = 0;
    this._emberRate = Math.min(1, Math.max(0.3, (quality.dust ?? 2000) / 2000));
    // A young spark burns in a hotter shade of its own colour, not in white: Frost and Void stay clean.
    this.sparkMat.vertexShader = this.sparkMat.vertexShader.replace('vec3(1.0, 0.95, 0.85)', '(uColor * 1.5 + 0.12)');
    this.innerRing.material.depthWrite = true;   // stays crisp under depth of field (see world.js)
  }

  setPalette(p) {
    this.look.sky.set(p.sky ?? '#1b5263');
    this.look.rim.set(p.rim ?? p.secondary);
    super.setPalette(p);
    const { primary, accent } = this.palette;
    this.hemi.color.copy(this.look.rim).multiplyScalar(0.55);
    this.hemi.groundColor.copy(primary).multiplyScalar(0.5);
    this.rimR.color.copy(this.look.rim);
    this.key.color.set(p.key ?? '#ffe9cf');
    // Peak caps in the palette's own pale tone (they multiply the stage's near-white instance colour).
    this.capTint = (this.capTint || new THREE.Color()).copy(accent).lerp(primary, 0.5);
  }

  update(dt, t, audio, perf, anchors) {
    super.update(dt, t, audio, perf, anchors);
    const dim = perf.dim, flash = this._flash(audio, perf);
    // Sky and lava glow swell with the kick and sink in standby, like every other light here.
    this.hemi.intensity = this.opts.lights.hemi.intensity * (0.4 + 0.6 * dim) * (1 + flash * 0.5);
    // The peak caps answer the kick as well (the shared stage only gives them the spectrum).
    this.caps.material.color.copy(this.capTint).multiplyScalar(1 + flash * 0.7);
    // Embers spit off the lava beside the ledge and rise in front of the wings.
    this._emberAcc += dt * (3 + audio.energy * 14 + flash * 12) * dim * this._emberRate;
    while (this._emberAcc >= 1) {
      this._emberAcc -= 1;
      _o.set((random() < 0.5 ? -1 : 1) * (1.9 + random() * 4), random() * 0.7, -0.9 + random() * 2.3);
      this.spawnSpark(_o, 0.3, 1, 0.55 + random() * 0.5, 0.5 + random() * 0.5);
    }
  }
}
