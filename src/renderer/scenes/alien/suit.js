import * as THREE from 'three';
import { mergeStatic } from '../../core/geometry.js';

// VOX-9's living exo-suit: uninterrupted swept shells, capillary inlays and a
// sternum resonator. All ornament is generated geometry; nothing is downloaded.
const TAU = Math.PI * 2;

function mesh(parent, geometry, material, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(geometry, material);
  m.position.set(x, y, z);
  parent.add(m);
  return m;
}

function tube(parent, points, material, radius = 0.012, segments = 28) {
  const curve = new THREE.CatmullRomCurve3(points.map(p => new THREE.Vector3(...p)));
  return mesh(parent, new THREE.TubeGeometry(curve, segments, radius, 5, false), material);
}

function shell(shape, depth = 0.10, bevel = 0.045) {
  const g = new THREE.ExtrudeGeometry(shape, {
    depth, steps: 1, bevelEnabled: true, bevelSegments: 3,
    bevelSize: bevel, bevelThickness: bevel, curveSegments: 16,
  });
  // Shape the extruded shell into a softly convex, continuous ceramic surface.
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i);
    p.setZ(i, p.getZ(i) + 0.09 * Math.sin(x * 1.45) - 0.035 * y * y);
  }
  g.computeVertexNormals();
  return g;
}

function sweptShape(points) {
  const shape = new THREE.Shape();
  shape.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < points.length; i += 3) {
    shape.bezierCurveTo(...points[i], ...points[i + 1], ...points[i + 2]);
  }
  shape.closePath();
  return shape;
}

function mergeTubes(geos) {
  let count = 0;
  for (const g of geos) count += g.attributes.position.count;
  const pos = new Float32Array(count * 3), idx = [];
  let o = 0;
  for (const g of geos) {
    pos.set(g.attributes.position.array, o * 3);
    for (let i = 0; i < g.index.count; i++) idx.push(g.index.array[i] + o);
    o += g.attributes.position.count;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setIndex(idx);
  return geo;
}

export class Suit {
  constructor({ shadows = true } = {}) {
    this.group = new THREE.Group();
    this.emitters = [];
    this._sideGroups = [];
    this.palette = {
      primary: new THREE.Color(), secondary: new THREE.Color(), accent: new THREE.Color(),
    };
    this._dummy = new THREE.Object3D();
    this._color = new THREE.Color();
    this._neckParts = [];
    this._neckDelta = new THREE.Matrix4();
    this._neckPoint = new THREE.Vector3();
    this._neckNormal = new THREE.Vector3();
    this._neckRotation = new THREE.Quaternion();
    this._neckBlend = new THREE.Quaternion();
    this.mat = {
      shell: new THREE.MeshPhysicalMaterial({
        color: 0x13313a, metalness: 0.38, roughness: 0.35,
        clearcoat: 0.6, clearcoatRoughness: 0.28, iridescence: 0.24,
        iridescenceIOR: 1.38, iridescenceThicknessRange: [180, 420],
      }),
      inset: new THREE.MeshPhysicalMaterial({
        color: 0x091e25, metalness: 0.36, roughness: 0.37,
        clearcoat: 0.5, clearcoatRoughness: 0.3,
      }),
      edge: new THREE.MeshStandardMaterial({ color: 0x48616a, metalness: 0.76, roughness: 0.3 }),
      soft: new THREE.MeshStandardMaterial({ color: 0x040c11, metalness: 0.15, roughness: 0.58 }),
      skin: new THREE.MeshPhysicalMaterial({
        color: 0x387c7c, metalness: 0.12, roughness: 0.4,
        clearcoat: 0.65, clearcoatRoughness: 0.25, iridescence: 0.3,
        iridescenceThicknessRange: [150, 420],
      }),
      crystal: new THREE.MeshPhysicalMaterial({
        color: 0x35bba2, metalness: 0.27, roughness: 0.23,
        clearcoat: 0.7, clearcoatRoughness: 0.2, emissive: 0x2ac5a9,
        emissiveIntensity: 0.18, iridescence: 0.4, flatShading: true,
        iridescenceThicknessRange: [80, 460],
      }),
      trim: new THREE.MeshBasicMaterial({ color: 0x66ffee, toneMapped: false }),
      glyph: new THREE.MeshBasicMaterial({ color: 0xee3399, toneMapped: false }),
      nerve: new THREE.MeshBasicMaterial({ color: 0x558877, toneMapped: false }),
      core: new THREE.MeshBasicMaterial({ color: 0xddffef, toneMapped: false }),
    };
    this._buildTorso();
    this._buildNeck();
    this._buildResonator();
    this._buildFrill();
    this.group.traverse(o => {
      if (!o.isMesh || o.material.isMeshBasicMaterial) return;
      o.castShadow = shadows;
      o.receiveShadow = shadows;
    });
    // Gill flaps are instanced and the two crystal parts remain transformable.
    // Keep reflected shell groups as roots: baking a negative determinant into
    // merged vertices would invert front-face winding on one shoulder.
    mergeStatic(this.group, [this.resonator, this.frill, ...this._sideGroups], new Set([this.crystal, this.coreSeed, this.frillMembrane, this.frillRibs, ...this._neckParts.map(p => p.mesh)]));
    this.setPalette({ primary: '#50ffe4', secondary: '#e359bc', accent: '#bcffe2', skin: '#438f90' });
  }

  _buildTorso() {
    const g = this.group, m = this.mat;
    const torso = mesh(g, new THREE.SphereGeometry(1, 36, 24), m.soft, 0, -0.69, -0.13);
    torso.scale.set(1.68, 1.43, 0.60);

    const pectoral = sweptShape([
      [0.18, 0.58], [0.57, 0.92], [1.10, 0.95], [1.65, 0.64],
      [1.84, 0.21], [1.58, -0.77], [1.23, -1.40],
      [0.82, -1.54], [0.41, -1.47], [0.22, -1.33],
      [0.40, -0.77], [0.48, -0.10], [0.18, 0.58],
    ]);
    const shoulder = sweptShape([
      [0.77, 0.89], [1.22, 1.15], [1.99, 0.95], [2.31, 0.50],
      [2.48, 0.16], [2.28, -0.80], [1.90, -1.30],
      [1.89, -0.63], [1.66, 0.04], [1.27, 0.29],
      [1.03, 0.44], [0.83, 0.66], [0.77, 0.89],
    ]);
    const collar = sweptShape([
      [0.25, 0.48], [0.54, 0.70], [0.62, 1.26], [0.57, 1.60],
      [0.91, 1.35], [0.86, 1.02], [1.17, 0.84],
      [1.52, 0.70], [1.80, 0.64], [1.98, 0.42],
      [1.41, 0.56], [0.72, 0.37], [0.25, 0.48],
    ]);
    const pectoralGeo = shell(pectoral, 0.10, 0.035);
    const shoulderGeo = shell(shoulder, 0.18, 0.055);
    const collarGeo = shell(collar, 0.15, 0.035);

    for (const side of [-1, 1]) {
      const sideGroup = new THREE.Group();
      sideGroup.scale.x = side;
      g.add(sideGroup);
      this._sideGroups.push(sideGroup);
      mesh(sideGroup, pectoralGeo, m.shell, 0, 0, 0.35);
      mesh(sideGroup, shoulderGeo, m.inset, 0, 0, 0.08);
      mesh(sideGroup, collarGeo, m.shell, 0, 0, 0.14);
      // Two long chitin ridges establish the shoulder silhouette without boxes.
      tube(sideGroup, [[0.70,1.06,0.26],[1.18,1.04,0.29],[1.82,0.83,0.36],[2.25,0.47,0.34],[2.23,-0.11,0.28]], m.edge, 0.028, 40);
      tube(sideGroup, [[1.60,0.54,0.48],[1.97,0.16,0.43],[2.08,-0.44,0.29],[1.91,-1.17,0.17]], m.shell, 0.085, 36);
      tube(sideGroup, [[0.55,1.52,0.34],[0.59,1.16,0.40],[0.49,0.82,0.42],[0.29,0.57,0.48]], m.edge, 0.024, 26);
      tube(sideGroup, [[0.60,1.39,0.38],[0.65,1.07,0.40],[0.56,0.79,0.47],[0.38,0.58,0.49]], m.trim, 0.009, 24);
      tube(sideGroup, [[0.86,0.90,0.43],[1.26,0.91,0.45],[1.74,0.72,0.48],[2.12,0.46,0.47]], m.trim, 0.011, 34);

      // Scalloped overlapping costal ridges: each flows inward to the resonator.
      for (let k = 0; k < 4; k++) {
        const y = 0.37 - k * 0.27;
        const x = 1.63 - k * 0.06;
        const points = [[x,y-0.22,0.48],[1.21,y-0.10,0.58],[0.75,y-0.05,0.58],[0.35,y-0.20,0.52]];
        tube(sideGroup, points, m.inset, 0.058 - k * 0.003, 28);
        tube(sideGroup, points.map(p => [p[0],p[1]+0.014,p[2]+0.052]), k === 0 ? m.trim : m.edge, k === 0 ? 0.010 : 0.015, 28);
      }
      // Alien glyphs are deliberate small discontinuous strokes inlaid on the plates.
      for (let k = 0; k < 7; k++) {
        const x = 0.77 + k * 0.155;
        const y = 0.67 - (x - 0.96) ** 2 * 0.38;
        const z = 0.535 + 0.018 * Math.sin(x * 1.7);
        tube(sideGroup, [[x-0.02,y+0.03,z],[x,y+0.07,z],[x+0.025,y+0.027,z],[x+0.025,y-0.013,z]], m.glyph, 0.0065, 6);
        if (k % 2 === 0) tube(sideGroup, [[x-0.035,y-0.013,z],[x-0.005,y-0.035,z],[x+0.035,y-0.013,z]], m.glyph, 0.0065, 4);
      }
      for (let k = 0; k < 5; k++) {
        const y = -0.39 - k * 0.16;
        tube(sideGroup, [[0.65,y+0.032,0.572],[0.61,y,0.59],[0.65,y-0.032,0.576]], m.glyph, 0.007, 5);
        tube(sideGroup, [[0.70,y,0.576],[0.75,y,0.572]], m.nerve, 0.007, 3);
      }
      const anchor = new THREE.Object3D();
      anchor.position.set(side * 1.98, 0.65, 0.31);
      g.add(anchor);
      this.emitters.push(anchor);
    }
    // A central tendon continues beneath the resonator to the lower frame edge.
    tube(g, [[0,0.60,0.48],[0,0.10,0.50],[0,-0.8,0.49],[0,-1.75,0.38]], m.inset, 0.13, 32);
    for (const s of [-1,1]) tube(g, [[s*0.12,-0.51,0.61],[s*0.17,-0.88,0.57],[s*0.16,-1.36,0.50]], m.trim, 0.009, 24);
  }

  _buildNeck() {
    const g = this.group, m = this.mat;
    // One continuous neck, from the torso socket to inside the skull. Dense longitudinal
    // rings allow the throat to bend smoothly without separating its base from the suit.
    const profile = [];
    for (let i = 0; i <= 28; i++) {
      const t = i / 28, y = 0.66 + t * 1.25;
      const radius = 0.232 + 0.14 * Math.exp(-t * 7) + 0.034 * Math.pow(t, 4);
      profile.push(new THREE.Vector2(radius, y));
    }
    const neck = mesh(g, new THREE.LatheGeometry(profile, 40), m.skin, 0, 0, -0.055);
    neck.scale.z = 0.93;
    const parts = [neck];
    // Subdermal filaments, deliberately narrower than the neck silhouette.
    for (const s of [-1,1]) {
      parts.push(tube(g, [[s*0.14,0.85,0.23],[s*0.12,1.10,0.18],[s*0.10,1.38,0.16],[s*0.14,1.75,0.17]], m.nerve, 0.009, 28));
      parts.push(tube(g, [[s*0.26,0.84,0.13],[s*0.18,1.09,0.17],[s*0.17,1.42,0.16],[s*0.22,1.73,0.11]], m.inset, 0.024, 28));
    }
    for (const part of parts) {
      part.updateMatrix();
      part.geometry.applyMatrix4(part.matrix);
      part.position.set(0, 0, 0); part.rotation.set(0, 0, 0); part.scale.set(1, 1, 1);
      const pos = part.geometry.attributes.position, normal = part.geometry.attributes.normal;
      pos.setUsage(THREE.DynamicDrawUsage); normal.setUsage(THREE.DynamicDrawUsage);
      part.frustumCulled = false;
      this._neckParts.push({ mesh: part, rest: pos.array.slice(), normals: normal.array.slice() });
    }
    // Gill beds stay dark; luminous slit edges and opercula flare with bass.
    this.gills = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 12, 6), m.skin, 12);
    this.slits = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 12, 6), m.glyph, 12);
    this.gills.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.slits.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    g.add(this.gills, this.slits);
    this._gillPose(0);
  }

  _gillPose(bass) {
    const d = this._dummy;
    for (let i = 0; i < 12; i++) {
      const s = i < 6 ? -1 : 1, row = i % 6;
      const y = 1.04 + row * 0.105;
      const x = s * (0.204 + 0.02 * Math.abs(row - 3) / 3);
      d.position.set(x, y, 0.12);
      d.rotation.set(0, s * -0.42, s * 0.22);
      d.scale.set(0.061 + bass * 0.014, 0.012 + bass * 0.012, 0.102);
      d.updateMatrix();
      this._deformGill(d, this.slits, i);
      d.position.x += s * (0.014 + bass * 0.022);
      d.position.y += 0.020 + bass * 0.009;
      d.position.z += 0.009;
      d.rotation.z += s * bass * 0.23;
      d.scale.set(0.073, 0.017, 0.108);
      d.updateMatrix();
      this._deformGill(d, this.gills, i);
    }
    this.gills.instanceMatrix.needsUpdate = true;
    this.slits.instanceMatrix.needsUpdate = true;
  }

  bindHead(head) {
    this.head = head;
    head.updateMatrix();
    this._headBindInverse = head.matrix.clone().invert();
  }

  neckWeight(y) {
    const t = THREE.MathUtils.clamp((y - 0.82) / 0.84, 0, 1);
    return t * t * (3 - 2 * t);
  }

  // The same deformation is used for skin, luminous filaments and every gill attachment.
  deformNeckPoint(x, y, z, out) {
    const w = this.neckWeight(y), e = this._neckDelta.elements;
    return out.set(x + (e[0]*x + e[4]*y + e[8]*z + e[12] - x)*w,
      y + (e[1]*x + e[5]*y + e[9]*z + e[13] - y)*w,
      z + (e[2]*x + e[6]*y + e[10]*z + e[14] - z)*w);
  }

  _deformGill(dummy, instanced, index) {
    // Work on the instance matrix so the second (operculum) pose still starts in rest space.
    const w = this.neckWeight(dummy.position.y);
    this.deformNeckPoint(dummy.position.x, dummy.position.y, dummy.position.z, this._neckPoint);
    this._neckBlend.identity().slerp(this._neckRotation, w).multiply(dummy.quaternion);
    dummy.matrix.compose(this._neckPoint, this._neckBlend, dummy.scale);
    instanced.setMatrixAt(index, dummy.matrix);
  }

  _updateNeck() {
    if (!this.head) return;
    this.head.updateMatrix();
    this._neckDelta.multiplyMatrices(this.head.matrix, this._headBindInverse);
    this._neckRotation.copy(this.head.quaternion);
    for (const { mesh, rest, normals } of this._neckParts) {
      const p = mesh.geometry.attributes.position, n = mesh.geometry.attributes.normal;
      for (let i = 0; i < p.count; i++) {
        const k = i * 3, w = this.neckWeight(rest[k + 1]);
        this.deformNeckPoint(rest[k], rest[k + 1], rest[k + 2], this._neckPoint);
        p.setXYZ(i, this._neckPoint.x, this._neckPoint.y, this._neckPoint.z);
        this._neckNormal.fromArray(normals, k).applyQuaternion(this._neckRotation);
        this._neckNormal.set(normals[k] + (this._neckNormal.x - normals[k])*w,
          normals[k+1] + (this._neckNormal.y - normals[k+1])*w,
          normals[k+2] + (this._neckNormal.z - normals[k+2])*w).normalize();
        n.setXYZ(i, this._neckNormal.x, this._neckNormal.y, this._neckNormal.z);
      }
      p.needsUpdate = true; n.needsUpdate = true;
    }
  }

  _buildResonator() {
    const m = this.mat;
    this.resonator = new THREE.Group();
    this.resonator.position.set(0, 0.08, 0.64);
    this.group.add(this.resonator);
    const cradle = mesh(this.resonator, new THREE.SphereGeometry(1, 24, 16), m.inset, 0, 0, -0.09);
    cradle.scale.set(0.36, 0.67, 0.10);
    // A pointed stone held in a bifurcating biological cradle, not a circular reactor.
    for (const s of [-1,1]) {
      tube(this.resonator, [[0,0.65,-0.035],[s*0.25,0.25,0.02],[s*0.31,-0.11,0.04],[0,-0.63,0.00]], m.edge, 0.024, 32);
      tube(this.resonator, [[s*0.05,0.47,0.06],[s*0.19,0.16,0.13],[s*0.21,-0.08,0.13],[s*0.025,-0.47,0.06]], m.glyph, 0.010, 28);
    }
    this.crystal = mesh(this.resonator, new THREE.IcosahedronGeometry(1, 0), m.crystal);
    this.crystal.scale.set(0.21, 0.49, 0.16);
    this.crystal.rotation.y = 0.27;
    this.coreSeed = mesh(this.resonator, new THREE.OctahedronGeometry(1, 0), m.core, 0, 0, 0.149);
    this.coreSeed.scale.set(0.026, 0.26, 0.024);
    // Three tiny axis marks give the organ an engineered resonance harness.
    for (let i = 0; i < 3; i++) {
      const y = 0.16 - i * 0.16;
      for (const s of [-1,1]) tube(this.resonator, [[s*0.25,y,0.10],[s*0.19,y,0.18],[s*0.15,y-0.025,0.18]], m.edge, 0.013, 5);
    }
  }

  // A translucent frill of membrane fans out behind the neck, ribbed with luminous spines that
  // light from the root to the tips on each kick, and flare open a little with the bass.
  _buildFrill() {
    this.frill = new THREE.Group();
    this.frill.position.set(0, 1.12, -0.42);
    this.group.add(this.frill);
    const fins = 11, spread = 2.85;
    const ribPts = [], memPos = [], memUv = [], memIdx = [];
    const ribs = [];
    for (let i = 0; i < fins; i++) {
      const u = i / (fins - 1) * 2 - 1, a = u * spread * 0.5;
      const len = 1.6 + 0.35 * u * u;
      const pts = [];
      for (let k = 0; k <= 12; k++) {
        const t = k / 12, r = len * t;
        const bend = Math.sin(t * Math.PI * 0.5) * 0.12;
        pts.push(new THREE.Vector3(Math.sin(a) * r * (1 + bend), Math.cos(a) * r * (0.92) + 0.05, -0.18 * t * t - 0.04 * Math.abs(u) * t));
      }
      ribs.push(pts);
    }
    // Membrane: strips between neighbouring ribs, scalloped between the tips.
    let v = 0;
    for (let i = 0; i < fins - 1; i++) {
      const A = ribs[i], B = ribs[i + 1];
      for (let k = 0; k <= 12; k++) {
        const t = k / 12, sag = 1 - 0.28 * t * t;
        for (const [P, side] of [[A, 0], [B, 1]]) {
          const q = P[k], mid = A[k].clone().add(B[k]).multiplyScalar(0.5);
          const p = mid.clone().lerp(q, 1).lerp(mid, 0);
          const w = side ? 1 : 0;
          const e = q.clone().lerp(mid.clone().multiplyScalar(sag), 0);
          memPos.push(e.x * (t > 0.85 ? 1 : 1), e.y * (1 - 0.0), e.z);
          memUv.push((i + w) / (fins - 1), t);
        }
        if (k) { const b = v + k * 2; memIdx.push(b - 2, b - 1, b, b - 1, b + 1, b); }
      }
      v += 26;
    }
    const mg = new THREE.BufferGeometry();
    mg.setAttribute('position', new THREE.Float32BufferAttribute(memPos, 3));
    mg.setAttribute('uv', new THREE.Float32BufferAttribute(memUv, 2));
    mg.setIndex(memIdx);
    this.frillU = { uA: { value: this.palette.primary }, uB: { value: this.palette.secondary }, uPower: { value: 1 }, uFlash: { value: 0 }, uTime: { value: 0 } };
    this.frillMembrane = mesh(this.frill, mg, new THREE.ShaderMaterial({
      uniforms: this.frillU, transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, toneMapped: false,
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `uniform vec3 uA, uB; uniform float uPower, uFlash, uTime; varying vec2 vUv;
        void main(){
          float seg = fract(vUv.x * 10.0), edge = pow(abs(seg - 0.5) * 2.0, 6.0);
          float tipCut = smoothstep(1.0, 0.86, vUv.y + (1.0 - edge) * 0.0 + 0.12 * sin(seg * 3.14159));
          float veins = pow(0.5 + 0.5 * sin(vUv.y * 40.0 - uTime * 2.0 + vUv.x * 9.0), 14.0) * 0.4;
          float wave = smoothstep(0.12, 0.0, abs(vUv.y - fract(uTime * 0.35))) * 0.25;
          vec3 c = mix(uA * 0.85, uB, smoothstep(0.55, 1.0, vUv.y) * 0.55) * (0.07 + edge * 0.3 + veins * 0.16 + wave * 0.3 + uFlash * 0.45 * (1.0 - vUv.y * 0.6)) * tipCut;
          c *= smoothstep(0.0, 0.12, vUv.y);
          gl_FragColor = vec4(c * uPower, 1.0);
        }`,
    }));
    this.frillMembrane.frustumCulled = false;
    // Spines: tapered tubes along each rib, glowing.
    const tubes = ribs.map((pts) => new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 20, 0.014, 5, false));
    const tc = [];
    for (const g of tubes) { const n = g.attributes.position.count; for (let i = 0; i < n; i++) tc.push(Math.floor(i / 6) / 20); }
    const merged = mergeTubes(tubes);
    merged.setAttribute('aT', new THREE.Float32BufferAttribute(tc, 1));
    this.frillRibU = { uA: { value: this.palette.primary }, uB: { value: this.palette.accent }, uPower: { value: 1 }, uFront: { value: 0 } };
    this.frillRibs = mesh(this.frill, merged, new THREE.ShaderMaterial({
      uniforms: this.frillRibU, toneMapped: false,
      vertexShader: 'attribute float aT; varying float vT; void main(){ vT = aT; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `uniform vec3 uA, uB; uniform float uPower, uFront; varying float vT;
        void main(){
          float pulse = exp(-pow((vT - uFront) * 6.0, 2.0));
          vec3 c = mix(uA * 0.35, uB, pulse) * (0.45 + pulse * 1.6) * (1.0 - vT * 0.45);
          gl_FragColor = vec4(c * uPower, 1.0);
        }`,
    }));
    this.frillRibs.frustumCulled = false;
  }

  setPalette(p) {
    const gain = p.glow ?? 1;
    this.palette.primary.set(p.primary).multiplyScalar(gain);
    this.palette.secondary.set(p.secondary).multiplyScalar(gain);
    this.palette.accent.set(p.accent).multiplyScalar(gain);
    this.mat.skin.color.set(p.skin ?? '#438f90');
    // Broad ceramic planes carry the palette's neutral petrol tint; neon
    // remains confined to the inlays so form survives in the dark chamber.
    this.mat.shell.color.set(p.shell ?? '#142c31').multiplyScalar(2.7).addScalar(0.040);
    this.mat.inset.color.set(p.shell ?? '#142c31').multiplyScalar(1.2).addScalar(0.016);
    this.mat.edge.color.set(p.primary).multiplyScalar(0.18).addScalar(0.13);
    this.mat.crystal.color.set(p.primary).multiplyScalar(0.56).lerp(this._color.set(p.accent), 0.065);
    this.mat.crystal.emissive.copy(this.palette.primary);
  }

  update(dt, t, audio, perf) {
    this._updateNeck();
    const p = this.palette, m = this.mat, dim = perf.dim;
    m.trim.color.copy(p.primary).multiplyScalar(0.72 * perf.glow.trim);
    // Kick (shared envelope from index.js) and voice: glyphs and nerves surge, the gem blazes.
    const f = this.kick?.flash ?? audio.beat, v = this.kick?.vox ?? 0;
    m.glyph.color.copy(p.secondary).multiplyScalar((0.48 + f * 1.3 + perf.wake) * dim);
    m.trim.color.copy(p.primary).multiplyScalar(0.72 * perf.glow.trim + f * 0.9 * dim);
    m.nerve.color.copy(p.primary).multiplyScalar((0.20 + audio.bass * 0.3 + f * 0.7 + perf.breathe * 0.025) * dim);
    m.core.color.copy(p.primary).lerp(p.accent, 0.22).multiplyScalar((0.40 + audio.sub * 0.40 + f * 0.9 + v * 0.5 + perf.wake * 0.55) * dim);
    // Preserve reflected facet contrast. The core bus already includes dim;
    // the baseline and sub contribution receive it explicitly as well.
    m.crystal.emissiveIntensity = (0.045 + audio.sub * 0.05 + f * 0.35 + v * 0.2) * dim + perf.glow.core * 0.10;
    const pump = 1 + audio.sub * 0.13 + audio.beat * 0.025;
    this.crystal.scale.set(0.21 * pump, 0.49 * (1 + audio.sub * 0.04), 0.16 * pump);
    this.coreSeed.scale.set(0.026 * pump, 0.26 * (1 + audio.sub * 0.13), 0.024);
    this.resonator.position.z = 0.64 + audio.sub * 0.022;
    this._gillPose(audio.bass * perf.awake);
    // Frill: opens a little with the bass, spines light root to tip after each kick.
    if (this.frill) {
      const open = 1 + audio.bass * 0.06 * perf.awake - perf.sleep * 0.12;
      this.frill.scale.set(open, 1 + audio.sub * 0.03, 1);
      this.frill.rotation.x = -0.12 + perf.sleep * 0.15;
      this.frillU.uPower.value = dim; this.frillU.uFlash.value = f; this.frillU.uTime.value = t;
      const since = this.kick ? t - this.kick._t[0] : 9;
      this.frillRibU.uFront.value = since < 0 ? 9 : since * 2.2;
      this.frillRibU.uPower.value = (0.9 + v * 0.4) * dim;
    }
  }
}
