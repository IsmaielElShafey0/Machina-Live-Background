import * as THREE from 'three';
import { Stage } from '../../core/stage.js';
import { mergeStatic } from '../../core/geometry.js';

const TAU = Math.PI * 2;
const damp = (a, b, k, dt) => a + (b - a) * (1 - Math.exp(-k * dt));

// A translucent cell membrane and suspended nucleus make each motile particle
// read as living plankton, rather than an electric spark. The positions and
// velocity buffers remain those of the shared, fixed-size particle pools.
const SPORE_FRAGMENT = /* glsl */ `
  uniform float uDim;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vec2 p = gl_PointCoord - 0.5;
    float d = length(p);
    float membrane = exp(-abs(d - 0.29) * 33.0) * 0.35;
    float nucleus = exp(-length(p + vec2(0.04, -0.05)) * 19.0);
    float halo = exp(-d * 9.0) * 0.22;
    float edge = 1.0 - smoothstep(0.38, 0.5, d);
    gl_FragColor = vec4(vColor * (membrane + nucleus + halo) * edge * vAlpha * 2.1 * uDim, 1.0);
  }
`;

const BURST_FRAGMENT = /* glsl */ `
  uniform float uDim;
  varying vec3 vColor;
  varying float vLife;
  void main() {
    if (vLife <= 0.0) discard;
    float d = length(gl_PointCoord - 0.5);
    float shell = exp(-abs(d - 0.25) * 35.0) * 0.24;
    float core = exp(-d * 20.0);
    float edge = 1.0 - smoothstep(0.35, 0.5, d);
    gl_FragColor = vec4(vColor * (core + shell) * edge * vLife * 2.2 * uDim, 1.0);
  }
`;

function lineGeometry(points) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
  return g;
}

function runeGeometry(radius, count, seed) {
  const vertices = [];
  // A small authored alien alphabet: fork, ladder, diamond, spine and chevron.
  // Short radial stems and asymmetrical branches avoid terrestrial lettering.
  const strokes = [
    [[0,-0.06],[0,0.065],[-0.045,0.025],[0,0.065],[0.043,0.025],[0,0.065]],
    [[-0.038,-0.06],[-0.038,0.06],[-0.038,0.035],[0.036,0.035],[-0.038,-0.02],[0.023,-0.02]],
    [[0,-0.07],[-0.04,0],[-0.04,0],[0,0.068],[0,0.068],[0.04,0],[0.04,0],[0,-0.07]],
    [[0,-0.06],[0,0.065],[0,0.03],[0.044,0.03],[0,-0.026],[-0.044,-0.026]],
    [[-0.042,-0.046],[0,0.02],[0,0.02],[0.042,-0.046],[-0.025,0.03],[0,0.068],[0,0.068],[0.025,0.03]],
  ];
  for (let i = 0; i < count; i++) {
    const angle = (i + seed * 0.3) / count * TAU;
    const c = Math.cos(angle), s = Math.sin(angle);
    const shape = strokes[(i * 7 + seed) % strokes.length];
    for (let j = 0; j < shape.length; j++) {
      const [x, y] = shape[j];
      vertices.push(c * (radius + y) - s * x, s * (radius + y) + c * x, 0);
    }
  }
  return lineGeometry(vertices);
}

export class AlienStage extends Stage {
  constructor(renderer, scene, quality = {}) {
    super(renderer, scene, quality, {
      background: 0x000102,
      fog: { color: 0x000204, density: 0.027 },
      lights: {
        key: { position: [-3.2, 6.5, 6.5], target: [0, 1.6, 0], intensity: 88 },
        rims: { left: [-4.7, 3.6, -3.3], right: [4.7, 3.4, -3.4], target: [0, 1.4, 0], intensity: 60 },
        under: { position: [0, -3.3, 4.8], intensity: 1.2 },
        core: false,
      },
      env: { panels: [
        { color: 'primary', intensity: 0.70, size: [1.1, 6], position: [-6, 2, -1] },
        { color: 'secondary', intensity: 0.64, size: [0.75, 6], position: [6, 1, -1] },
        { color: 0xb5dce2, intensity: 1.7, size: [5, 0.6], position: [-1, 6, 4] },
        { color: 0x9caed4, intensity: 0.58, size: [2.5, 3], position: [-3, 2, 6] },
        { color: 'accent', intensity: 0.38, size: [3, 0.35], position: [1, -3, 3] },
      ] },
      halo: { radius: 1.52, offset: [0, 0.35, -1.9], bars: 192, barWidth: 0.011, length: 0.67, arcs: false, follow: 0.24, waves: true },
      dust: { count: Math.min(quality.dust ?? 900, 900), area: { x: [-7,7], y: [-2.5,6], z: [-8,1.5] }, clear: { x: 1.5, z: -1.2 }, size: 58, colors: ['primary', 'accent'] },
      // Continuous drift stays shared; one explicit burst below owns each kick.
      sparks: { max: 200, gravity: -0.065, rate: 0.32, burst: 0, color: 'primary' },
      beams: { positions: [[-3.8,7,-5.2],[3.8,7,-5.2]], tilt: 0.31, intensity: 0.42, colors: ['primary','secondary'] },
    });
    this._haloMatrix = new THREE.Matrix4();
    this._haloQuaternion = new THREE.Quaternion();
    this._haloAxis = new THREE.Vector3(0, 0, 1);
    this._haloScale = new THREE.Vector3(1, 1, 1);
    this._haloColor = new THREE.Color();
    this._emptyEmitters = [];
    this._defaultAnchors = { emitters: this._emptyEmitters, roll: 0 };
    this._defaultSpores = [new THREE.Vector3(-2.1, 0.6, -0.4), new THREE.Vector3(2.1, 0.6, -0.4)];
    this._lastWake = 0;
    this._kick = false;
    const sonarGeometry = new THREE.RingGeometry(0.994, 1, 160);
    for (let i = 0; i < this.waves.length; i++) {
      this.waves[i].mesh.geometry.dispose();
      this.waves[i].mesh.geometry = sonarGeometry;
    }
    // A deeper pool, so each kick's sonar ping keeps expanding while the next ones start.
    while (this.waves.length && this.waves.length < 10) {
      const m = new THREE.Mesh(sonarGeometry, this.waves[0].mesh.material.clone());
      m.visible = false;
      this.halo.add(m);
      this.waves.push({ mesh: m, t: 1, strength: 0 });
    }
    this.frontFill = new THREE.DirectionalLight(0xb4c4d2, 1.1);
    this.frontFill.position.set(0, 4, 6);
    this.frontFill.target.position.set(0, 1.4, 0);
    this.scene.add(this.frontFill, this.frontFill.target);
    this.particleDim = { value: 1 };
    this.dustMat.uniforms.uDim = this.particleDim;
    this.sparkMat.uniforms.uDim = this.particleDim;
    this.dustMat.fragmentShader = SPORE_FRAGMENT;
    this.sparkMat.fragmentShader = BURST_FRAGMENT;
    this.dustMat.needsUpdate = true;
    this.sparkMat.needsUpdate = true;
    this.bars.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.caps.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this._chamber();
    this._glyphs();
    this._starChart();
  }

  _chamber() {
    this.arches = new THREE.Group();
    this.scene.add(this.arches);
    this.ribMat = new THREE.MeshStandardMaterial({
      color: 0x071519, metalness: 0.28, roughness: 0.55,
      emissive: 0x00100d, emissiveIntensity: 0.14,
    });
    this.ribVeinMat = new THREE.MeshBasicMaterial({ color: 0x163a3b, toneMapped: false });
    this.ribEdgeMat = new THREE.MeshBasicMaterial({ color: 0x123237, toneMapped: false });
    for (let layer = 0; layer < 5; layer++) {
      const z = -4 - layer * 1.85;
      const rx = 4.3 + layer * 0.27;
      const ry = 4.4 + layer * 0.24;
      const points = [];
      for (let j = 0; j <= 24; j++) {
        const a = -0.22 + j / 24 * (Math.PI + 0.44);
        points.push(new THREE.Vector3(Math.cos(a) * rx, -0.45 + Math.sin(a) * ry, z - Math.sin(a) * 0.7));
      }
      const curve = new THREE.CatmullRomCurve3(points);
      const ribGeo = new THREE.TubeGeometry(curve, 88, 0.032 + (4-layer) * 0.004, 7, false);
      this.arches.add(new THREE.Mesh(ribGeo, this.ribMat));
      const capPoints = points.map((p) => new THREE.Vector3(p.x, p.y + 0.03, p.z + 0.09));
      this.arches.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(capPoints), 88, 0.004, 5, false), layer % 2 ? this.ribEdgeMat : this.ribVeinMat));
      // Branching buttresses are placed at the outer walls, leaving the face black.
      for (const side of [-1, 1]) {
        for (let branch = 0; branch < 3; branch++) {
          const yy = -0.2 + branch * 0.62;
          const pts = [
            new THREE.Vector3(side * (rx - 0.16), yy, z),
            new THREE.Vector3(side * (rx - 0.46), yy + 0.28, z - 0.24),
            new THREE.Vector3(side * (rx - 0.52), yy + 0.72, z - 0.45),
            new THREE.Vector3(side * (rx - 0.76), yy + 1.08, z - 0.58),
          ];
          this.arches.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 20, 0.018, 5, false), this.ribMat));
        }
      }
    }
    mergeStatic(this.arches, []);
  }

  _glyphs() {
    this.runes = [];
    for (let i = 0; i < 2; i++) {
      const mat = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.62, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, fog: false });
      const mesh = new THREE.LineSegments(runeGeometry(i ? 2.53 : 2.25, i ? 62 : 46, i + 3), mat);
      mesh.position.z = -0.03 - i * 0.02;
      this.halo.add(mesh);
      this.runes.push({ mesh, mat, speed: i ? -0.011 : 0.024 });
    }
    // A broken hairline orbit holds the glyphs together without copying a HUD.
    const points = [];
    for (let i = 0; i < 96; i++) {
      if (i % 12 > 7) continue;
      const a = i / 96 * TAU, b = (i + 0.75) / 96 * TAU;
      points.push(Math.cos(a) * 2.39, Math.sin(a) * 2.39, 0, Math.cos(b) * 2.39, Math.sin(b) * 2.39, 0);
    }
    this.orbitMat = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.32, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
    this.orbit = new THREE.LineSegments(lineGeometry(points), this.orbitMat);
    this.halo.add(this.orbit);
  }

  _starChart() {
    const points = [], links = [];
    // Deterministic cartography: a sparse, intentionally peripheral hologram.
    for (const side of [-1, 1]) {
      let px = 0, py = 0;
      for (let i = 0; i < 15; i++) {
        const x = side * (3.7 + Math.sin(i * 1.23) * 0.8);
        const y = -0.2 + i * 0.235 + Math.sin(i * 1.7) * 0.26;
        const z = -5.4 - 0.25 * Math.sin(i * 0.5);
        points.push(x, y, z);
        if (i > 0 && i % 3 !== 0) links.push(px, py, z, x, y, z);
        px = x; py = y;
      }
    }
    this.chartMat = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.06, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
    this.chart = new THREE.LineSegments(lineGeometry(links), this.chartMat);
    this.scene.add(this.chart);
    this.starMat = new THREE.PointsMaterial({ color: 0xffffff, size: 0.022, transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
    this.stars = new THREE.Points(lineGeometry(points), this.starMat);
    this.scene.add(this.stars);
  }

  setPalette(p) {
    super.setPalette(p);
    this.scene.environmentIntensity = 0.7;
    if (!this.ribMat) return;
    this.ribMat.color.copy(this.palette.primary).multiplyScalar(0.018);
    this.ribMat.emissive.copy(this.palette.primary);
    this.sparkMat.uniforms.uColor.value.copy(this.palette.primary).lerp(this.palette.accent, 0.3);
  }

  spawnSpark(origin, spread = 0.12, up = 1, speed = 0.9, size = 0.8) {
    super.spawnSpark(origin, spread, up, speed * 0.35, size);
    const i = (this._sparkCursor + this.sparkCount - 1) % this.sparkCount;
    this.sparkDecay[i] = 0.22 + Math.random() * 0.22;
  }

  _updateSparks(dt, t, audio, perf, emitters) {
    super._updateSparks(dt, t, audio, perf, emitters);
    this.sparks.geometry.attributes.aSize.needsUpdate = true;
  }

  update(dt, t, audio, perf, anchors = this._defaultAnchors) {
    // Supplying a persistent empty array avoids the shared fallback literal.
    if (!anchors.emitters) anchors.emitters = this._emptyEmitters;
    this._kick = perf.beatHit && perf.sleep < 0.5;
    super.update(dt, t, audio, perf, anchors);
    // Key and ambient anatomy light also fade into the standby breathing state.
    if (this.key) this.key.intensity *= 0.64 + perf.dim * 0.36;
    const dim = perf.dim;
    this.particleDim.value = dim;
    this.frontFill.intensity = 1.1 * (0.48 + dim * 0.52);
    this.ribMat.emissiveIntensity = (0.008 + audio.bass * 0.008) * dim;
    this.ribVeinMat.color.copy(this.palette.primary).multiplyScalar((0.026 + audio.beat * 0.024 + perf.wake * 0.045) * dim);
    this.ribEdgeMat.color.copy(this.palette.secondary).multiplyScalar((0.015 + audio.mid * 0.017) * dim);
    this.chartMat.color.copy(this.palette.primary).multiplyScalar((0.24 + audio.mid * 0.06) * dim);
    this.starMat.color.copy(this.palette.accent).multiplyScalar(0.44 * dim);
    this.chart.rotation.z = Math.sin(t * 0.035) * 0.025;
    this.stars.rotation.z = this.chart.rotation.z;
    for (let i = 0; i < this.runes.length; i++) {
      const r = this.runes[i];
      r.mesh.rotation.z += dt * r.speed * (0.45 + audio.energy);
      r.mat.color.copy(i ? this.palette.secondary : this.palette.primary).multiplyScalar((0.33 + audio.high * 0.15 + perf.wake * 0.18) * dim);
    }
    this.orbit.rotation.z -= dt * 0.014;
    this.orbitMat.color.copy(this.palette.primary).multiplyScalar((0.20 + audio.bass * 0.1) * dim);
    // Even characters without explicit body emitters release spores on kicks.
    if (this._kick) {
      const emitters = anchors.emitters.length ? anchors.emitters : this._defaultSpores;
      for (let i = 0; i < emitters.length; i++) {
        for (let n = 0; n < 8; n++) this.spawnSpark(emitters[i], 0.80, 1, 1.25, 1.05);
      }
    }
    if (perf.wake > this._lastWake + 0.1) {
      for (let i = 0; i < this._defaultSpores.length; i++) {
        for (let n = 0; n < 16; n++) this.spawnSpark(this._defaultSpores[i], 0.8, 1, 0.7, 0.9);
      }
    }
    this._lastWake = perf.wake;
  }

  // Same 96 logarithmic bins, mirrored into 192 filaments with falling caps.
  // All matrices, colors, vectors and quaternions are allocated once above.
  _updateHalo(dt, t, audio, perf, anchors) {
    const o = this.opts.halo, dim = perf.dim;
    const spec = audio.spectrum, peaks = audio.peaks;
    const half = this.barCount / 2, R = this.haloRadius;
    const m = this._haloMatrix, q = this._haloQuaternion;
    const p = this._v, s = this._haloScale, c = this._haloColor;
    const primary = this.palette.primary, secondary = this.palette.secondary;
    for (let i = 0; i < this.barCount; i++) {
      const side = i < half ? 1 : -1, k = i % half;
      const bin = Math.min(spec.length - 1, Math.floor(k / half * spec.length));
      const v = spec[bin], angle = Math.PI / 2 - side * (k + 0.5) / half * Math.PI;
      const ca = Math.cos(angle), sa = Math.sin(angle);
      const idle = 0.018 + 0.009 * Math.sin(t * 1.5 + k * 0.4) * (1 - audio.level);
      q.setFromAxisAngle(this._haloAxis, angle - Math.PI / 2);
      p.set(ca * R, sa * R, 0); s.set(1, (idle + v * o.length) * dim, 1);
      m.compose(p, q, s); this.bars.setMatrixAt(i, m);
      c.copy(primary).lerp(secondary, k / half * 0.72).multiplyScalar((0.20 + v * 1.07) * dim);
      this.bars.setColorAt(i, c);
      const pk = (idle + peaks[bin] * o.length) * dim + 0.028;
      p.set(ca * (R + pk), sa * (R + pk), 0); s.set(1, 1, 1);
      m.compose(p, q, s); this.caps.setMatrixAt(i, m);
      c.copy(primary).lerp(this.palette.accent, 0.22).multiplyScalar((0.42 + peaks[bin] * 0.82) * dim);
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
    this.halo.rotation.z = damp(this.halo.rotation.z, (anchors.roll ?? perf.roll) * 0.4, 3, dt);
    this.innerRing.material.color.copy(primary).multiplyScalar((0.24 + audio.bass * 0.25 + audio.beat * 0.20) * dim);
    this.innerRing.scale.setScalar(1 + audio.beat * 0.009);
    if (this.waves.length && this._kick && audio.bass > 0.30 && perf.sleep < 0.5) {
      // Reuse the oldest ping, never one that has only just started.
      let w = null;
      for (let i = 0; i < this.waves.length && !w; i++) if (!this.waves[i].mesh.visible) w = this.waves[i];
      if (!w) { w = this.waves[0]; for (let i = 1; i < this.waves.length; i++) if (this.waves[i].t > w.t) w = this.waves[i]; }
      w.t = 0; w.mesh.visible = true; w.strength = 0.4 + audio.bass * 0.4;
    }
    for (let i = 0; i < this.waves.length; i++) {
      const w = this.waves[i];
      if (!w.mesh.visible) continue;
      w.t += dt / 3.2;
      if (w.t >= 1) { w.mesh.visible = false; continue; }
      const fade = 1 - w.t, eased = 1 - Math.pow(fade, 2.2);
      w.mesh.scale.setScalar(R * (1 + eased * 2.6));
      w.mesh.material.opacity = Math.pow(fade, 1.6) * w.strength * dim;
      w.mesh.material.color.copy(primary).lerp(secondary, w.t * 0.8).multiplyScalar(0.92);
    }
  }

  debug(flags) {
    this.halo.visible = !flags.has('nohalo');
    this.dust.visible = !flags.has('nodust');
    this.sparks.visible = !flags.has('nodust');
    for (let i = 0; i < this.beams.length; i++) this.beams[i].mesh.visible = !flags.has('nobeams');
  }
}
