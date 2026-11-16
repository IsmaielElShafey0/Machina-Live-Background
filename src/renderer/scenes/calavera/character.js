import * as THREE from 'three';
import { segmentHit } from '../../core/sdf.js';
import { mouthMaterial, MouthCavity } from '../../core/mouth.js';
import { skinMaterial } from '../../core/skin.js';
import { Spring, glowSprite } from '../../core/glow.js';
import { skullHead, skullJaw, toothRows, tongue, eyebrow, charroTorso, vertebra, corazon, bowTie, frontGrid, onSurface, arch } from './anatomy.js';
import { faceIcing, jacketEmbroidery } from './icing.js';
import { PetalField, Ribbons } from './flora.js';

// La Voz: a sugar-skull singer in a charro jacket.
//   group > body (breathes, bounces on the kick) > torso, neck, bow, corazón
//                                                 > head (yaw / pitch / roll + nod) > skull, upper teeth, eyes, brows,
//                                                   wreath, ribbons, earrings, mouth lining, jawPivot > jaw, lower teeth, tongue
// Everything that lights up (icing, irises, sockets, gems, corazón, thread, gold) follows perf.kick.

const TAU = Math.PI * 2, RAD = Math.PI / 180, HEAD_Y = 1.95, CORE_Z = 0.62;
const bound = (v, lo, hi) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : 0);
const lerp = (a, b, t) => a + (b - a) * t;
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _v = new THREE.Vector3(), _e = new THREE.Euler(), _one = new THREE.Vector3(1, 1, 1);
const UP = new THREE.Vector3(0, 1, 0), FRONT = new THREE.Vector3(0, 0, 1);

const PLAIN_VERT = /* glsl */ `
varying vec2 vUv; varying vec3 vN, vV;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vUv = uv; vN = normalMatrix * normal; vV = -mv.xyz;
  gl_Position = projectionMatrix * mv;
}`;
// A glowing marigold for an iris: two layers of petals turning against each other round a dark
// pupil, with a ring of stamens and two catchlights. The tips run hot.
const IRIS_FRAG = /* glsl */ `
uniform vec3 uPetal, uHeart, uRing;
uniform float uLevel, uCatch, uTime;
varying vec2 vUv;
void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p), a = atan(p.y, p.x);
  float outer = smoothstep(0.0, 0.1, 0.68 + 0.26 * abs(cos(a * 6.0 + uTime * 0.2)) - r);
  float inner = smoothstep(0.0, 0.08, 0.56 + 0.12 * abs(cos(a * 5.0 - uTime * 0.33 + 1.0)) - r);
  float ring = smoothstep(0.07, 0.0, abs(r - 0.41));
  float pupil = smoothstep(0.36, 0.31, r);
  vec3 col = uPetal * outer * (0.3 + 0.9 * r * r);
  col = mix(col, uHeart, inner * 0.9) + uRing * ring;
  col = mix(col, vec3(0.03, 0.012, 0.04), pupil) * uLevel;
  col += vec3(1.0, 0.96, 0.9) * uCatch * (0.8 * smoothstep(0.075, 0.035, length(p - vec2(-0.13, 0.15))) + 0.4 * smoothstep(0.04, 0.015, length(p - vec2(0.12, -0.13))));
  float alpha = max(outer, pupil);
  if (alpha < 0.04) discard;
  gl_FragColor = vec4(col, alpha);
}`;
// The corazón: glass lit from within, hottest where it is thickest, with a bright shell.
const HEART_FRAG = /* glsl */ `
uniform vec3 uHot, uDeep, uShell;
uniform float uLevel;
varying vec3 vN, vV;
void main() {
  vec3 n = normalize(vN);
  float ndv = clamp(dot(n, normalize(vV)), 0.0, 1.0);
  vec3 col = mix(uDeep, uHot, pow(ndv, 2.2)) * (0.3 + uLevel);
  col += uShell * pow(1.0 - ndv, 3.0) * (0.35 + 0.65 * uLevel);
  col += vec3(1.0, 0.95, 0.9) * pow(max(dot(n, normalize(vec3(-0.35, 0.6, 0.72))), 0.0), 60.0) * 0.8;
  gl_FragColor = vec4(col, 1.0);
}`;

// An eyelid: a shallow shell of a large sphere set just inside the orbit, hinged about x on the
// sphere's centre. Open, it lies hidden in the bone above (or below) the socket; closing, its free
// edge slides out from under the rim as an arch. The edge carries the lash line, then eye shadow.
// The last argument (degrees) is how much lower the edge sits at the corners than in the middle.
function lidGeometry(R, upper, arch = upper ? 3 : 8) {
  const steps = [0, 1.2, 2.6, 5, 10, 20, 36, 62], na = 18, pos = [], nor = [], col = [], index = [];
  const lash = new THREE.Color(0x1d0c22), shade = new THREE.Color(upper ? 0xc9879c : 0xe6d2c2), skin = new THREE.Color(1, 1, 1), c = new THREE.Color();
  steps.forEach((deg, j) => {
    for (let i = 0; i <= na; i++) {
      const ad = -32 + 94 * (i / na), al = ad * RAD, be = ((upper ? deg : -deg) - arch * ((ad - 11) / 40) ** 2) * RAD;
      const x = Math.sin(al), y = Math.cos(al) * Math.sin(be), z = Math.cos(al) * Math.cos(be);
      pos.push(x * R, y * R, z * R); nor.push(x, y, z);
      if (j < 2) c.copy(lash); else if (j === 2) c.copy(shade).lerp(lash, 0.3); else if (j === 3) c.copy(shade); else if (j === 4) c.copy(shade).lerp(skin, 0.65); else c.copy(skin);
      col.push(c.r, c.g, c.b);
    }
    if (j) for (let i = 0; i < na; i++) { const a = (j - 1) * (na + 1) + i, b = a + na + 1; index.push(a, a + 1, b + 1, a, b + 1, b); }
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setIndex(index);
  return geo;
}

const TONGUE_FRAG = /* glsl */ `
uniform vec3 uColor, uGlow;
uniform float uLevel;
varying vec3 vN, vV;
void main() {
  vec3 n = normalize(vN);
  float ndv = max(dot(n, normalize(vV)), 0.0);
  vec3 col = uColor * (0.3 + 0.7 * max(dot(n, normalize(vec3(0.0, 0.55, 0.83))), 0.0)) * uLevel;
  col += uGlow * pow(1.0 - ndv, 2.0) * 0.4;                                   // the throat's ember on its edges
  col += vec3(1.0, 0.9, 0.85) * pow(max(dot(n, normalize(vec3(-0.2, 0.7, 0.68))), 0.0), 40.0) * 0.16 * uLevel;
  gl_FragColor = vec4(col, 1.0);
}`;

export class Calavera {
  constructor(quality = {}) {
    this.quality = quality;
    this.shadows = !!quality.shadows;
    this.group = new THREE.Group(); this.body = new THREE.Group(); this.group.add(this.body);
    this.head = new THREE.Group(); this.head.position.set(0, HEAD_Y, 0); this.body.add(this.head);
    this.headWorld = new THREE.Vector3(0, HEAD_Y + 0.45, 0);
    this.colors = { primary: new THREE.Color(), secondary: new THREE.Color(), accent: new THREE.Color() };
    // Follow-through: the bust bounces and the shoulders shimmy on kicks, ribbons and earrings trail the head.
    this.springs = { bounce: new Spring({ stiffness: 150, damping: 13 }), shimmy: new Spring({ stiffness: 90, damping: 9 }), trail: new Spring({ stiffness: 38, damping: 6.5 }), swing: new Spring({ stiffness: 55, damping: 5 }) };
    this._kicks = -1;
    this._jaw = new THREE.Matrix4();
    this.bone = new THREE.MeshPhysicalMaterial({ color: 0xf1e5d0, roughness: 0.42, clearcoat: 0.6, clearcoatRoughness: 0.2 });
    this.enamel = new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: 0.24, clearcoat: 1, clearcoatRoughness: 0.1 });
    this.gold = new THREE.MeshStandardMaterial({ color: 0xe3ac4e, metalness: 1, roughness: 0.3, emissive: 0x6a3a08, emissiveIntensity: 0 });
    this.silver = new THREE.MeshStandardMaterial({ color: 0xd8d2c6, metalness: 1, roughness: 0.28, emissive: 0x30363f, emissiveIntensity: 0 });
    this.ink = new THREE.MeshPhysicalMaterial({ color: 0x24102c, roughness: 0.35, clearcoat: 0.8, clearcoatRoughness: 0.2, side: THREE.DoubleSide });
    this.lid = new THREE.MeshPhysicalMaterial({ vertexColors: true, color: 0xf2e6d2, roughness: 0.4, clearcoat: 0.6, clearcoatRoughness: 0.2, side: THREE.DoubleSide });
    this.satin = new THREE.MeshPhysicalMaterial({ roughness: 0.36, sheen: 1, sheenRoughness: 0.3, clearcoat: 0.25, clearcoatRoughness: 0.4 });
    // The tongue is shaded like the lining it lies in (the scene's lights cast no shadows inside the skull).
    this.tongueU = { uColor: { value: new THREE.Color(0.5, 0.15, 0.13) }, uGlow: { value: new THREE.Color() }, uLevel: { value: 1 } };
    this.tongueMat = new THREE.ShaderMaterial({ vertexShader: PLAIN_VERT, fragmentShader: TONGUE_FRAG, uniforms: this.tongueU });
    this.gemMat = new THREE.MeshBasicMaterial({ toneMapped: false });
    this.dropMat = new THREE.MeshBasicMaterial({ toneMapped: false });
    this.buildBody();
    this.buildHead();
    this.buildEyes();
    this.buildCrown();
  }

  add(parent, geometry, material, cast = false) {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = cast && this.shadows; mesh.receiveShadow = this.shadows;
    parent.add(mesh);
    return mesh;
  }

  buildBody() {
    const q = this.quality, torso = charroTorso(q);
    this.embroidery = jacketEmbroidery(q);
    const e = this.embroidery;
    // Velvet: a soft sheen and a bright rim where the nap turns away, thread standing proud of it.
    this.velvet = skinMaterial(new THREE.MeshPhysicalMaterial({
      map: e.map, normalMap: e.normalMap, roughnessMap: e.surfaceMap, metalnessMap: e.surfaceMap, emissiveMap: e.emissiveMap,
      emissive: 0xffffff, emissiveIntensity: 0.1, roughness: 1, metalness: 1, sheen: 1, sheenRoughness: 0.5,
    }), { relief: 'smooth', scale: 110, bump: 0.0012, ao: { attribute: 'aAO', strength: 0.9, direct: 0.4 }, rim: { color: 0x8a5a9a, strength: 0.16, power: 2.6, smooth: true }, specularAA: true });
    this.torso = this.add(this.body, torso.geometry, this.velvet, true);
    this.neck = new THREE.InstancedMesh(vertebra(q), this.bone, 5);
    this.neck.castShadow = this.neck.receiveShadow = this.shadows; this.neck.frustumCulled = false;
    this.body.add(this.neck);
    this.bow = this.add(this.body, bowTie(q), this.satin, true);
    this.bow.position.set(0, 0.78, 0.4); this.bow.rotation.x = -0.2;
    // Silver conchos down each sleeve, seated on the painted botonadura.
    const spots = [];
    for (const s of [-1, 1]) for (let i = 0; i < 7; i++) { const y = 0.1 - i * 0.24; spots.push(onSurface(torso.sdf, s * (1.62 - (y - 0.3) * 0.053), y, 0.3, 0.002)); }
    this.conchos = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 12, 5, 0, TAU, 0, Math.PI / 2), this.silver, spots.length);
    spots.forEach((p, i) => this.conchos.setMatrixAt(i, _m.compose(_v.set(p[0], p[1], p[2]), _q.setFromUnitVectors(UP, new THREE.Vector3(p[3], p[4], p[5])), new THREE.Vector3(0.05, 0.026, 0.05))));
    this.torso.add(this.conchos);
    // The corazón, its gold rays and the light it throws on the shirt.
    this.core = new THREE.Group(); this.core.position.set(0, -0.14, CORE_Z); this.body.add(this.core);
    this.heartU = { uHot: { value: new THREE.Color() }, uDeep: { value: new THREE.Color() }, uShell: { value: new THREE.Color(1, 0.75, 0.4) }, uLevel: { value: 1 } };
    this.core.add(new THREE.Mesh(corazon(q), new THREE.ShaderMaterial({ vertexShader: PLAIN_VERT, fragmentShader: HEART_FRAG, uniforms: this.heartU })));
    const blade = new THREE.Shape(); blade.moveTo(-0.022, 0); blade.lineTo(0, 1); blade.lineTo(0.022, 0); blade.lineTo(0, -0.07);
    this.rays = new THREE.InstancedMesh(new THREE.ShapeGeometry(blade), this.gold, 18);
    this.rays.position.z = -0.035; this.rays.frustumCulled = false;
    this.rayTurn = Array.from({ length: 18 }, (_, i) => new THREE.Quaternion().setFromAxisAngle(FRONT, -(i / 18) * TAU));
    this.heartHalo = glowSprite(1.3, 2); this.heartHalo.position.z = -0.05;
    this.core.add(this.rays, this.heartHalo);
  }

  buildHead() {
    const q = this.quality, skull = skullHead(q), jaw = skullJaw(q);
    this.skullSdf = skull.sdf;
    this.frontZ = frontGrid([skull.geometry, jaw.geometry]);
    this.icing = faceIcing(this.frontZ, q);
    const i = this.icing;
    // Glazed sugar: a clear coat over fine grain, piped icing in relief, gold leaf, glitter, a cool
    // edge light and a little warmth through the thin rims of the sockets and the nose.
    this.sugar = skinMaterial(new THREE.MeshPhysicalMaterial({
      map: i.map, normalMap: i.normalMap, normalScale: new THREE.Vector2(0.9, 0.9), roughnessMap: i.surfaceMap, metalnessMap: i.surfaceMap, clearcoatMap: i.surfaceMap, emissiveMap: i.emissiveMap,
      emissive: 0xffffff, emissiveIntensity: 0.1, roughness: 1, metalness: 1, vertexColors: true,
      clearcoat: 0.7, clearcoatRoughness: 0.14, sheen: 0.3, sheenRoughness: 0.5, sheenColor: 0xffe6c8,
    }), {
      relief: 'smooth', scale: 60, bump: 0.003, ao: { attribute: 'aAO', strength: 1, direct: 0.45 },
      rim: { color: 0xa9c2ff, strength: 0.2, power: 3.5, smooth: true },
      translucency: { color: 0xffa878, strength: 0.3, power: 3, distortion: 0.35, ambient: 0, attribute: 'aThin', light: [0, 0.3, -1] },
      sparkle: { color: 0xfff2dc, strength: 0.45, scale: 150, density: 0.16, sharpness: 60 }, specularAA: true,
      // Hollows (the sockets, the nasal aperture, the creases at the gums) are matt: no highlights in the dark.
      extend(shader) {
        shader.fragmentShader = shader.fragmentShader.replace('#include <aomap_fragment>', `#include <aomap_fragment>
        {
          float hollow = smoothstep(0.3, 0.8, clamp(vSkinAO, 0.0, 1.0));
          reflectedLight.directSpecular *= hollow;
          #ifdef USE_CLEARCOAT
            clearcoatSpecularDirect *= hollow;
          #endif
        }`);
      },
      key: 'calavera-sugar',
    });
    this.add(this.head, skull.geometry, this.sugar, true);
    const rows = toothRows(q);
    this.add(this.head, rows.upper, this.enamel);
    this.add(this.head, rows.gold, this.gold);
    this.glint = glowSprite(0.24, 6); this.glint.position.set(...rows.goldAt); this.head.add(this.glint);
    this.jawPivot = new THREE.Group(); this.jawPivot.position.set(0, -0.16, 0.06); this.head.add(this.jawPivot);
    this.jaw = new THREE.Group(); this.jaw.position.set(0, 0.16, -0.06); this.jawPivot.add(this.jaw);
    this.add(this.jaw, jaw.geometry, this.sugar, true);
    this.add(this.jaw, rows.lower, this.enamel);
    this.tongue = this.add(this.jaw, tongue(q), this.tongueMat);

    // The mouth (core/mouth.js): its rim runs along the inner faces of both tooth rows from last
    // molar to last molar, so the whole gap between the rows opens onto the lining; the roof follows
    // the palate's vault, the floor rides the mandible above its bone, and the cheek walls run back
    // from the last molars inside the rami (which hide them from outside) to the throat.
    this.mouthMat = mouthMaterial({ cavity: true, preset: 'bone' });
    const X_LIP = 0.57, Z_THROAT = 0.1, Y_THROAT = -0.4;
    const lipZ = (x) => arch(x) - 0.05 - (0.045 * x * x) / (X_LIP * X_LIP);
    const half = (t) => X_LIP * (0.22 + 0.78 * Math.sin((Math.min(1, t / 0.3) * Math.PI) / 2));
    const gullet = (t) => { const k = Math.min(1, t / 0.25); return k * (2 - k); };
    const hit = (sdf, x, z, y0, y1, miss) => { const f = segmentHit(sdf, x, y0, z, x, y1, z, 48); return f === null ? miss : y0 + (y1 - y0) * f; };
    this.mouthCavity = new MouthCavity({
      rows: 14, cols: 20, sides: 6, bulge: 0.01, cheek: { curve: 0.1 }, material: this.mouthMat,
      follow: (t) => Math.min(1, t / 0.4),          // the throat belongs to the head: it must not swing back into the spine
      roof: (u, t, o) => {
        const x = u * half(t), z = Z_THROAT + (lipZ(x) - Z_THROAT) * t;
        const y = Math.max(-0.34, Math.min(Math.abs(x) < 0.34 ? -0.2 : -0.3, hit(skull.sdf, x, z, -0.6, 0, -0.3))) - 0.006;   // vaulted only under the palate
        o.x = x; o.y = Y_THROAT + (y - Y_THROAT) * gullet(t); o.z = z;
      },
      floor: (u, t, o) => {
        const x = u * half(t), z = Z_THROAT + (lipZ(x) - 0.012 - Z_THROAT) * t;
        const bed = -0.455 - 0.05 * Math.sin(Math.PI * Math.min(1, t * 1.05)) * (1 - 0.5 * (x / X_LIP) ** 2);
        const y = Math.min(-0.425, Math.max(bed, hit(jaw.sdf, x, z, -0.3, -0.9, -0.6) + 0.012));
        o.x = x; o.y = Y_THROAT + (y - Y_THROAT) * gullet(t); o.z = z;
      },
    });
    this.head.add(this.mouthCavity.mesh);
    const mu = this.mouthMat.uniforms;
    mu.uGlowFocus.value = 15; mu.uGapShade.value = 1; mu.uRibs.value = 24; mu.uRibGain.value = 0.3; mu.uSheen.value = 0.25; mu.uPalateLight.value = 0.3; mu.uFloorLight.value = 0.6; mu.uOutside.value = 0.8;
    this.keyIn = new THREE.Color(0.1, 0.05, 0.025);     // candlelight falling in between the teeth

    // Gems set into the icing; they answer the voice. [x, y, radius, role]
    const gems = [[0, 0.83, 0.034, 2], [0.22, 0.925, 0.02, 0], [0.44, 0.935, 0.017, 1], [0.635, -0.055, 0.022, 0], [0, 0.53, 0.019, 1], [0.83, 0.3, 0.02, 2], [0.3, -0.215, 0.014, 0]];
    this.gemRoles = [];
    const set = [];
    for (const [x, y, r, role] of gems) for (const s of x ? [-1, 1] : [1]) { set.push([onSurface(skull.sdf, s * x, y, this.frontZ(s * x, y) + 0.02, 0), r]); this.gemRoles.push(role); }
    this.gems = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 12, 5, 0, TAU, 0, Math.PI / 2), this.gemMat, set.length);
    set.forEach(([p, r], k) => this.gems.setMatrixAt(k, _m.compose(_v.set(p[0], p[1], p[2]), _q.setFromUnitVectors(UP, new THREE.Vector3(p[3], p[4], p[5])), new THREE.Vector3(r, r * 0.75, r))));
    this.head.add(this.gems);

    // Brows: icing strokes on small pivots over the brow ridge.
    const browGeo = eyebrow(q);
    this.brows = [-1, 1].map((s) => {
      const p = onSurface(skull.sdf, s * 0.4, 0.745, 0.61, 0.012), pivot = new THREE.Group();
      pivot.position.set(p[0], p[1], p[2]); pivot.scale.x = s; pivot.rotation.x = -0.3;
      this.head.add(pivot); this.add(pivot, browGeo, this.ink);
      return { pivot, side: s, y: p[1] };
    });

    // Earrings: a gold hoop with a drop, hung from the end of each cheekbone's arch.
    this.earrings = [-1, 1].map((s) => {
      const g = new THREE.Group(); g.position.set(s * 0.87, 0.02, -0.02); this.head.add(g);
      const hoop = this.add(g, new THREE.TorusGeometry(0.1, 0.013, 8, 32), this.gold); hoop.position.y = -0.11; hoop.scale.y = 1.25;
      const drop = new THREE.Mesh(new THREE.SphereGeometry(0.036, 12, 8), this.dropMat); drop.position.y = -0.285; drop.scale.y = 1.3; g.add(drop);
      return g;
    });
  }

  buildEyes() {
    const R = 0.44, upper = lidGeometry(R, true), lower = lidGeometry(R * 0.985, false), disc = new THREE.CircleGeometry(0.19, 32);
    this.eyes = [-1, 1].map((s) => {
      // The iris sits deep in the orbit and turns on a pivot behind it, so the gaze is a rotation and
      // nothing can slide past the rim; the lids hinge on a centre of their own, slanted with the rim.
      const eye = new THREE.Group(); eye.position.set(s * 0.39, 0.35, 0); this.head.add(eye);
      const ball = new THREE.Group(); ball.position.z = 0.33; eye.add(ball);
      const lids = new THREE.Group(); lids.position.set(-s * 0.085, 0, 0.128); lids.scale.x = s; eye.add(lids);
      const u = { uPetal: { value: new THREE.Color() }, uHeart: { value: new THREE.Color() }, uRing: { value: new THREE.Color() }, uLevel: { value: 1 }, uCatch: { value: 1 }, uTime: { value: 0 } };
      const iris = new THREE.Mesh(disc, new THREE.ShaderMaterial({ vertexShader: PLAIN_VERT, fragmentShader: IRIS_FRAG, uniforms: u, alphaToCoverage: true }));
      iris.position.z = 0.17; ball.add(iris);
      const ember = glowSprite(0.62, 3); ember.position.z = 0.42; eye.add(ember);
      const up = this.add(lids, upper, this.lid), low = this.add(lids, lower, this.lid);
      return { side: s, ball, u, ember, up, low };
    });
  }

  buildCrown() {
    // A wreath of cempasúchil and roses wrapped over the skull from temple to temple: a row of large
    // blooms along the hairline, smaller ones behind, leaves between. One instanced draw call.
    const field = new PetalField(900), sdf = this.skullSdf, centre = new THREE.Vector3(), axis = new THREE.Vector3(), lens = new THREE.Vector3(0, 0.2, 1).normalize();
    const place = (x, y, z, R, kind, role, lift, forward) => {
      const p = onSurface(sdf, x, y, z, 0);
      axis.set(p[3], p[4], p[5]);
      centre.set(p[0], p[1], p[2]).addScaledVector(axis, R * lift);
      field.flower(centre, axis.multiplyScalar(1 - forward).addScaledVector(lens, forward), R, kind, role, x * 3.1);
    };
    for (let i = 0; i < 8; i++) { const a = (i - 3.5) * 0.33; place(Math.sin(a) * 0.98, 0.34 + Math.cos(a) * 0.8, 0.44, 0.16, 'leaf', 'leaf', 0.05, 0.5); }
    for (let i = 0; i < 8; i++) { const a = (i - 3.5) * 0.36, odd = i % 2; place(Math.sin(a) * 0.95, 0.5 + Math.cos(a) * 0.8, -0.02 - Math.abs(a) * 0.05, odd ? 0.15 : 0.22, odd ? 'bud' : 'pompom', odd ? 'accent' : 'primary', 0.3, 0.25); }
    for (let i = 0; i < 9; i++) {
      const a = (i - 4) * 0.33, big = i % 2 === 0;
      place(Math.sin(a) * 0.98, 0.42 + Math.cos(a) * 0.8, 0.36 - Math.abs(a) * 0.1, i === 4 ? 0.31 : big ? 0.27 : 0.22, big ? 'marigold' : 'rose', big ? 'primary' : 'secondary', 0.3, 0.45);
    }
    this.wreath = field;
    const mesh = field.build();
    mesh.castShadow = mesh.receiveShadow = this.shadows;
    this.head.add(mesh);
    const specs = [];
    [[0.74, 0.6, -0.06, 1.55, 'secondary'], [0.83, 0.48, -0.22, 1.7, 'accent'], [0.88, 0.36, -0.38, 1.5, 'primary']].forEach(([x, y, z, length, role], i) => {
      for (const s of [-1, 1]) specs.push({ x: s * x, y, z, length, role, phase: i * 2.1 + s, side: s });
    });
    this.ribbons = new Ribbons(specs);
    this.ribbons.mesh.receiveShadow = this.shadows;
    this.head.add(this.ribbons.mesh);
  }

  setPalette(p) {
    const g = p.glow ?? 1, c = this.colors;
    for (const role of ['primary', 'secondary', 'accent']) c[role].set(p[role]).multiplyScalar(g);
    this.icing.update(p);
    const cloth = new THREE.Color(p.cloth || '#180d23'), hex = (col) => `#${col.getHexString()}`;
    this.embroidery.update({ ...p, extra: {
      velvet: hex(cloth.clone().offsetHSL(0, 0.08, 0.035)), velvetLight: hex(cloth.clone().offsetHSL(0, 0.1, 0.085)),
      satin: hex(cloth.clone().lerp(new THREE.Color(p.secondary), 0.2).offsetHSL(0, 0, 0.02)),
    } });
    this.velvet.sheenColor.set(p.secondary).multiplyScalar(0.22);
    this.velvet.userData.skin.rimColor.value.set(p.secondary).lerp(new THREE.Color(0x8fa6ff), 0.35);
    this.satin.color.set(p.secondary); this.satin.sheenColor.set(p.secondary).lerp(new THREE.Color(1, 1, 1), 0.5);
    this.wreath.setPalette(p); this.ribbons.setPalette(p);
    const roles = [c.primary, c.secondary, c.accent];
    this.gemRoles.forEach((role, k) => this.gems.setColorAt(k, roles[role]));
    this.gems.instanceColor.needsUpdate = true;
    for (const e of this.eyes) {
      e.u.uPetal.value.copy(c.primary).multiplyScalar(1.25);
      e.u.uHeart.value.copy(c.primary).lerp(new THREE.Color(1, 0.85, 0.4), 0.5).multiplyScalar(0.9);
      e.u.uRing.value.copy(c.accent).multiplyScalar(0.8);
    }
    this.heartU.uHot.value.copy(c.primary).lerp(new THREE.Color(1, 0.75, 0.45), 0.25).multiplyScalar(1.05);
    this.heartU.uDeep.value.copy(c.secondary).lerp(new THREE.Color(0.5, 0.02, 0.05), 0.5).multiplyScalar(0.55);
    // The lining: dry ivory at the teeth, falling off into a warm dark vault lit by an ember in the throat.
    const mu = this.mouthMat.uniforms;
    mu.uLip.value.setRGB(0.3, 0.2, 0.14); mu.uFlesh.value.setRGB(0.09, 0.035, 0.03); mu.uDeep.value.setRGB(0.022, 0.009, 0.012);
    mu.uPalate.value.setRGB(0.24, 0.12, 0.085);
    mu.uGlow.value.copy(c.primary).lerp(new THREE.Color(1, 0.45, 0.1), 0.5);
  }

  update(dt, t, a, p) {
    const k = p.kick, kf = k ? k.flash : a.beat, vox = k ? k.vox : 0, dim = p.dim, sp = this.springs, c = this.colors;
    const open = bound(p.mouth.open, 0, 1), wide = bound(p.mouth.wide, 0, 1), round = bound(p.mouth.round, 0, 1);
    const happy = bound(p.happy, 0, 1), sleep = bound(p.sleep, 0, 1), wake = bound(p.wake, 0, 1), awake = 1 - sleep;
    const sing = bound(p.sing ?? 0, 0, 1), effort = bound(p.effort ?? 0, 0, 1), brow = bound(p.brow ?? 0, -1, 1), smile = bound(p.smile ?? 0, 0, 1);
    const yaw = bound(p.yaw, -0.45, 0.45), pitch = bound(p.pitch, -0.25, 0.26), roll = bound(p.roll, -0.14, 0.14), nod = bound(p.nod, -1, 1);
    // Kicks are counted, so every one lands whatever the frame rate.
    const count = a.beatCount || 0;
    if (this._kicks !== -1 && count !== this._kicks && sleep < 0.5) { sp.bounce.kick(11); sp.shimmy.kick(count % 2 ? 8 : -8); sp.swing.kick(5); }
    this._kicks = count;
    const bounce = sp.bounce.update(dt), shimmy = sp.shimmy.update(dt), swing = sp.swing.update(dt);
    const lag = sp.trail.update(dt, yaw) - yaw;      // how far what hangs from the head trails its turn

    // Body: breath, a dip on every kick, shoulders rocking to alternate kicks, the chest swelling.
    this.body.position.y = bound(p.breathe, -1, 1) * 0.014 - bounce * 0.026;
    this.body.rotation.set(0, yaw * 0.16, shimmy * 0.018 - roll * 0.2);
    this.torso.scale.set(1 + bound(p.breath, 0, 1) * 0.01 + kf * 0.006, 1, 1 + bound(p.breath, 0, 1) * 0.02 + kf * 0.012);
    this.bow.scale.x = 1 + a.sub * 0.035; this.bow.rotation.z = Math.sin(t * 1.3) * 0.015 * awake - shimmy * 0.02;
    // Head: the Performer's pose, a nod, a lean into held notes.
    const hp = pitch + nod * 0.12 - vox * 0.05 * awake + effort * 0.03;
    this.head.rotation.set(hp, yaw * 0.84, roll, 'YXZ');
    this.head.position.y = HEAD_Y + bounce * 0.008;
    for (let i = 0; i < 5; i++) {
      const f = (i + 0.5) / 5;
      _q.setFromEuler(_e.set(hp * f * 0.7 + 0.1 * (1 - f), yaw * 0.84 * f, roll * f, 'YXZ'));
      this.neck.setMatrixAt(i, _m.compose(_v.set(-roll * f * 0.12, lerp(0.96, HEAD_Y - 0.34, f), lerp(-0.1, -0.09, f) + Math.sin(f * Math.PI) * 0.03), _q, _one));
    }
    this.neck.instanceMatrix.needsUpdate = true;

    // Jaw: hinged on perf.mouth.open (never more than that); between syllables it rests ajar, asleep it snores.
    const gape = Math.max(open, sing * 0.07, sleep * 0.05 * (0.5 + 0.5 * Math.sin(t * 1.1)));
    this.jawPivot.rotation.x = gape * 0.66 + round * 0.045;
    this.jawPivot.position.set(0, -0.16 - gape * 0.025, 0.06 + round * 0.012 - wide * 0.006);
    this.jawPivot.scale.x = 1 + wide * 0.045 - round * 0.07;
    this.jawPivot.updateMatrix(); this.jaw.updateMatrix();
    this.mouthCavity.update(this._jaw.multiplyMatrices(this.jawPivot.matrix, this.jaw.matrix));
    this.tongue.position.set(0, wide * 0.012 + open * 0.01, open * 0.02 - round * 0.035);
    this.tongue.scale.set(1 - round * 0.12 + wide * 0.06, 1 + round * 0.15, 1);
    const mu = this.mouthMat.uniforms;
    mu.uTime.value = t; mu.uOpen.value = gape; mu.uPower.value = (0.85 + gape * 0.3) * dim;
    mu.uGlowPower.value = (0.07 + gape * 0.2 + kf * 0.16 + vox * 0.08) * dim;
    mu.uKey.value.copy(this.keyIn).multiplyScalar((0.5 + gape) * dim);
    this.tongueU.uLevel.value = (0.55 + gape * 0.5 + kf * 0.2) * dim;
    this.tongueU.uGlow.value.copy(mu.uGlow.value).multiplyScalar(mu.uGlowPower.value * 2);

    // Eyes: the irises turn with perf.eye; the lids are arcs. Happy raises the lower lid over the iris
    // (a smile in the eyes), effort squeezes both, sleep leaves a slit with the ember behind it.
    const eo = bound(p.eyeOpen, 0, 1.3), opened = Math.pow(Math.min(1, eo), 0.8), ex = bound(p.eye ? p.eye.x : p.look.x, -1, 1), ey = bound(p.eye ? p.eye.y : p.look.y, -1, 1);
    const meet = lerp(-10, 2, happy), closing = 1 - opened;
    const upOpen = 37 + Math.max(0, eo - 1) * 20 - happy * 2 - effort * 8 + wake * 8 + brow * 3;
    const lowOpen = -40 + happy * 13 + effort * 10 + smile * 6;
    const lower = lerp(lowOpen, meet, closing), upper = lerp(upOpen, meet - 5 + sleep * 7, closing);
    const level = (0.34 + 0.1 * p.glow.mid + kf * 0.4 * dim + wake * 0.3) * (1 - sleep * 0.75);
    for (const e of this.eyes) {
      e.ball.rotation.set(ey * 0.22, ex * 0.3 - e.side * 0.03, 0);
      e.ball.scale.setScalar((1 + happy * 0.06 + wake * 0.3) * (1 - sleep * 0.45));
      e.up.rotation.x = -upper * RAD; e.low.rotation.x = -lower * RAD;
      e.u.uTime.value = t; e.u.uLevel.value = level; e.u.uCatch.value = awake;
      e.ember.material.color.copy(c.primary).multiplyScalar((0.07 + kf * 0.2 + wake * 0.4 + sleep * 0.06 * (1 + Math.sin(t * 7 + e.side))) * dim);
    }
    const lift = brow * 0.035 + wake * 0.05 + happy * 0.014 - sleep * 0.02 - effort * 0.012;
    const knit = Math.max(0, -brow) * 0.22 + effort * 0.14 - happy * 0.1 - Math.max(0, brow) * 0.06 + sleep * 0.08;
    for (const b of this.brows) { b.pivot.position.y = b.y + lift; b.pivot.rotation.z = b.side * knit; }

    // Light: icing, gems (the voice), thread, gold, the corazón (bass) and the wreath all answer the kick.
    this.sugar.emissiveIntensity = (0.1 + kf * 0.5 + vox * 0.16 + wake * 0.4) * dim;
    this.sugar.userData.skin.rim.value = 0.2 * (0.5 + 0.5 * dim);
    this.velvet.emissiveIntensity = (0.1 + (k ? k.at(t, 0.07) : kf) * 0.45 + wake * 0.3) * dim;
    this.gemMat.color.setScalar((0.5 + vox * 1.1 + a.high * 0.5 + kf * 0.6) * dim);
    this.dropMat.color.copy(c.secondary).multiplyScalar((0.5 + kf * 0.8) * dim);
    this.gold.emissiveIntensity = kf * 0.5 * dim; this.silver.emissiveIntensity = kf * 0.35 * dim;
    this.glint.material.color.setRGB(1, 0.8, 0.45).multiplyScalar(kf * kf * 0.45 * dim * awake);
    this.wreath.update(t, kf * 0.8 + wake * 1.2, (0.05 + kf * 0.3 + wake * 0.3) * dim);
    this.core.scale.setScalar(1 + a.bass * 0.08 + kf * 0.09); this.core.position.z = CORE_Z + a.sub * 0.05;
    this.heartU.uLevel.value = (0.16 + a.bass * 0.2 + kf * 0.42 + wake * 0.5) * dim;
    this.heartHalo.material.color.copy(c.primary).multiplyScalar((0.05 + kf * 0.16 + a.bass * 0.05) * dim);
    for (let i = 0; i < 18; i++) {
      const ang = (i / 18) * TAU, len = (i % 2 ? 0.17 : 0.27) * (1 + (k ? k.at(t, i * 0.012) : kf) * 0.5);
      this.rays.setMatrixAt(i, _m.compose(_v.set(Math.sin(ang) * 0.2, Math.cos(ang) * 0.2 - 0.02, 0), this.rayTurn[i], _one.set(1, len, 1)));
    }
    _one.set(1, 1, 1);
    this.rays.instanceMatrix.needsUpdate = true;

    // What hangs from the head trails behind its turns and swings on kicks.
    this.ribbons.uniforms.uTime.value = t;
    this.ribbons.uniforms.uSwing.value.set(lag * 1.6 - roll * 0.5, -Math.abs(lag) * 0.4 + swing * 0.04, 0.05 + kf * 0.04);
    for (const e of this.earrings) e.rotation.set(-hp * 0.8 + swing * 0.12, 0, -roll - lag * 1.2);
    this.head.getWorldPosition(this.headWorld).y += 0.45;
  }
}
