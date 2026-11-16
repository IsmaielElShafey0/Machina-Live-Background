import * as THREE from 'three';

// Onibi: pale spirit fire that rises behind the samurai's shoulders and around the helmet.
// One additive shader plane: tongues of noise-driven flame climb from the shoulder line, part
// around the head, breathe with the bass and surge on every kick.

const VERT = /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const FRAG = /* glsl */ `
uniform float uTime, uPower, uFlash, uBass;
uniform vec3 uCore, uEdge;
varying vec2 vUv;
float h21(vec2 p){ vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y); }
float fbm(vec2 p){ float v = 0., a = .5; for (int i = 0; i < 4; i++) { v += a * vnoise(p); p = p * 2.07 + vec2(3.1, 1.7); a *= .5; } return v; }
void main(){
  vec2 p = vec2((vUv.x - .5) * 6.4, vUv.y * 3.6);       // metres: x across, y up from the shoulder line
  float ax = abs(p.x);
  // Flame body: rises from the shoulders (|x| 0.6..2.1), parted around the head and helmet.
  float base = smoothstep(3.1, 2.2, ax) * smoothstep(.5, 1.1, ax + p.y * .22);
  float height = 1.2 + 1.3 * smoothstep(2.6, 1.0, ax) + uBass * .4 + uFlash * .55;
  vec2 q = vec2(p.x * 1.6, p.y * 1.1 - uTime * 1.35);
  float n = fbm(q + vec2(0., fbm(q * .7 + uTime * .2) * 1.4));
  float tongues = .55 + .45 * sin(p.x * 7. + n * 5. - uTime * 2.);
  float fall = 1. - smoothstep(height * .35, height, p.y + (n - .5) * .9);
  float body = base * fall * smoothstep(-.05, .25, p.y) * smoothstep(.25, .75, n * tongues + .2);
  float core = body * smoothstep(.55, .9, n) * (1. - smoothstep(0., height * .7, p.y));
  vec3 c = uEdge * body * 1.5 + uCore * core * 2.2;
  // Embers lifting off the tips.
  vec2 e = vec2(p.x * 9., p.y * 6. - uTime * 3.);
  float ember = step(.985, h21(floor(e))) * smoothstep(.3, 0., length(fract(e) - .5)) * base * smoothstep(height * .5, height * 1.2, p.y) * smoothstep(height * 1.6, height, p.y);
  c += uCore * ember * 1.5;
  gl_FragColor = vec4(c * uPower * (.8 + uFlash * .9), 1.);
}`;

export class Aura {
  constructor(parent) {
    this.u = { uTime: { value: 0 }, uPower: { value: 1 }, uFlash: { value: 0 }, uBass: { value: 0 }, uCore: { value: new THREE.Color() }, uEdge: { value: new THREE.Color() } };
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(6.4, 3.6), new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG, uniforms: this.u,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
    }));
    this.mesh.geometry.translate(0, 1.8, 0);
    this.mesh.position.set(0, 0.45, -0.95);
    this.mesh.renderOrder = 2;
    parent.add(this.mesh);
  }
  setPalette(p) {
    const g = p.glow ?? 1;
    // A lean fill: the tongues stay distinct and the mid-ground behind them stays dark.
    this.u.uCore.value.set(p.primary).lerp(new THREE.Color(1, 1, 1), 0.12).multiplyScalar(0.5 * g);
    this.u.uEdge.value.set(p.primary).multiplyScalar(0.09 * g);
  }
  update(dt, t, audio, perf, kick) {
    this.u.uTime.value = t;
    this.u.uFlash.value = kick.flash;
    this.u.uBass.value = audio.bass;
    this.u.uPower.value = (0.42 + audio.bass * 0.3 + perf.wake * 1.2) * perf.dim;
  }
}
