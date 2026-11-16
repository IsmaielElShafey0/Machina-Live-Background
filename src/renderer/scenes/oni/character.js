import * as THREE from 'three';
import { mergeStatic } from '../../core/geometry.js';
import { mesh, stroke, hornGeometry } from './sculpt.js';
import { buildArmor, createArmorMaterials, arcLameGeometry } from './armor.js';
import { maskFace, maskUpperLip, maskJaw, inlay, lidGeometry, lipY, EYE } from './mask.js';
import { surfacePoint, segmentHit, cellSize } from '../../core/sdf.js';
import { skinMaterial } from '../../core/skin.js';
import { KickEnvelope, Spring, glowSprite } from '../../core/glow.js';
import { mouthMaterial, MouthCavity } from '../../core/mouth.js';

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const WHITE = new THREE.Color(1, 1, 1);

// The eye: a glossy black ball in a carved socket. The iris is spirit light seen through the
// cornea (the view ray is refracted inward, so it sits behind the surface and slides with the
// viewing angle), with a slit pupil, a dark limbal ring and a hot collarette. Catchlights of the
// key and of the moon are real highlights on the ball; the lids are separate geometry.
const EYE_VERT = /* glsl */ `
varying vec3 vP, vV, vN, vViewPos;
void main(){
  vP = position;
  vV = position - (inverse(modelMatrix) * vec4(cameraPosition, 1.0)).xyz;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vViewPos = mv.xyz; vN = normalMatrix * normal;
  gl_Position = projectionMatrix * mv;
}`;
const EYE_FRAG = /* glsl */ `
varying vec3 vP, vV, vN, vViewPos;
uniform vec3 color, keyDir, rimDir, keyColor, rimColor;
uniform vec2 look;
uniform float openness, happy, intensity, side, time, pupil, dim;
void main(){
  vec3 n = normalize(vP), v = normalize(vV);
  vec3 q = normalize(n + refract(v, n, 0.72) * 0.22);
  vec2 g = look * vec2(0.3, 0.24);
  vec3 gaze = normalize(vec3(sin(g.x), sin(g.y), cos(g.x) * cos(g.y)));
  vec3 ax = normalize(cross(vec3(0.0, 1.0, 0.0), gaze)), ay = cross(gaze, ax);
  vec2 ip = vec2(dot(q, ax), dot(q, ay));
  float rr = length(ip), ang = atan(ip.y, ip.x), R = 0.52;
  float iris = (1.0 - smoothstep(R - 0.03, R + 0.012, rr)) * step(0.0, dot(q, gaze));
  float pup = 1.0 - smoothstep(0.8, 1.04, length(ip / vec2(mix(0.085, 0.22, pupil), 0.33)));
  float fib = pow(0.5 + 0.5 * sin(ang * 38.0 + rr * 30.0 + sin(ang * 9.0 - time * 0.6) * 0.8), 2.0);
  float limbal = exp(-pow((rr - R * 0.93) * 20.0, 2.0));
  float collar = exp(-pow((rr - 0.17) * 8.0, 2.0));
  vec3 hue = color / max(0.01, max(color.r, max(color.g, color.b)));
  // Blue and violet irises carry less luminance: lift them to the same glow.
  float gain = clamp(0.7 / max(0.2, dot(hue, vec3(0.2126, 0.7152, 0.0722))), 1.0, 3.0);
  float e = clamp(intensity, 0.0, 2.4);
  vec3 irisCol = hue * gain * e * (0.3 + 0.7 * mix(fib, 1.0, 0.3) * (1.0 - rr / R * 0.5) + collar * 0.9) * (1.0 - limbal * 0.8);
  irisCol = mix(irisCol, mix(hue, vec3(1.0), 0.2) * gain * e * 1.4, collar * 0.4);
  irisCol = mix(irisCol, vec3(0.002, 0.004, 0.006), pup);
  vec3 c = mix(vec3(0.010, 0.011, 0.014) + hue * gain * e * 0.05 * exp(-max(rr - R, 0.0) * 9.0), irisCol, iris);
  // Shade under the upper lid and round the rim of the socket.
  c *= mix(0.3, 1.0, smoothstep(0.95, 0.25, n.y)) * smoothstep(1.04, 0.86, length(n.xy));
  vec3 N = normalize(vN), V = normalize(-vViewPos);
  vec3 Lk = normalize((viewMatrix * vec4(keyDir, 0.0)).xyz), Lr = normalize((viewMatrix * vec4(rimDir, 0.0)).xyz);
  float s1 = pow(max(dot(N, normalize(Lk + V)), 0.0), 260.0), s2 = pow(max(dot(N, normalize(Lr + V)), 0.0), 50.0);
  c += (keyColor * s1 * 2.4 + rimColor * (s2 * 0.35 + pow(1.0 - max(dot(N, V), 0.0), 4.0) * 0.06)) * dim;
  gl_FragColor = vec4(c, 1.0);
}`;

// The spirit flame in the throat: three crossed planes of a noise-advected tongue, rooted on the
// floor of the mouth, with a white-hot core.
const FIRE_VERT = `varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`;
const FIRE_FRAG = /* glsl */ `
varying vec2 vUv; uniform float time, intensity; uniform vec3 color;
float fh(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float fn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(fh(i), fh(i + vec2(1, 0)), f.x), mix(fh(i + vec2(0, 1)), fh(i + vec2(1, 1)), f.x), f.y); }
void main(){
  vec2 p = vec2((vUv.x - 0.5) * 2.0, vUv.y);
  float t = time * 2.3;
  float nz = fn(vec2(p.x * 3.0, p.y * 2.6 - t)) * 0.62 + fn(vec2(p.x * 6.0 + 4.0, p.y * 5.2 - t * 1.6)) * 0.38;
  p.x += (nz - 0.5) * 0.6 * p.y;
  float w = mix(0.46, 0.0, pow(clamp(p.y, 0.0, 1.0), 0.75)) * (0.75 + 0.5 * nz);
  float body = smoothstep(w, w * 0.3, abs(p.x)) * smoothstep(0.0, 0.07, p.y) * smoothstep(1.0, 0.5, p.y + (nz - 0.5) * 0.45);
  float core = smoothstep(w * 0.55, 0.0, abs(p.x)) * smoothstep(0.8, 0.08, p.y);
  vec3 hue = color / max(0.01, max(color.r, max(color.g, color.b)));
  gl_FragColor = vec4((hue * body * 0.9 + mix(hue, vec3(1.0), 0.35) * core * body * 1.2) * intensity, 1.0);
}`;

// A tooth crown: a broad face, a softened cutting edge and a narrow root, hanging from y = 0.
// Vertex colours run from a stained gum line to a pale edge.
function crownGeometry() {
  const p = [], uv = [], col = [], idx = [], rings = [[0, 0.64, 0.60], [0.13, 0.91, 0.91], [0.66, 1, 1], [0.91, 0.93, 0.86], [1, 0.70, 0.51]], n = 8;
  for (let k = 0; k < rings.length; k++) for (let q = 0; q < n; q++) {
    const [y, w, d] = rings[k], a = (q + 0.5) / n * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
    p.push(Math.sign(c) * Math.pow(Math.abs(c), 0.58) * w, -y, Math.sign(s) * Math.pow(Math.abs(s), 0.58) * d + 0.07 * y);
    uv.push(q / n, y);
    const e = THREE.MathUtils.smoothstep(y, 0, 0.5);
    col.push(0.58 + 0.38 * e, 0.44 + 0.46 * e, 0.3 + 0.48 * e);
    if (k) { const b = k * n + q, a0 = (k - 1) * n + q, a1 = (k - 1) * n + (q + 1) % n, b1 = k * n + (q + 1) % n; idx.push(a0, b1, b, a0, a1, b1); }
  }
  for (let q = 1; q < n - 1; q++) { idx.push(0, q + 1, q); const b = (rings.length - 1) * n; idx.push(b, b + q, b + q + 1); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx); g.computeVertexNormals();
  return g.toNonIndexed();
}

// A curved ivory fang (stained at the root) and the gilt cap over its last third.
function fangGeometry(points, radius, steps = 24, sides = 12) {
  const g = hornGeometry(points, radius, steps, sides), uv = g.attributes.uv, col = new Float32Array(uv.count * 3);
  for (let i = 0; i < uv.count; i++) {
    const e = THREE.MathUtils.smoothstep(uv.getY(i), 0, 0.3);
    col[i * 3] = 0.6 + 0.36 * e; col[i * 3 + 1] = 0.46 + 0.44 * e; col[i * 3 + 2] = 0.32 + 0.46 * e;
  }
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return g.toNonIndexed();
}
function fangCap(points, radius, from = 0.66) {
  const curve = new THREE.CatmullRomCurve3(points.map(p => new THREE.Vector3(...p))), sub = [];
  for (let i = 0; i <= 5; i++) sub.push(curve.getPointAt(from + (1 - from) * i / 5).toArray());
  return hornGeometry(sub, radius * Math.pow(1 - from, 0.78) * 1.1 + 0.002, 10, 12);
}

export class Oni {
  constructor({ shadows = false, quality = null } = {}) {
    this.group = new THREE.Group(); this.body = new THREE.Group(); this.group.add(this.body);
    this.head = new THREE.Group(); this.head.position.set(0, 1.65, 0); this.body.add(this.head);
    this.quality = quality;
    this.colors = { primary: new THREE.Color(), secondary: new THREE.Color(), accent: new THREE.Color() };
    this.browLift = { value: 0 };
    const browLift = this.browLift;
    const m = this.materials = {
      // Urushi over a carved core: a deep clear coat, crazing fine enough to read as age, grime in
      // the creases and the undercoat rubbed through on every edge (negoro-nuri), gold dust that
      // glints as the head turns, and the light of the eyes pooling in the sockets.
      mask: skinMaterial(new THREE.MeshPhysicalMaterial({ color: 0x971119, metalness: 0, roughness: 0.36, clearcoat: 1, clearcoatRoughness: 0.12, envMapIntensity: 1 }), {
        relief: 'smooth', scale: 26, bump: 0.0035,
        crackle: { scale: 9, width: 0.006, depth: 0.1, wear: 0.18 },
        ao: { attribute: 'aAO', strength: 1, direct: 0.45 },
        curvatureAttribute: 'aCurv',
        cavity: { depth: 0.8, tint: 0x16030a, width: 0.1, roughness: 0.25 },
        edgeWear: { color: 0xe2613a, strength: 0.34, roughness: -0.08, metalness: 0, noise: 9, gain: 0.02 },
        rim: { color: 0x9fc4ff, strength: 0.12, power: 3, smooth: true },
        pool: { strength: 1.2, power: 1.4, cavity: 0 }, cracks: { coverage: -0.3, width: 0.01 },
        sparkle: { color: 0xffd890, strength: 0.18, scale: 260, density: 0.07, sharpness: 70 },
        specularAA: true,
        // The brows are part of the sculpt: they ride up and down by a baked weight.
        extend(shader) {
          shader.uniforms.uBrowLift = browLift;
          shader.vertexShader = shader.vertexShader
            .replace('#include <common>', '#include <common>\nattribute float aBrow;\nuniform float uBrowLift;')
            .replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed.y += aBrow * uBrowLift;');
        },
        key: 'oni-brow-1',
      }),
      lacquer: new THREE.MeshPhysicalMaterial({ color: 0x971119, metalness: 0, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.1, envMapIntensity: 1 }),
      lid: new THREE.MeshPhysicalMaterial({ color: 0x971119, metalness: 0, roughness: 0.34, clearcoat: 1, clearcoatRoughness: 0.14, envMapIntensity: 0.8 }),
      black: new THREE.MeshPhysicalMaterial({ color: 0x0c0d11, metalness: 0, roughness: 0.34, clearcoat: 0.7, clearcoatRoughness: 0.28, envMapIntensity: 1 }),
      // Gilt: a real metal, satin on the fittings and polished on the crescent and the mon.
      gold: new THREE.MeshStandardMaterial({ color: 0xe0b060, metalness: 1, roughness: 0.48, envMapIntensity: 1, emissive: 0xe0b060, emissiveIntensity: 0 }),
      giltPolished: new THREE.MeshStandardMaterial({ color: 0xe0b060, metalness: 1, roughness: 0.24, envMapIntensity: 1.3, emissive: 0xe0b060, emissiveIntensity: 0 }),
      cloth: new THREE.MeshStandardMaterial({ color: 0x0a0b10, roughness: 0.95, metalness: 0 }),
      ivory: new THREE.MeshPhysicalMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.32, metalness: 0, clearcoat: 0.5, clearcoatRoughness: 0.2, envMapIntensity: 0.55 }),
      gums: new THREE.MeshPhysicalMaterial({ color: 0x6a1820, roughness: 0.42, metalness: 0, clearcoat: 0.6, clearcoatRoughness: 0.25, envMapIntensity: 0.3 }),
      trim: new THREE.MeshBasicMaterial({ toneMapped: false }), core: new THREE.MeshBasicMaterial({ toneMapped: false }),
    };
    m.brim = m.lacquer.clone(); m.brim.side = THREE.DoubleSide;
    m.goldEngraved = m.giltPolished;
    createArmorMaterials(m, quality);
    this.eyes = []; this.brows = []; this.lids = [];
    this._face(); this._eyes(); this._mouth();
    this.armor = buildArmor({ body: this.body, head: this.head, materials: m, quality });
    // Shadows: noShadow = neither casts nor receives, noCast = receives only. The helmet, horns,
    // crescent, mask and hair cast, so the peak shades the brow and the mane the shoulders.
    this.group.traverse(o => {
      if (!o.isMesh || o.material.isMeshBasicMaterial || o.material.isShaderMaterial) return;
      o.receiveShadow = shadows && !o.userData.noShadow;
      o.castShadow = shadows && !o.userData.noShadow && !o.userData.noCast;
    });
    mergeStatic(this.group, [this.body, this.head, this.jawPivot, this.jawShape, this.gorget, this.upperLip, ...this.brows, ...this.armor.movers],
      new Set([this.cavity, this.fire, ...this.eyes, ...this.lids, ...this.armor.keep]));
    this.bounce = new Spring({ stiffness: 140, damping: 11 });
    this.mouthWorld = new THREE.Vector3(0, 1.4, 0.9); this.headWorld = new THREE.Vector3(0, 1.9, 0); this.forward = new THREE.Vector3(0, 0, 1);
    this.spit = 0; this._wasOpen = 0;
  }

  _face() {
    const h = this.head, m = this.materials;
    const cell = this.quality ? cellSize(0.0135, this.quality) : 0.0135;
    const face = maskFace(cell); this.faceSdf = face.sdf;
    mesh(h, face.geometry, m.mask).userData.noMerge = true;
    // A cloth hood closes the head behind the mask; it stays clear of the mouth cavity.
    mesh(h, new THREE.SphereGeometry(1, 28, 18), m.cloth, [0, 0.2, -0.16], [0.69, 0.76, 0.52]).userData.noCast = true;
    const onFace = (parent, pts, mat, width) => { const g = inlay(this.faceSdf, pts, width); if (g) mesh(parent, g, mat).userData.noShadow = true; };
    for (const s of [-1, 1]) {
      // Gilt flame strokes ride the brow crest and lift with it.
      const brow = new THREE.Group(); h.add(brow); this.brows.push(brow);
      onFace(brow, [[s * 0.09, 0.45, 0.98], [s * 0.24, 0.55, 0.985], [s * 0.42, 0.615, 0.9], [s * 0.58, 0.6, 0.75]], m.gold, 0.017);
      // An inlaid contour follows the carving under the eye; gilt rivets run down the cheek guard.
      onFace(h, [[s * 0.22, 0.16, 0.92], [s * 0.38, 0.135, 0.88], [s * 0.55, 0.175, 0.79], [s * 0.645, 0.25, 0.66]], m.gold, 0.011);
      for (let k = 0; k < 4; k++) {
        const p = surfacePoint(this.faceSdf, s * 0.7, -0.02 - k * 0.15, 0.42);
        if (p) mesh(h, new THREE.SphereGeometry(0.02, 8, 6), m.gold, [p.x, p.y, p.z]).userData.noShadow = true;
      }
    }
  }

  _eyes() {
    const h = this.head, m = this.materials;
    const ball = new THREE.SphereGeometry(1, 32, 20), upper = lidGeometry(true), lower = lidGeometry(false);
    for (const s of [-1, 1]) {
      const socket = new THREE.Group();
      socket.position.set(s * EYE.x, EYE.y, EYE.z);
      socket.rotation.set(0, s * 0.2, s * EYE.slant);
      socket.scale.set(0.1875, 0.123, 0.1125);
      h.add(socket);
      const mat = new THREE.ShaderMaterial({ vertexShader: EYE_VERT, fragmentShader: EYE_FRAG, toneMapped: false, uniforms: {
        color: { value: new THREE.Color() }, look: { value: new THREE.Vector2() }, openness: { value: 1 }, happy: { value: 0 }, intensity: { value: 1 },
        side: { value: s }, time: { value: 0 }, pupil: { value: 0.3 }, dim: { value: 1 },
        keyDir: { value: new THREE.Vector3(-0.42, 0.62, 0.66) }, rimDir: { value: new THREE.Vector3(0.1, 0.25, -0.96) },
        keyColor: { value: new THREE.Color(1, 0.86, 0.7) }, rimColor: { value: new THREE.Color(0.7, 0.82, 1) },
      } });
      const eye = mesh(socket, ball, mat); eye.userData.noMerge = true; this.eyes.push(eye);
      const top = mesh(socket, upper, m.lid), bottom = mesh(socket, lower, m.lid);
      top.userData.noMerge = bottom.userData.noMerge = true; top.userData.noCast = bottom.userData.noCast = true;
      this.lids.push(top, bottom);
    }
  }

  _mouth() {
    const h = this.head, m = this.materials;
    const cell = this.quality ? cellSize(1, this.quality) : 1;
    this.upperLip = new THREE.Group(); h.add(this.upperLip);
    const lip = mesh(this.upperLip, maskUpperLip(0.012 * cell), m.mask); lip.userData.noMerge = true; lip.userData.noCast = true;
    // Upper arcade: eight ivory crowns from incisors to premolars in a gum line, long gilt-capped
    // canines over the lower lip and two molars a side deeper in.
    const crown = crownGeometry();
    stroke(this.upperLip, [[-0.37, -0.20, 0.81], [-0.23, -0.16, 0.896], [0, -0.162, 0.94], [0.23, -0.16, 0.896], [0.37, -0.20, 0.81]], m.gums, 0.032, 24).userData.noCast = true;
    for (let i = 0; i < 8; i++) {
      const x = (i - 3.5) * 0.066, rank = Math.floor(Math.abs(i - 3.5)), z = 0.943 - Math.abs(x) * 0.20;
      mesh(this.upperLip, crown, m.ivory, [x, -0.146 - rank * 0.004, z], [0.033 - rank * 0.0025, 0.125 - rank * 0.013, 0.034], [0, -x * 0.52, x * 0.11]).userData.noCast = true;
    }
    for (const s of [-1, 1]) {
      const path = [[s * 0.33, -0.12, 0.9], [s * 0.365, -0.27, 0.965], [s * 0.345, -0.44, 1.0], [s * 0.28, -0.56, 0.99]];
      mesh(this.upperLip, fangGeometry(path, 0.08), m.ivory).userData.noCast = true;
      mesh(this.upperLip, fangCap(path, 0.08), m.giltPolished).userData.noShadow = true;
      for (let k = 0; k < 2; k++) mesh(this.upperLip, crown, m.ivory, [s * (0.385 + k * 0.03), -0.165, 0.79 - k * 0.085], [0.04, 0.07, 0.042], [0, -s * 0.9, 0]).userData.noCast = true;
    }
    // The jaw swings on a hinge near the ear: the chin drops in an arc, down and back, between the
    // mask's cheek guards. jawShape keeps the head's frame while the mouth is closed.
    this.jawPivot = new THREE.Group(); this.jawPivot.position.set(0, HINGE_Y, HINGE_Z); h.add(this.jawPivot);
    this.jawShape = new THREE.Group(); this.jawShape.position.set(0, -HINGE_Y, -HINGE_Z); this.jawPivot.add(this.jawShape);
    const j = this.jawShape;
    const jaw = maskJaw(0.0145 * cell);
    const jawMesh = mesh(j, jaw.geometry, m.mask); jawMesh.userData.noMerge = true; jawMesh.userData.noCast = true;
    { const g = inlay(jaw.sdf, [[-0.43, -0.56, 0.8], [-0.25, -0.66, 0.86], [0, -0.72, 0.88], [0.25, -0.66, 0.86], [0.43, -0.56, 0.8]], 0.016); if (g) mesh(j, g, m.gold).userData.noShadow = true; }
    stroke(j, [[-0.34, -0.34, 0.81], [-0.18, -0.35, 0.88], [0, -0.35, 0.90], [0.18, -0.35, 0.88], [0.34, -0.34, 0.81]], m.gums, 0.04).userData.noCast = true;
    for (let i = 0; i < 8; i++) {
      const x = (i - 3.5) * 0.062, rank = Math.floor(Math.abs(i - 3.5)), z = 0.916 - Math.abs(x) * 0.17;
      mesh(j, crown, m.ivory, [x, -0.352 + rank * 0.002, z], [0.03 - rank * 0.002, 0.088 - rank * 0.008, 0.03], [Math.PI, x * 0.5, -x * 0.09]).userData.noCast = true;
    }
    for (const s of [-1, 1]) {
      const path = [[s * 0.4, -0.36, 0.8], [s * 0.455, -0.2, 0.88], [s * 0.455, -0.03, 0.94]];
      mesh(j, fangGeometry(path, 0.07, 20), m.ivory).userData.noCast = true;
      mesh(j, fangCap(path, 0.07), m.giltPolished).userData.noShadow = true;
    }
    // Yodare-kake: a throat guard of four laced lames hangs from the chin, so the mask meets the
    // armour instead of floating over a bare neck. It hangs plumb while the chin swings back.
    this.gorget = new THREE.Group(); this.gorget.position.set(0, -0.74, 0.3); j.add(this.gorget);
    for (let row = 0; row < 4; row++) {
      const r = 0.5 + row * 0.055, arc = 1.5 + row * 0.07;
      mesh(this.gorget, arcLameGeometry(r, 0.035, 0.125, -arc / 2, arc, 13 + row, 28), m.lameA, [0, -0.05 - row * 0.112, 0.02 - row * 0.02]).userData.noCast = true;
    }
    // Sealed mouth (core/mouth.js): the roof lines the mask's palate behind the upper teeth, the
    // floor lines the jaw's hollow behind the lower lip, and pouched cheek walls close the sides
    // behind the cheek guards. The lining is flesh lit from the lips, wet, and lit again by the flame.
    this.throatMat = mouthMaterial({ cavity: true, wet: 0.45, lit: true });
    const jawTop = (x, z) => { const f = segmentHit(jaw.sdf, x, -0.2, z, x, -0.7, z); return f === null ? -0.4 : -0.2 - 0.5 * f; };
    const half = (t) => 0.44 * (0.18 + 0.82 * Math.pow(Math.sin(t * Math.PI / 2), 0.7)), gullet = (t) => { const k = Math.min(1, t / 0.40); return k * (2 - k); };
    const Z_THROAT = 0.29, Y_THROAT = -0.265;
    this.mouthCavity = new MouthCavity({ rows: 20, cols: 24, sides: 8, bulge: 0.004, material: this.throatMat, cheek: { curve: 0.035 },
      roof: (u, t, o) => { const x = u * half(t); o.x = x; o.y = Y_THROAT + (lipY(x) - 0.006 - Y_THROAT) * gullet(t) + 0.025 * (1 - u * u) * Math.sin(t * Math.PI); o.z = Z_THROAT + (0.91 - 0.57 * x * x - Z_THROAT) * t; },
      floor: (u, t, o) => { const x = u * half(t), z = Z_THROAT + (0.935 - 0.75 * x * x - Z_THROAT) * t; o.x = x; o.y = Y_THROAT + (Math.max(-0.45, Math.min(-0.3, jawTop(x, z))) + 0.007 - Y_THROAT) * gullet(t); o.z = z; },
      // The back of the floor stays with the head, the lips go with the jaw.
      follow: (t) => { const k = Math.min(1, Math.max(0, (t - 0.1) / 0.5)); return k * k * (3 - 2 * k); } });
    this.cavity = this.mouthCavity.mesh; h.add(this.cavity);
    // The flame: three crossed planes rooted on the floor of the mouth, a halo, and a light of its
    // own that reaches the lips, the fangs and the underside of the nose.
    this.fireMat = new THREE.ShaderMaterial({ vertexShader: FIRE_VERT, fragmentShader: FIRE_FRAG, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
      side: THREE.DoubleSide, uniforms: { time: { value: 0 }, intensity: { value: 0 }, color: { value: new THREE.Color() } } });
    const plane = new THREE.PlaneGeometry(1, 1).translate(0, 0.5, 0);
    this.fire = mesh(h, plane, this.fireMat, [0, -0.4, 0.49]);
    for (const a of [1.05, -1.05]) mesh(this.fire, plane, this.fireMat, [0, 0, 0], [1, 1, 1], [0, a, 0]).userData.noMerge = true;
    this.flameLight = new THREE.PointLight(0xffffff, 0, 1.9, 2); h.add(this.flameLight);
    this.flameGlow = null;
    if (typeof document !== 'undefined') { this.flameGlow = glowSprite(0.5, 3); this.flameGlow.userData.noMerge = true; h.add(this.flameGlow); }
    this._jawMatrix = new THREE.Matrix4(); this._roofMatrix = new THREE.Matrix4(); this._flame = new THREE.Vector3(); this._gap = new THREE.Vector3();
  }

  setPalette(p) {
    for (const k of ['primary', 'secondary', 'accent']) this.colors[k].set(p[k]).multiplyScalar(p.glow ?? 1);
    const m = this.materials, lame = m.lameUniforms;
    for (const k of ['mask', 'lacquer', 'lid', 'brim']) m[k].color.set(p.lacquer);
    m.mask.userData.skin.edgeColor.value.set(p.wear || p.metal);
    m.mask.userData.skin.glowColor.value.copy(this.colors.primary);
    m.mask.userData.skin.rimColor.value.set(p.moon || '#9fc4ff');
    m.horn.userData.skin.rimColor.value.set(p.moon || '#9fc4ff');
    for (const k of ['gold', 'giltPolished']) { m[k].color.set(p.metal); m[k].emissive.set(p.metal); }
    // White hair stays white: its glow is its own colour, never the palette's red.
    m.hair.color.set(p.hair); m.hair.emissive.set(p.hair);
    m.hairUniforms.uHairRimCol.value.set(p.moon || '#b4d0ff');
    lame.lacquer.value.set(p.plate || '#0d0e12'); lame.silk.value.set(p.silk || p.secondary); lame.gold.value.set(p.metal);
    m.cord.color.set(p.silk || p.secondary); m.cord.emissive.set(p.silk || p.secondary);
    for (const e of this.eyes) { e.material.uniforms.color.value.copy(this.colors.primary); e.material.uniforms.rimColor.value.set(p.moon || '#b4d0ff'); }
    m.lid.emissive.copy(this.colors.primary);
    this.fireMat.uniforms.color.value.copy(this.colors.primary);
    this.flameLight.color.copy(this.colors.primary);
    // The lining keeps its own flesh in every palette; only the flame and its light take the palette's colour.
    const mu = this.throatMat.uniforms;
    mu.uGlow.value.copy(this.colors.primary);
    mu.uLip.value.setRGB(0.5, 0.09, 0.1); mu.uFlesh.value.setRGB(0.3, 0.05, 0.06); mu.uDeep.value.setRGB(0.05, 0.009, 0.013);
    mu.uPalate.value.setRGB(0.42, 0.07, 0.08); mu.uPalateLight.value = 0.7; mu.uFloorLight.value = 1.2; mu.uGlowFocus.value = 9; mu.uLightRange.value = 0.28;
    mu.uRibGain.value = 0.9; mu.uGapShade.value = 1; mu.uCloseFade.value = 0.6;
  }

  update(dt, t, a, perf) {
    const o = perf.mouth.open, w = perf.mouth.wide, r = perf.mouth.round, dim = perf.dim, m = this.materials;
    // Kick: the eyes flare, the gilt gleams, the lacing, cords and hair catch the light.
    const kick = perf.kick || (this.kick ??= new KickEnvelope(4)).update(dt, t, a, perf), f = kick.flash, vox = kick.vox;
    const effort = perf.effort || 0, awake = 1 - perf.sleep;
    const yaw = clamp(perf.yaw, -0.55, 0.55), roll = clamp(perf.roll, -0.18, 0.18);
    // Body: breathes, dips on the kick and rings back, and turns a little with the head.
    if (perf.beatHit && awake > 0.5) this.bounce.kick(-0.6);
    this.body.position.y = perf.breathe * 0.018 - a.beat * 0.012 + this.bounce.update(dt) * 0.012 - perf.sleep * 0.02;
    this.body.rotation.set(perf.sleep * 0.05, yaw * 0.2, roll * 0.3);
    this.head.rotation.set(clamp(perf.pitch, -0.25, 0.45) + clamp(perf.nod, -1, 1) * 0.12, yaw, roll, 'YXZ');
    // Jaw: rotation only (plus a hair of drop), visemes stretch and purse both lips, the upper lip
    // lifts into a snarl with the voice.
    this.jawPivot.rotation.x = o * JAW_SWING; this.jawPivot.position.y = HINGE_Y - o * 0.02;
    this.jawShape.scale.x = 1 + w * 0.09 - r * 0.11; this.jawShape.position.z = -HINGE_Z + r * 0.06;
    this.gorget.rotation.x = -o * JAW_SWING * 0.8;
    this.upperLip.scale.x = 1 + w * 0.07 - r * 0.07; this.upperLip.position.z = r * 0.05; this.upperLip.position.y = vox * 0.014 + effort * 0.008;
    this.jawPivot.updateMatrix(); this.jawShape.updateMatrix(); this.upperLip.updateMatrix();
    this.mouthCavity.update(this._jawMatrix.multiplyMatrices(this.jawPivot.matrix, this.jawShape.matrix), this.upperLip.matrix);
    // The flame stands on the floor of the mouth, a third of the way in, as tall as the gap allows.
    const gap = this.mouthCavity.centre(0.34, this._gap), lit = o > 0.065 ? 1 : 0;
    this.mouthCavity.surface(0, 0.34, true, this._flame);
    this.fire.position.copy(this._flame); this.fire.scale.set(0.32, clamp(gap * 1.25, 0.04, 0.46), 0.32); this.fire.visible = lit > 0;
    this.fireMat.uniforms.time.value = t; this.fireMat.uniforms.intensity.value = (0.22 + o * 0.26 + perf.glow.mouth * 0.11) * dim;
    const flame = lit * (o * 1.5 + vox * 0.9 + f * 0.5) * dim;
    this.flameLight.position.copy(this._gap); this.flameLight.intensity = flame * 0.07;
    if (this.flameGlow) { this.flameGlow.position.copy(this._gap); this.flameGlow.visible = lit > 0; this.flameGlow.material.color.copy(this.colors.primary).multiplyScalar(flame * 0.035); }
    const mu = this.throatMat.uniforms;
    mu.uTime.value = t; mu.uOpen.value = o; mu.uPower.value = (0.9 + o * 0.2) * dim; mu.uGlowPower.value = (0.05 + o * 0.12 + f * 0.08) * dim;
    // The flame lights the lining with a whitened version of its colour, so flesh stays flesh-coloured round it.
    mu.uLight.value.copy(this.colors.primary).lerp(WHITE, 0.4).multiplyScalar(lit * (0.13 + o * 0.24 + vox * 0.16) * dim); mu.uLightPos.value.copy(this._gap);
    mu.uKey.value.setRGB(0.05, 0.038, 0.026).multiplyScalar(o);
    // Eyes: pupils follow the saccadic gaze, lids blink and squint, the iris flares on kicks and
    // with the voice, and its light pools in the sockets.
    const gaze = perf.eye || perf.look, open = perf.eyeOpen;
    // The eyes turn in the head by what the head has not turned yet: they lead a glance, then settle
    // near the middle of the socket, so a turned head never hides the irises.
    const eyeX = clamp((gaze.x * 0.62 - yaw) / 0.3, -1.4, 1.4);
    const level = (0.72 + perf.happy * 0.08 + f * 0.34 + vox * 0.1 + perf.wake * 0.5 + perf.sleep * 0.06 * Math.sin(t * 1.3)) * dim * (1 - perf.sleep * 0.1);
    const squint = clamp(perf.happy * 0.3 + effort * 0.4 + (perf.smile || 0) * 0.2, 0, 0.8);
    for (let i = 0; i < this.eyes.length; i++) {
      const u = this.eyes[i].material.uniforms;
      u.look.value.set(eyeX, -gaze.y - perf.sleep * 0.9); u.openness.value = open; u.happy.value = perf.happy * 0.15; u.time.value = t;
      u.intensity.value = level; u.dim.value = dim;
      u.pupil.value = clamp(0.28 + perf.sleep * 0.5 - f * 0.18 + perf.wake * 0.3, 0, 1);
      this.lids[i * 2].rotation.x = LID_SHUT + (LID_OPEN - LID_SHUT) * open + squint * 0.1;
      this.lids[i * 2 + 1].rotation.x = 0.25 - squint * 0.35 - (1 - Math.min(1, open)) * 0.25;
    }
    const lift = (perf.brow || 0) * 0.022 + perf.happy * 0.035 - (1 - Math.min(1, open)) * 0.012 - effort * 0.012;
    this.browLift.value = lift; for (const b of this.brows) b.position.y = lift;
    const skin = m.mask.userData.skin;
    skin.glow.value = level * 0.1; skin.rim.value = (0.1 + f * 0.2) * dim; skin.time.value = t;
    m.lid.emissiveIntensity = level * 0.05;
    m.trim.color.copy(this.colors.primary).multiplyScalar(Math.min(1.7, 0.45 * perf.glow.trim + f * 0.63 * dim));
    m.core.color.copy(this.colors.accent).multiplyScalar(Math.min(1.6, 0.36 * perf.glow.core + f * 0.8 * dim));
    m.gold.emissiveIntensity = (0.02 + f * 0.2) * dim; m.giltPolished.emissiveIntensity = (0.07 + f * 0.3) * dim;
    m.hair.emissiveIntensity = (0.012 + f * 0.07) * dim;
    // Embers leave the mouth on the attack of a loud syllable (index.js throws them).
    this.spit = o > 0.55 && this._wasOpen <= 0.55 && awake > 0.5 ? 5 : 0; this._wasOpen = o;
    this.forward.set(0, 0.12, 1).applyQuaternion(this.head.quaternion);
    this.mouthWorld.set(0, -0.3, 0.9).applyMatrix4(this.head.matrixWorld);
    this.headWorld.set(0, 0.25, 0.3).applyMatrix4(this.head.matrixWorld);
    this.armor.update(dt, t, a, perf, kick, yaw);
  }
}

// The jaw's hinge (in the head frame) and its swing at a fully open mouth.
const HINGE_Y = 0.02, HINGE_Z = 0.02, JAW_SWING = 0.61;
// Upper-lid rotation: shut (it meets the rising lower lid; standby leaves a slit), and open at eyeOpen = 1.
const LID_SHUT = 1.05, LID_OPEN = -0.35;
