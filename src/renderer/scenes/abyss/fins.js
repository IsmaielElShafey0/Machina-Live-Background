import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { KICK_GLSL, Spring } from '../../core/glow.js';

// The pectoral fins: rayed fans of translucent membrane on the fleshy lobes of the flanks. They
// scull slowly, snap back on every kick and settle on a spring; the lantern shines through the
// membrane, and each kick sends a band of light out along the rays.

// Every vein shares the membrane's deformation, so ribs remain sewn into the skin.
const VERTEX = /* glsl */ `
  uniform float uTime;
  uniform float uFlutter;
  uniform vec4 uLure;
  varying vec2 vUv;
  varying vec3 vNormal;
  varying vec3 vView;
  varying vec3 vLocal;
  varying vec3 vToLure;
  void main() {
    vec3 p = position;
    float reach = length(p.xy), tip = smoothstep(0.06, 1.45, reach);
    // the wave leaves the root and arrives at the tips late
    p.z += sin(p.x * 3.6 + p.y * 1.7 - uTime * 1.7 - reach * 0.9) * tip * uFlutter;
    p.y += cos(p.x * 4.2 - p.y * 2.0 - uTime * 1.4) * tip * uFlutter * 0.22;
    vec4 view = modelViewMatrix * vec4(p, 1.0);
    vUv = uv;
    vLocal = position;
    vNormal = normalize(normalMatrix * normal);
    vView = -view.xyz;
    vToLure = (viewMatrix * vec4(uLure.xyz, 1.0)).xyz - view.xyz;
    gl_Position = projectionMatrix * view;
  }
`;

const MEMBRANE = /* glsl */ `
  uniform vec3 uPrimary;
  uniform vec3 uSecondary;
  uniform vec3 uAccent;
  uniform float uDim;
  uniform float uPulse;
  uniform float uTime;
  uniform vec4 uLure;
  varying vec2 vUv;
  varying vec3 vNormal;
  varying vec3 vView;
  varying vec3 vLocal;
  varying vec3 vToLure;
  void main() {
    float facing = abs(dot(normalize(vNormal), normalize(vView)));
    float fresnel = pow(1.0 - facing, 2.0);
    float lamella = pow(0.5 + 0.5 * sin(vUv.y * 226.1947 + vUv.x * 3.0), 16.0);
    float cells = 0.5 + 0.5 * sin(vUv.x * 42.0 + sin(vUv.y * 90.0) * 0.7);
    float rim = smoothstep(0.83, 1.0, vUv.x);
    float root = 1.0 - smoothstep(0.0, 0.48, vUv.x);
    float wave = 0.5 + 0.5 * sin(vUv.x * 8.0 - uTime * 1.4);
    vec3 interference = mix(uPrimary, uSecondary, 0.2 + fresnel * 0.58 + cells * 0.1);
    vec3 col = interference * (0.06 + fresnel * 0.14 + lamella * 0.05);
    col += uPrimary * rim * (0.09 + wave * 0.05);
    col *= uDim * (0.8 + uPulse * 0.5);
    // the lantern shines through the web, brightest where it is nearest
    col += uAccent * uLure.w * (0.05 + 0.2 * lamella + 0.1 * cells) / (1.0 + dot(vToLure, vToLure) * 0.3);
    // A low-opacity, darkly colored sheet keeps the outline legible without filling it with neon.
    float alpha = 0.34 + root * 0.42 + fresnel * 0.12 + rim * 0.15;
    gl_FragColor = vec4(col, alpha);
  }
`;

const RIBS = /* glsl */ `
  uniform vec3 uPrimary;
  uniform vec3 uSecondary;
  uniform vec3 uAccent;
  uniform float uDim;
  uniform float uPulse;
  uniform vec4 uLure;
  varying vec3 vNormal;
  varying vec3 vView;
  varying vec3 vToLure;
  void main() {
    vec3 n = normalize(vNormal);
    float fresnel = pow(1.0 - abs(dot(n, normalize(vView))), 3.0);
    float lit = max(dot(n, normalize(vToLure)), 0.0) * uLure.w / (1.0 + dot(vToLure, vToLure) * 0.25);
    vec3 col = mix(uSecondary, uPrimary, 0.5) * (0.03 + fresnel * 0.22) * uDim * (0.8 + uPulse * 0.4) + uAccent * lit * 0.35;
    gl_FragColor = vec4(col, 1.0);
  }
`;

const VEINS = /* glsl */ `
  uniform vec3 uPrimary;
  uniform vec3 uSecondary;
  uniform float uDim;
  uniform float uPulse;
  uniform float uTime;
  uniform vec4 uKick;
  varying vec3 vLocal;
  ${KICK_GLSL}
  void main() {
    float dist = length(vLocal.xy);
    float ripple = 0.5 + 0.5 * sin(dist * 10.0 - uTime * 2.7);
    float flecks = pow(0.5 + 0.5 * sin(dist * 54.0 + vLocal.y * 17.0), 12.0);
    vec3 col = mix(uPrimary, uSecondary, smoothstep(0.25, 2.0, dist) * 0.45);
    // each kick runs out along the rays, root to tip
    float band = kickFlash(uKick, dist * 0.16, 5.0);
    col *= (0.3 + ripple * 0.16 + flecks * 0.3 + uPulse * 0.15 + band * 1.5) * uDim;
    gl_FragColor = vec4(col, 1.0);
  }
`;

function outlinePoint(outline, v, out) {
  const f = Math.min(outline.length - 1.000001, Math.max(0, v * (outline.length - 1)));
  const i = Math.floor(f);
  const t = f - i;
  const a = outline[i];
  const b = outline[i + 1];
  // Each web dips between its rays like the soft trailing edge of a ray's wing.
  const scallop = 1 - Math.sin(t * Math.PI) * 0.095;
  out.set((a[0] + (b[0] - a[0]) * t) * scallop,
    (a[1] + (b[1] - a[1]) * t) * scallop,
    (a[2] + (b[2] - a[2]) * t));
  return out;
}

function finPoint(outline, u, v, out) {
  outlinePoint(outline, v, out);
  // the rays leave a short arc inside the fin's fleshy root, not a single point
  out.multiplyScalar(0.1 + 0.9 * u);
  out.z += Math.sin(u * Math.PI) * (0.09 + 0.075 * Math.sin(v * Math.PI));
  return out;
}

function fanGeometry(outline) {
  const radial = 18;
  const across = (outline.length - 1) * 12;
  const pos = new Float32Array((radial + 1) * (across + 1) * 3);
  const uv = new Float32Array((radial + 1) * (across + 1) * 2);
  const indices = [];
  const point = new THREE.Vector3();
  let p = 0;
  let q = 0;
  for (let r = 0; r <= radial; r++) {
    const u = r / radial;
    for (let c = 0; c <= across; c++) {
      const v = c / across;
      finPoint(outline, u, v, point);
      pos[p++] = point.x; pos[p++] = point.y; pos[p++] = point.z;
      uv[q++] = u; uv[q++] = v;
      if (r < radial && c < across) {
        const a = r * (across + 1) + c;
        const b = a + across + 1;
        indices.push(a, b, a + 1, b, b + 1, a + 1);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function merged(geometries) {
  const result = mergeGeometries(geometries, false);
  for (const geometry of geometries) geometry.dispose();
  return result;
}

function fanParts(outline) {
  const ribs = [];
  const veins = [];
  const count = outline.length;
  for (let i = 0; i < count; i++) {
    const v = i / (count - 1);
    const points = [];
    for (let j = 0; j <= 6; j++) points.push(finPoint(outline, j / 6, v, new THREE.Vector3()));
    const curve = new THREE.CatmullRomCurve3(points);
    ribs.push(new THREE.TubeGeometry(curve, 18, i === 0 ? 0.026 : 0.017, 5, false));
    const lit = points.map((p) => p.clone().add(new THREE.Vector3(0, 0, 0.017)));
    veins.push(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(lit), 18, 0.0044, 4, false));
    // Fine transverse capillaries branch from each principal rib into the web.
    if (i < count - 1) {
      for (let j = 0; j < 3; j++) {
        const u = 0.38 + j * 0.19;
        const branch = [];
        for (let k = 0; k <= 3; k++) {
          const p = finPoint(outline, u + k * 0.045, v + (k / 3) * 0.58 / (count - 1), new THREE.Vector3());
          p.z += 0.003;
          branch.push(p);
        }
        veins.push(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(branch), 8, 0.0025, 3, false));
      }
    }
  }
  const edge = [];
  for (let i = 0; i <= (count - 1) * 8; i++) edge.push(finPoint(outline, 1, i / ((count - 1) * 8), new THREE.Vector3()));
  ribs.push(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(edge), (count - 1) * 12, 0.012, 4, false));
  return { membrane: fanGeometry(outline), ribs: merged(ribs), veins: merged(veins) };
}

const PECTORAL = [
  [0.15, 0.40, -0.06], [0.74, 0.50, -0.16], [1.28, 0.23, -0.20],
  [1.59, -0.17, -0.22], [1.53, -0.65, -0.17], [1.31, -1.06, -0.11],
  [0.98, -1.43, -0.04], [0.55, -1.62, 0.02], [0.09, -1.42, 0.06],
];

export class Fins {
  constructor(body, kick) {
    this.uniforms = {
      uTime: { value: 0 }, uFlutter: { value: 0.06 }, uDim: { value: 1 }, uPulse: { value: 0 },
      uPrimary: { value: new THREE.Color('#54e6d9') },
      uSecondary: { value: new THREE.Color('#297fae') },
      uAccent: { value: new THREE.Color('#ffd283') },
      uLure: { value: new THREE.Vector4(0, 2.5, 2, 1) },   // the lantern: world position, level
      uKick: kick.uniform,
    };
    const makeMaterial = (fragmentShader, transparent = false) => new THREE.ShaderMaterial({
      vertexShader: VERTEX, fragmentShader, uniforms: this.uniforms,
      side: THREE.DoubleSide, transparent, depthWrite: !transparent,
      forceSinglePass: true, toneMapped: false,
    });
    const materials = [makeMaterial(MEMBRANE, true), makeMaterial(RIBS), makeMaterial(VEINS)];
    const parts = fanParts(PECTORAL);
    this.pectoral = [];
    this.snap = [];
    for (const side of [-1, 1]) {
      const fan = new THREE.Group();
      ['membrane', 'ribs', 'veins'].forEach((name, i) => {
        const mesh = new THREE.Mesh(parts[name], materials[i]);
        mesh.frustumCulled = false;
        fan.add(mesh);
      });
      fan.position.set(side * 1.48, 0.34, -0.5);
      fan.scale.set(side * 1.2, 1.18, 1);
      body.add(fan);
      this.pectoral.push(fan);
      this.snap.push(new Spring({ stiffness: 55, damping: 6 }));
    }
  }

  setPalette(p) {
    const glow = p.glow ?? 1;
    this.uniforms.uPrimary.value.set(p.primary).multiplyScalar(glow);
    this.uniforms.uSecondary.value.set(p.secondary).multiplyScalar(glow);
    this.uniforms.uAccent.value.set(p.accent).multiplyScalar(glow);
  }

  update(dt, t, audio, perf, kick, lantern) {
    const awake = 1 - perf.sleep;
    this.uniforms.uTime.value = t;
    this.uniforms.uFlutter.value = (0.05 + perf.happy * 0.05 + audio.bass * 0.03) * awake + 0.02;
    this.uniforms.uDim.value = perf.dim * (1 + perf.wake * 0.65);
    this.uniforms.uPulse.value = kick.flash * 0.9 + audio.bass * 0.4;
    this.uniforms.uLure.value.set(lantern.world.x, lantern.world.y, lantern.world.z, lantern.level);
    for (let i = 0; i < 2; i++) {
      const side = i === 0 ? -1 : 1, fin = this.pectoral[i], snap = this.snap[i];
      if (perf.beatHit && awake > 0.5) snap.kick(-2.4);
      const s = snap.update(dt);
      // sculling: left and right alternate; a kick snaps both back before they settle
      const scull = Math.sin(t * 0.79 + i * Math.PI) * (0.07 + 0.11 * awake);
      fin.rotation.y = side * (0.1 + scull + s * 0.13 + audio.bass * 0.05 * awake);
      fin.rotation.z = side * (Math.sin(t * 1.1 + i * 0.7) * 0.03 + perf.happy * Math.sin(t * 3.5) * 0.03 - perf.sleep * 0.1 + s * 0.04);
      fin.rotation.x = Math.sin(t * 1.05 + i * 0.7) * 0.04 + perf.nod * 0.06;
    }
  }
}
