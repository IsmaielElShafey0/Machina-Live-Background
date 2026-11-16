import * as THREE from 'three';

// Two draw calls: hot flecks (nostril embers) and low-opacity nostril vapor. Nothing pours from the
// mouth; the scene's fire is the volcanic eruptions (eruption.js).
// Every particle occupies a fixed slot; emission and integration allocate nothing.
const VERT = /* glsl */ `
  attribute float aLife;
  attribute float aSize;
  attribute float aKind;
  attribute float aSeed;
  uniform float uScale;
  varying float vLife;
  varying float vKind;
  varying float vSeed;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    vLife = aLife;
    vKind = aKind;
    vSeed = aSeed;
    float age = 1.0 - aLife;
    float growth = aKind > 1.5 ? (0.6 + age * 2.2) : (0.6 + aLife * 0.4);
    gl_PointSize = aLife > 0.0 ? clamp(uScale * aSize * growth / max(0.25, -mv.z), 1.0, 48.0) : 0.0;
  }
`;

const FIRE_FRAG = /* glsl */ `
  uniform vec3 uColor;
  uniform vec3 uTip;
  uniform float uDim;
  varying float vLife;
  varying float vKind;
  varying float vSeed;
  void main() {
    if (vLife <= 0.0) discard;
    vec2 p = gl_PointCoord - 0.5;
    // Tiny embers have a crisp core. Plasma is a narrow tapered lick, never a fireball.
    float a = vSeed * 6.2831853;
    p = mat2(cos(a), -sin(a), sin(a), cos(a)) * p;
    float r = length(p * mix(vec2(1.0), vec2(1.55, 0.85), vKind));
    float soft = 1.0 - smoothstep(0.08, 0.5, r);
    float core = 1.0 - smoothstep(0.02, 0.15, r);
    float fade = min(vLife * 3.0, 1.0);
    vec3 col = mix(uColor, uTip, vLife * vLife * 0.5);
    col *= (soft * soft * 0.75 + core * 1.5) * fade * uDim;
    gl_FragColor = vec4(col, soft * fade);
  }
`;

const SMOKE_FRAG = /* glsl */ `
  uniform vec3 uColor;
  uniform vec3 uTip;
  uniform float uDim;
  varying float vLife;
  varying float vKind;
  varying float vSeed;
  float sh(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
  float sn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(sh(i), sh(i + vec2(1.0, 0.0)), f.x), mix(sh(i + vec2(0.0, 1.0)), sh(i + vec2(1.0, 1.0)), f.x), f.y); }
  void main() {
    if (vLife <= 0.0) discard;
    vec2 p = gl_PointCoord - 0.5;
    float a = vSeed * 6.2831853;
    p = mat2(cos(a), -sin(a), sin(a), cos(a)) * p;
    // A billow, not a disc: two octaves of noise eat into the puff's edge.
    float n = sn(p * 5.0 + vSeed * 31.0) * 0.65 + sn(p * 11.0 - vSeed * 17.0) * 0.35;
    float r = length(p * vec2(0.86, 1.08)) + (n - 0.5) * 0.22;
    float cloud = 1.0 - smoothstep(0.12, 0.46, r);
    float envelope = sin(clamp(vLife, 0.0, 1.0) * 3.1415926);
    // lit from below by the lava, darker on top
    vec3 col = uColor * (0.75 + 0.5 * n) + uTip * 0.05 * smoothstep(0.1, -0.4, p.y) * vLife;
    gl_FragColor = vec4(col, cloud * envelope * 0.18 * uDim);
  }
`;

function pool(count, fragmentShader, smoke) {
  const p = {
    count,
    cursor: 0,
    live: 0,
    position: new Float32Array(count * 3),
    velocity: new Float32Array(count * 3),
    life: new Float32Array(count),
    decay: new Float32Array(count),
    size: new Float32Array(count),
    kind: new Float32Array(count),
    seed: new Float32Array(count),
  };
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(p.position, 3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('aLife', new THREE.BufferAttribute(p.life, 1).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('aSize', new THREE.BufferAttribute(p.size, 1).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('aKind', new THREE.BufferAttribute(p.kind, 1).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('aSeed', new THREE.BufferAttribute(p.seed, 1).setUsage(THREE.DynamicDrawUsage));
  const mat = new THREE.ShaderMaterial({
    vertexShader: VERT,
    fragmentShader,
    uniforms: {
      uScale: { value: 1000 },
      uDim: { value: 1 },
      uColor: { value: new THREE.Color() },
      uTip: { value: new THREE.Color() },
    },
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: smoke ? THREE.NormalBlending : THREE.AdditiveBlending,
    toneMapped: false,
    fog: false,
  });
  p.mesh = new THREE.Points(geo, mat);
  p.mesh.frustumCulled = false;
  p.mesh.renderOrder = smoke ? 1 : 2;
  p.attrs = geo.attributes;
  p.uniforms = mat.uniforms;
  return p;
}

export class DragonBreath {
  constructor(scene, quality = {}) {
    const factor = Math.min(1, Math.max(0.45, (quality.dust ?? 2000) / 2000));
    this.fire = pool(Math.round(160 * factor), FIRE_FRAG, false);
    this.smoke = pool(Math.round(48 * factor), SMOKE_FRAG, true);
    scene.add(this.fire.mesh, this.smoke.mesh);
    this._seed = 71331;
    this._smokeAcc = 0;
    this._previousWake = 0;
    this._factor = factor;
  }

  _rand() {
    this._seed = (Math.imul(this._seed, 1664525) + 1013904223) >>> 0;
    return this._seed / 4294967296;
  }

  setPalette(p) {
    const glow = p.glow ?? 1;
    // Embers burn in the wyrm's own fire and tip toward a hotter shade of it, never to white.
    const fire = new THREE.Color(p.seam ?? p.primary);
    this.fire.uniforms.uColor.value.copy(fire).multiplyScalar(glow * 1.1);
    this.fire.uniforms.uTip.value.copy(fire).lerp(new THREE.Color(p.accent), 0.4).multiplyScalar(glow * 1.25);
    // Smoke takes a hint of the palette, but stays ash gray instead of a luminous fog blob.
    this.smoke.uniforms.uColor.value.set(p.lavaDeep ?? p.secondary).multiplyScalar(0.2).addScalar(0.08);
    this.smoke.uniforms.uTip.value.set(p.lava ?? p.primary).multiplyScalar(glow);
  }

  setPixelScale(heightPx) {
    this.fire.uniforms.uScale.value = heightPx * 1.25;
    this.smoke.uniforms.uScale.value = heightPx * 1.25;
  }

  debug(flags) {
    const visible = !flags.has('nodust');
    this.fire.mesh.visible = visible;
    this.smoke.mesh.visible = visible;
  }

  _emit(p, origin, dx, dy, dz, kind, size, duration, spread) {
    const i = p.cursor;
    p.cursor = (i + 1) % p.count;
    const j = i * 3;
    p.position[j] = origin.x + (this._rand() - 0.5) * spread;
    p.position[j + 1] = origin.y + (this._rand() - 0.5) * spread;
    p.position[j + 2] = origin.z + 0.055;
    p.velocity[j] = dx + (this._rand() - 0.5) * spread * 3;
    p.velocity[j + 1] = dy + (this._rand() - 0.5) * spread * 3;
    p.velocity[j + 2] = dz + (this._rand() - 0.5) * spread * 2;
    p.life[i] = 1;
    p.decay[i] = 1 / duration;
    p.size[i] = size;
    p.kind[i] = kind;
    p.seed[i] = this._rand();
  }

  _integrate(p, dt, t, smoke) {
    const drag = Math.max(0, 1 - dt * (smoke ? 0.8 : 0.25));
    let live = 0;
    for (let i = 0; i < p.count; i++) {
      if (p.life[i] <= 0) continue;
      live++;
      const j = i * 3;
      p.velocity[j] *= drag;
      p.velocity[j + 2] *= drag;
      p.velocity[j + 1] += dt * (smoke ? 0.1 : -0.6);
      p.position[j] += (p.velocity[j] + Math.sin(t * 6 + p.seed[i] * 40) * (smoke ? 0.016 : 0.045)) * dt;
      p.position[j + 1] += p.velocity[j + 1] * dt;
      p.position[j + 2] += p.velocity[j + 2] * dt;
      p.life[i] = Math.max(0, p.life[i] - p.decay[i] * dt);
    }
    // Nothing alive now or last frame: the buffers on the GPU are already right.
    if (live || p.live) {
      p.attrs.position.needsUpdate = true;
      p.attrs.aLife.needsUpdate = true;
      p.attrs.aSize.needsUpdate = true;
      p.attrs.aKind.needsUpdate = true;
      p.attrs.aSeed.needsUpdate = true;
    }
    p.live = live;
  }

  update(dt, t, audio, perf, anchors) {
    if (!(dt > 0) || !Number.isFinite(dt)) return;
    dt = Math.min(dt, 0.05);
    const nostrils = anchors.nostrils;
    const sleeping = perf.sleep > 0.5;
    this.fire.uniforms.uDim.value = perf.dim;
    this.smoke.uniforms.uDim.value = 0.6 + perf.dim * 0.4;

    if (nostrils && nostrils.length > 1) {
      // Occasional quiet steam keeps the sleeping creature alive.
      this._smokeAcc += dt * (sleeping ? 3.2 : 1.0 + Math.min(1, Math.max(0, audio.level)) * 0.9);
      while (this._smokeAcc >= 1) {
        this._smokeAcc -= 1;
        for (let side = 0; side < 2; side++) {
          this._emit(this.smoke, nostrils[side], (side ? 1 : -1) * 0.24, 0.06, 0.27,
            2, 0.075 + this._rand() * 0.024, 0.55 + this._rand() * 0.45, 0.025);
        }
      }
      if (perf.beatHit && !sleeping) {
        for (let side = 0; side < 2; side++) {
          const sign = side ? 1 : -1;
          for (let k = 0; k < 3; k++) {
            this._emit(this.smoke, nostrils[side], sign * (0.25 + k * 0.08), -0.05, 0.48,
              2, 0.073, 0.45 + k * 0.08, 0.03);
          }
          // One small ember per nostril on strong kicks only; a spray every beat reads as noise.
          if (audio.bass > 0.6) {
            this._emit(this.fire, nostrils[side], sign * (0.3 + this._rand() * 0.4), -0.12, 0.65,
              0, 0.008 + this._rand() * 0.006, 0.25 + this._rand() * 0.2, 0.025);
          }
        }
      }
      // Performer wake is a decaying pulse: trigger exactly once at its rising edge.
      if (perf.wake > 0.4 && this._previousWake <= 0.4) {
        for (let side = 0; side < 2; side++) {
          for (let k = 0; k < 10; k++) {
            this._emit(this.fire, nostrils[side], (side ? 1 : -1) * (0.35 + this._rand() * 1.2),
              (this._rand() - 0.5) * 0.8, 0.4 + this._rand() * 0.7,
              0, 0.011 + this._rand() * 0.012, 0.35 + this._rand() * 0.4, 0.035);
          }
        }
      }
    }
    this._previousWake = perf.wake;
    this._integrate(this.fire, dt, t, false);
    this._integrate(this.smoke, dt, t, true);
  }
}
