import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Stage } from '../../core/stage.js';
import { KickEnvelope } from '../../core/glow.js';
import { DeepSea } from './deepsea.js';

const TAU = Math.PI * 2;
const damp = (a, b, speed, dt) => a + (b - a) * (1 - Math.exp(-speed * dt));

// Marine snow falls slowly. It is deliberately distinct from the rising bubbles.
const SNOW_VERTEX = /* glsl */ `
  attribute float aSeed;
  uniform float uTime, uScale, uDim, uBeat;
  varying float vAlpha;
  varying float vWarm;
  void main() {
    vec3 p = position;
    p.y = mod(p.y + 5.0 - uTime * (0.045 + aSeed * 0.065), 15.0) - 5.0;
    p.x += sin(uTime * 0.17 + aSeed * 63.0) * 0.19;
    p.z += sin(uTime * 0.13 + aSeed * 19.0) * 0.22;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = clamp(uScale * (19.0 + pow(aSeed, 7.0) * 55.0) / max(1.0, -mv.z), 0.65, 6.5);
    vAlpha = (0.08 + aSeed * 0.13 + uBeat * 0.06) * uDim;
    vAlpha *= smoothstep(-5.0, -3.0, p.y) * (1.0 - smoothstep(7.0, 10.0, p.y));
    vWarm = step(0.96, aSeed);
  }
`;
const SNOW_FRAGMENT = /* glsl */ `
  uniform vec3 uColor, uWarm;
  varying float vAlpha, vWarm;
  void main() {
    float d = length(gl_PointCoord - 0.5) * 2.0;
    float a = 1.0 - smoothstep(0.08, 1.0, d);
    gl_FragColor = vec4(mix(uColor, uWarm, vWarm) * 0.85, a * a * vAlpha);
  }
`;
const BUBBLE_VERTEX = /* glsl */ `
  attribute float aLife, aSize;
  uniform float uScale;
  varying float vLife;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = aLife > 0.0 ? uScale * aSize * (1.1 + (1.0 - aLife) * 0.55) / max(1.0, -mv.z) : 0.0;
    vLife = aLife;
  }
`;
const BUBBLE_FRAGMENT = /* glsl */ `
  uniform vec3 uColor;
  uniform float uDim;
  varying float vLife;
  void main() {
    if (vLife <= 0.0) discard;
    vec2 p = gl_PointCoord * 2.0 - 1.0;
    float r = length(p);
    if (r > 1.0) discard;
    float rim = exp(-pow((r - 0.77) * 15.0, 2.0));
    float shine = exp(-dot(p - vec2(-0.29, -0.45), p - vec2(-0.29, -0.45)) * 65.0);
    float a = (rim * (0.19 + 0.22 * max(0.0, -p.y)) + shine * 0.65) * min(1.0, vLife * 3.0) * uDim;
    gl_FragColor = vec4(mix(uColor, vec3(0.78, 0.96, 1.0), shine * 0.7) * 1.25, a);
  }
`;
const WAVE_VERTEX = /* glsl */ `
  uniform float uTime, uAge;
  varying float vAngle;
  void main() {
    vec3 p = position;
    float angle = atan(p.y, p.x);
    float ripple = sin(angle * 7.0 + uTime * 1.8) * 0.005 + sin(angle * 13.0 - uTime) * 0.002;
    p.xy *= 1.0 + ripple * (0.4 + uAge);
    vAngle = angle;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  }
`;
const WAVE_FRAGMENT = /* glsl */ `
  uniform vec3 uColor;
  uniform float uAlpha, uTime;
  varying float vAngle;
  void main() {
    float caustic = 0.68 + 0.32 * sin(vAngle * 5.0 + uTime * 0.7);
    gl_FragColor = vec4(uColor, uAlpha * caustic);
  }
`;

// Keep the shared environment and light/shadow contracts; replace its halo hot loop
// with cached transforms and softer sonar-ping shaders.
class SonarStage extends Stage {
  constructor(ctx) {
    super(ctx.renderer, ctx.scene, ctx.quality, {
      background: 0x000103,
      fog: { color: 0x000205, density: 0.031 },
      lights: {
        key: { position: [-2.8, 4.4, 6.5], target: [0, 1.5, 0], intensity: 88 },
        rims: { left: [-3.9, 3.5, -2.5], right: [3.9, 2.7, -2.4], target: [0, 1.3, 0], intensity: 37 },
        under: { position: [-0.9, -0.45, 3.4], intensity: 10.5 },
        core: false,
      },
      env: {
        panels: [
          { color: 'primary', intensity: 1.1, size: [1.5, 6.0], position: [-5, 1.5, 0.5] },
          { color: 'secondary', intensity: 0.7, size: [1.5, 6.0], position: [5, 1.5, -0.5] },
          { color: 'accent', intensity: 1.3, size: [2.8, 0.8], position: [0, 6, 3] },
          { color: 0x719da6, intensity: 0.55, size: [5, 2.0], position: [0, 2.2, 7] },
        ],
      },
      halo: { radius: 2.0, offset: [0, 0.1, -1.7], bars: 192, barWidth: 0.014, length: 0.57, arcs: false, follow: 0.14, waves: true },
      dust: false,
      sparks: false,
      beams: { positions: [[-4.2, 8.0, -5.8], [4.5, 8.2, -6.1]], tilt: 0.2, intensity: 0.24, colors: ['primary', 'secondary'] },
    });
    this.halo.position.y = 1.65;
    this.hemi.intensity = 0.28;
    this._haloMatrix = new THREE.Matrix4();
    this._haloQuat = new THREE.Quaternion();
    this._haloScale = new THREE.Vector3();
    this._haloZ = new THREE.Vector3(0, 0, 1);
    this._haloColor = new THREE.Color();
    this._angles = new Float32Array(this.barCount * 2);
    this._barQuats = [];
    for (let i = 0; i < this.barCount; i++) {
      const k = i % 96;
      const a = Math.PI / 2 - (i < 96 ? 1 : -1) * ((k + 0.5) / 96) * Math.PI;
      this._angles[i * 2] = Math.cos(a);
      this._angles[i * 2 + 1] = Math.sin(a);
      this._barQuats.push(new THREE.Quaternion().setFromAxisAngle(this._haloZ, a - Math.PI / 2));
    }
    this.bars.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.caps.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.bars.instanceColor.setUsage(THREE.DynamicDrawUsage);
    this.caps.instanceColor.setUsage(THREE.DynamicDrawUsage);
    for (const w of this.waves) {
      w.mesh.material.dispose();
      w.mesh.material = new THREE.ShaderMaterial({
        vertexShader: WAVE_VERTEX, fragmentShader: WAVE_FRAGMENT,
        uniforms: { uTime: { value: 0 }, uAge: { value: 0 }, uAlpha: { value: 0 }, uColor: { value: new THREE.Color() } },
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
      });
    }
    this.outerRing = new THREE.Mesh(
      new THREE.TorusGeometry(2.53, 0.004, 4, 160),
      new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.24, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false }),
    );
    this.halo.add(this.outerRing);
  }

  _updateHalo(dt, t, audio, perf, anchors) {
    const dim = perf.dim;
    const spec = audio.spectrum;
    const peaks = audio.peaks;
    const R = this.haloRadius;
    const m = this._haloMatrix;
    const p = this._v;
    const s = this._haloScale;
    const c = this._haloColor;
    const primary = this.palette.primary;
    const secondary = this.palette.secondary;
    for (let i = 0; i < 192; i++) {
      const k = i % 96;
      const x = this._angles[i * 2];
      const y = this._angles[i * 2 + 1];
      const value = spec[k];
      const idle = 0.012 + 0.007 * (1 + Math.sin(t * 0.8 + k * 0.21));
      const length = (idle + value * 0.57) * dim;
      p.set(x * R, y * R, 0);
      s.set(1, length, 1);
      m.compose(p, this._barQuats[i], s);
      this.bars.setMatrixAt(i, m);
      c.copy(primary).lerp(secondary, k / 115).multiplyScalar((0.2 + value * 0.88) * dim);
      this.bars.setColorAt(i, c);
      const peak = (idle + peaks[k] * 0.57) * dim + 0.029;
      p.set(x * (R + peak), y * (R + peak), 0);
      s.set(1, 1, 1);
      m.compose(p, this._barQuats[i], s);
      this.caps.setMatrixAt(i, m);
      c.copy(primary).lerp(secondary, k / 150).multiplyScalar((0.3 + peaks[k] * 0.75) * dim);
      this.caps.setColorAt(i, c);
    }
    this.bars.instanceMatrix.needsUpdate = true;
    this.caps.instanceMatrix.needsUpdate = true;
    this.bars.instanceColor.needsUpdate = true;
    this.caps.instanceColor.needsUpdate = true;
    if (anchors.head) {
      this.halo.position.x = damp(this.halo.position.x, anchors.head.x * 0.14, 2, dt);
      this.halo.position.y = damp(this.halo.position.y, 1.65 + (anchors.head.y - 1.55) * 0.14, 2, dt);
    }
    this.halo.rotation.z = damp(this.halo.rotation.z, perf.roll * 0.15, 2, dt);
    this.innerRing.material.color.copy(primary).multiplyScalar((0.12 + audio.bass * 0.1 + audio.beat * 0.08) * dim);
    this.outerRing.material.color.copy(secondary).multiplyScalar((0.25 + audio.high * 0.16) * dim);
    if (perf.beatHit && audio.bass > 0.4 && perf.sleep < 0.5 && t - this._lastWave > 0.22) {
      this._lastWave = t;
      const w = this.waves[this._waveIndex++ % this.waves.length];
      w.t = 0;
      w.strength = 0.18 + audio.bass * 0.2;
      w.mesh.visible = true;
    }
    for (let i = 0; i < this.waves.length; i++) {
      const w = this.waves[i];
      if (!w.mesh.visible) continue;
      w.t += dt / 1.55;
      if (w.t >= 1) { w.mesh.visible = false; continue; }
      const e = 1 - (1 - w.t) * (1 - w.t);
      w.mesh.scale.setScalar(R * (1 + e * 1.2));
      const u = w.mesh.material.uniforms;
      u.uTime.value = t;
      u.uAge.value = w.t;
      u.uAlpha.value = (1 - w.t) * (1 - w.t) * w.strength * dim;
      u.uColor.value.copy(primary).lerp(secondary, w.t).multiplyScalar(0.75);
    }
  }
}

const JELLY_VERTEX = /* glsl */ `
  attribute vec3 aCenter;
  attribute float aSeed, aPart;
  uniform float uTime;
  varying vec3 vNormal, vView;
  varying float vPart, vPulse;
  varying vec2 vUv;
  void main() {
    vec3 p = position;
    float pulse = sin(uTime * 1.4 + aSeed * 12.0);
    p.xz *= 1.0 + pulse * 0.11;
    p.y *= 1.0 - pulse * 0.06;
    if (aPart > 0.5) p.x += sin(uTime * 1.0 + p.y * 5.5 + aSeed * 17.0) * 0.05 * max(0.0, -p.y);
    p += aCenter;
    p.y += sin(uTime * 0.28 + aSeed * 10.0) * 0.16;
    p.x += sin(uTime * 0.19 + aSeed * 7.0) * 0.19;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    vNormal = normalize(normalMatrix * normal);
    vView = normalize(-mv.xyz);
    vPart = aPart;
    vPulse = 0.8 + pulse * 0.2;
    vUv = uv;
  }
`;
const JELLY_FRAGMENT = /* glsl */ `
  uniform vec3 uColor;
  uniform float uDim, uFlash;
  varying vec3 vNormal, vView;
  varying float vPart, vPulse;
  varying vec2 vUv;
  void main() {
    float rim = pow(1.0 - abs(dot(normalize(vNormal), normalize(vView))), 2.0);
    float veins = pow(0.5 + 0.5 * cos(vUv.x * 62.83185), 12.0);
    float crown = smoothstep(0.35, 0.0, vUv.y);
    float alpha = (0.05 + rim * 0.3 + veins * 0.07 + crown * 0.06) * vPulse;
    if (vPart > 0.5) alpha = 0.16 * (0.4 + vUv.x * 0.6);
    gl_FragColor = vec4(uColor * 0.9, alpha * uDim * (1.0 + uFlash * 1.4));
  }
`;

export class Ocean {
  constructor(ctx) {
    this.scene = ctx.scene;
    this.stage = new SonarStage(ctx);
    this.sea = new DeepSea(ctx.scene);
    this.kick = new KickEnvelope(3.6);
    this._bubbleCursor = 0;
    this._bubbleAcc = 0;
    this._burstPoint = new THREE.Vector3();
    this._lastWake = false;
    this._snow(ctx.quality.dust ?? 1400);
    this._bubbles(256);
    this._jellies();
    this.debug(ctx.debug || new Set());
  }

  _snow(count) {
    const positions = new Float32Array(count * 3);
    const seeds = new Float32Array(count);
    // Fixed seeded initial state keeps art reviews comparable between snapshots.
    let seed = 94217;
    const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    for (let i = 0; i < count; i++) {
      positions[i * 3] = rand() * 20 - 10;
      positions[i * 3 + 1] = rand() * 15 - 5;
      positions[i * 3 + 2] = rand() * 12 - 10;
      if (Math.abs(positions[i * 3]) < 2.8 && positions[i * 3 + 2] > -0.5) positions[i * 3 + 2] -= 4;
      seeds[i] = rand();
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));
    this.snowMat = new THREE.ShaderMaterial({
      vertexShader: SNOW_VERTEX, fragmentShader: SNOW_FRAGMENT,
      uniforms: { uTime: { value: 0 }, uScale: { value: 1 }, uDim: { value: 1 }, uBeat: { value: 0 }, uColor: { value: new THREE.Color() }, uWarm: { value: new THREE.Color() } },
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
    });
    this.snow = new THREE.Points(geometry, this.snowMat);
    this.snow.frustumCulled = false;
    this.scene.add(this.snow);
  }

  _bubbles(count) {
    this.bubbleCount = count;
    this.bubblePositions = new Float32Array(count * 3);
    this.bubbleVelocities = new Float32Array(count * 3);
    this.bubbleLife = new Float32Array(count);
    this.bubbleDecay = new Float32Array(count);
    this.bubbleSizes = new Float32Array(count);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(this.bubblePositions, 3).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute('aLife', new THREE.BufferAttribute(this.bubbleLife, 1).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute('aSize', new THREE.BufferAttribute(this.bubbleSizes, 1).setUsage(THREE.DynamicDrawUsage));
    this.bubbleMat = new THREE.ShaderMaterial({
      vertexShader: BUBBLE_VERTEX, fragmentShader: BUBBLE_FRAGMENT,
      uniforms: { uScale: { value: 680 }, uDim: { value: 1 }, uColor: { value: new THREE.Color() } },
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
    });
    this.bubbles = new THREE.Points(geometry, this.bubbleMat);
    this.bubbles.frustumCulled = false;
    this.scene.add(this.bubbles);
  }

  _jellies() {
    const parts = [];
    // Near jellies at full size; smaller ones drift deeper in the trench for depth.
    const placements = [[-5.9, 4.4, -8.2, 0.21], [-4.9, 2.3, -7.4, 0.37], [5.8, 4.5, -8.6, 0.58], [4.8, 3.1, -7.6, 0.73], [4.1, 0.9, -7.0, 0.89], [-7.4, -0.3, -9.4, 0.14], [7.6, 1.6, -9.6, 0.46],
      [-3.4, 6.0, -15, 0.31, 0.55], [2.9, 6.6, -16, 0.67, 0.5], [-9.6, 3.6, -16, 0.83, 0.6], [10.6, -0.4, -15, 0.52, 0.55], [-1.6, 8.2, -20, 0.44, 0.42], [6.6, 7.4, -19, 0.12, 0.45], [-7.2, 7.0, -21, 0.95, 0.4],
      // Beyond a 16:9 frame, for wider screens.
      [-13.5, 3.2, -12, 0.27, 0.8], [14, 5.2, -13, 0.61, 0.8], [-17.5, 1.5, -15, 0.39, 0.7], [18, 3.8, -16, 0.79, 0.7], [-12, 6.8, -18, 0.17, 0.5], [13, -0.5, -11, 0.91, 0.75]];
    for (const [x, y, z, seed, size = 1] of placements) {
      const append = (geo, part) => {
        geo.scale(size, size, size);
        const count = geo.attributes.position.count;
        const centers = new Float32Array(count * 3);
        const seeds = new Float32Array(count);
        const kinds = new Float32Array(count);
        for (let i = 0; i < count; i++) {
          centers[i * 3] = x; centers[i * 3 + 1] = y; centers[i * 3 + 2] = z;
          seeds[i] = seed; kinds[i] = part;
        }
        geo.setAttribute('aCenter', new THREE.BufferAttribute(centers, 3));
        geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));
        geo.setAttribute('aPart', new THREE.BufferAttribute(kinds, 1));
        parts.push(geo);
      };
      const bell = new THREE.SphereGeometry(0.34, size < 1 ? 14 : 24, size < 1 ? 7 : 12, 0, TAU, 0, Math.PI * 0.55);
      bell.scale(1.0, 0.59, 1.0);
      append(bell, 0);
      for (let i = 0; i < 7; i++) {
        const a = i / 7 * TAU;
        const cx = Math.cos(a) * 0.22;
        const cz = Math.sin(a) * 0.22;
        const points = [
          new THREE.Vector3(cx, -0.025, cz),
          new THREE.Vector3(cx * 1.1, -0.24, cz),
          new THREE.Vector3(cx * 0.7 + 0.04, -0.55, cz * 0.7),
          new THREE.Vector3(cx * 0.4 - 0.03, -0.91 - (i % 3) * 0.1, cz * 0.4),
        ];
        append(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), 10, 0.007, 3, false), 1);
      }
    }
    const geometry = mergeGeometries(parts, false);
    for (const geo of parts) geo.dispose();
    this.jellyMat = new THREE.ShaderMaterial({
      vertexShader: JELLY_VERTEX, fragmentShader: JELLY_FRAGMENT,
      uniforms: { uTime: { value: 0 }, uDim: { value: 1 }, uFlash: { value: 0 }, uColor: { value: new THREE.Color() } },
      transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, toneMapped: false,
    });
    this.jellies = new THREE.Mesh(geometry, this.jellyMat);
    this.jellies.frustumCulled = false;
    this.scene.add(this.jellies);
  }

  _spawnBubble(origin, spread, speed) {
    const i = this._bubbleCursor;
    this._bubbleCursor = (i + 1) % this.bubbleCount;
    const j = i * 3;
    const angle = Math.random() * TAU;
    this.bubblePositions[j] = origin.x + (Math.random() - 0.5) * spread;
    this.bubblePositions[j + 1] = origin.y + (Math.random() - 0.5) * spread * 0.12;
    this.bubblePositions[j + 2] = origin.z + Math.random() * 0.08;
    this.bubbleVelocities[j] = Math.cos(angle) * (0.04 + Math.random() * 0.11);
    this.bubbleVelocities[j + 1] = speed * (0.5 + Math.random() * 0.5);
    this.bubbleVelocities[j + 2] = 0.03 + Math.random() * 0.08;
    this.bubbleLife[i] = 1;
    this.bubbleDecay[i] = 0.13 + Math.random() * 0.18;
    this.bubbleSizes[i] = 0.04 + Math.random() * 0.095;
  }

  setPalette(p) {
    this.stage.setPalette(p);
    this.scene.environmentIntensity = 0.3;
    this.stage.key.color.set(0xb9dcdf);
    this.snowMat.uniforms.uColor.value.copy(this.stage.palette.primary).lerp(new THREE.Color(0x8ba2ae), 0.65);
    this.snowMat.uniforms.uWarm.value.copy(this.stage.palette.accent);
    this.bubbleMat.uniforms.uColor.value.copy(this.stage.palette.primary).lerp(new THREE.Color(0xb8d3d9), 0.28);
    this.jellyMat.uniforms.uColor.value.copy(this.stage.palette.secondary).lerp(this.stage.palette.primary, 0.4);
    this.sea.setPalette(p);
  }

  setPixelScale(heightPx) {
    this.stage.setPixelScale(heightPx);
    this.snowMat.uniforms.uScale.value = heightPx / 1080;
    this.bubbleMat.uniforms.uScale.value = 680 * heightPx / 1080;
  }

  update(dt, t, audio, perf, anchors) {
    this.stage.update(dt, t, audio, perf, anchors);
    const kick = this.kick.update(dt, t, audio, perf);
    this.sea.update(t, audio, perf, kick);
    this.jellyMat.uniforms.uFlash.value = kick.at(t, .08);
    for (const b of this.stage.beams) b.mat.uniforms.uIntensity.value *= 1 + kick.flash * 1.2;
    // Deep-ocean standby should dim the sculpting light as well as emission.
    // A darker sea so the living light carries the scene; kicks flash the key and the under light.
    this.stage.key.intensity = (62 + kick.flash * 34 + perf.wake * 20) * (0.42 + perf.dim * 0.58);
    this.stage.under.intensity = (7 + audio.level * 1.5 + audio.sub * 1.0 + kick.flash * 7) * perf.dim;
    this.snowMat.uniforms.uTime.value = t;
    this.snowMat.uniforms.uDim.value = perf.dim;
    this.snowMat.uniforms.uBeat.value = audio.beat;
    this.bubbleMat.uniforms.uDim.value = perf.dim;
    this.jellyMat.uniforms.uTime.value = t;
    this.jellyMat.uniforms.uDim.value = perf.dim;
    if (anchors.mouth && perf.mouth.open > 0.35 && audio.voice > 0.35 && perf.sleep < 0.5) {
      this._bubbleAcc += dt * (audio.voice - 0.28) * 15;
      while (this._bubbleAcc >= 1) {
        this._bubbleAcc -= 1;
        this._spawnBubble(anchors.mouth, 0.4, 0.48);
      }
    }
    if (perf.beatHit && perf.sleep < 0.5) {
      for (let side = -1; side <= 1; side += 2) {
        this._burstPoint.set(side * 2.35, -0.35, -0.6);
        for (let i = 0; i < 6; i++) this._spawnBubble(this._burstPoint, 0.75, 0.55 + audio.sub * 0.65);
      }
    }
    if (perf.wake > 0.65 && !this._lastWake) {
      const source = anchors.lure || anchors.head;
      if (source) for (let i = 0; i < 18; i++) this._spawnBubble(source, 0.7, 0.8);
    }
    this._lastWake = perf.wake > 0.65;
    for (let i = 0; i < this.bubbleCount; i++) {
      if (this.bubbleLife[i] <= 0) continue;
      const j = i * 3;
      this.bubbleVelocities[j + 1] += dt * 0.035;
      this.bubblePositions[j] += (this.bubbleVelocities[j] + Math.sin(t * 2 + i * 1.72) * 0.025) * dt;
      this.bubblePositions[j + 1] += this.bubbleVelocities[j + 1] * dt;
      this.bubblePositions[j + 2] += this.bubbleVelocities[j + 2] * dt;
      this.bubbleLife[i] = Math.max(0, this.bubbleLife[i] - dt * this.bubbleDecay[i]);
    }
    this.bubbles.geometry.attributes.position.needsUpdate = true;
    this.bubbles.geometry.attributes.aLife.needsUpdate = true;
    this.bubbles.geometry.attributes.aSize.needsUpdate = true;
  }

  debug(flags) {
    this.stage.halo.visible = !flags.has('nohalo');
    for (const b of this.stage.beams) b.mesh.visible = !flags.has('nobeams');
    this.snow.visible = !flags.has('nodust');
    this.bubbles.visible = !flags.has('nodust');
    if (this.sea) { this.sea.water.visible = !flags.has('nowater'); this.sea.far.visible = !flags.has('nofar'); this.sea.rocks.visible = !flags.has('norocks'); }
  }
}
