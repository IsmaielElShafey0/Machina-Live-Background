import * as THREE from 'three';

// Shared beat-glow helpers. Every scene should make its light sources answer the music
// (see docs/SCENES.md, "Beat glow"):
//
//   const kick = new KickEnvelope();          // or perf.kick, the one the Performer already updates
//   kick.update(dt, t, audio, perf);          // once per frame
//   kick.flash                                // 0..1.5, jumps on each kick, decays in ~0.4 s
//   kick.at(t, delay)                         // the same flash, arriving `delay` s later (ripples)
//   kick.vox                                  // smoothed vocal level (mouth openness)
//   kick.age, kick.count, kick.strong         // seconds since the last kick, kicks so far, was it a hard hit
//   kick.uniform                              // { value: Vector4(age0, amp0, age1, amp1) } for shaders (KICK_GLSL)
//   const halo = glowSprite(size, renderOrder) // additive soft light; tint material.color per frame
//   const lights = new GlowField(count, opts)  // many soft lights in one draw call, flashed on the GPU
//   const s = new Spring({ stiffness, damping }); s.kick(2); s.update(dt)   // secondary motion

const KICKS = 6;

export class KickEnvelope {
  // Global flash multiplier (the user's "beat flash intensity"; main.js sets it). It scales flash,
  // at() and the uniform amplitudes of every envelope, never the timing.
  static gain = 1;

  constructor(decay = 4) {
    this.decay = decay; this.flash = 0; this.vox = 0;
    this.age = 99;        // seconds since the last kick (99 when there was none)
    this.count = 0;       // kicks this envelope has taken
    this.strong = false;  // the last kick was a hard hit (bass above 0.6)
    this.uniform = { value: new THREE.Vector4(99, 0, 99, 0) };
    // The last six kicks, newest first, so a delayed read can reach back several beats.
    this._count = -1; this._t = new Array(KICKS).fill(-99); this._a = new Array(KICKS).fill(0);
    this._raw = 0;
  }
  update(dt, t, audio, perf) {
    const count = audio.beatCount || 0;
    const kicked = (perf.beatHit || count !== this._count) && this._count !== -1;
    this._count = count;
    // Scene time restarted (a long session wraps it): forget kicks that now lie in the future.
    if (t < this._t[0]) this._t.fill(-99);
    if (kicked && !(perf.sleep >= 0.5) && t - this._t[0] > 0.12) {
      const bass = audio.bass || 0;
      const amp = Math.min(1.5, this._raw * 0.35 + 0.8 + bass * 0.5);
      for (let i = KICKS - 1; i > 0; i--) { this._t[i] = this._t[i - 1]; this._a[i] = this._a[i - 1]; }
      this._t[0] = t; this._a[0] = amp;
      this.count++;
      this.strong = bass > 0.6;
    }
    const gain = KickEnvelope.gain;
    this._raw = this._peak(t, 0);
    this.flash = this._raw * gain;
    this.age = Math.min(99, t - this._t[0]);
    this.uniform.value.set(this.age, this._a[0] * gain, Math.min(99, t - this._t[1]), this._a[1] * gain);
    this.vox += ((perf.mouth?.open ?? 0) * (perf.awake ?? 1) - this.vox) * (1 - Math.exp(-dt * 12));
    return this;
  }
  // The flash as it reads `delay` seconds after each kick: a light further down a chain passes the
  // same `t` with a longer delay, however many beats long.
  at(t, delay) {
    return this._peak(t, delay) * KickEnvelope.gain;
  }
  _peak(t, delay) {
    let v = 0;
    for (let i = 0; i < KICKS; i++) {
      const x = t - this._t[i] - delay;
      if (x >= 0) v = Math.max(v, this._a[i] * Math.exp(-x * this.decay));
    }
    return v;
  }
}

// GLSL twin of KickEnvelope.at for per-vertex or per-instance delays: pass kick.uniform as a vec4
// uniform (the object itself, so it stays live) and call kickFlash(uKick, delay, decay).
export const KICK_GLSL = /* glsl */ `
float kickFlash(vec4 k, float delay, float decay) {
  vec2 x = k.xz - delay;
  return dot(k.yw * step(0.0, x), exp(-decay * max(x, 0.0)));
}`;

// Damped spring for secondary motion (earrings, antennae, tassels, a bust that bounces): kick it
// on a beat, let it follow a moving target, read `x`. Integrated exactly, so it never blows up,
// whatever the frame time.
export class Spring {
  constructor({ stiffness = 120, damping = 14, value = 0 } = {}) {
    this.stiffness = stiffness; this.damping = damping;
    this.x = value; this.v = 0;
  }
  kick(impulse) { this.v += impulse; return this; }
  update(dt, target = 0) {
    const w2 = this.stiffness, a = this.damping / 2, y = this.x - target, v = this.v;
    const disc = w2 - a * a;
    if (dt <= 0) return this.x;
    if (disc > 1e-6) {                       // underdamped: rings
      const wd = Math.sqrt(disc), e = Math.exp(-a * dt), c = Math.cos(wd * dt), s = Math.sin(wd * dt);
      this.x = target + e * (y * c + ((v + a * y) / wd) * s);
      this.v = e * (v * c - ((a * v + w2 * y) / wd) * s);
    } else if (disc < -1e-6) {               // overdamped: creeps back
      const r = Math.sqrt(-disc), z1 = -a + r, z2 = -a - r;
      const c1 = (v - z2 * y) / (z1 - z2), c2 = y - c1, e1 = Math.exp(z1 * dt), e2 = Math.exp(z2 * dt);
      this.x = target + c1 * e1 + c2 * e2;
      this.v = c1 * z1 * e1 + c2 * z2 * e2;
    } else {                                 // critically damped
      const e = Math.exp(-a * dt), k = v + a * y;
      this.x = target + e * (y + k * dt);
      this.v = e * (v - k * a * dt);
    }
    return this.x;
  }
}

let texture = null;
export function glowTexture() {
  if (texture) return texture;
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d'), r = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(0.18, 'rgba(255,255,255,.55)');
  r.addColorStop(0.5, 'rgba(255,255,255,.12)'); r.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = r; g.fillRect(0, 0, 128, 128);
  texture = new THREE.CanvasTexture(c); texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export function glowSprite(size, renderOrder = 0) {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(size, size), new THREE.MeshBasicMaterial({
    map: glowTexture(), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false, fog: false,
  }));
  m.renderOrder = renderOrder;
  return m;
}

// ------------------------------------------------------------------ GlowField
// Many soft additive lights in one draw call: candle fields, string lights, photophores, windows,
// fireflies. Each light has its own colour, size, resting level and kick delay; the flash itself is
// computed in the vertex shader from a KickEnvelope's uniform, so a ripple through a thousand
// lights costs nothing on the CPU.
//
//   const lights = new GlowField(200, { size: 0.14, flicker: 0.3, kick: perf.kick });
//   lights.set(i, position, color, { size: 1, delay: i * 0.02, level: 0.6 });   // once (or when it moves)
//   group.add(lights);
//   lights.update(t, perf.dim);                                                 // every frame
//
// It is an InstancedMesh: setMatrixAt / setColorAt work too (a light's size is its matrix scale).

const FIELD_VERT = /* glsl */ `
attribute vec3 aGlow;   // kick delay (s), resting level, flicker seed
uniform vec4 uKick;
uniform vec3 uTint;
uniform float uSize, uDecay, uFlash, uSwell, uFlicker, uTime, uPower, uMinPixels, uViewHeight, uAspect;
varying vec2 vUv;
varying vec3 vColor;
${KICK_GLSL}
void main() {
  float k = kickFlash(uKick, aGlow.x, uDecay);
  float wob = sin(uTime * (7.0 + aGlow.z * 6.0) + aGlow.z * 40.0) * sin(uTime * 2.3 + aGlow.z * 17.0);
  float level = (aGlow.y + uFlash * k) * (1.0 - uFlicker * (0.5 + 0.5 * wob)) * uPower;
  mat4 mvi = modelViewMatrix * instanceMatrix;
  vec4 mv = mvi * vec4(0.0, 0.0, 0.0, 1.0);
  float s = uSize * length(mvi[0].xyz) * (1.0 + uSwell * k);
  // A light too far away to cover uMinPixels is drawn at that size and dimmed, so distant strings
  // stay visible at 4K and never shimmer between pixels.
  float px = s * projectionMatrix[1][1] * uViewHeight * 0.5 / max(-mv.z, 1e-3);
  float grow = uMinPixels > 0.0 ? max(1.0, uMinPixels / max(px, 1e-4)) : 1.0;
  vColor = instanceColor * uTint * level / grow;
  mv.xy += position.xy * vec2(uAspect, 1.0) * s * grow;
  gl_Position = projectionMatrix * mv;
  vUv = uv;
}`;

const FIELD_FRAG = /* glsl */ `
uniform float uCore;
#ifdef USE_MAP
  uniform sampler2D map;
#endif
varying vec2 vUv;
varying vec3 vColor;
void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float r2 = dot(p, p);
#ifdef USE_MAP
  float a = texture2D(map, vUv).r;
#else
  // A hot centre inside a wide skirt (the falloff of glowTexture), reaching zero at the quad's edge.
  float a = (0.8 * exp(-r2 * 60.0) + 0.2 * exp(-r2 * 10.0)) * (1.0 - smoothstep(0.7, 1.0, r2));
  // Optional solid bulb in the middle (string lights, portholes).
  a = max(a, uCore > 0.0 ? 1.0 - smoothstep(uCore * 0.6, uCore, sqrt(r2)) : 0.0);
#endif
  gl_FragColor = vec4(vColor * a, 1.0);
}`;

const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

export class GlowField extends THREE.InstancedMesh {
  // size:      quad size of a light with scale 1, in the field's local units
  // decay:     how fast a light's kick flash dies (KickEnvelope's decay; 4 = ~0.4 s)
  // flash:     brightness a kick adds on top of the resting level
  // swell:     how much a kick enlarges a light (0.25 = +25 % at a full flash)
  // flicker:   0..1 candle-like unrest, different for every light
  // core:      0..1 radius of a solid bulb inside the glow (0 = none)
  // aspect:    width / height of each quad (above 1 for streaks)
  // minPixels: smallest on-screen size; needs setPixelScale(heightPx) on resize
  // map:       a texture (red channel) to use in place of the built-in falloff
  // kick:      the KickEnvelope to follow (also settable later with follow())
  constructor(count, {
    size = 0.2, decay = 4, flash = 1, swell = 0.25, flicker = 0, core = 0, aspect = 1, minPixels = 0,
    map = null, kick = null, renderOrder = 0, depthTest = true,
  } = {}) {
    const uniforms = {
      uKick: kick ? kick.uniform : { value: new THREE.Vector4(99, 0, 99, 0) },
      uTint: { value: new THREE.Color(1, 1, 1) },
      uSize: { value: size }, uDecay: { value: decay }, uFlash: { value: flash }, uSwell: { value: swell },
      uFlicker: { value: flicker }, uTime: { value: 0 }, uPower: { value: 1 }, uCore: { value: core },
      uMinPixels: { value: minPixels }, uViewHeight: { value: 1080 }, uAspect: { value: aspect },
      map: { value: map },
    };
    const material = new THREE.ShaderMaterial({
      vertexShader: FIELD_VERT, fragmentShader: FIELD_FRAG, uniforms, defines: map ? { USE_MAP: '' } : {},
      transparent: true, depthWrite: false, depthTest, blending: THREE.AdditiveBlending, fog: false,
    });
    super(new THREE.PlaneGeometry(1, 1), material, count);
    this.uniforms = uniforms;
    this.renderOrder = renderOrder;
    this.frustumCulled = false;          // lights are tiny and may be moved every frame
    this.userData.noShadow = true;
    this.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(count * 3).fill(1), 3);
    const glow = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) { glow[i * 3 + 1] = 1; glow[i * 3 + 2] = ((i * 0.618034) % 1); }
    this.geometry.setAttribute('aGlow', new THREE.InstancedBufferAttribute(glow, 3));
    // Unset lights sit at the origin with no size.
    _m.makeScale(0, 0, 0);
    for (let i = 0; i < count; i++) this.setMatrixAt(i, _m);
  }

  // position: Vector3 or [x, y, z]; color: Color, hex number, CSS string or [r, g, b] (HDR allowed).
  // size multiplies the field's size; delay is the kick delay in seconds; level the resting
  // brightness (the flash is added on top); seed (0..1) picks the flicker rhythm.
  set(i, position, color = 0xffffff, { size = 1, delay = 0, level = 1, seed } = {}) {
    if (position.isVector3) _p.copy(position); else _p.fromArray(position);
    this.setMatrixAt(i, _m.compose(_p, _q, _s.setScalar(size)));
    this.setColorAt(i, color.isColor ? color : Array.isArray(color) ? _c.fromArray(color) : _c.set(color));
    const g = this.geometry.attributes.aGlow;
    g.setXYZ(i, delay, level, seed ?? g.getZ(i));
    g.needsUpdate = this.instanceMatrix.needsUpdate = this.instanceColor.needsUpdate = true;
    return this;
  }
  // Move one light (and optionally resize it) without touching its colour or timing.
  move(i, x, y, z, size) {
    this.getMatrixAt(i, _m);
    const e = _m.elements, s = size ?? Math.hypot(e[0], e[1], e[2]);
    this.setMatrixAt(i, _m.makeScale(s, s, s).setPosition(x, y, z));
    this.instanceMatrix.needsUpdate = true;
    return this;
  }
  // Share a KickEnvelope's uniform, so the field flashes with it from then on.
  follow(kick) {
    this.uniforms.uKick = this.material.uniforms.uKick = kick.uniform;
    this.material.uniformsNeedUpdate = true;
    return this;
  }
  // tint: optional Color multiplied into every light (a palette colour on white lights).
  update(t, power = 1, tint = null) {
    this.uniforms.uTime.value = t;
    this.uniforms.uPower.value = power;
    if (tint) this.uniforms.uTint.value.copy(tint);
    return this;
  }
  setPixelScale(heightPx) { this.uniforms.uViewHeight.value = heightPx; return this; }
}
