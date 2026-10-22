import * as THREE from 'three';
import { Stage } from '../../core/stage.js';

const EMPTY_EMITTERS = Object.freeze([]);
const EMPTY_ANCHORS = Object.freeze({});

/** A low-allocation volcanic variant of the shared spectrum/light stage. */
export class RunicStage extends Stage {
  constructor(renderer, scene, quality = {}) {
    super(renderer, scene, quality, {
      background: 0x010103,
      fog: { color: 0x030206, density: 0.026 },
      lights: {
        key: { position: [-3.4, 5.2, 6], target: [0, 1.1, 0.1], intensity: 245 },
        rims: { left: [-2.6, 4.6, -4.6], right: [2.6, 4.6, -4.6], target: [0, 1.9, 0], intensity: 120 },
        under: { position: [0, -1.6, 3.4], intensity: 0.7 },
        core: false,
      },
      halo: {
        radius: 1.9, offset: [0, 0.12, -1.2], bars: 192,
        barWidth: 0.021, length: 0.72, arcs: false, follow: 0.4, waves: true,
      },
      dust: {
        count: Math.min(quality.dust ?? 800, 800),
        area: { x: [-7, 7], y: [-3.5, 7], z: [-7, 1.1] },
        clear: { x: 1.35, z: -1 }, size: 32, colors: ['primary', 'accent'],
      },
      sparks: { max: 140, gravity: 0.8, rate: 0.3, burst: 4, color: 'primary' },
      beams: false,
    });

        this.key.angle = 0.55;
    this.key.penumbra = 0.65;
    // Rims light the head, neck and chest only; wide cones put hot spots on the nearby wing tips.
    this.rimL.angle = this.rimR.angle = 0.3;
    this.rimL.penumbra = this.rimR.penumbra = 0.8;
    this.halo.position.y = 2.5;
    // A six-sided prism with a pointed crown reads as a shard at every length.
    const shard = new THREE.BufferGeometry();
    const w = this.opts.halo.barWidth * 0.5;
    const d = 0.006;
    shard.setAttribute('position', new THREE.Float32BufferAttribute([
      -w, 0, -d, w, 0, -d, 0, 1, -d,
      -w, 0, d, w, 0, d, 0, 1, d,
    ], 3));
    shard.setIndex([
      0, 2, 1, 3, 4, 5, 0, 1, 4, 0, 4, 3,
      1, 2, 5, 1, 5, 4, 2, 0, 3, 2, 3, 5,
    ]);
    shard.computeVertexNormals();
    this.bars.geometry.dispose();
    this.bars.geometry = shard;
    this.bars.frustumCulled = false;
    this.caps.frustumCulled = false;
    this.bars.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.caps.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.bars.instanceColor.setUsage(THREE.DynamicDrawUsage);
    this.caps.instanceColor.setUsage(THREE.DynamicDrawUsage);

    this._haloMatrix = new THREE.Matrix4();
    this._haloColor = new THREE.Color();
    this._cosines = new Float32Array(this.barCount);
    this._sines = new Float32Array(this.barCount);
    const half = this.barCount / 2;
    for (let i = 0; i < this.barCount; i++) {
      const side = i < half ? 1 : -1;
      const k = i % half;
      const angle = Math.PI / 2 - side * ((k + 0.5) / half) * Math.PI;
      this._cosines[i] = Math.cos(angle);
      this._sines[i] = Math.sin(angle);
    }

    // Hot sparks approach neutral white; no hardcoded orange contaminates ice/void.
    this.sparkMat.vertexShader = this.sparkMat.vertexShader.replace(
      'vec3(1.0, 0.95, 0.85)', 'vec3(1.0)',
    );
  }

  setPalette(palette) {
    super.setPalette(palette);
    this.sparkMat.uniforms.uColor.value.copy(this.palette.primary).lerp(this.palette.accent, 0.35);
    this.key.color.set(0xe6eaff);
  }

  update(dt, t, audio, perf, anchors = EMPTY_ANCHORS) {
    const dim = perf.dim;
    const light = this.opts.lights;
    const rimGain = light.rims.intensity / 130;
    this.rimL.intensity = (130 + audio.mid * 90 + audio.beat * 120) * dim * rimGain;
    this.rimR.intensity = (130 + audio.bass * 110 + audio.beat * 120) * dim * rimGain;
    this.under.intensity = (light.under.intensity + audio.level * 2) * dim;
    this.key.intensity = (light.key.intensity + audio.beat * 22 + perf.wake * 35) * (0.32 + 0.68 * dim);
    this._updateHalo(dt, t, audio, perf, anchors);
    this.dustMat.uniforms.uTime.value = t;
    this.dustMat.uniforms.uBass.value = (audio.bass * 0.7 + audio.beat * 0.5) * dim;
    this.dustMat.uniforms.uColorA.value.copy(this.palette.primary).multiplyScalar(dim);
    this.dustMat.uniforms.uColorB.value.copy(this.palette.accent).multiplyScalar(dim);
    this._updateSparks(dt, t, audio, perf, anchors.emitters || EMPTY_EMITTERS);
    // Shared spawnSpark changes sizes after the first GPU upload.
    this.sparks.geometry.attributes.aSize.needsUpdate = true;
  }

  _updateHalo(dt, t, audio, perf, anchors) {
    const options = this.opts.halo;
    const dim = perf.dim;
    const primary = this.palette.primary;
    const secondary = this.palette.secondary;
    const spectrum = audio.spectrum;
    const peaks = audio.peaks;
    const half = this.barCount / 2;
    const radius = this.haloRadius;
    const matrix = this._haloMatrix;
    const color = this._haloColor;
    for (let i = 0; i < this.barCount; i++) {
      const k = i % half;
      const fraction = k / half;
      const bin = Math.min(spectrum.length - 1, Math.floor(fraction * spectrum.length));
      const value = spectrum[bin];
      const cs = this._cosines[i];
      const sn = this._sines[i];
      const idle = 0.02 + 0.015 * Math.sin(t * 2 + k * 0.4) * (1 - audio.level);
      const length = (idle + value * options.length) * dim;
      // Rotation ang - pi/2 and scale, composed directly into one cached matrix.
      matrix.set(sn, cs * length, 0, cs * radius,
        -cs, sn * length, 0, sn * radius,
        0, 0, 1, 0,
        0, 0, 0, 1);
      this.bars.setMatrixAt(i, matrix);
      color.copy(primary).lerp(secondary, fraction).multiplyScalar((0.32 + value * 1.5) * dim);
      this.bars.setColorAt(i, color);

      const peakRadius = radius + (idle + peaks[bin] * options.length) * dim + 0.03;
      matrix.set(sn, cs, 0, cs * peakRadius,
        -cs, sn, 0, sn * peakRadius,
        0, 0, 1, 0,
        0, 0, 0, 1);
      this.caps.setMatrixAt(i, matrix);
      color.setRGB(1, 1, 1).lerp(primary, 0.3).multiplyScalar((0.35 + peaks[bin] * 1.3) * dim);
      this.caps.setColorAt(i, color);
    }
    this.bars.instanceMatrix.needsUpdate = true;
    this.bars.instanceColor.needsUpdate = true;
    this.caps.instanceMatrix.needsUpdate = true;
    this.caps.instanceColor.needsUpdate = true;

    const follow = 1 - Math.exp(-3 * dt);
    if (anchors.head) {
      this.halo.position.x += (anchors.head.x * options.follow + options.offset[0] - this.halo.position.x) * follow;
      this.halo.position.y += (anchors.head.y + options.offset[1] - this.halo.position.y) * follow;
    }
    this.halo.rotation.z += ((anchors.roll ?? perf.roll) * 0.6 - this.halo.rotation.z) * follow;
    this.innerRing.material.color.copy(primary).multiplyScalar((0.6 + audio.bass + audio.beat) * dim);
    this.innerRing.scale.setScalar(1 + audio.beat * 0.02);

    if (perf.beatHit && t - this._lastWave > 0.2 && audio.bass > 0.55 && perf.sleep < 0.5) {
      this._lastWave = t;
      const wave = this.waves[this._waveIndex++ % this.waves.length];
      wave.t = 0;
      wave.mesh.visible = true;
      wave.strength = 0.5 + audio.bass * 0.8;
    }
    for (let i = 0; i < this.waves.length; i++) {
      const wave = this.waves[i];
      if (!wave.mesh.visible) continue;
      wave.t += dt / 1.1;
      if (wave.t >= 1) { wave.mesh.visible = false; continue; }
      const fade = (1 - wave.t) ** 3;
      wave.mesh.scale.setScalar(radius * (1 + (1 - fade) * 1.25));
      wave.mesh.material.opacity = fade * wave.strength * dim;
      wave.mesh.material.color.copy(secondary).lerp(primary, wave.t).multiplyScalar(1.6);
    }
  }
}
