import * as THREE from 'three';
import { mergeStatic } from '../../core/geometry.js';

const TAU = Math.PI * 2;

// A quiet ofrenda: handmade paper, pools of candlelight, and cempasúchil petals.
// All shapes and cut-paper masks are authored here; no external image assets.
function randomSequence(seed) {
  let value = seed >>> 0;
  return () => {
    value = (value * 1664525 + 1013904223) >>> 0;
    return value / 4294967296;
  };
}

function cutPaper() {
  const canvas = document.createElement('canvas');
  canvas.width = 768;
  canvas.height = 896;
  const c = canvas.getContext('2d');
  c.fillStyle = '#000';
  c.fillRect(0, 0, 768, 896);
  c.fillStyle = '#fff';
  c.beginPath();
  c.moveTo(22, 16);
  c.lineTo(746, 16);
  c.lineTo(746, 805);
  for (let i = 7; i >= 0; i--) {
    const x = 22 + i * 90.5;
    c.quadraticCurveTo(x + 45.25, 895, x, 805);
  }
  c.closePath();
  c.fill();

  c.fillStyle = '#000';
  const ellipse = (x, y, rx, ry, a = 0) => {
    c.beginPath();
    c.ellipse(x, y, rx, ry, a, 0, TAU);
    c.fill();
  };
  // A rosette of openings reads as lace, with generous paper bridges.
  ellipse(384, 420, 43, 43);
  for (let k = 0; k < 8; k++) {
    const a = k * TAU / 8;
    ellipse(384 + Math.cos(a) * 113, 420 + Math.sin(a) * 113, 57, 24, a);
    ellipse(384 + Math.cos(a) * 194, 420 + Math.sin(a) * 194, 18, 13, a);
  }
  // Tiny repeated punches along the edge and ornamental corner foliage.
  for (let x = 60; x <= 720; x += 44) {
    ellipse(x, 75, 10, 12);
    ellipse(x, 755, 9, 10);
  }
  for (let y = 115; y < 735; y += 42) {
    ellipse(61, y, 10, 10);
    ellipse(707, y, 10, 10);
  }
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      const x = 384 + sx * 234;
      const y = 420 + sy * 243;
      ellipse(x, y, 41, 16, sx * sy * 0.65);
      ellipse(x - sx * 24, y + sy * 34, 31, 11, sx * sy * 1.0);
      ellipse(x + sx * 25, y - sy * 37, 32, 11, sx * sy * 1.0);
    }
  }
  // Hanging diamond perforations echo the singer's embroidered charro jacket.
  for (const x of [231, 384, 537]) {
    c.beginPath();
    c.moveTo(x, 649);
    c.lineTo(x + 21, 684);
    c.lineTo(x, 719);
    c.lineTo(x - 21, 684);
    c.closePath();
    c.fill();
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.anisotropy = 4;
  return texture;
}

function petalGeometry() {
  const s = new THREE.Shape();
  s.moveTo(0, -0.5);
  s.bezierCurveTo(-0.43, -0.2, -0.47, 0.29, -0.08, 0.5);
  s.quadraticCurveTo(0.02, 0.39, 0.13, 0.5);
  s.bezierCurveTo(0.47, 0.24, 0.34, -0.25, 0, -0.5);
  const geometry = new THREE.ShapeGeometry(s, 4);
  const p = geometry.attributes.position;
  for (let i = 0; i < p.count; i++) {
    p.setZ(i, 0.2 * (p.getY(i) * p.getY(i)) + 0.16 * p.getX(i));
  }
  geometry.computeVertexNormals();
  return geometry;
}

export class Ofrenda {
  constructor(scene, quality = {}) {
    this.group = new THREE.Group();
    this.group.name = 'calavera-ofrenda';
    scene.add(this.group);
    this.palette = {
      primary: new THREE.Color('#ff930f'),
      secondary: new THREE.Color('#f52f90'),
      accent: new THREE.Color('#29dfcd'),
    };
    this.rand = randomSequence(30721);
    this.dummy = new THREE.Object3D();
    this.color = new THREE.Color();
    this.warm = new THREE.Color('#ffab37');
    this.lastWake = 0;
    this.lastBeatCount = -1;
    this.burstCursor = 0;
    this.banners = [];
    this.candles = [];
    this._candles();
    this._paper();
    this._petals(quality);
    this.setPalette({ primary: '#ff930f', secondary: '#f52f90', accent: '#29dfcd', glow: 1 });
  }

  _mesh(geometry, material, x, y, z, sx = 1, sy = 1, sz = 1) {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    mesh.scale.set(sx, sy, sz);
    this.group.add(mesh);
    return mesh;
  }

  _candles() {
    this.waxMat = new THREE.MeshStandardMaterial({ color: 0xe6c29b, roughness: 0.8, metalness: 0, emissive: 0x6c260a, emissiveIntensity: 0.12 });
    this.brassMat = new THREE.MeshStandardMaterial({ color: 0x655037, roughness: 0.48, metalness: 0.65 });
    this.stoneMat = new THREE.MeshStandardMaterial({ color: 0x120e15, roughness: 0.92, metalness: 0.03 });
    const wickMat = new THREE.MeshBasicMaterial({ color: 0x271809 });
    const cylinder = new THREE.CylinderGeometry(1, 1, 1, 18, 1);
    const drip = new THREE.SphereGeometry(1, 8, 6);
    const tray = new THREE.CylinderGeometry(1, 0.87, 1, 20, 1);
    const pedestal = new THREE.BoxGeometry(1, 1, 1);
    for (const side of [-1, 1]) {
      // The right group mirrors the left on the same shelves but is smaller and narrower, so it
      // balances the altar while stopping short of the status readout in the bottom-right corner.
      const right = side > 0;
      this._mesh(pedestal, this.stoneMat, right ? 2.42 : -3.17, -1.27, -0.3, right ? 0.8 : 3.12, 0.25, 0.9);
      this._mesh(pedestal, this.stoneMat, right ? 2.52 : -3.15, -1.02, -1.06, right ? 0.7 : 2.9, 0.28, 0.62);
      for (let row = 0; row < 2; row++) {
        for (let i = 0; i < (right ? 2 : 5); i++) {
          const x = right ? 2.2 + i * 0.3 + row * 0.16 : -(1.95 + i * 0.53 + row * 0.15);
          const base = row ? -0.87 : -1.13;
          const z = row ? -1.05 : -0.2;
          const height = (0.28 + this.rand() * 0.49 + ((i + row) % 3 === 0 ? 0.14 : 0)) * (right ? 0.7 : 1);
          const radius = (0.075 + this.rand() * 0.037) * (right ? 0.76 : 1);
          this._mesh(tray, this.brassMat, x, base + 0.02, z, radius * 1.48, 0.032, radius * 1.48);
          this._mesh(cylinder, this.waxMat, x, base + height * 0.5 + 0.04, z, radius, height, radius);
          // Hand-poured wax folds have their own irregular silhouette.
          for (let j = 0; j < 3; j++) {
            const a = this.rand() * TAU;
            const dropLength = 0.035 + this.rand() * 0.16;
            this._mesh(drip, this.waxMat, x + Math.cos(a) * radius * 0.93, base + height + 0.035 - dropLength * 0.5, z + Math.sin(a) * radius * 0.93,
              0.015, dropLength * 0.5, 0.018);
          }
          const top = base + height + 0.04;
          this._mesh(cylinder, wickMat, x, top + 0.026, z, 0.006, 0.053, 0.006);
          this.candles.push({ x, y: top + 0.035, z, phase: this.rand() * TAU, height: 0.13 + this.rand() * 0.045 });
        }
      }
    }
    mergeStatic(this.group, []);

    const shape = new THREE.Shape();
    shape.moveTo(0, 0);
    shape.bezierCurveTo(-0.43, 0.02, -0.42, 0.3, -0.21, 0.58);
    shape.quadraticCurveTo(-0.01, 0.8, 0.07, 1);
    shape.bezierCurveTo(0.1, 0.61, 0.4, 0.4, 0.34, 0.17);
    shape.quadraticCurveTo(0.25, 0.01, 0, 0);
    const flameGeo = new THREE.ShapeGeometry(shape, 6);
    this.flameMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.5, 0.85, 0.17), toneMapped: false, side: THREE.DoubleSide });
    this.flameCoreMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(3, 2.1, 0.8), toneMapped: false, side: THREE.DoubleSide });
    this.flames = new THREE.InstancedMesh(flameGeo, this.flameMat, this.candles.length);
    this.flameCores = new THREE.InstancedMesh(flameGeo, this.flameCoreMat, this.candles.length);
    this.flames.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.flameCores.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.flames.frustumCulled = this.flameCores.frustumCulled = false;
    this.group.add(this.flames, this.flameCores);
    this.candleLights = [];
    for (const x of [-2.8, 2.45]) {
      const light = new THREE.PointLight(0xffa44f, 1.15, 4.5, 2);
      light.position.set(x, x > 0 ? -0.45 : -0.2, x > 0 ? 0.05 : 0.28);
      this.group.add(light);
      this.candleLights.push(light);
    }
  }

  _paper() {
    const mask = cutPaper();
    this.paperMats = [];
    this.paperUniforms = [];
    for (let k = 0; k < 3; k++) {
      const material = new THREE.MeshBasicMaterial({ alphaMap: mask, alphaTest: 0.48, side: THREE.DoubleSide, toneMapped: false });
      const uniforms = { uTime: { value: 0 }, uBeat: { value: 0 } };
      material.onBeforeCompile = (shader) => {
        shader.uniforms.uTime = uniforms.uTime;
        shader.uniforms.uBeat = uniforms.uBeat;
        shader.vertexShader = `uniform float uTime; uniform float uBeat;\n${shader.vertexShader}`;
        shader.vertexShader = shader.vertexShader.replace('#include <begin_vertex>', `
          #include <begin_vertex>
          float loose = 1.0 - uv.y;
          transformed.z += sin(position.x * 6.0 + uTime * 1.35 + position.y * 3.0) * loose * (0.052 + uBeat * 0.045);
          transformed.x += sin(uTime * 0.87 + position.y * 2.2) * loose * 0.015;
        `);
      };
      material.customProgramCacheKey = () => 'calavera-cut-paper-v1';
      this.paperMats.push(material);
      this.paperUniforms.push(uniforms);
    }
    const paperGeo = new THREE.PlaneGeometry(0.69, 0.76, 10, 10).translate(0, -0.38, 0);
    for (const side of [-1, 1]) {
      const points = [];
      for (let i = 0; i <= 18; i++) {
        const x = side * (1.72 + i * 0.17);
        const y = 3.88 + ((Math.abs(x) - 1.72) / 3.06) ** 2 * 0.53;
        points.push(new THREE.Vector3(x, y, -2.22));
      }
      const rope = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), 32, 0.006, 4, false), this.brassMat);
      this.group.add(rope);
      for (let i = 0; i < 4; i++) {
        const x = side * (2.04 + i * 0.8);
        const y = 3.88 + ((Math.abs(x) - 1.72) / 3.06) ** 2 * 0.53;
        const pivot = new THREE.Group();
        pivot.position.set(x, y, -2.2);
        const mesh = new THREE.Mesh(paperGeo, this.paperMats[(i + (side > 0 ? 1 : 0)) % 3]);
        pivot.add(mesh);
        this.group.add(pivot);
        this.banners.push({ pivot, phase: i * 0.8 + side, side });
      }
    }
  }

  _petals(quality) {
    const particleBudget = Math.max(0, Math.min(150, Math.round((quality.dust ?? 2000) * 0.065)));
    const n = this.petalCount = Math.round(particleBudget * 0.77);
    const burstCount = this.burstCount = particleBudget ? Math.min(80, Math.max(24, Math.round(particleBudget * 0.55))) : 0;
    const geometry = petalGeometry();
    this.petalMat = new THREE.MeshBasicMaterial({ color: 0xffa02d, side: THREE.DoubleSide, toneMapped: false });
    this.drift = new THREE.InstancedMesh(geometry, this.petalMat, n);
    this.bursts = new THREE.InstancedMesh(geometry, this.petalMat, burstCount);
    this.drift.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.bursts.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.drift.frustumCulled = this.bursts.frustumCulled = false;
    this.group.add(this.drift, this.bursts);
    this.petalData = new Float32Array(n * 8);
    this.burstData = new Float32Array(burstCount * 10);
    for (let i = 0; i < n; i++) {
      const j = i * 8;
      this.petalData[j] = (this.rand() - 0.5) * 10;
      this.petalData[j + 1] = this.rand() * 7;
      this.petalData[j + 2] = -3.6 + this.rand() * 4.5;
      if (Math.abs(this.petalData[j]) < 1.5) this.petalData[j + 2] = -2.6 - this.rand();
      this.petalData[j + 3] = this.rand() * TAU;
      this.petalData[j + 4] = 0.09 + this.rand() * 0.22;
      this.petalData[j + 5] = 0.038 + this.rand() * 0.065;
      this.petalData[j + 6] = this.rand() * TAU;
      this.petalData[j + 7] = 0.3 + this.rand() * 1.2;
    }
    // Scattered offerings on the two altar steps, batched as one static draw.
    const offeringCount = 76;
    this.offeringPetals = new THREE.InstancedMesh(geometry, this.petalMat, offeringCount);
    for (let i = 0; i < offeringCount; i++) {
      const side = i % 2 ? 1 : -1;
      const x = side > 0 ? 1.73 + this.rand() * 0.38 : -(1.8 + this.rand() * 2.75);
      this.dummy.position.set(x, side > 0 ? -1.347 : -1.123, (side > 0 ? -0.67 : -0.57) + this.rand() * 0.7);
      this.dummy.rotation.set(-Math.PI * 0.5 + this.rand() * 0.16, this.rand() * 0.2, this.rand() * TAU);
      this.dummy.scale.setScalar(0.055 + this.rand() * 0.055);
      this.dummy.updateMatrix();
      this.offeringPetals.setMatrixAt(i, this.dummy.matrix);
    }
    this.group.add(this.offeringPetals);
  }

  setPalette(p) {
    const gain = p.glow ?? 1;
    this.palette.primary.set(p.primary).multiplyScalar(gain);
    this.palette.secondary.set(p.secondary).multiplyScalar(gain);
    this.palette.accent.set(p.accent).multiplyScalar(gain);
    this.paperMats[0].color.copy(this.palette.primary).multiplyScalar(0.31);
    this.paperMats[1].color.copy(this.palette.secondary).multiplyScalar(0.38);
    this.paperMats[2].color.copy(this.palette.accent).multiplyScalar(0.28);
    this.petalMat.color.copy(this.warm).lerp(this.palette.primary, 0.32).multiplyScalar(0.88);
  }

  _burst(count, wake = false) {
    if (!this.burstCount) return;
    const data = this.burstData;
    for (let i = 0; i < count; i++) {
      const j = this.burstCursor * 10;
      this.burstCursor = (this.burstCursor + 1) % this.burstCount;
      const side = this.rand() > 0.5 ? 1 : -1;
      data[j] = side * (wake ? 1.05 : 1.7 + this.rand() * 0.7);
      data[j + 1] = wake ? 2.65 : -0.52;
      data[j + 2] = wake ? -1.2 : -0.1;
      data[j + 3] = side * (0.13 + this.rand() * (wake ? 1.0 : 0.45));
      data[j + 4] = (wake ? 0.8 : 0.9) + this.rand() * 1.0;
      data[j + 5] = -0.15 - this.rand() * 0.3;
      data[j + 6] = 1;
      data[j + 7] = 0.25 + this.rand() * 0.22;
      data[j + 8] = this.rand() * TAU;
      data[j + 9] = 0.055 + this.rand() * 0.055;
    }
  }

  update(dt, t, audio, perf) {
    const dim = perf.dim;
    const beat = audio.beat;
    const f = this.kick ? this.kick.flash : beat;
    const flameGain = (0.66 + dim * 0.34) * (1 + f * 0.55);
    this.flameMat.color.setRGB(2.1 * flameGain, 0.57 * flameGain, 0.085 * flameGain);
    this.flameCoreMat.color.setRGB(2.9 * flameGain, 1.8 * flameGain, 0.52 * flameGain);
    this.waxMat.emissiveIntensity = 0.08 + dim * 0.1;
    const d = this.dummy;
    for (let i = 0; i < this.candles.length; i++) {
      const c = this.candles[i];
      const flicker = 0.93 + Math.sin(t * 10.7 + c.phase) * 0.08 + Math.sin(t * 17.3 + c.phase * 2) * 0.045;
      d.position.set(c.x, c.y, c.z);
      d.rotation.set(0, 0, Math.sin(t * 3.3 + c.phase) * 0.06);
      d.scale.set(c.height * 0.74 / flicker, c.height * flicker, 1);
      d.updateMatrix();
      this.flames.setMatrixAt(i, d.matrix);
      d.position.z += 0.006;
      d.scale.x *= 0.43;
      d.scale.y *= 0.59;
      d.updateMatrix();
      this.flameCores.setMatrixAt(i, d.matrix);
    }
    this.flames.instanceMatrix.needsUpdate = true;
    this.flameCores.instanceMatrix.needsUpdate = true;
    for (let i = 0; i < this.candleLights.length; i++) {
      this.candleLights[i].intensity = (1.05 + Math.sin(t * 7.1 + i * 2) * 0.075 + f * 0.9) * (0.46 + dim * 0.54);
    }
    const paperGain = (0.8 + f * 0.6 + perf.wake * 0.25) * dim;
    this.paperMats[0].color.copy(this.palette.primary).multiplyScalar(0.31 * paperGain);
    this.paperMats[1].color.copy(this.palette.secondary).multiplyScalar(0.38 * paperGain);
    this.paperMats[2].color.copy(this.palette.accent).multiplyScalar(0.28 * paperGain);
    for (let i = 0; i < this.paperUniforms.length; i++) {
      this.paperUniforms[i].uTime.value = t;
      this.paperUniforms[i].uBeat.value = beat;
    }
    for (let i = 0; i < this.banners.length; i++) {
      const b = this.banners[i];
      b.pivot.rotation.x = Math.sin(t * 0.83 + b.phase) * 0.06 + beat * 0.012;
      b.pivot.rotation.z = b.side * 0.022 + Math.sin(t * 0.71 + b.phase) * 0.025;
    }
    this.petalMat.color.copy(this.warm).lerp(this.palette.primary, 0.32).multiplyScalar((0.67 + beat * 0.25) * dim);
    const p = this.petalData;
    for (let i = 0; i < this.petalCount; i++) {
      const j = i * 8;
      const phase = p[j + 3];
      const speed = p[j + 4];
      const size = p[j + 5];
      d.position.set(p[j] + Math.sin(t * 0.3 + phase) * 0.25, ((p[j + 1] - t * speed) % 7 + 7) % 7 - 1.6, p[j + 2] + Math.cos(t * 0.18 + phase) * 0.13);
      d.rotation.set(Math.sin(t * speed + phase) * 0.8, t * p[j + 7] + phase, p[j + 6] + t * 0.21);
      d.scale.set(size * 0.75, size, size);
      d.updateMatrix();
      this.drift.setMatrixAt(i, d.matrix);
    }
    this.drift.instanceMatrix.needsUpdate = true;
    // beatCount also catches kicks at refresh rates where the shared beatHit
    // threshold can be skipped by the audio envelope's first decay step.
    const kick = perf.beatHit || audio.beatCount !== this.lastBeatCount;
    if (kick && perf.awake > 0.5) this._burst(6);
    this.lastBeatCount = audio.beatCount;
    if (perf.wake > 0.4 && this.lastWake <= 0.4) this._burst(34, true);
    this.lastWake = perf.wake;
    const b = this.burstData;
    for (let i = 0; i < this.burstCount; i++) {
      const j = i * 10;
      if (b[j + 6] > 0) {
        b[j + 6] = Math.max(0, b[j + 6] - dt * b[j + 7]);
        b[j] += dt * b[j + 3];
        b[j + 1] += dt * b[j + 4];
        b[j + 2] += dt * b[j + 5];
        b[j + 4] -= dt * 0.44;
        d.position.set(b[j], b[j + 1], b[j + 2]);
        d.rotation.set(t * 1.2 + b[j + 8], t * 2.5 + b[j + 8], t * 0.65 + b[j + 8]);
        const size = b[j + 9] * Math.min(1, b[j + 6] * 3);
        d.scale.set(size * 0.75, size, size);
      } else {
        d.position.set(0, -20, 0);
        d.scale.setScalar(0);
      }
      d.updateMatrix();
      this.bursts.setMatrixAt(i, d.matrix);
    }
    this.bursts.instanceMatrix.needsUpdate = true;
  }

  debug(flags) {
    const visible = !flags.has('nodust');
    this.drift.visible = visible;
    this.bursts.visible = visible;
  }
}
