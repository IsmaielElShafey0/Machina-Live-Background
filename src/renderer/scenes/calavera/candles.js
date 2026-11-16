import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { KICK_GLSL, GlowField } from '../../core/glow.js';

// A field of candles in three draw calls: wax bodies whose tops glow with the flame inside them,
// flames, and a soft halo round each flame (so the candlelight does not depend on the bloom pass).
// Every candle flickers on its own, swells with the kick after its own delay (the ripple runs
// outward from the singer) and has a point at which it goes out as the scene falls asleep.

const WAX_VERT = /* glsl */ `
attribute vec3 aCandle;   // kick delay, flicker phase, the wakefulness below which it is out
uniform vec4 uKick;
uniform float uAwake;
varying vec3 vNormal, vTint;
varying float vY, vLit;
${KICK_GLSL}
void main() {
  vY = position.y;
  vNormal = normalize(normalMatrix * mat3(instanceMatrix) * normal);
  vTint = instanceColor;
  vLit = smoothstep(aCandle.z, aCandle.z + 0.08, uAwake) * (1.0 + 0.8 * kickFlash(uKick, aCandle.x, 4.0));
  gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
}`;
const WAX_FRAG = /* glsl */ `
uniform vec3 uWarm, uAmbient;
uniform float uDim;
varying vec3 vNormal, vTint;
varying float vY, vLit;
void main() {
  vec3 n = normalize(vNormal);
  float side = 0.5 + 0.5 * max(dot(n, normalize(vec3(-0.3, 0.45, 0.85))), 0.0);
  float glow = smoothstep(0.4, 1.0, vY);
  // the flame shines down through the top third of the wax
  vec3 c = vTint * (uAmbient * side * (0.3 + 0.7 * vY) + uWarm * glow * glow * vLit);
  gl_FragColor = vec4(c * uDim, 1.0);
}`;

const FLAME_VERT = /* glsl */ `
attribute vec3 aCandle;
uniform vec4 uKick;
uniform float uTime, uAwake;
varying vec2 vUv;
varying float vLevel;
${KICK_GLSL}
void main() {
  mat4 mvi = modelViewMatrix * instanceMatrix;
  vec4 mv = mvi * vec4(0.0, 0.0, 0.0, 1.0);
  float k = kickFlash(uKick, aCandle.x, 4.0);
  float fl = 0.9 + 0.09 * sin(uTime * 11.0 + aCandle.y) + 0.06 * sin(uTime * 17.3 + aCandle.y * 2.3);
  float on = smoothstep(aCandle.z, aCandle.z + 0.08, uAwake);
  vec2 q = position.xy;
  q.y *= fl * (1.0 + k * 0.25);
  q.x = q.x * (1.0 + k * 0.15) / fl + sin(uTime * 3.1 + aCandle.y) * 0.1 * q.y * q.y;
  mv.xy += q * length(mvi[0].xyz) * mix(0.3, 1.0, on);
  gl_Position = projectionMatrix * mv;
  vUv = uv;
  vLevel = (1.0 + k * 0.55) * fl * mix(0.05, 1.0, on);
}`;
const FLAME_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uGain;
varying vec2 vUv;
varying float vLevel;
void main() {
  vec2 p = vec2((vUv.x - 0.5) * 2.0, vUv.y);
  // a teardrop: round at the wick, drawn to a point
  float r = length(vec2(p.x / (0.4 * (1.0 - p.y * 0.72)), (p.y - 0.3) / (p.y > 0.3 ? 0.68 : 0.3)));
  float flame = smoothstep(1.0, 0.5, r);
  float core = smoothstep(0.75, 0.1, length(vec2(p.x / 0.2, (p.y - 0.27) / 0.3)));
  vec3 c = mix(uColor, vec3(1.0, 0.93, 0.68), core);
  c = mix(c, vec3(0.2, 0.36, 1.0), smoothstep(0.16, 0.02, p.y) * 0.55);   // blue at the wick
  gl_FragColor = vec4(c * flame * vLevel * uGain, 1.0);
}`;

function waxGeometry(radial, drips) {
  const profile = [[0.001, 0], [1, 0], [1, 0.93], [0.9, 1], [0.5, 0.975], [0.001, 0.96]].map(([r, y]) => new THREE.Vector2(r, y));
  const wax = new THREE.LatheGeometry(profile, radial);
  if (!drips) return wax;
  const parts = [wax];
  for (const [a, len] of [[0.6, 0.22], [2.9, 0.34], [4.6, 0.16]]) {
    const drip = new THREE.SphereGeometry(1, 6, 5).scale(0.16, len, 0.16).translate(Math.cos(a) * 0.98, 0.97 - len * 0.8, Math.sin(a) * 0.98);
    parts.push(drip);
  }
  return mergeGeometries(parts);
}

export class CandleField {
  // spots: [{ x, y, z, r, h, tint: Color, delay, out }] (y = the surface it stands on)
  constructor(spots, { kick, radial = 8, drips = false, halo = 4.5, gain = 1.5 } = {}) {
    const n = spots.length, tmp = new THREE.Object3D();
    this.group = new THREE.Group();
    this.u = {
      uKick: kick.uniform, uTime: { value: 0 }, uAwake: { value: 1 }, uDim: { value: 1 }, uGain: { value: gain },
      uWarm: { value: new THREE.Color(1.5, 0.62, 0.2) }, uAmbient: { value: new THREE.Color(0.3, 0.2, 0.16) }, uColor: { value: new THREE.Color(1, 0.45, 0.1) },
    };
    const aCandle = new Float32Array(n * 3), tint = new Float32Array(n * 3);
    const waxGeo = waxGeometry(radial, drips), flameGeo = new THREE.PlaneGeometry(1, 1).translate(0, 0.5, 0);
    const wax = new THREE.InstancedMesh(waxGeo, new THREE.ShaderMaterial({ vertexShader: WAX_VERT, fragmentShader: WAX_FRAG, uniforms: this.u }), n);
    const flames = new THREE.InstancedMesh(flameGeo, new THREE.ShaderMaterial({
      vertexShader: FLAME_VERT, fragmentShader: FLAME_FRAG, uniforms: this.u, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    }), n);
    this.halos = new GlowField(n, { size: 1, flicker: 0.28, flash: 0.5, swell: 0.18, kick });
    this.tops = [];
    spots.forEach((s, i) => {
      tmp.position.set(s.x, s.y, s.z); tmp.scale.set(s.r, s.h, s.r); tmp.rotation.set(0, i * 2.4, 0); tmp.updateMatrix();
      wax.setMatrixAt(i, tmp.matrix);
      const size = 0.2 + s.r * 1.5, top = s.y + s.h * 0.985;
      tmp.position.set(s.x, top, s.z + s.r * 0.2); tmp.scale.setScalar(size); tmp.rotation.set(0, 0, 0); tmp.updateMatrix();
      flames.setMatrixAt(i, tmp.matrix);
      this.halos.set(i, [s.x, top + size * 0.3, s.z + s.r], [1, 0.52, 0.17], { size: size * halo, delay: s.delay, level: 0.5 });
      aCandle.set([s.delay, i * 1.731 + s.x * 3.1, s.out], i * 3);
      tint.set([s.tint.r, s.tint.g, s.tint.b], i * 3);
      this.tops.push(new THREE.Vector3(s.x, top + size * 0.4, s.z));
    });
    for (const geo of [waxGeo, flameGeo]) geo.setAttribute('aCandle', new THREE.InstancedBufferAttribute(aCandle, 3));
    wax.instanceColor = new THREE.InstancedBufferAttribute(tint, 3);
    wax.frustumCulled = flames.frustumCulled = false;
    flames.renderOrder = 2;
    this.wax = wax; this.flames = flames;
    this.group.add(wax, flames, this.halos);
  }
  setPalette(p) {
    this.u.uColor.value.set(p.primary).lerp(new THREE.Color(1, 0.45, 0.1), 0.65);
  }
  setPixelScale(h) { this.halos.setPixelScale(h); }
  // awake: 1 lit … 0 asleep (candles go out in patches); dim: the scene's glow multiplier
  update(t, awake, dim) {
    this.u.uTime.value = t; this.u.uAwake.value = 0.35 + 0.65 * awake; this.u.uDim.value = 0.55 + 0.45 * dim;
    this.halos.update(t, dim * (0.5 + 0.5 * awake));
  }
}
