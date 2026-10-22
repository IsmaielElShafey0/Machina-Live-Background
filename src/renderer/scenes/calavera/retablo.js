import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Stage } from '../../core/stage.js';

const TAU = Math.PI * 2;
const damp = (a, b, rate, dt) => a + (b - a) * (1 - Math.exp(-rate * dt));

// A two-sided, pointed marigold ray; unit height permits spectrum scaling.
function petalGeometry(width, height = 1) {
  const s = new THREE.Shape();
  s.moveTo(0, 0);
  s.bezierCurveTo(-width * 0.56, height * 0.20, -width * 0.70, height * 0.60, 0, height);
  s.bezierCurveTo(width * 0.70, height * 0.60, width * 0.56, height * 0.20, 0, 0);
  return new THREE.ShapeGeometry(s, 5);
}

// Thin continuous scalloped ribbon. The same topology serves the static gold
// filigree and the large expanding flower-shaped wavefronts.
function scallopGeometry(radius, width, depth = 0.025, petals = 32, segments = 384) {
  const vertices = new Float32Array((segments + 1) * 6);
  const indices = new Uint16Array(segments * 6);
  for (let i = 0; i <= segments; i++) {
    const a = i / segments * TAU;
    const r = radius + depth * (0.5 + 0.5 * Math.cos(a * petals));
    const x = Math.cos(a), y = Math.sin(a);
    const p = i * 6;
    vertices[p] = x * (r - width * 0.5);
    vertices[p + 1] = y * (r - width * 0.5);
    vertices[p + 3] = x * (r + width * 0.5);
    vertices[p + 4] = y * (r + width * 0.5);
    if (i < segments) {
      const j = i * 6, k = i * 2;
      indices[j] = k; indices[j + 1] = k + 1; indices[j + 2] = k + 2;
      indices[j + 3] = k + 1; indices[j + 4] = k + 3; indices[j + 5] = k + 2;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(vertices, 3));
  g.setIndex(new THREE.BufferAttribute(indices, 1));
  g.computeVertexNormals();
  g.computeBoundingSphere();
  return g;
}

function neonMaterial(opacity = 1) {
  return new THREE.MeshBasicMaterial({
    color: 0x000000, side: THREE.DoubleSide, toneMapped: false, fog: false,
    transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false,
  });
}

/** Warm, restrained portrait lighting inside an animated retablo sunburst.
 * Public API matches Stage: setPalette, setPixelScale, update and halo/beams.
 * The Ofrenda module owns petals and candlelight; no generic dust or sparks.
 */
export class Retablo extends Stage {
  constructor(renderer, scene, quality = {}) {
    super(renderer, scene, quality, {
      background: 0x010104,
      fog: { color: 0x030207, density: 0.024 },
      lights: {
        key: { position: [-3.2, 5.2, 5.6], target: [0, 1.65, 0], intensity: 75 },
        rims: { left: [-3.6, 3.2, -3.4], right: [3.6, 3.2, -3.4], target: [0, 1.35, 0], intensity: 78 },
        under: { position: [0, -1.2, 3.6], intensity: 0.15 },
        core: false,
      },
      env: {
        panels: [
          { color: 'primary', intensity: 1.5, size: [1.2, 6], position: [-6, 1, -1] },
          { color: 'secondary', intensity: 1.5, size: [1.2, 6], position: [6, 1, -1] },
          { color: 0xffefd4, intensity: 1.4, size: [6, 1], position: [0, 6, 3] },
          { color: 0x9aa5c9, intensity: 0.7, size: [4, 3], position: [-4, 2, 6] },
          { color: 'accent', intensity: 0.45, size: [3, 0.4], position: [0, -4, 4] },
        ],
      },
      halo: { radius: 1.62, offset: [0, 0.1, -1.7], bars: 192, barWidth: 0.034, length: 0.90, arcs: true, follow: 0.23, waves: true },
      dust: false,
      sparks: false,
      beams: { positions: [[-3.6, 6.5, -5], [3.6, 6.5, -5]], tilt: 0.35, intensity: 0.42, colors: ['primary', 'secondary'] },
    });
    this.key.color.set(0xffeed8);
    this.under.color.set(0xff942b);
    this.hemi.intensity = 0.38;
    this._matrix = new THREE.Matrix4();
    this._quaternion = new THREE.Quaternion();
    this._axis = new THREE.Vector3(0, 0, 1);
    this._position = new THREE.Vector3();
    this._scale = new THREE.Vector3();
    this._color = new THREE.Color();
    this._barAngles = new Float32Array(this.barCount);
    this._barSin = new Float32Array(this.barCount);
    this._barCos = new Float32Array(this.barCount);
    for (let i = 0; i < this.barCount; i++) {
      const half = this.barCount / 2, k = i % half;
      const angle = Math.PI / 2 - (i < half ? 1 : -1) * ((k + 0.5) / half) * Math.PI;
      this._barAngles[i] = angle - Math.PI / 2;
      this._barSin[i] = Math.sin(angle);
      this._barCos[i] = Math.cos(angle);
    }
    this._anchors = {};
    this._haloBeatCount = 0;
  }

  _halo(o) {
    this.halo = new THREE.Group();
    this.halo.position.set(o.offset[0], 1.55 + o.offset[1], o.offset[2]);
    this.scene.add(this.halo);
    this.haloRadius = o.radius;
    this.barCount = o.bars;
    this.bars = new THREE.InstancedMesh(petalGeometry(o.barWidth), neonMaterial(), o.bars);
    this.caps = new THREE.InstancedMesh(petalGeometry(o.barWidth * 0.66, 0.032), neonMaterial(), o.bars);
    this.bars.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.caps.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    // Bounds must never be inferred while instances are awaiting the first update.
    this.bars.frustumCulled = this.caps.frustumCulled = false;
    const identity = new THREE.Matrix4();
    const color = new THREE.Color(0, 0, 0);
    for (let i = 0; i < o.bars; i++) {
      this.bars.setMatrixAt(i, identity);
      this.caps.setMatrixAt(i, identity);
      this.bars.setColorAt(i, color);
      this.caps.setColorAt(i, color);
    }
    // Instance colors carry HDR energy, while the shared material stays neutral.
    this.bars.material.color.setRGB(1, 1, 1);
    this.caps.material.color.setRGB(1, 1, 1);
    this.halo.add(this.bars, this.caps);
    this.innerRing = new THREE.Mesh(scallopGeometry(o.radius - 0.055, 0.006, 0.018, 48), neonMaterial());
    this.halo.add(this.innerRing);

    this.hud = [];
    if (o.arcs) {
      const ornaments = [];
      const outerPetal = petalGeometry(0.026, 0.10);
      for (let i = 0; i < 72; i++) {
        const a = i / 72 * TAU;
        const g = outerPetal.clone();
        g.rotateZ(a - Math.PI / 2);
        g.translate(Math.cos(a) * 2.68, Math.sin(a) * 2.68, -0.014);
        ornaments.push(g);
      }
      const rim = new THREE.Mesh(mergeGeometries(ornaments), neonMaterial(0.30));
      outerPetal.dispose();
      for (const g of ornaments) g.dispose();
      this.hud.push({ mesh: rim, speed: -0.009 });
      const embroidery = new THREE.Mesh(scallopGeometry(1.43, 0.004, 0.022, 24, 288), neonMaterial(0.32));
      this.hud.push({ mesh: embroidery, speed: 0.022 });
      for (const h of this.hud) this.halo.add(h.mesh);
    }

    this.waves = [];
    if (o.waves) {
      const waveGeo = scallopGeometry(0.99, 0.0065, 0.025, 24, 288);
      for (let i = 0; i < 5; i++) {
        const mesh = new THREE.Mesh(waveGeo, neonMaterial(0));
        mesh.visible = false;
        mesh.position.z = -0.025;
        this.halo.add(mesh);
        this.waves.push({ mesh, t: 1, strength: 0 });
      }
    }
    this._waveIndex = 0;
  }

  setPalette(palette) {
    super.setPalette(palette);
    this.scene.environmentIntensity = 0.36;
    this.under.color.set(0xff942b);
    this.hemi.color.set(0x63616e);
    this.hemi.groundColor.set(0x160a06);
  }

  update(dt, t, audio, perf, anchors = this._anchors) {
    const dim = perf.dim;
    this.key.intensity = (this.opts.lights.key.intensity + audio.beat * 7 + perf.wake * 8) * (1 - perf.sleep * 0.47);
    this.rimL.intensity = (78 + audio.mid * 34 + audio.beat * 42 + perf.wake * 35) * dim;
    this.rimR.intensity = (78 + audio.bass * 40 + audio.beat * 42 + perf.wake * 35) * dim;
    this.under.intensity = (0.15 + audio.level * 0.09) * dim;
    this.hemi.intensity = 0.38 * (0.65 + dim * 0.35);
    this._updateHalo(dt, t, audio, perf, anchors);
    for (let i = 0; i < this.beams.length; i++) {
      const beam = this.beams[i];
      beam.mat.uniforms.uTime.value = t;
      beam.mat.uniforms.uIntensity.value = (0.09 + audio.level * 0.08 + audio.beat * 0.06) * dim * this.opts.beams.intensity;
    }
  }

  _updateHalo(dt, t, audio, perf, anchors) {
    const o = this.opts.halo, R = this.haloRadius, dim = perf.dim;
    const primary = this.palette.primary, secondary = this.palette.secondary;
    const spec = audio.spectrum, peaks = audio.peaks;
    const half = this.barCount / 2;
    const m = this._matrix, q = this._quaternion, p = this._position, s = this._scale, c = this._color;
    for (let i = 0; i < this.barCount; i++) {
      const k = i % half;
      const bin = Math.min(spec.length - 1, Math.floor(k / half * spec.length));
      const v = spec[bin];
      const idle = 0.021 + Math.sin(t * 1.7 + k * 0.31) * 0.007 * (1 - audio.level);
      const len = Math.max(0.008, (idle + v * o.length) * dim);
      q.setFromAxisAngle(this._axis, this._barAngles[i]);
      p.set(this._barCos[i] * R, this._barSin[i] * R, 0);
      s.set(1, len, 1);
      m.compose(p, q, s);
      this.bars.setMatrixAt(i, m);
      c.copy(primary).lerp(secondary, k / half * 0.90).multiplyScalar((0.36 + v * 1.2 + perf.wake * 0.3) * dim);
      this.bars.setColorAt(i, c);

      const peakRadius = R + (idle + peaks[bin] * o.length) * dim + 0.03;
      p.set(this._barCos[i] * peakRadius, this._barSin[i] * peakRadius, 0);
      s.set(1, 1, 1);
      m.compose(p, q, s);
      this.caps.setMatrixAt(i, m);
      c.copy(this.palette.accent).lerp(primary, 0.24).multiplyScalar((0.40 + peaks[bin] * 0.95) * dim);
      this.caps.setColorAt(i, c);
    }
    this.bars.instanceMatrix.needsUpdate = true;
    this.bars.instanceColor.needsUpdate = true;
    this.caps.instanceMatrix.needsUpdate = true;
    this.caps.instanceColor.needsUpdate = true;

    if (anchors.head) {
      this.halo.position.x = damp(this.halo.position.x, anchors.head.x * o.follow + o.offset[0], 3, dt);
      this.halo.position.y = damp(this.halo.position.y, anchors.head.y + o.offset[1], 3, dt);
    }
    this.halo.rotation.z = damp(this.halo.rotation.z, (anchors.roll ?? perf.roll) * 0.35, 3, dt);
    this.innerRing.material.color.copy(primary).multiplyScalar((0.28 + audio.bass * 0.22 + audio.beat * 0.25) * dim);
    this.innerRing.scale.setScalar(1 + audio.beat * 0.012);
    for (let i = 0; i < this.hud.length; i++) {
      const h = this.hud[i];
      h.mesh.rotation.z += dt * h.speed * (1 + audio.energy);
      h.mesh.material.color.copy(primary).lerp(secondary, 0.28).multiplyScalar((0.26 + audio.high * 0.24) * dim);
    }

    // AudioEngine decays beat before Performer observes it. beatCount preserves
    // every onset even on 60 Hz / 30 Hz frames where beat is already below .95.
    const beatChanged = audio.beatCount !== this._haloBeatCount;
    this._haloBeatCount = audio.beatCount;
    if (this.waves.length && (beatChanged || perf.beatHit || audio.beat > 0.95) && t - this._lastWave > 0.20 && audio.bass > 0.48 && perf.sleep < 0.5) {
      this._lastWave = t;
      const wave = this.waves[this._waveIndex++ % this.waves.length];
      wave.t = 0;
      wave.mesh.visible = true;
      wave.strength = 0.36 + audio.bass * 0.36;
    }
    for (let i = 0; i < this.waves.length; i++) {
      const wave = this.waves[i];
      if (!wave.mesh.visible) continue;
      wave.t += dt / 1.25;
      if (wave.t >= 1) { wave.mesh.visible = false; continue; }
      const tail = 1 - wave.t;
      const ease = 1 - tail * tail * tail;
      wave.mesh.scale.setScalar(R * (1 + ease * 1.2));
      wave.mesh.rotation.z += dt * 0.07;
      wave.mesh.material.opacity = tail * tail * wave.strength * dim;
      wave.mesh.material.color.copy(primary).lerp(secondary, wave.t * 0.7).multiplyScalar(1.3);
    }
  }
}
