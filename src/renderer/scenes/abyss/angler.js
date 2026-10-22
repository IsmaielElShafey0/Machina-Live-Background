import * as THREE from 'three';
import { polygonize, surfacePoint, segmentHit, ellipsoid, roundCone, chain, sphere, smin, smax } from '../../core/sdf.js';
import { skinMaterial } from '../../core/skin.js';
import { KickEnvelope } from '../../core/glow.js';
import { mouthMaterial, MouthCavity } from '../../core/mouth.js';

// THE LURE, a hadal anglerfish sculpted from signed-distance fields: a vast head that is mostly
// mouth, an underbite of needle teeth, small glowing eyes under a warty brow, bioluminescent
// photophores, pulsing gill slits, and a fishing-rod lure whose lantern lights its own face.
// Hierarchy: group → body (breathing, belly, fins) → head (yaw/pitch/roll) → jawPivot, lure.
// Head-local frame: origin at the head center, +z forward, +y up.

const TAU = Math.PI * 2;
const GLOW_GAIN = 0.5;
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const damp = (a, b, lambda, dt) => a + (b - a) * (1 - Math.exp(-lambda * dt));

const HEAD_POS = new THREE.Vector3(0, 1.25, 0.05);
const JAW_PIVOT = [0, -0.22, -0.72];
const LIP_W = 1.3;
// Mouth line: corners droop (a permanent scowl); top-view outline is a broad front arc.
const lipY = (x) => -0.1 - 0.24 * Math.min(1, (x / LIP_W) ** 2);
const lipZ = (x) => 0.25 + 0.92 * Math.sqrt(Math.max(0, 1 - (x / LIP_W) ** 2));

const BASIC_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vPos;
  void main() {
    vUv = uv;
    vPos = position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

// Beady deep-sea eye: a black globe with a reflective glowing ring and a pupil that tracks the
// gaze; the tapetum flares on beats and on waking.
const EYE_FRAG = /* glsl */ `
  uniform vec3 uRing;
  uniform vec3 uCore;
  uniform vec2 uLook;
  uniform float uPower;
  varying vec3 vPos;
  void main() {
    vec3 n = normalize(vPos);
    vec2 p = n.xy - uLook * vec2(0.3, 0.22);
    float r = length(p);
    float ring = exp(-pow((r - 0.42) * 9.0, 2.0));
    float iris = smoothstep(0.62, 0.3, r);
    float pupil = smoothstep(0.2, 0.26, r);
    vec3 col = uRing * (ring * 1.6 + iris * 0.35) * pupil + uCore * exp(-r * r * 30.0) * 0.0;
    col += uRing * 0.08 * (1.0 - pupil);
    col *= step(0.0, n.z + 0.1);
    col += vec3(1.0) * smoothstep(0.08, 0.0, length(n.xy - vec2(-0.3, 0.34))) * 1.2;
    gl_FragColor = vec4(col * uPower, 1.0);
  }
`;

// The lantern bulb: a luminous core inside a membrane, with slow internal swirls.
const ESCA_FRAG = /* glsl */ `
  uniform vec3 uColor;
  uniform float uPower;
  uniform float uTime;
  varying vec3 vPos;
  void main() {
    vec3 n = normalize(vPos);
    float swirl = 0.5 + 0.5 * sin(n.y * 9.0 + sin(n.x * 7.0 + uTime) * 2.0 - uTime * 1.5);
    float core = pow(max(0.0, n.z), 2.0);
    vec3 col = uColor * (0.7 + swirl * 0.5) + mix(uColor, vec3(1.0), 0.6) * core * 0.8;
    gl_FragColor = vec4(col * uPower, 1.0);
  }
`;

export class Angler {
  constructor({ shadows = true } = {}) {
    this.group = new THREE.Group();
    this.body = new THREE.Group();
    this.group.add(this.body);
    this.palette = { primary: new THREE.Color(), secondary: new THREE.Color(), accent: new THREE.Color() };
    this.anim = { flare: 0, lureSway: 0 };
    this._tmp = new THREE.Object3D();
    this._col = new THREE.Color();

    this._materials();
    this._body();
    this._head();
    this._jaw();
    this._mouth();
    this._teeth();
    this._eyes();
    this._lure();
    this._photophores();
    this._gills();

    this.group.traverse((o) => {
      if (o.isMesh && !o.userData.noShadow && !o.material.isShaderMaterial && !o.material.isMeshBasicMaterial) {
        o.castShadow = shadows;
        o.receiveShadow = shadows;
      }
    });
  }

  // ------------------------------------------------------------------ materials

  _materials() {
    const skin = () => skinMaterial(new THREE.MeshPhysicalMaterial({
      color: 0x123036, roughness: 0.55, metalness: 0.04, clearcoat: 0.25, clearcoatRoughness: 0.55, vertexColors: true, envMapIntensity: 0.2,
    }), { relief: 'scales', scale: 15, bump: 0.3, rim: { strength: 0.2 } });
    this.mat = {
      skin: skin(),
      jaw: skin(),
      lid: skinMaterial(new THREE.MeshPhysicalMaterial({ color: 0x123036, roughness: 0.5, clearcoat: 0.5, envMapIntensity: 0.35 }), { relief: 'skin', scale: 14, bump: 0.6 }),
      tooth: new THREE.MeshPhysicalMaterial({ color: 0xcfeee6, roughness: 0.18, metalness: 0.0, clearcoat: 1, emissive: 0x000000, envMapIntensity: 0.8 }),
      stalk: skinMaterial(new THREE.MeshPhysicalMaterial({ color: 0x1d4a50, roughness: 0.45, clearcoat: 0.5, vertexColors: true, envMapIntensity: 0.4 }), { relief: 'skin', scale: 18, bump: 0.5, rim: { strength: 0.3 } }),
      glow: new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }),
      gill: new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }),
    };
    this.eyeMat = new THREE.ShaderMaterial({
      vertexShader: BASIC_VERT, fragmentShader: EYE_FRAG,
      uniforms: { uRing: { value: new THREE.Color() }, uCore: { value: new THREE.Color() }, uLook: { value: new THREE.Vector2() }, uPower: { value: 1 } },
    });
    this.escaMat = new THREE.ShaderMaterial({
      vertexShader: BASIC_VERT, fragmentShader: ESCA_FRAG,
      uniforms: { uColor: { value: new THREE.Color() }, uPower: { value: 1 }, uTime: { value: 0 } },
    });
    // Mouth interior: dusky flesh with bioluminescent dots, lit from the throat (core/mouth.js).
    this.mouthMat = mouthMaterial({ cavity: true });
    this.mat.tongue = new THREE.MeshPhysicalMaterial({ color: 0x3a1a26, roughness: 0.4, clearcoat: 0.8, clearcoatRoughness: 0.25, envMapIntensity: 0.4 });
  }

  mesh(parent, geo, mat, pos = [0, 0, 0], rot = [0, 0, 0], scale = null) {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(...pos);
    m.rotation.set(...rot);
    if (scale) m.scale.set(...scale);
    parent.add(m);
    return m;
  }

  // ------------------------------------------------------------------ body (below and behind the head)

  _body() {
    const belly = ellipsoid(0, -0.05, -1.15, 1.42, 1.28, 1.45);
    const flank = ellipsoid(1.0, -0.1, -1.3, 0.6, 0.9, 1.1);
    const tail = roundCone(0, 0.35, -1.6, 0, 0.6, -3.2, 0.9, 0.3);
    this.bodySdf = (x, y, z) => {
      const ax = Math.abs(x);
      let d = smin(belly(x, y, z), flank(ax, y, z), 0.4);
      return smin(d, tail(x, y, z), 0.5);
    };
    const geo = polygonize(this.bodySdf, {
      min: [-1.75, -1.25, -3.6], max: [1.75, 1.55, 0.55], cell: 0.055, ao: { dist: 0.3, strength: 1.0 },
      color: (x, y, z, nx, ny, nz, c) => { const k = ny < -0.3 ? 1.35 : 1; c.r = c.g = c.b = k; },
    });
    this.mesh(this.body, geo, this.mat.skin);
  }

  // ------------------------------------------------------------------ head

  _head() {
    const head = (this.head = new THREE.Group());
    head.position.copy(HEAD_POS);
    this.body.add(head);

    const skull = ellipsoid(0, 0.2, -0.35, 1.3, 0.92, 1.25);
    const dome = ellipsoid(0, 0.58, 0.05, 0.92, 0.52, 0.9);
    const muzzle = ellipsoid(0, 0.02, 0.5, 1.32, 0.42, 0.72);
    const cheek = ellipsoid(1.15, -0.1, -0.22, 0.46, 0.58, 0.78);
    const eyeBump = ellipsoid(0.6, 0.76, 0.58, 0.27, 0.23, 0.25);
    const socket = ellipsoid(0.62, 0.78, 0.78, 0.17, 0.15, 0.12);
    const brow = roundCone(0.3, 1.0, 0.62, 0.92, 0.98, 0.42, 0.07, 0.09);
    const mouthCut = (x, y, z) => Math.max(y - lipY(x), -(z + 0.62), Math.abs(x) - 1.55, -(y + 1.6));
    this.headSdf = (x, y, z) => {
      const ax = Math.abs(x);
      let d = smin(skull(x, y, z), dome(x, y, z), 0.3);
      d = smin(d, muzzle(x, y, z), 0.25);
      d = smin(d, cheek(ax, y, z), 0.3);
      d = smin(d, eyeBump(ax, y, z), 0.15);
      d = smin(d, brow(ax, y, z), 0.08);
      d = smax(d, -socket(ax, y, z), 0.04);
      d = smax(d, -mouthCut(x, y, z), 0.05);
      return d;
    };
    const geo = polygonize(this.headSdf, {
      min: [-1.72, -0.7, -1.7], max: [1.72, 1.3, 1.32], cell: 0.031, ao: { dist: 0.22, strength: 1.2 },
      color: (x, y, z, nx, ny, nz, c) => {
        // Lighter mottled crown, darker lips and palate.
        const palate = ny < -0.6 && y < 0.1 ? 0.3 : 1;
        const crown = 1 + Math.max(0, ny) * 0.35;
        c.r = c.g = c.b = palate * crown;
      },
    });
    this.mesh(head, geo, this.mat.skin);

    // Dermal spines along the brow and down the back of the skull.
    const spines = [];
    for (let i = 0; i < 4; i++) {
      const x = 0.42 + i * 0.16, y = 1.03 - i * 0.02, z = 0.58 - i * 0.07;
      spines.push(chain([[x, y, z], [x + 0.02, y + 0.12, z - 0.05], [x + 0.05, y + 0.2, z - 0.12]], [0.035, 0.02, 0.003], 5));
    }
    // Dorsal fin rays behind the lure: tallest first, raking back.
    for (let i = 0; i < 5; i++) {
      const z = -0.15 - i * 0.26, y = 1.1 - i * 0.07, h = 0.5 - i * 0.07;
      spines.push(chain([[0, y, z], [0, y + h * 0.6, z - 0.12], [0, y + h, z - 0.32]], [0.055, 0.035, 0.004], 6));
    }
    const spineGeo = polygonize((x, y, z) => {
      const ax = Math.abs(x);
      let d = 1e9;
      for (const s of spines) d = Math.min(d, s(ax, y, z));
      return d;
    }, { min: [-1.05, 0.85, -1.85], max: [1.05, 1.75, 0.7], cell: 0.018, ao: { dist: 0.06 } });
    this.mesh(head, spineGeo, this.mat.stalk);

    this.mouthAnchor = new THREE.Object3D();
    this.mouthAnchor.position.set(0, -0.3, 1.1);
    head.add(this.mouthAnchor);
  }

  _jaw() {
    const pivot = (this.jawPivot = new THREE.Group());
    pivot.position.set(...JAW_PIVOT);
    this.head.add(pivot);
    const jaw = (this.jaw = new THREE.Group());
    jaw.position.set(-JAW_PIVOT[0], -JAW_PIVOT[1], -JAW_PIVOT[2]);
    pivot.add(jaw);

    // The lower jaw is the widest part of the fish: a massive underbite.
    const main = ellipsoid(0, -0.6, 0.1, 1.5, 0.62, 1.22);
    const chin = ellipsoid(0, -0.38, 1.05, 1.12, 0.36, 0.45);
    const jowl = ellipsoid(1.25, -0.52, -0.25, 0.45, 0.48, 0.62);
    const trough = ellipsoid(0, -0.18, 0.2, 1.14, 0.32, 0.98);
    this.jawSdf = (x, y, z) => {
      const ax = Math.abs(x);
      let d = smin(main(x, y, z), chin(x, y, z), 0.25);
      d = smin(d, jowl(ax, y, z), 0.25);
      d = smax(d, y - (lipY(x) - 0.006), 0.03);
      d = smax(d, -trough(x, y, z), 0.05);
      return d;
    };
    const geo = polygonize(this.jawSdf, {
      min: [-1.78, -1.3, -1.0], max: [1.78, -0.05, 1.55], cell: 0.031, ao: { dist: 0.18 },
      color: (x, y, z, nx, ny, nz, c) => { const k = ny > 0.5 && y > -0.5 ? 0.25 : ny < -0.5 ? 1.3 : 1; c.r = c.g = c.b = k; },
    });
    this.mesh(jaw, geo, this.mat.jaw);
  }

  // Sealed mouth interior (core/mouth.js). The rim runs along the real lip edge of the head, the
  // roof lines the palate, the floor lines the jaw's trough, the cheek walls close
  // the corners, and the gullet narrows to a throat that stays in front of the body, so the body's
  // skin can never show at the back of the mouth.
  _mouth() {
    const front = (sdf, x, y) => { const f = segmentHit(sdf, x, y, 1.8, x, y, -0.8); return f === null ? 0.3 : 1.8 - 2.6 * f; };
    const top = (sdf, x, z) => { const f = segmentHit(sdf, x, 0.1, z, x, -1.2, z); return f === null ? -0.3 : 0.1 - 1.3 * f; };
    const H = HEAD_POS, body = (x, y, z) => this.bodySdf(x + H.x, y + H.y, z + H.z);
    const Z_THROAT = -0.3, Y_THROAT = -0.2, W = LIP_W - 0.06;
    // Full lip width for most of the depth, narrowing into the gullet at the back.
    const halfWidth = (t) => W * (0.08 + 0.92 * Math.sin(Math.min(1, t / 0.5) * Math.PI / 2));
    const gullet = (t) => { const k = Math.min(1, t / 0.3); return k * (2 - k); };
    this.cavity = new MouthCavity({
      rows: 18, cols: 22, sides: 6, bulge: 0.12, material: this.mouthMat,
      roof: (u, t, o) => {
        const x = u * halfWidth(t), z = Z_THROAT + (front(this.headSdf, x, lipY(x) + 0.012) - 0.02 - Z_THROAT) * t;
        o.x = x; o.y = Y_THROAT + (lipY(x) - 0.004 - Y_THROAT) * gullet(t); o.z = z;
      },
      // The floor's front edge stops under the upper lip: the underbite's rim in front of it is lip,
      // and with the jaw shut no lining shows between the lips.
      floor: (u, t, o) => {
        const x = u * halfWidth(t) * 0.9, z = Z_THROAT + (front(this.headSdf, x, lipY(x) + 0.012) - 0.04 - Z_THROAT) * t;
        let y = top(this.jawSdf, x, z) + 0.004;
        while (body(x, y, z) < 0.06 && y < Y_THROAT) y += 0.01;
        o.x = x; o.y = Y_THROAT + (y - Y_THROAT) * gullet(t); o.z = z;
      },
      // The back of the floor belongs to the throat, not the jaw.
      follow: (t) => { const k = Math.min(1, Math.max(0, (t - 0.2) / 0.45)); return k * k * (3 - 2 * k); },
    });
    this.bag = this.cavity.mesh;
    this.head.add(this.bag);
    this._jawMatrix = new THREE.Matrix4();
    // A small bioluminescent glow deep in the throat.
    this.throatMat = new THREE.ShaderMaterial({
      vertexShader: BASIC_VERT, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      fragmentShader: `uniform vec3 uColor; varying vec2 vUv; void main() { float r = length(vUv - 0.5) * 2.0; gl_FragColor = vec4(uColor * exp(-r * r * 5.0) * (1.0 - smoothstep(0.8, 1.0, r)), 1.0); }`,
      uniforms: { uColor: { value: new THREE.Color() } },
    });
    this.throat = this.mesh(this.head, new THREE.PlaneGeometry(0.5, 0.5), this.throatMat, [0, -0.22, 0.2]);
    this.throat.userData.noShadow = true;
    this.throat.visible = false;   // the throat light is part of the mouth shader now
  }

  // Needle teeth: long lower fangs (the underbite shows them even when closed), shorter upper ones.
  _teeth() {
    const g = new THREE.ConeGeometry(1, 1, 7, 5).translate(0, 0.5, 0);
    const pos = g.attributes.position;
    for (let i = 0; i < pos.count; i++) { const y = pos.getY(i); pos.setZ(i, pos.getZ(i) - y * y * 0.35); }
    g.computeVertexNormals();
    const place = (parent, n, radius, zOff, up, lenFn) => {
      const mesh = new THREE.InstancedMesh(g, this.mat.tooth, n);
      for (let i = 0; i < n; i++) {
        const th = 0.12 * Math.PI + (i / (n - 1)) * 0.76 * Math.PI;
        const x = radius * Math.cos(th);
        const z = zOff + (lipZ(x * LIP_W / radius) - 0.25) * (radius / LIP_W) + 0.25 - 0.06;
        const len = lenFn(i, th);
        this._tmp.position.set(x, lipY(x) + (up ? -0.03 : 0.03), z);
        // Point along the jaw normal, raked back toward the throat and in toward the center.
        this._tmp.rotation.set(up ? -0.35 : Math.PI + 0.3, 0, (up ? 1 : -1) * Math.cos(th) * 0.35, 'YXZ');
        this._tmp.rotation.y = -Math.cos(th) * 0.6;
        this._tmp.scale.set(0.02 + len * 0.06, len, 0.02 + len * 0.06);
        this._tmp.updateMatrix();
        mesh.setMatrixAt(i, this._tmp.matrix);
      }
      mesh.userData.noShadow = true;
      parent.add(mesh);
      return mesh;
    };
    place(this.jaw, 16, 1.14, 0.29, true, (i, th) => 0.17 + 0.17 * Math.abs(Math.sin(i * 1.9)) + 0.08 * Math.sin(th));
    place(this.head, 14, 1.06, 0.0, false, (i) => 0.1 + 0.08 * Math.abs(Math.sin(i * 2.3)));
  }

  // ------------------------------------------------------------------ eyes

  _eyes() {
    this.eyes = [];
    const lidGeo = new THREE.SphereGeometry(0.15, 28, 14, 0, TAU, 0, Math.PI / 2);
    for (const side of [-1, 1]) {
      const e = new THREE.Group();
      e.position.set(side * 0.62, 0.78, 0.76);
      e.rotation.set(0.05, side * 0.38, 0);
      this.head.add(e);
      this.mesh(e, new THREE.SphereGeometry(0.135, 32, 20), this.eyeMat).userData.noShadow = true;
      const upper = new THREE.Group();
      e.add(upper);
      this.mesh(upper, lidGeo, this.mat.lid);
      const lower = new THREE.Group();
      e.add(lower);
      this.mesh(lower, lidGeo, this.mat.lid, [0, 0, 0], [Math.PI, 0, 0], [1, 0.9, 1]);
      this.eyes.push({ group: e, upper, lower, side });
    }
  }

  // ------------------------------------------------------------------ lure (illicium + esca)

  _lure() {
    const lure = (this.lure = new THREE.Group());
    lure.position.set(0, 1.0, 0.0);
    this.head.add(lure);
    const rod = chain([[0, 0.0, 0.0], [0, 0.5, 0.25], [0, 0.66, 0.78], [0, 0.46, 1.26], [0, 0.18, 1.46]], [0.07, 0.05, 0.035, 0.026, 0.02], 16, 0.02);
    const geo = polygonize(rod, { min: [-0.12, -0.1, -0.15], max: [0.12, 0.8, 1.6], cell: 0.013, ao: { dist: 0.04 } });
    this.mesh(lure, geo, this.mat.stalk);
    const bulb = (this.bulb = new THREE.Group());
    bulb.position.set(0, 0.08, 1.5);
    lure.add(bulb);
    this.esca = this.mesh(bulb, new THREE.SphereGeometry(0.085, 32, 20), this.escaMat);
    this.esca.userData.noShadow = true;
    this.escaHalo = this.mesh(bulb, new THREE.SphereGeometry(0.15, 24, 16), new THREE.MeshBasicMaterial({
      color: 0xffffff, transparent: true, opacity: 0.12, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
    }));
    this.escaHalo.userData.noShadow = true;
    // Trailing filaments under the bulb.
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * TAU + 0.4;
      const pts = [[Math.cos(a) * 0.04, -0.06, Math.sin(a) * 0.04], [Math.cos(a) * 0.07, -0.15, Math.sin(a) * 0.07], [Math.cos(a) * 0.05, -0.24 - i * 0.02, Math.sin(a) * 0.05]];
      const c = new THREE.CatmullRomCurve3(pts.map((q) => new THREE.Vector3(...q)));
      this.mesh(bulb, new THREE.TubeGeometry(c, 12, 0.006, 5, false), this.mat.glow).userData.noShadow = true;
    }
    this.lantern = new THREE.PointLight(0xffd68a, 4, 5, 2);
    this.lantern.position.set(0, 0.05, 0.12);
    bulb.add(this.lantern);
  }

  // ------------------------------------------------------------------ bioluminescence

  _photophores() {
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const spots = [];
    const tryAdd = (sdf, bounds, n, accept, sizeFn) => {
      for (let i = 0, tries = 0; i < n && tries < n * 30; tries++) {
        const p = surfacePoint(sdf, bounds[0] + rnd() * (bounds[3] - bounds[0]), bounds[1] + rnd() * (bounds[4] - bounds[1]), bounds[2] + rnd() * (bounds[5] - bounds[2]));
        if (!p || !accept(p)) continue;
        spots.push([p.x + p.nx * 0.01, p.y + p.ny * 0.01, p.z + p.nz * 0.01, sizeFn(), rnd()]);
        i++;
      }
    };
    const away = (p, cx, cy, cz, r) => Math.hypot(Math.abs(p.x) - cx, p.y - cy, p.z - cz) > r;
    tryAdd(this.headSdf, [-1.6, -0.3, -0.6, 1.6, 1.25, 1.3], 90,
      (p) => p.nz > 0.05 && p.y > lipY(p.x) + 0.12 && away(p, 0.62, 0.78, 0.78, 0.26), () => 0.01 + rnd() ** 3 * 0.02);
    // Two curved constellations across the cheeks.
    for (const side of [-1, 1]) for (let row = 0; row < 2; row++) for (let i = 0; i < 12; i++) {
      const t = i / 11;
      const p = surfacePoint(this.headSdf, side * (0.25 + t * 1.05), 0.42 - row * 0.16 - t * t * 0.3, 1.2);
      if (p) spots.push([p.x + p.nx * 0.01, p.y + p.ny * 0.01, p.z + p.nz * 0.01, 0.016 + row * 0.004, 0.2 + t * 0.6]);
    }
    this.headSpots = spots.length;
    this.spotData = spots;
    const mesh = (this.spots = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 6, 4), this.mat.glow, spots.length));
    for (let i = 0; i < spots.length; i++) {
      const s = spots[i];
      this._tmp.position.set(s[0], s[1], s[2]);
      this._tmp.rotation.set(0, 0, 0);
      this._tmp.scale.setScalar(s[3]);
      this._tmp.updateMatrix();
      mesh.setMatrixAt(i, this._tmp.matrix);
      mesh.setColorAt(i, this._col.setRGB(1, 1, 1));
    }
    mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    mesh.userData.noShadow = true;
    this.head.add(mesh);

    // A lateral line of lights along the flank and belly.
    const body = [];
    seed = 99;
    for (let i = 0, tries = 0; i < 70 && tries < 4000; tries++) {
      const side = rnd() < 0.5 ? -1 : 1;
      const p = surfacePoint(this.bodySdf, side * (0.4 + rnd() * 1.2), -1.2 + rnd() * 1.8, 0.1 + rnd() * 0.4);
      if (!p || p.nz < 0.1) continue;
      body.push([p.x + p.nx * 0.012, p.y + p.ny * 0.012, p.z + p.nz * 0.012, 0.012 + rnd() ** 2 * 0.02, rnd()]);
      i++;
    }
    this.bodySpotData = body;
    const bm = (this.bodySpots = new THREE.InstancedMesh(mesh.geometry, this.mat.glow, body.length));
    for (let i = 0; i < body.length; i++) {
      const s = body[i];
      this._tmp.position.set(s[0], s[1], s[2]);
      this._tmp.scale.setScalar(s[3]);
      this._tmp.updateMatrix();
      bm.setMatrixAt(i, this._tmp.matrix);
      bm.setColorAt(i, this._col.setRGB(1, 1, 1));
    }
    bm.instanceColor.setUsage(THREE.DynamicDrawUsage);
    bm.userData.noShadow = true;
    this.body.add(bm);
  }

  // Three glowing gill slits on each cheek, laid on the sculpted surface; they pump with the sub.
  _gills() {
    this.gills = [];
    for (const side of [-1, 1]) for (let i = 0; i < 3; i++) {
      const pts = [];
      for (let k = 0; k <= 8; k++) {
        const t = k / 8;
        const p = surfacePoint(this.headSdf, side * (1.25 + i * 0.06), 0.32 - t * 0.62, -0.02 - i * 0.16 - t * 0.12);
        if (p) pts.push(new THREE.Vector3(p.x + p.nx * 0.006, p.y + p.ny * 0.006, p.z + p.nz * 0.006));
      }
      if (pts.length < 4) continue;
      const m = this.mesh(this.head, new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 24, 0.014, 5, false), this.mat.gill);
      m.userData.noShadow = true;
      this.gills.push(m);
    }
  }

  // ------------------------------------------------------------------ palette + animation

  setPalette(p) {
    const glow = p.glow ?? 1;
    for (const k of ['primary', 'secondary', 'accent']) this.palette[k].set(p[k]).multiplyScalar(glow);
    const skin = new THREE.Color(p.skin);
    for (const m of [this.mat.skin, this.mat.jaw, this.mat.lid]) m.color.copy(skin);
    this.mat.stalk.color.set(p.lip);
    for (const m of [this.mat.skin, this.mat.jaw, this.mat.stalk]) m.userData.skin.rimColor.value.copy(this.palette.primary).multiplyScalar(0.5);
    this.mat.tooth.emissive.copy(this.palette.primary).multiplyScalar(0.06);
    this.eyeMat.uniforms.uRing.value.copy(this.palette.primary);
    this.eyeMat.uniforms.uCore.value.copy(this.palette.accent);
    this.escaMat.uniforms.uColor.value.copy(this.palette.accent);
    this.escaHalo.material.color.copy(this.palette.accent);
    this.mat.glow.color.copy(this.palette.accent).multiplyScalar(0.8);
    this.lantern.color.copy(this.palette.accent);
    const mu = this.mouthMat.uniforms;
    mu.uGlow.value.copy(this.palette.primary); mu.uGlowFocus.value = 16;
    mu.uLip.value.setRGB(0.24, 0.1, 0.14); mu.uFlesh.value.setRGB(0.14, 0.06, 0.09); mu.uDeep.value.setRGB(0.003, 0.003, 0.006);
    this.mat.tongue.color.setRGB(0.2, 0.08, 0.12);
  }

  update(dt, t, audio, perf) {
    const a = this.anim;
    const dim = perf.dim;
    // Kick envelope (core/glow.js): photophores, eyes, gills, lantern and rim surge together.
    const kick = (this.kick ??= new KickEnvelope(3.6)).update(dt, t, audio, perf);
    a.flare = kick.flash;

    this.body.position.y = perf.breathe * 0.025 - audio.beat * 0.016;
    this.body.scale.set(1 + audio.sub * 0.012, 1, 1 + audio.sub * 0.02);
    this.head.rotation.set(perf.pitch * 0.8 + perf.nod * 0.1, perf.yaw * 0.75, perf.roll * 0.8, 'YXZ');

    // Jaw drops on each syllable; wide stretches it, round narrows it.
    const open = clamp01(perf.mouth.open);
    const angle = Math.pow(open, 0.85) * 0.5;
    const width = 1 + perf.mouth.wide * 0.08 - perf.mouth.round * 0.12;
    this.jawPivot.rotation.x = angle;
    this.jaw.scale.x = width;
    this.jaw.updateMatrix();
    this.jawPivot.updateMatrix();
    this.cavity.update(this._jawMatrix.multiplyMatrices(this.jawPivot.matrix, this.jaw.matrix));
    this.mouthMat.uniforms.uPower.value = (0.8 + open * 0.3) * dim;
    this.mouthMat.uniforms.uGlowPower.value = (0.03 + open * 0.06 + a.flare * 0.2) * dim;
    this.mouthMat.uniforms.uSpots.value = (0.5 + a.flare * 1.2) * dim;
    this.mouthMat.uniforms.uTime.value = t;
    this.throat.scale.setScalar(0.4 + open * 0.8);
    this.throat.position.y = -0.12 - open * 0.25;

    // Eyes: lids (blink, sleep), a happy squint, gaze, and a tapetum flash on beats / waking.
    const lid = clamp01(perf.eyeOpen);
    for (const e of this.eyes) {
      e.upper.rotation.x = 0.55 - 1.45 * lid;
      e.lower.rotation.x = 0.4 + 0.3 * lid - perf.happy * 0.4;
    }
    this.eyeMat.uniforms.uLook.value.set(perf.look.x, -perf.look.y);
    this.eyeMat.uniforms.uPower.value = (0.9 + a.flare * 0.9 + perf.wake * 2.5) * (1 - perf.sleep * 0.7) * GLOW_GAIN * 2;

    // Lure: sways on a slow spring, dips with the nod; the lantern swells with the voice.
    a.lureSway = damp(a.lureSway, perf.nod * 0.12 + audio.beat * 0.05, 4, dt);
    this.lure.rotation.set(Math.sin(t * 0.9) * 0.03 - a.lureSway, 0, Math.sin(t * 1.4) * 0.06 - perf.roll * 0.4);
    this.bulb.rotation.z = Math.sin(t * 2.1) * 0.12;
    const lantern = (0.7 + audio.voice * 0.6 + audio.bass * 0.3 + a.flare * 0.6 + perf.wake * 1.5) * (1 - perf.sleep * 0.85);
    this.escaMat.uniforms.uPower.value = lantern * GLOW_GAIN * 1.5;
    this.escaMat.uniforms.uTime.value = t;
    this.esca.scale.setScalar(1 + audio.sub * 0.12 + a.flare * 0.06);
    this.escaHalo.scale.setScalar(1 + audio.bass * 0.5 + a.flare * 0.3);
    this.escaHalo.material.opacity = (0.02 + audio.bass * 0.04 + a.flare * 0.09) * dim;
    this.lantern.intensity = (1.6 + audio.voice * 1.8 + audio.bass * 0.8 + a.flare * 2.5 + perf.wake * 5) * (1 - perf.sleep * 0.9);

    // Photophores ripple across the head; beats light them all.
    const prim = this.palette.primary, sec = this.palette.secondary;
    for (let i = 0; i < this.spotData.length; i++) {
      const s = this.spotData[i];
      const ripple = 0.5 + 0.5 * Math.sin(s[0] * 5 + s[1] * 7 - t * 3.2);
      this._col.copy(prim).lerp(sec, s[4] * 0.6).multiplyScalar((0.3 + ripple * 0.7 + a.flare * 1.5) * dim * GLOW_GAIN * 1.8);
      this.spots.setColorAt(i, this._col);
    }
    this.spots.instanceColor.needsUpdate = true;
    for (let i = 0; i < this.bodySpotData.length; i++) {
      const s = this.bodySpotData[i];
      const ripple = 0.5 + 0.5 * Math.sin(s[1] * 6 - t * 2.6 + s[4] * 3);
      this._col.copy(prim).lerp(sec, s[4] * 0.7).multiplyScalar((0.25 + ripple * 0.5 + a.flare * 1.2) * dim * GLOW_GAIN * 1.6);
      this.bodySpots.setColorAt(i, this._col);
    }
    this.bodySpots.instanceColor.needsUpdate = true;
    this.mat.gill.color.copy(prim).multiplyScalar((0.35 + audio.sub * 1.0 + a.flare * 1.2) * dim * GLOW_GAIN * 2);
    this.throatMat.uniforms.uColor.value.copy(prim).multiplyScalar((0.25 + open * 0.6 + a.flare * 0.3) * dim);
    for (const m of [this.mat.skin, this.mat.jaw, this.mat.stalk]) m.userData.skin.rim.value = (0.12 + audio.mid * 0.15 + a.flare * 0.12) * dim;
    this.group.updateMatrixWorld(true);
  }
}
