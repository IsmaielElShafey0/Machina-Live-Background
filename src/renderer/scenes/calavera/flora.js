import * as THREE from 'three';
import { KICK_GLSL } from '../../core/glow.js';

// Flowers and ribbons. Real petals (PetalField) for the wreath on the skull, satin ribbons that
// trail from it (Ribbons), and tinted flower sprites (SpriteField) for the garlands, bouquets and
// out-of-focus blooms of the courtyard. Each is one draw call and animates in its vertex shader.

const TAU = Math.PI * 2;
const lerp = (a, b, t) => a + (b - a) * t;
const _fx = new THREE.Vector3(), _fy = new THREE.Vector3(), _fz = new THREE.Vector3();
const _er = new THREE.Vector3(), _et = new THREE.Vector3(), _x = new THREE.Vector3(), _y = new THREE.Vector3(), _z = new THREE.Vector3();
const _p = new THREE.Vector3(), _m = new THREE.Matrix4(), _c = new THREE.Color(), _q = new THREE.Quaternion(), _s = new THREE.Vector3();

// One petal: base at the origin, growing along +y, its face towards +z; cupped across, curled in
// at the tip, with a notch that reads as the ruffle of a cempasúchil petal. 12 triangles.
function petalGeometry() {
  const cols = [-0.5, 0, 0.5], rows = [0, 0.36, 0.72, 1], width = [0.34, 0.86, 1, 0.74];
  const pos = [], uv = [], index = [];
  rows.forEach((y, j) => cols.forEach((x, i) => {
    const px = x * width[j], notch = j === 3 && i === 1;
    pos.push(px, notch ? 0.92 : y, 0.5 * px * px + 0.24 * y * y - (j === 3 && !notch ? 0.03 : 0));
    uv.push(x + 0.5, y);
  }));
  for (let j = 0; j < 3; j++) for (let i = 0; i < 2; i++) { const a = j * 3 + i; index.push(a, a + 1, a + 4, a, a + 4, a + 3); }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(index);
  geo.computeVertexNormals();
  return geo;
}

// rings of petals from the heart outwards: inner rings stand upright, outer ones lie open
const KINDS = {
  marigold: { rings: 5, first: 7, more: 4, tilt: [0.2, 1.38], length: [0.46, 1], width: 0.66, lift: 0.2 },
  pompom: { rings: 3, first: 7, more: 4, tilt: [0.25, 1.3], length: [0.5, 1], width: 0.7, lift: 0.18 },
  rose: { rings: 3, first: 5, more: 3, tilt: [0.15, 1.15], length: [0.55, 1], width: 0.95, lift: 0.1 },
  bud: { rings: 2, first: 4, more: 2, tilt: [0.2, 0.8], length: [0.7, 1], width: 0.8, lift: 0.1 },
  leaf: { rings: 1, first: 2, more: 0, tilt: [1.45, 1.45], length: [1.5, 1.5], width: 0.42, lift: 0 },
};

export class PetalField {
  constructor(capacity) {
    this.capacity = capacity;
    this.count = 0;
    this.info = new Float32Array(capacity * 3);          // role index, shade, ring (0 heart … 1 rim)
    this.attr = new Float32Array(capacity * 3);          // sway phase, ring, seed
    this.uniforms = { uTime: { value: 0 }, uPuff: { value: 0 }, uGlow: { value: 0 } };
    const u = this.uniforms;
    const material = new THREE.MeshStandardMaterial({ roughness: 0.62, metalness: 0, side: THREE.DoubleSide });
    material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, u);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec3 aPetal;\nuniform float uTime, uPuff;\nvarying vec2 vPetal;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          // Each petal hinges at its base: it sways, and a kick opens the flower like a breath.
          float hinge = -(uPuff * (0.3 + 0.7 * aPetal.y) * 0.2 + sin(uTime * 1.7 + aPetal.x + aPetal.z * 6.0) * 0.04);
          float ch = cos(hinge), sh = sin(hinge);
          transformed.yz = vec2(ch * transformed.y - sh * transformed.z, sh * transformed.y + ch * transformed.z);
          vPetal = uv;`);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform float uGlow;\nvarying vec2 vPetal;')
        // Petals shade each other towards the heart of the flower and run lighter to the tip.
        .replace('#include <color_fragment>', '#include <color_fragment>\n  diffuseColor.rgb *= mix(0.3, 1.1, smoothstep(0.0, 0.8, vPetal.y));')
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n  totalEmissiveRadiance += diffuseColor.rgb * uGlow * (0.25 + 0.75 * vPetal.y);');
    };
    material.customProgramCacheKey = () => 'calavera-petals';
    this.mesh = new THREE.InstancedMesh(petalGeometry(), material, capacity);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
  }

  // center, axis: Vector3 (the flower faces along axis); R: radius; role: 'primary' | 'secondary' | 'accent' | 'leaf'
  flower(center, axis, R, kind, role, turn = 0) {
    const k = KINDS[kind], roleIndex = ['primary', 'secondary', 'accent', 'leaf'].indexOf(role), seed = (this.count * 0.618034) % 1;
    _fz.copy(axis).normalize();
    _fx.set(0, 1, 0).cross(_fz);
    if (_fx.lengthSq() < 1e-4) _fx.set(1, 0, 0);
    _fx.normalize(); _fy.crossVectors(_fz, _fx);
    for (let ring = 0; ring < k.rings; ring++) {
      const frac = k.rings > 1 ? ring / (k.rings - 1) : 1, n = k.first + ring * k.more;
      const tilt = lerp(k.tilt[0], k.tilt[1], Math.pow(frac, 0.9)), L = R * lerp(k.length[0], k.length[1], frac), W = L * k.width;
      for (let i = 0; i < n && this.count < this.capacity; i++) {
        const phi = ((i + 0.5 * (ring % 2)) / n) * TAU + turn + Math.sin(i * 12.9898 + ring * 78.233 + seed * 40) * 0.12;
        _er.copy(_fx).multiplyScalar(Math.cos(phi)).addScaledVector(_fy, Math.sin(phi));
        _et.copy(_fy).multiplyScalar(Math.cos(phi)).addScaledVector(_fx, -Math.sin(phi));
        _y.copy(_er).multiplyScalar(Math.sin(tilt)).addScaledVector(_fz, Math.cos(tilt));
        _z.copy(_fz).multiplyScalar(Math.sin(tilt)).addScaledVector(_er, -Math.cos(tilt));
        _x.copy(_et).negate();
        _p.copy(center).addScaledVector(_er, R * 0.1 * frac).addScaledVector(_fz, R * k.lift * (1 - frac));
        _m.makeBasis(_x.multiplyScalar(W), _y.multiplyScalar(L), _z.multiplyScalar(L)).setPosition(_p);
        const j = this.count++;
        this.mesh.setMatrixAt(j, _m);
        this.info[j * 3] = roleIndex; this.info[j * 3 + 1] = lerp(0.74, 1.12, frac) * (0.92 + 0.16 * ((j * 0.371) % 1)); this.info[j * 3 + 2] = frac;
        this.attr[j * 3] = seed * TAU; this.attr[j * 3 + 1] = frac; this.attr[j * 3 + 2] = (j * 0.7548) % 1;
      }
    }
    return this;
  }

  build() {
    this.mesh.count = this.count;
    this.mesh.geometry.setAttribute('aPetal', new THREE.InstancedBufferAttribute(this.attr, 3));
    this.mesh.instanceMatrix.needsUpdate = true;
    return this.mesh;
  }

  setPalette(p) {
    const roles = [new THREE.Color(p.primary), new THREE.Color(p.secondary), new THREE.Color(p.accent), new THREE.Color('#2f7a43')];
    for (let j = 0; j < this.count; j++) {
      const role = this.info[j * 3], frac = this.info[j * 3 + 2];
      _c.copy(roles[role]).multiplyScalar(this.info[j * 3 + 1]);
      // the heart of a bloom is deeper and redder than its rim
      if (role < 3) { _c.g *= lerp(0.7, 1, frac); _c.b *= lerp(0.6, 1, frac); }
      this.mesh.setColorAt(j, _c);
    }
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  update(t, puff, glow) {
    this.uniforms.uTime.value = t; this.uniforms.uPuff.value = puff; this.uniforms.uGlow.value = glow;
  }
}

// Satin ribbons hanging from the back of the wreath. specs: [{ x, y, z, length, role, phase, side }]
// in the head's frame. They wave on their own and trail behind the head's turns (uniforms.uSwing).
export class Ribbons {
  constructor(specs, width = 0.11, segments = 22) {
    this.specs = specs;
    const count = specs.length * (segments + 1) * 2;
    const pos = new Float32Array(count * 3), rib = new Float32Array(count * 3), index = [];
    this.colors = new Float32Array(count * 3);
    specs.forEach((r, k) => {
      for (let j = 0; j <= segments; j++) {
        const h = j / segments, twist = k * 0.9 + h * 1.6;
        const cx = r.x + r.side * (0.04 * h + 0.14 * h * h), cy = r.y - r.length * h, cz = r.z - 0.16 * h + 0.05 * Math.sin(h * 5 + k);
        for (let e = 0; e < 2; e++) {
          const v = (k * (segments + 1) + j) * 2 + e, w = (e - 0.5) * width * (1 - 0.25 * h);
          pos[v * 3] = cx + Math.cos(twist) * w; pos[v * 3 + 1] = cy; pos[v * 3 + 2] = cz + Math.sin(twist) * w;
          rib[v * 3] = h; rib[v * 3 + 1] = r.phase; rib[v * 3 + 2] = r.side;
        }
        if (j < segments) { const a = (k * (segments + 1) + j) * 2; index.push(a, a + 1, a + 3, a, a + 3, a + 2); }
      }
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aRibbon', new THREE.BufferAttribute(rib, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(this.colors, 3));
    geo.setIndex(index);
    geo.computeVertexNormals();
    this.uniforms = { uTime: { value: 0 }, uSwing: { value: new THREE.Vector3() } };
    const u = this.uniforms;
    const material = new THREE.MeshPhysicalMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.42, sheen: 1, sheenRoughness: 0.35, sheenColor: 0xffffff, emissive: 0xffffff, emissiveIntensity: 0 });
    material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, u);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec3 aRibbon;\nuniform float uTime;\nuniform vec3 uSwing;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          float hang = aRibbon.x * aRibbon.x;
          transformed.x += (sin(uTime * 1.5 + aRibbon.y + aRibbon.x * 4.0) * 0.035 + uSwing.x + aRibbon.z * uSwing.z) * hang;
          transformed.z += (cos(uTime * 1.15 + aRibbon.y * 1.7 + aRibbon.x * 5.0) * 0.045 + uSwing.y) * hang;`);
    };
    material.customProgramCacheKey = () => 'calavera-ribbons';
    this.material = material;
    this.mesh = new THREE.Mesh(geo, material);
    this.mesh.frustumCulled = false;
    this.segments = segments;
  }

  setPalette(p) {
    const per = (this.segments + 1) * 2;
    this.specs.forEach((r, k) => {
      _c.set(p[r.role]);
      for (let v = k * per; v < (k + 1) * per; v++) { this.colors[v * 3] = _c.r; this.colors[v * 3 + 1] = _c.g; this.colors[v * 3 + 2] = _c.b; }
    });
    this.mesh.geometry.attributes.color.needsUpdate = true;
  }
}

// Camera-facing textured sprites from a 2 × 2 atlas (icing.js flowerSprites), alpha-blended in the
// order they were added (add far ones first). Each has a tint, a slow sway and a kick delay.
const SPRITE_VERT = /* glsl */ `
attribute vec4 aSprite;   // atlas cell (x, y), turn, kick delay
uniform vec4 uKick;
uniform float uTime, uPower, uFlash;
varying vec2 vUv;
varying vec3 vColor;
${KICK_GLSL}
void main() {
  mat4 mvi = modelViewMatrix * instanceMatrix;
  vec4 mv = mvi * vec4(0.0, 0.0, 0.0, 1.0);
  float a = aSprite.z + sin(uTime * 0.8 + aSprite.z * 7.0) * 0.07;
  mv.xy += mat2(cos(a), sin(a), -sin(a), cos(a)) * position.xy * length(mvi[0].xyz);
  gl_Position = projectionMatrix * mv;
  vUv = (aSprite.xy + uv) * 0.5;
  vColor = instanceColor * uPower * (1.0 + uFlash * kickFlash(uKick, aSprite.w, 4.0));
}`;
const SPRITE_FRAG = /* glsl */ `
uniform sampler2D map;
varying vec2 vUv;
varying vec3 vColor;
void main() {
  vec4 t = texture2D(map, vUv);
  if (t.a < 0.02) discard;
  gl_FragColor = vec4(t.rgb * vColor * t.a, t.a);
}`;

export class SpriteField extends THREE.InstancedMesh {
  constructor(count, map, { kick = null, flash = 0.5, renderOrder = 0 } = {}) {
    const uniforms = {
      map: { value: map }, uKick: kick ? kick.uniform : { value: new THREE.Vector4(99, 0, 99, 0) },
      uTime: { value: 0 }, uPower: { value: 1 }, uFlash: { value: flash },
    };
    super(new THREE.PlaneGeometry(1, 1), new THREE.ShaderMaterial({
      vertexShader: SPRITE_VERT, fragmentShader: SPRITE_FRAG, uniforms, transparent: true, premultipliedAlpha: true, depthWrite: false, fog: false,
    }), count);
    this.uniforms = uniforms;
    this.renderOrder = renderOrder;
    this.frustumCulled = false;
    this.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(count * 3).fill(1), 3);
    this.sprite = new Float32Array(count * 4);
    this.geometry.setAttribute('aSprite', new THREE.InstancedBufferAttribute(this.sprite, 4));
    _m.makeScale(0, 0, 0);
    for (let i = 0; i < count; i++) this.setMatrixAt(i, _m);
  }
  // cell: [x, y] in the atlas; turn: rotation in radians; delay: kick delay in seconds
  set(i, x, y, z, size, cell, turn = 0, delay = 0) {
    this.setMatrixAt(i, _m.compose(_p.set(x, y, z), _q, _s.setScalar(size)));
    this.sprite.set([cell[0], cell[1], turn, delay], i * 4);
    this.geometry.attributes.aSprite.needsUpdate = this.instanceMatrix.needsUpdate = true;
    return this;
  }
  move(i, x, y, z, size) {
    this.setMatrixAt(i, _m.compose(_p.set(x, y, z), _q, _s.setScalar(size)));
    this.instanceMatrix.needsUpdate = true;
  }
  tint(i, color, level = 1) {
    this.setColorAt(i, _c.copy(color).multiplyScalar(level));
    this.instanceColor.needsUpdate = true;
  }
  update(t, power = 1) { this.uniforms.uTime.value = t; this.uniforms.uPower.value = power; }
}
