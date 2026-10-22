import * as THREE from 'three';
import { Hellscape } from './hellscape.js';
import { KickEnvelope } from '../../core/glow.js';

// Volcanic underworld (hellscape.js) plus the runic ring and side lightning.
const VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SKY = /* glsl */ `
  uniform vec3 uPrimary;
  uniform vec3 uSecondary;
  uniform float uTime;
  uniform float uDim;
  uniform float uBeat;
  uniform float uFlash;
  varying vec2 vUv;
  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1., 0.)), f.x),
               mix(hash(i + vec2(0., 1.)), hash(i + vec2(1., 1.)), f.x), f.y);
  }
  float ridge(float x) {
    return 0.345 + sin(x * 29.0) * 0.013 + sin(x * 61.0 + 1.5) * 0.007
      + noise(vec2(x * 44.0, 5.2)) * 0.033;
  }
  void main() {
    vec2 p = vUv;
    float horizon = exp(-abs(p.y - 0.354) * 36.0);
    float edge = 1.0 - smoothstep(0.27, 0.51, abs(p.x - 0.5));
    vec3 col = uSecondary * horizon * 0.018 * edge;
    // Slow, horizontally stretched volcanic cloud bands: shallow and nearly black.
    vec2 cloudP = p * vec2(13.0, 26.0) + vec2(uTime * 0.006, 0.0);
    float cloud = noise(cloudP) * 0.68 + noise(cloudP * 2.1) * 0.32;
    float cloudMask = smoothstep(0.48, 0.71, cloud) * smoothstep(0.39, 0.45, p.y)
      * (1.0 - smoothstep(0.66, 0.87, p.y));
    col += mix(uSecondary, vec3(0.25, 0.3, 0.39), 0.8) * cloudMask * 0.009;
    // Occasional concealed lightning illuminates cloud edges, never the central face.
    float sides = smoothstep(0.06, 0.2, abs(p.x - 0.5));
    col += mix(uPrimary, vec3(0.8, 0.85, 1.0), 0.5) * cloudMask * sides * uFlash * 0.05;
    float mountain = 1.0 - smoothstep(ridge(p.x), ridge(p.x) + 0.002, p.y);
    col *= 1.0 - mountain * 0.87;
    float terrain = 1.0 - smoothstep(0.30, 0.338, p.y);
    // Two molten rivers snake into the distance under a black basalt escarpment.
    float depth = max(0.0, 0.338 - p.y);
    float riverA = 0.22 + sin(depth * 39.0 + 0.5) * (0.011 + depth * 0.08) - depth * 0.18;
    float riverB = 0.77 + sin(depth * 46.0 + 2.7) * (0.008 + depth * 0.07) + depth * 0.12;
    float width = 0.0006 + depth * 0.011;
    float d = min(abs(p.x - riverA), abs(p.x - riverB));
    float lava = exp(-d / width) * terrain;
    float crust = 0.48 + 0.52 * noise(vec2(p.x * 215.0, p.y * 270.0));
    col += uPrimary * lava * crust * (0.072 + uBeat * 0.025);
    col += uSecondary * exp(-d / (width * 4.0)) * terrain * 0.012;
    gl_FragColor = vec4(col * uDim, 1.0);
  }
`;

function addStroke(vertices, ax, ay, bx, by, width, z = 0) {
  const dx = bx - ax, dy = by - ay;
  const length = Math.hypot(dx, dy) || 1;
  const nx = -dy / length * width * 0.5, ny = dx / length * width * 0.5;
  vertices.push(ax + nx, ay + ny, z, ax - nx, ay - ny, z, bx + nx, by + ny, z,
    bx + nx, by + ny, z, ax - nx, ay - ny, z, bx - nx, by - ny, z);
}

function fromVertices(vertices) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geometry.computeBoundingSphere();
  return geometry;
}

export class DragonWorld {
  constructor(scene, quality = {}) {
    this.group = new THREE.Group();
    this.group.name = 'Draco volcanic night';
    scene.add(this.group);
    this.primary = new THREE.Color();
    this.secondary = new THREE.Color();
    this.accent = new THREE.Color();
    this.flash = 0;
    this.lastLightningBeat = -1;
    this.skyMaterial = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: SKY,
      uniforms: {
        uPrimary: { value: new THREE.Color() },
        uSecondary: { value: new THREE.Color() },
        uTime: { value: 0 }, uDim: { value: 1 }, uBeat: { value: 0 }, uFlash: { value: 0 },
      },
      depthWrite: false, fog: false, toneMapped: false,
    });
    this.hell = new Hellscape(this.group);
    this.kick = new KickEnvelope(3.6);

    this.ring = new THREE.Group();
    this.ring.position.set(0, 2.4, -2.12);
    this.group.add(this.ring);

    // Three subtly broken chiseled bands, assembled into one geometry.
    const bandVertices = [];
    for (let band = 0; band < 3; band++) {
      const r = 1.715 + band * 0.075;
      for (let i = 0; i < 192; i++) {
        if ((i + band * 3) % 32 < 2) continue;
        const a = i / 192 * Math.PI * 2;
        const b = (i + 1.1) / 192 * Math.PI * 2;
        addStroke(bandVertices, Math.cos(a) * r, Math.sin(a) * r,
          Math.cos(b) * r, Math.sin(b) * r, band === 1 ? 0.008 : 0.005);
      }
    }
    this.bandMaterial = new THREE.MeshBasicMaterial({
      transparent: true, depthWrite: false, fog: false, toneMapped: false,
      blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    });
    this.bands = new THREE.Mesh(fromVertices(bandVertices), this.bandMaterial);
    this.ring.add(this.bands);

    // Hand-authored angular rune alphabet. Each glyph has a stem and two branches;
    // triangles and diamond seals separate the four ancient cardinal directions.
    const glyphs = [];
    for (let i = 0; i < 40; i++) {
      const a = (i + 0.5) / 40 * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a), r = 1.79;
      const stroke = (ax, ay, bx, by, w = 0.007) => {
        addStroke(glyphs, ca * (r + ay) - sa * ax, sa * (r + ay) + ca * ax,
          ca * (r + by) - sa * bx, sa * (r + by) + ca * bx, w, 0.01);
      };
      stroke(0, -0.029, 0, 0.03);
      const s = i % 2 ? -1 : 1;
      stroke(0, 0.021, s * 0.025, 0.004);
      stroke(0, 0.006, -s * 0.023, -0.014);
      if (i % 3 === 0) stroke(s * 0.025, 0.004, s * 0.022, -0.017);
      if (i % 5 === 0) stroke(-0.025, -0.029, 0.024, -0.029, 0.004);
    }
    for (let i = 0; i < 4; i++) {
      const a = i * Math.PI * 0.5, ca = Math.cos(a), sa = Math.sin(a), r = 1.79;
      const points = [[0, -0.048], [-0.028, 0], [0, 0.048], [0.028, 0], [0, -0.048]];
      for (let j = 0; j < 4; j++) {
        const p = points[j], q = points[j + 1];
        addStroke(glyphs, ca * (r + p[1]) - sa * p[0], sa * (r + p[1]) + ca * p[0],
          ca * (r + q[1]) - sa * q[0], sa * (r + q[1]) + ca * q[0], 0.009, 0.012);
      }
    }
    this.runeMaterial = this.bandMaterial.clone();
    this.runes = new THREE.Mesh(fromVertices(glyphs), this.runeMaterial);
    this.ring.add(this.runes);

    // Thin forked lightning is far behind the ring and tucked into the side clouds.
    const lightning = [];
    for (const side of [-1, 1]) {
      let x = side * 6.1, y = 4.8;
      for (let i = 0; i < 6; i++) {
        const nx = x + side * (i % 2 ? 0.20 : -0.39);
        const ny = y - 0.18 - (i % 3) * 0.095;
        addStroke(lightning, x, y, nx, ny, 0.009, -9.5);
        if (i === 2) addStroke(lightning, nx, ny, nx + side * 0.38, ny - 0.28, 0.005, -9.5);
        x = nx; y = ny;
      }
    }
    this.lightningMaterial = this.bandMaterial.clone();
    this.lightning = new THREE.Mesh(fromVertices(lightning), this.lightningMaterial);
    this.lightning.visible = false;
    this.group.add(this.lightning);
    // No particle pool here: the shared Stage owns the quality.dust budget.
    this.quality = quality;
  }

  setPalette(p) {
    const glow = p.glow ?? 1;
    this.primary.set(p.primary).multiplyScalar(glow);
    this.secondary.set(p.secondary).multiplyScalar(glow);
    this.accent.set(p.accent).multiplyScalar(glow);
    this.skyMaterial.uniforms.uPrimary.value.copy(this.primary);
    this.skyMaterial.uniforms.uSecondary.value.copy(this.secondary);
    this.hell.setPalette(p);
  }

  setPixelScale() { /* No screen-sized points in this module. */ }

  update(dt, t, audio, perf) {
    const dim = perf.dim;
    const kick = this.kick.update(dt, t, audio, perf);
    this.hell.update(t, audio, perf, kick);
    const uniforms = this.skyMaterial.uniforms;
    if (perf.beatHit && audio.bass > 0.55 && audio.beatCount % 4 === 0
      && this.lastLightningBeat !== audio.beatCount && perf.sleep < 0.2) {
      this.lastLightningBeat = audio.beatCount;
      this.flash = 1;
    }
    this.flash *= Math.exp(-dt * 16);
    uniforms.uTime.value = t;
    uniforms.uDim.value = dim;
    uniforms.uBeat.value = audio.beat;
    uniforms.uFlash.value = this.flash;
    this.bandMaterial.color.copy(this.primary).multiplyScalar((0.12 + audio.bass * 0.08 + kick.flash * 0.25) * dim);
    this.runeMaterial.color.copy(this.accent).multiplyScalar((0.32 + audio.mid * 0.20 + kick.flash * 0.6) * dim);
    this.ring.rotation.z = Math.sin(t * 0.035) * 0.012;
    this.lightningMaterial.color.copy(this.secondary).lerp(this.accent, 0.55).multiplyScalar(this.flash * dim * 0.5);
    this.lightning.visible = this.flash > 0.018;
  }

  debug(flags) {
    this.ring.visible = !flags.has('nohalo');
  }
}
