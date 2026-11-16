import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { skinMaterial } from '../../core/skin.js';
import { Spring } from '../../core/glow.js';
import { lameMaps, hairMaps, LAME_COLUMNS } from './maps.js';

// The armour: laced lames (kebiki-odoshi as a material, not as geometry), a ribbed kabuto with a
// peak that shades the face, a crescent maedate, keratin horns in gilt ferrules, fukigaeshi, a
// flared shikoro, o-sode that wrap the shoulders, and long white hair built from strand cards with
// an anisotropic sheen. Only the shoulders, the mon, the tassels and the hair move.
const TAU = Math.PI * 2;

function mesh(parent, geometry, material, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(geometry, material);
  m.position.set(x, y, z);
  parent.add(m);
  return m;
}

function cord(parent, points, material, radius = 0.012, segments = 18) {
  const curve = new THREE.CatmullRomCurve3(points.map(p => new THREE.Vector3(...p)));
  const m = mesh(parent, new THREE.TubeGeometry(curve, segments, radius, 6, false), material);
  // Thin cords and beads cast imperceptible shadows; skipping them keeps the shadow pass small.
  m.userData.noShadow = true;
  return m;
}

// A bowed bar with a small chamfer: solid lacquer plates and gilt edge strips.
function band(width, height, thickness, bow = 0.12, rise = 0.02) {
  const outline = [];
  for (let i = 0; i <= 12; i++) { const u = i / 12 * 2 - 1; outline.push([u * width / 2, height / 2 + rise * u * u]); }
  for (let i = 12; i >= 0; i--) { const u = i / 12 * 2 - 1; outline.push([u * width / 2, -height / 2 + rise * u * u]); }
  const shape = new THREE.Shape(outline.map(([x, y]) => new THREE.Vector2(x, y)));
  const bevel = Math.min(height * 0.2, 0.009);
  const g = new THREE.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: true, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 1, curveSegments: 1 });
  g.translate(0, 0, -thickness / 2);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) { const u = p.getX(i) / (width / 2); p.setZ(i, p.getZ(i) + bow * (1 - u * u)); }
  g.computeVertexNormals();
  return g;
}

// Cross-section of a lame from its upper edge down: tucked under the row above, swelling, flaring
// out over the row below, then turned under. [v, how far it stands out]
const LAME_PROFILE = [[0, -0.014], [0.26, 0.004], [0.7, 0.014], [1, 0.03], [1, 0.004]];

function grid(rows, segs, point, cols) {
  const pos = [], uv = [], idx = [];
  for (let r = 0; r < rows.length; r++) for (let i = 0; i <= segs; i++) {
    const [v, out] = rows[r];
    point(i / segs, v, out, r === rows.length - 1, pos);
    uv.push(i / segs * cols / LAME_COLUMNS, 1 - v);
    if (r && i) { const b = r * (segs + 1) + i, a = b - segs - 1; idx.push(a - 1, b - 1, b, a - 1, b, a); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

// One laced lame of a bowed plate (cuirass, sode). `cols` is its number of braid columns.
export function lameGeometry(width, height, bow, rise, cols, segs = 22) {
  return grid(LAME_PROFILE, segs, (s, v, out, under, pos) => {
    const u = s * 2 - 1;
    pos.push(u * width / 2, height * (0.5 - v) + rise * u * u - (under ? 0.012 : 0), bow * (1 - u * u) + out);
  }, cols);
}

// One laced lame wrapped round an axis (throat guard, neck guard), flaring by `flare` toward its
// lower edge. Angles are measured from +z toward +x.
export function arcLameGeometry(radius, flare, height, start, length, cols, segs = 36) {
  return grid(LAME_PROFILE, segs, (s, v, out, under, pos) => {
    const a = start + length * s, r = radius + flare * v + out;
    pos.push(Math.sin(a) * r, height * (0.5 - v) - (under ? 0.012 : 0), Math.cos(a) * r);
  }, cols);
}

// A ribbon of hair along a curve: three vertices across with a slight cup, root-to-tip uv.y, a
// per-card phase for the sway and the strand direction for the anisotropic highlight.
function cardGeometry(points, width, facing, { steps = 14, phase = 0.5, tone = 1, cup = 0.2 } = {}) {
  const curve = new THREE.CatmullRomCurve3(points.map(p => new THREE.Vector3(...p)));
  const pos = [], uv = [], col = [], ph = [], tan = [], idx = [];
  const t = new THREE.Vector3(), across = new THREE.Vector3(), nrm = new THREE.Vector3();
  for (let j = 0; j <= steps; j++) {
    const v = j / steps, p = curve.getPoint(v);
    curve.getTangent(v, t);
    across.crossVectors(t, facing).normalize();
    nrm.crossVectors(across, t).normalize();
    const w = width * (0.8 + 0.2 * Math.sin(v * Math.PI));
    const shade = tone * (0.4 + 0.6 * THREE.MathUtils.smoothstep(v, 0.0, 0.22));
    for (let k = -1; k <= 1; k++) {
      const out = k === 0 ? cup * w : 0;
      pos.push(p.x + across.x * w * k * 0.5 + nrm.x * out, p.y + across.y * w * k * 0.5 + nrm.y * out, p.z + across.z * w * k * 0.5 + nrm.z * out);
      uv.push((k + 1) / 2, v); col.push(shade, shade, shade); ph.push(phase); tan.push(t.x, t.y, t.z);
    }
    if (j < steps) { const a = j * 3; idx.push(a, a + 1, a + 3, a + 1, a + 4, a + 3, a + 1, a + 2, a + 4, a + 2, a + 5, a + 4); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('aPhase', new THREE.Float32BufferAttribute(ph, 1));
  g.setAttribute('aTan', new THREE.Float32BufferAttribute(tan, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

// The long flow of the hair on one side: where lock `u` (0 at the temple … 1 behind the ear) runs.
function hairPath(side, u, { len = 1.64, bend = 0, drift = 0, spread = 0, tip = 0, lift = 0 } = {}) {
  const x0 = side * (0.66 + 0.26 * u), y0 = 0.52 - 0.10 * u, z0 = 0.22 - 0.55 * u + lift;
  return [
    [x0, y0, z0],
    [x0 + side * (0.13 + 0.12 * u + bend), y0 - len * 0.22, z0 + 0.10],
    [x0 + side * (0.27 + 0.20 * u + bend + drift * 0.35), y0 - len * 0.48, z0 + 0.25 + spread],
    [x0 + side * (0.27 + 0.18 * u + drift), y0 - len * 0.76, z0 + 0.38 + spread],
    [x0 + side * (0.20 + 0.10 * u + tip + drift * 1.6), y0 - len, z0 + 0.45],
  ];
}

function hairGeometry(side, fx) {
  let n = side > 0 ? 7 : 19;
  const rnd = () => ((n = (n * 16807) % 2147483647) / 2147483647);
  const facing = (u) => new THREE.Vector3(side * (0.4 + 0.45 * u), 0.05, 0.92 - 0.55 * u).normalize();
  const parts = [];
  // Broad, darker under-sheets carry the volume.
  for (let i = 0; i < 8; i++) {
    const u = i / 7;
    parts.push(cardGeometry(hairPath(side, u, { len: 1.6 + 0.2 * Math.sin(i * 2.3) - u * 0.08, bend: 0.06 * Math.sin(i * 1.7), lift: -0.035 }),
      0.21 + 0.05 * rnd(), facing(u), { phase: u * 0.9 + 0.03, tone: 0.5 + 0.12 * rnd(), cup: 0.12 }));
  }
  // The visible sheets, in families that share a flow.
  const mid = fx > 1 ? 22 : 13;
  for (let i = 0; i < mid; i++) {
    const family = i % 11, u = family / 10 + (rnd() - 0.5) * 0.05, r = rnd();
    parts.push(cardGeometry(hairPath(side, Math.max(0, Math.min(1, u)), {
      len: 1.66 + 0.22 * Math.sin(family * 2.3) - u * 0.08 + (r - 0.5) * 0.24, bend: 0.07 * Math.sin(family * 1.7),
      drift: (rnd() - 0.5) * 0.06, spread: (rnd() - 0.5) * 0.07, tip: 0.12 * Math.sin(family * 1.2), lift: 0.012 + rnd() * 0.02,
    }), 0.1 + 0.06 * rnd(), facing(u), { phase: family / 11 + (rnd() - 0.5) * 0.05, tone: 0.82 + 0.18 * rnd() }));
  }
  // Loose strands that leave the mass.
  const fly = fx > 1 ? 9 : fx > 0 ? 4 : 0;
  for (let i = 0; i < fly; i++) {
    const u = rnd();
    parts.push(cardGeometry(hairPath(side, u, { len: 1.5 + rnd() * 0.45, bend: 0.05 * (rnd() - 0.5), drift: 0.07 + rnd() * 0.07, spread: 0.04, tip: 0.1, lift: 0.045 }),
      0.035 + 0.03 * rnd(), facing(u), { phase: rnd(), tone: 1, cup: 0.3 }));
  }
  // Two locks in front of the temple frame the face and hide the edge of the mask.
  for (let i = 0; i < 2; i++) {
    const x0 = side * (0.70 + i * 0.05), z0 = 0.44 - i * 0.07, len = 1.02 + i * 0.3;
    parts.push(cardGeometry([[x0, 0.56, z0], [x0 + side * 0.07, 0.56 - len * 0.3, z0 + 0.13], [x0 + side * 0.10, 0.56 - len * 0.65, z0 + 0.2], [x0 + side * (0.06 + i * 0.06), 0.56 - len, z0 + 0.22]],
      0.085, new THREE.Vector3(side * 0.55, 0, 0.83).normalize(), { phase: 0.2 + i * 0.3, tone: 0.95, steps: 12 }));
  }
  const merged = mergeGeometries(parts);
  for (const part of parts) part.dispose();
  return merged;
}

// Hair shading: three's diffuse light plus two Kajiya-Kay lobes (the warm key and the moon behind),
// shifted strand by strand, a back-lit rim, and a vertex stage that sways the lengths, throws
// them on a kick and lets them hang back against a turn of the head.
function hairMaterial(uniforms, { map = null, quality = null, color = 0xe6eaee } = {}) {
  const m = new THREE.MeshStandardMaterial({ color, roughness: 0.78, metalness: 0, envMapIntensity: 0.25, vertexColors: true, side: THREE.DoubleSide,
    map, alphaTest: map ? 0.3 : 0, alphaToCoverage: !!map && (quality?.msaa ?? 0) > 0 });
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute float aPhase; attribute vec3 aTan;
        uniform float uTime, uSway, uGust, uLag;
        varying vec2 vHairUv; varying vec3 vHairT;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vHairUv = uv; float ht = uv.y * uv.y;
        float la = -uLag * ht, lc = cos(la), ls = sin(la);
        transformed.xz = mat2(lc, -ls, ls, lc) * transformed.xz;
        transformed.x += (sin(uTime * 1.1 + aPhase * 6.28 + uv.y * 3.0) * 0.05 * uSway + uGust * 0.09 * sin(aPhase * 9.0 + 1.0)) * ht;
        transformed.z += (sin(uTime * 0.83 + aPhase * 9.1 + uv.y * 2.2) * 0.04 * uSway + uGust * 0.07) * ht;
        transformed.y += sin(uTime * 0.6 + aPhase * 3.0) * 0.01 * ht * uSway;
        vHairT = normalize(normalMatrix * aTan);`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec2 vHairUv; varying vec3 vHairT;
        uniform vec3 uHairKey, uHairRim, uHairKeyCol, uHairRimCol; uniform float uHairSpec;`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        {
          #ifdef USE_MAP
            float strand = sampledDiffuseColor.r;
          #else
            float strand = 0.8;
          #endif
          vec3 hT = normalize(vHairT), hV = normalize(vViewPosition);
          vec3 hTs = normalize(hT + normal * ((strand - 0.8) * 0.9 - 0.1));
          vec3 hLk = normalize((viewMatrix * vec4(uHairKey, 0.0)).xyz), hLr = normalize((viewMatrix * vec4(uHairRim, 0.0)).xyz);
          float t1 = dot(hTs, normalize(hLk + hV)), t2 = dot(hTs, normalize(hLr + hV));
          float sin1 = sqrt(max(0.0, 1.0 - t1 * t1)), sin2 = sqrt(max(0.0, 1.0 - t2 * t2));
          float lit = smoothstep(-0.3, 0.5, dot(normal, hLk));
          float rim = pow(1.0 - abs(dot(normal, hV)), 3.0) * (0.5 + 0.5 * dot(hLr, -hV));
          vec3 sheen = uHairKeyCol * (pow(sin1, 110.0) * 0.8 + pow(sin1, 16.0) * 0.1) * lit
            + uHairRimCol * (pow(sin2, 36.0) * 0.45 + rim * 0.5);
          totalEmissiveRadiance += sheen * uHairSpec * diffuseColor.rgb * mix(0.25, 1.0, smoothstep(0.02, 0.3, vHairUv.y));
        }`);
  };
  m.customProgramCacheKey = () => 'oni-hair-cards-1';
  return m;
}

function hornGeometry() {
  // A continuous sweep spends polygons on the silhouette. Mild lengthwise fluting keeps each horn
  // organic at close range; the colour runs from a near-black root through amber to a bone tip.
  const curve = HORN_CURVE(), radius = HORN_RADIUS();
  const steps = 56, sides = 20, frames = curve.computeFrenetFrames(steps, false);
  const positions = [], colors = [], uv = [], indices = [];
  const root = new THREE.Color(0.05, 0.035, 0.03), amber = new THREE.Color(0.30, 0.15, 0.07), bone = new THREE.Color(0.86, 0.78, 0.62), c = new THREE.Color();
  for (const side of [-1, 1]) {
    const offset = positions.length / 3;
    for (let j = 0; j <= steps; j++) {
      const t = j / steps, p = curve.getPoint(t), r = radius.getPoint(t).x;
      for (let k = 0; k <= sides; k++) {
        const a = k / sides * TAU;
        const growth = 1 + 0.018 * Math.cos(a * 5 + t * 3) + 0.009 * Math.sin(a * 9 - t * 2);
        const n = frames.normals[j].clone().multiplyScalar(Math.cos(a)).addScaledVector(frames.binormals[j], Math.sin(a));
        const v = p.clone().addScaledVector(n, r * growth);
        positions.push(v.x * side, v.y, v.z);
        uv.push(k / sides, t);
        const grain = 0.94 + 0.06 * Math.sin(a * 7 + Math.sin(t * 6) * 0.45);
        if (t < 0.55) c.copy(root).lerp(amber, THREE.MathUtils.smoothstep(t, 0.12, 0.55)); else c.copy(amber).lerp(bone, THREE.MathUtils.smoothstep(t, 0.55, 0.98));
        colors.push(c.r * grain, c.g * grain, c.b * grain);
        if (j < steps && k < sides) {
          const q = offset + j * (sides + 1) + k, next = q + sides + 1;
          if (side > 0) indices.push(q, q + 1, next, q + 1, next + 1, next);
          else indices.push(q, next, q + 1, q + 1, next, next + 1);
        }
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(indices); geo.computeVertexNormals();
  // Stitch the duplicated radial seam so the grazing highlight stays continuous.
  const normals = geo.attributes.normal;
  for (let side = 0; side < 2; side++) for (let j = 0; j <= steps; j++) {
    const a = side * (steps + 1) * (sides + 1) + j * (sides + 1), b = a + sides;
    const n = new THREE.Vector3().fromBufferAttribute(normals, a).add(new THREE.Vector3().fromBufferAttribute(normals, b)).normalize();
    normals.setXYZ(a, n.x, n.y, n.z); normals.setXYZ(b, n.x, n.y, n.z);
  }
  return geo;
}
const HORN_CURVE = () => new THREE.CatmullRomCurve3([[0.62, 0.7, 0.14], [1.02, 0.92, 0.18], [1.32, 1.3, 0.16], [1.36, 1.74, 0.1], [1.2, 2.08, 0.04], [0.98, 2.26, 0]].map(p => new THREE.Vector3(...p)));
const HORN_RADIUS = () => new THREE.CatmullRomCurve3([0.21, 0.18, 0.14, 0.095, 0.045, 0.001].map((r, i) => new THREE.Vector3(r, i, 0)));

// Gilt sleeves that follow the horn's own sweep between t0 and t1 (ferrules and tips), both sides.
function hornSleeves(t0, t1, grow0, grow1, steps = 10, sides = 16) {
  const hc = HORN_CURVE(), hr = HORN_RADIUS(), frames = hc.computeFrenetFrames(80, false), parts = [];
  for (const side of [-1, 1]) {
    const pos = [], idx = [];
    for (let j = 0; j <= steps; j++) {
      const s = j / steps, t = t0 + (t1 - t0) * s, p = hc.getPoint(t), f = Math.min(80, Math.round(t * 80));
      const r = hr.getPoint(t).x * (grow0 + (grow1 - grow0) * s) + 0.002;
      for (let k = 0; k <= sides; k++) {
        const a = k / sides * TAU, n = frames.normals[f], b = frames.binormals[f];
        pos.push((p.x + r * (Math.cos(a) * n.x + Math.sin(a) * b.x)) * side, p.y + r * (Math.cos(a) * n.y + Math.sin(a) * b.y), p.z + r * (Math.cos(a) * n.z + Math.sin(a) * b.z));
        if (j < steps && k < sides) {
          const q = j * (sides + 1) + k;
          if (side > 0) idx.push(q, q + 1, q + sides + 1, q + 1, q + sides + 2, q + sides + 1); else idx.push(q, q + sides + 1, q + 1, q + 1, q + sides + 1, q + sides + 2);
        }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
    parts.push(g);
  }
  return mergeGeometries(parts);
}

// A fusa tassel: a knot, a gilt cap and a fall of silk threads.
function tassel(parent, silk, gold, length = 0.34) {
  const g = new THREE.Group();
  parent.add(g);
  mesh(g, new THREE.SphereGeometry(0.045, 14, 10), silk, 0, 0, 0).scale.set(1, 1.15, 0.8);
  mesh(g, new THREE.CylinderGeometry(0.038, 0.05, 0.05, 14), gold, 0, -0.06, 0);
  const threads = [];
  for (let i = 0; i < 14; i++) {
    const a = (i / 14) * TAU, rr = 0.024 + (i % 3) * 0.01;
    threads.push(new THREE.CylinderGeometry(0.006, 0.004, length * (0.85 + (i % 4) * 0.05), 4).translate(0, -length / 2, 0).translate(Math.cos(a) * rr, -0.08, Math.sin(a) * rr));
  }
  mesh(g, mergeGeometries(threads), silk);
  g.traverse(o => { o.userData.noCast = true; });
  return g;
}

function crescentGeometry() {
  // An upward-pointing crescent maedate: a lens-sectioned blade between two curves, dished like the
  // real thing (the tips come forward, the blade rolls top to bottom), so its reflection sweeps
  // across it as the head moves instead of switching on and off.
  const bez = (a, b, c, d, t) => { const u = 1 - t; return [u * u * u * a[0] + 3 * u * u * t * b[0] + 3 * u * t * t * c[0] + t * t * t * d[0], u * u * u * a[1] + 3 * u * u * t * b[1] + 3 * u * t * t * c[1] + t * t * t * d[1]]; };
  const outer = (s) => (s < 0.5 ? bez([-0.62, 0.52], [-0.52, 0.04], [-0.28, -0.13], [0, -0.13], s * 2) : bez([0, -0.13], [0.28, -0.13], [0.52, 0.04], [0.62, 0.52], s * 2 - 1));
  const inner = (s) => bez([-0.62, 0.52], [-0.28, 0.12], [0.28, 0.12], [0.62, 0.52], s);
  const N = 44, M = 6, pos = [], uv = [], idx = [];
  for (const face of [1, -1]) {
    const base = pos.length / 3;
    for (let i = 0; i <= N; i++) for (let j = 0; j <= M; j++) {
      // Stop just short of the tips, where the two curves meet and the strip would collapse.
      const s = 0.012 + 0.976 * i / N, t = j / M, o = outer(s), n = inner(s);
      const x = o[0] + (n[0] - o[0]) * t, y = o[1] + (n[1] - o[1]) * t;
      const lens = Math.pow(Math.sin(Math.PI * t), 0.7) * Math.min(0.032, Math.hypot(n[0] - o[0], n[1] - o[1]) * 0.2);
      pos.push(x, y, 0.34 * x * x + 0.22 * (y - 0.1) * (y - 0.1) + (face > 0 ? lens : -lens * 0.4));
      uv.push(s, t);
      if (i && j) { const q = base + i * (M + 1) + j, r = q - M - 1; if (face > 0) idx.push(r - 1, q - 1, q, r - 1, q, r); else idx.push(r - 1, q, q - 1, r - 1, r, q); }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function tomoeGeometry() {
  const s = new THREE.Shape();
  s.moveTo(0.03, 0.05);
  s.bezierCurveTo(-0.095, 0.035, -0.105, 0.16, -0.025, 0.205);
  s.bezierCurveTo(0.11, 0.278, 0.25, 0.09, 0.21, -0.055);
  s.bezierCurveTo(0.215, 0.11, 0.055, 0.13, 0.03, 0.05);
  return new THREE.ExtrudeGeometry(s, { depth: 0.017, bevelEnabled: true, bevelSegments: 2, bevelSize: 0.007, bevelThickness: 0.005, curveSegments: 18 });
}

// A small gilt blossom: a boss ringed by petals.
function blossom(parent, gold, x, y, z, size = 1, petals = 8) {
  const parts = [new THREE.SphereGeometry(0.03 * size, 12, 8).scale(1, 1, 0.5)];
  for (let k = 0; k < petals; k++) {
    const a = k / petals * TAU;
    parts.push(new THREE.SphereGeometry(0.026 * size, 7, 5).scale(0.55, 1.4, 0.35).rotateZ(a - Math.PI / 2).translate(Math.cos(a) * 0.05 * size, Math.sin(a) * 0.05 * size, 0));
  }
  const m = mesh(parent, mergeGeometries(parts), gold, x, y, z);
  m.userData.noShadow = true;
  return m;
}

// The materials the armour adds to the character's set: the laced lame, the hair and the silk of the cords.
export function createArmorMaterials(materials, quality = null) {
  const maps = lameMaps(quality?.textureScale ?? 1);
  const lame = materials.lameUniforms = {
    lacquer: { value: new THREE.Color(0x0d0e12) }, silk: { value: new THREE.Color(0x7d1420) },
    gold: { value: new THREE.Color(0xe0b060) }, glow: { value: 0 },
  };
  const lameMaterial = (silkKey) => {
    const m = new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.26, metalness: 0, clearcoat: 0.9, clearcoatRoughness: 0.14,
      envMapIntensity: 0.9, side: THREE.DoubleSide, map: maps.map, normalMap: maps.normalMap });
    m.normalScale.set(0.9, 0.9);
    m.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, { uLameLacquer: lame.lacquer, uLameSilk: lame[silkKey], uLameGold: lame.gold, uLameGlow: lame.glow });
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform vec3 uLameLacquer, uLameSilk, uLameGold;\nuniform float uLameGlow;')
        // The map is data: silk mask, shade, gold dust. The colours come from the palette.
        .replace('#include <map_fragment>', `
          vec4 lameT = texture2D(map, vMapUv);
          diffuseColor.rgb = mix(mix(uLameLacquer, uLameSilk, lameT.r) * (0.25 + 0.75 * lameT.g), uLameGold, lameT.b);`)
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(mix(roughnessFactor, 0.86, lameT.r), 0.4, lameT.b);')
        .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = lameT.b;')
        // The lacing answers the beat by glowing in its own colour, never by changing its albedo.
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += uLameSilk * lameT.r * lameT.g * uLameGlow;')
        .replace('#include <lights_physical_fragment>', '#include <lights_physical_fragment>\n#ifdef USE_CLEARCOAT\nmaterial.clearcoat *= 1.0 - lameT.r;\n#endif');
    };
    m.customProgramCacheKey = () => 'oni-lame-1';
    return m;
  };
  materials.lameA = lameMaterial('silk');
  const hairU = materials.hairUniforms = {
    uTime: { value: 0 }, uSway: { value: 1 }, uGust: { value: 0 }, uLag: { value: 0 }, uHairSpec: { value: 1 },
    uHairKey: { value: new THREE.Vector3(-0.42, 0.62, 0.66) }, uHairRim: { value: new THREE.Vector3(0.1, 0.25, -0.96) },
    uHairKeyCol: { value: new THREE.Color(1, 0.86, 0.7) }, uHairRimCol: { value: new THREE.Color(0.7, 0.82, 1) },
  };
  materials.hair = hairMaterial(hairU, { map: hairMaps(), quality });
  // Silk for the hanging cords and tassels: its glow answers the kick and the voice.
  materials.cord = new THREE.MeshPhysicalMaterial({ color: 0x7a1420, roughness: 0.66, sheen: 0.6, sheenRoughness: 0.6, sheenColor: 0xd76863, envMapIntensity: 0.3, emissive: 0x7a1420, emissiveIntensity: 0.04 });
  return materials;
}

export function buildArmor({ body, head, materials, quality = null }) {
  const { black, gold, giltPolished, trim, core, cloth, lameA, hair, cord: silk } = materials;
  const fx = quality?.fx ?? 2;
  const movers = [], keep = [], shoulders = [], tassels = [];

  // Cloth body, a neck, a lacquered collar with a gilt edge and the solid breast plate (munaita).
  const torso = mesh(body, new THREE.SphereGeometry(1, 28, 18), cloth, 0, -0.67, -0.12);
  torso.scale.set(1.5, 1.45, 0.56); torso.userData.noCast = true;
  mesh(body, new THREE.CylinderGeometry(0.31, 0.37, 0.8, 24), cloth, 0, 0.95, -0.08).userData.noCast = true;
  mesh(body, new THREE.CylinderGeometry(0.4, 0.5, 0.36, 32), black, 0, 0.64, -0.06).userData.noCast = true;
  mesh(body, new THREE.TorusGeometry(0.415, 0.02, 6, 40).rotateX(Math.PI / 2), gold, 0, 0.81, -0.06).userData.noShadow = true;
  mesh(body, band(1.46, 0.2, 0.04, 0.24, 0.03), black, 0, 0.56, 0.33).userData.noCast = true;
  mesh(body, band(1.48, 0.016, 0.016, 0.24, 0.03), gold, 0, 0.665, 0.355).userData.noShadow = true;
  // The cuirass: laced lames bowed like a barrel and drawn in toward the waist.
  for (let row = 0; row < 7; row++) {
    const w = 2.24 - row * 0.07;
    mesh(body, lameGeometry(w, 0.275, 0.30, 0.05, Math.round(w / 0.06)), lameA, 0, 0.36 - row * 0.255, 0.30 + row * 0.004).userData.noCast = true;
  }

  // O-sode: a crest plate over six laced lames, turned to wrap the shoulder.
  for (const side of [-1, 1]) {
    const g = new THREE.Group();
    g.position.set(side * 1.56, 0.4, -0.02);
    g.rotation.set(-0.1, side * 0.42, -side * 0.1);
    g.scale.setScalar(1.12);
    body.add(g); movers.push(g); shoulders.push({ group: g, side, spring: new Spring({ stiffness: 90, damping: 9 }) });
    mesh(g, band(1.22, 0.17, 0.045, 0.26, 0.05), black, 0, 0.16, 0.2);
    mesh(g, band(1.24, 0.016, 0.016, 0.26, 0.05), gold, 0, 0.25, 0.225).userData.noShadow = true;
    mesh(g, band(1.08, 0.008, 0.01, 0.26, 0.05), trim, 0, 0.105, 0.232).userData.noShadow = true;
    blossom(g, gold, 0, 0.165, 0.2 + 0.26 + 0.035, 1.1, 5);
    for (const x of [-0.42, 0.42]) blossom(g, gold, x, 0.175, 0.2 + 0.26 * (1 - (x / 0.61) ** 2) + 0.033, 0.6, 5);
    for (let row = 0; row < 6; row++) {
      mesh(g, lameGeometry(1.24 - row * 0.02, 0.255, 0.26, 0.05, 20, 16), lameA, 0, -0.04 - row * 0.232, 0.2 + row * 0.012);
    }
    mesh(g, band(1.16, 0.014, 0.014, 0.26, 0.05), gold, 0, -1.325, 0.3).userData.noShadow = true;
  }

  // A ceremonial three-comma crest on a gilt medallion: the scene's bass core.
  const mon = new THREE.Group(); mon.position.set(0, -0.06, 0.675);
  body.add(mon); movers.push(mon);
  mesh(mon, new THREE.CylinderGeometry(0.345, 0.36, 0.045, 48).rotateX(Math.PI / 2), giltPolished);
  mesh(mon, new THREE.TorusGeometry(0.335, 0.024, 8, 64), gold, 0, 0, 0.04).userData.noShadow = true;
  mesh(mon, new THREE.TorusGeometry(0.285, 0.008, 6, 60), core, 0, 0, 0.063);
  const tomoe = tomoeGeometry();
  for (let i = 0; i < 3; i++) mesh(mon, tomoe, black, 0, 0, 0.065).rotation.z = i / 3 * TAU;
  mesh(mon, new THREE.CylinderGeometry(0.372, 0.372, 0.025, 40).rotateX(Math.PI / 2), cloth, 0, 0, -0.016);

  // --- Kabuto. The bowl: a lathe with thirty-two raised suji ribs, squashed front to back.
  const BOWL_Y = 0.64, BOWL_Z = 0.02, SQ = 0.92;
  {
    const profile = [[0.93, -0.01], [0.925, 0.04], [0.88, 0.2], [0.78, 0.38], [0.62, 0.53], [0.42, 0.635], [0.2, 0.695], [0.03, 0.71]].map(([r, y]) => new THREE.Vector2(r, y));
    const bowl = new THREE.LatheGeometry(new THREE.SplineCurve(profile).getPoints(18), 96);
    const p = bowl.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
      const rib = 1 + 0.02 * Math.pow(Math.abs(Math.cos(Math.atan2(x, z) * 16)), 6) * THREE.MathUtils.smoothstep(y, 0.0, 0.06) * (1 - THREE.MathUtils.smoothstep(y, 0.5, 0.68));
      p.setXYZ(i, x * rib, y, z * rib * SQ);
    }
    bowl.rotateY(Math.PI);   // the lathe's seam goes to the back
    bowl.computeVertexNormals();
    mesh(head, bowl, black, 0, BOWL_Y, BOWL_Z);
    mesh(head, new THREE.TorusGeometry(0.94, 0.026, 8, 96).rotateX(Math.PI / 2).scale(1, 1, SQ), gold, 0, BOWL_Y - 0.005, BOWL_Z).userData.noCast = true;
    mesh(head, new THREE.CylinderGeometry(0.07, 0.1, 0.05, 20), gold, 0, BOWL_Y + 0.72, BOWL_Z).userData.noShadow = true;
    mesh(head, new THREE.SphereGeometry(0.05, 14, 10), gold, 0, BOWL_Y + 0.76, BOWL_Z).userData.noShadow = true;
  }
  // Mabizashi: the peak. It reaches well past the brow so the key light throws its shadow across
  // the forehead; its lacquered underside catches the flame from below.
  {
    const segs = 30, rows = 4, spread = 1.18, pos = [], uv = [], idx = [], edge = [];
    for (let r = 0; r <= rows; r++) for (let i = 0; i <= segs; i++) {
      const a = (i / segs * 2 - 1) * spread, f = r / rows;
      const reach = 0.31 * Math.pow(Math.max(0, Math.cos(a * 1.12)), 0.6) + 0.02;
      const rad = 0.9 + reach * f;
      const x = Math.sin(a) * rad, y = BOWL_Y + 0.03 - reach * f * 0.08 - 0.015 * f * f, z = BOWL_Z + Math.cos(a) * rad * SQ;
      pos.push(x, y, z); uv.push(i / segs, f);
      if (r === rows) edge.push([x, y, z]);
      if (r && i) { const b = r * (segs + 1) + i, q = b - segs - 1; idx.push(q - 1, b - 1, b, q - 1, b, q); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx); g.computeVertexNormals();
    mesh(head, g, materials.brim);
    cord(head, edge, gold, 0.015, 60);
    // Fukigaeshi: thin turn-backs at the ends of the peak, black lacquer with a gilt rim and crest.
    for (const side of [-1, 1]) {
      const f = new THREE.Group();
      f.position.set(side * 0.93, BOWL_Y - 0.04, 0.4);
      f.rotation.set(0, side * 0.9, -side * 0.1);
      head.add(f);
      mesh(f, band(0.36, 0.3, 0.022, 0.045, 0.02), black);
      mesh(f, new THREE.TorusGeometry(0.15, 0.011, 6, 36).scale(1.1, 0.9, 1), gold, 0, 0, 0.06).userData.noShadow = true;
      blossom(f, gold, 0, 0, 0.062, 1.15, 10);
      mesh(f, new THREE.SphereGeometry(0.016, 10, 8), core, 0, 0, 0.082);
    }
  }
  // Maedate: a polished crescent on a gilt boss, standing clear of the bowl.
  const crescent = mesh(head, crescentGeometry(), giltPolished, 0, 1.13, 0.84);
  crescent.scale.set(1.14, 1.14, 1.2); crescent.rotation.x = -0.1;
  mesh(head, new THREE.CylinderGeometry(0.022, 0.03, 0.24, 10), gold, 0, 0.93, 0.87).userData.noShadow = true;
  mesh(head, new THREE.CylinderGeometry(0.1, 0.11, 0.04, 28).rotateX(Math.PI / 2), gold, 0, 0.8, 0.875).userData.noShadow = true;
  blossom(head, gold, 0, 0.8, 0.9, 1.5, 12);

  // Horns: growth grain along their length (cylindrical coordinates follow the whole bend) and a
  // cool fresnel edge so they separate from the sky.
  const hornMat = materials.horn = skinMaterial(new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.46, metalness: 0,
    clearcoat: 0.45, clearcoatRoughness: 0.35, vertexColors: true, envMapIntensity: 0.6 }),
    { relief: 'bone', scale: 10, bump: 0.012, rim: { color: 0x9fc4ff, strength: 0.35, power: 2.6 }, specularAA: true,
      extend(shader) { shader.vertexShader = shader.vertexShader.replace('vSkinPos = position;', 'vSkinPos = vec3(cos(uv.x * 6.28318530718), uv.y * 2.0, sin(uv.x * 6.28318530718));'); },
      key: 'oni-horn-growth-3' });
  mesh(head, hornGeometry(), hornMat);
  mesh(head, hornSleeves(0.085, 0.2, 1.24, 1.07), gold).userData.noCast = true;
  mesh(head, hornSleeves(0.8, 1, 1.07, 1.07, 18, 14), giltPolished).userData.noCast = true;
  {
    const hc = HORN_CURVE(), hr = HORN_RADIUS(), rings = [];
    for (const side of [-1, 1]) for (const t of [0.085, 0.2, 0.42, 0.62]) {
      const p = hc.getPoint(t), tan = hc.getTangent(t), r = hr.getPoint(t).x * (t < 0.3 ? (t < 0.1 ? 1.25 : 1.08) : 1.04);
      const ring = new THREE.TorusGeometry(r, t < 0.3 ? 0.02 : 0.015, 6, 28);
      ring.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), tan));
      ring.translate(p.x, p.y, p.z);
      if (side < 0) { ring.scale(-1, 1, 1); const ix = ring.index.array; for (let i = 0; i < ix.length; i += 3) { const tmp = ix[i]; ix[i] = ix[i + 1]; ix[i + 1] = tmp; } ring.computeVertexNormals(); }
      rings.push(ring);
    }
    mesh(head, mergeGeometries(rings), gold).userData.noShadow = true;
  }

  // Shikoro: five flared laced lames round the back of the neck, reaching forward past the ears.
  for (let row = 0; row < 5; row++) {
    const wrap = 0.25, start = Math.PI / 2 - wrap, length = Math.PI + wrap * 2, radius = 0.97 + row * 0.12;
    const m = mesh(head, arcLameGeometry(radius, 0.12, 0.215, start, length, Math.round(radius * length / 0.085), 48), lameA, 0, 0.52 - row * 0.185, -0.05);
    m.userData.noCast = true;
  }

  // A katana rides across the back; its wrapped hilt rises over the left shoulder.
  {
    const k = new THREE.Group();
    k.position.set(-1.5, 0.74, -0.44);
    k.rotation.set(-0.18, 0, 0.64);
    body.add(k);
    // Tsuka-ito: black silk wrapped in diamonds over pale ray skin (a canvas texture in the app).
    let tex = null;
    if (typeof document !== 'undefined') {
      const wrap = document.createElement('canvas'); wrap.width = 64; wrap.height = 256;
      const g = wrap.getContext('2d');
      g.fillStyle = '#d8cfbd'; g.fillRect(0, 0, 64, 256);
      for (let y = 0; y < 256; y += 3) { g.fillStyle = y % 6 ? 'rgba(0,0,0,.05)' : 'rgba(255,255,255,.06)'; g.fillRect(0, y, 64, 1); }
      g.fillStyle = '#16100f';
      for (let i = 0; i < 8; i++) {
        const y = i * 32;
        g.beginPath(); g.moveTo(0, y); g.lineTo(32, y + 13); g.lineTo(64, y); g.lineTo(64, y + 6); g.lineTo(38, y + 16); g.lineTo(64, y + 26); g.lineTo(64, y + 32);
        g.lineTo(32, y + 19); g.lineTo(0, y + 32); g.lineTo(0, y + 26); g.lineTo(26, y + 16); g.lineTo(0, y + 6); g.closePath(); g.fill();
      }
      tex = new THREE.CanvasTexture(wrap); tex.colorSpace = THREE.SRGBColorSpace; tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.repeat.set(2, 1);
    }
    const tsukaMat = new THREE.MeshStandardMaterial({ map: tex, color: tex ? 0xffffff : 0x2a2124, roughness: 0.8 });
    mesh(k, new THREE.CylinderGeometry(0.04, 0.046, 0.6, 16, 1), tsukaMat, 0, 0.37, 0).scale.set(1, 1, 0.78);
    mesh(k, new THREE.CylinderGeometry(0.044, 0.042, 0.05, 16), gold, 0, 0.69, 0).scale.set(1, 1, 0.8);
    mesh(k, new THREE.SphereGeometry(0.044, 14, 8, 0, TAU, 0, Math.PI / 2), gold, 0, 0.715, 0).scale.set(1, 0.5, 0.8);
    mesh(k, new THREE.CylinderGeometry(0.05, 0.05, 0.045, 16), gold, 0, 0.07, 0).scale.set(1, 1, 0.8);
    mesh(k, new THREE.CylinderGeometry(0.115, 0.115, 0.022, 32), black, 0, 0.035, 0).scale.set(1, 1, 0.86);
    mesh(k, new THREE.TorusGeometry(0.113, 0.007, 6, 40).rotateX(Math.PI / 2), gold, 0, 0.035, 0);
    mesh(k, new THREE.CylinderGeometry(0.05, 0.05, 0.5, 16), black, 0, -0.24, 0).scale.set(1, 1, 0.7);
    k.traverse(o => { o.userData.noCast = true; });
  }

  // Hair: strand cards over each shoulder. They are kept out of the static merge (the vertex
  // stage needs their own attributes) and cast the soft shadow of the mane onto the sode.
  for (const side of [-1, 1]) {
    const h = mesh(head, hairGeometry(side, fx), hair);
    h.userData.noMerge = true; h.frustumCulled = false;
    keep.push(h);
  }

  // Silk cords from the collar end in tassels that swing as pendulums.
  for (const side of [-1, 1]) {
    cord(body, [[side * 0.36, 0.66, 0.44], [side * 0.5, 0.5, 0.57], [side * 0.62, 0.4, 0.62]], silk, 0.014, 14);
    const t = tassel(body, silk, gold, 0.3);
    t.position.set(side * 0.63, 0.37, 0.64);
    tassels.push({ group: t, side, spring: new Spring({ stiffness: 34, damping: 3.2 }) });
    movers.push(t);
  }

  const gust = new Spring({ stiffness: 38, damping: 5 });
  const MON_Z = mon.position.z, lame = materials.lameUniforms, hairU = materials.hairUniforms;
  let lastYaw = 0, yawRate = 0;
  return {
    movers,
    keep,
    update(dt, t, audio, perf, kick, headYaw = 0) {
      const awake = 1 - perf.sleep, f = kick.flash, dim = perf.dim;
      const nod = Number.isFinite(perf.nod) ? Math.max(-1, Math.min(1, perf.nod)) : 0;
      lame.glow.value = (0.02 + f * 0.13 + audio.mid * 0.03) * dim;
      silk.emissiveIntensity = (0.04 + f * 0.5 + kick.vox * 0.25) * dim;
      mon.scale.setScalar(1 + audio.bass * 0.065 + audio.beat * 0.045);
      mon.position.z = MON_Z + audio.sub * 0.055;
      // Each kick lands on one shoulder, then the other; the plates ring on their springs.
      if (perf.beatHit && awake > 0.5) {
        shoulders[kick.count & 1].spring.kick(1.6);
        gust.kick(1.2 + audio.bass);
        for (const tz of tassels) tz.spring.kick(tz.side * 1.4);
      }
      for (let i = 0; i < shoulders.length; i++) {
        const s = shoulders[i], bounce = s.spring.update(dt);
        s.group.position.y = 0.4 + perf.breathe * 0.012 + audio.sub * 0.026 + bounce * 0.03 - perf.sleep * 0.03;
        s.group.rotation.z = s.side * (-0.1 + audio.sub * 0.025 + nod * 0.035 + bounce * 0.03 + perf.sleep * 0.04);
      }
      // The hair hangs back against a turn of the head and is thrown by each kick.
      const rate = dt > 0 ? (headYaw - lastYaw) / dt : 0;
      lastYaw = headYaw; yawRate += (rate - yawRate) * Math.min(1, dt * 6);
      hairU.uTime.value = t;
      hairU.uSway.value = 0.35 + 0.65 * awake + audio.bass * 0.4;
      hairU.uGust.value = gust.update(dt) * awake;
      hairU.uLag.value = headYaw * 0.55 + Math.max(-0.3, Math.min(0.3, yawRate * 0.07));
      hairU.uHairSpec.value = (0.75 + f * 0.5) * (0.35 + 0.65 * dim);
      for (let i = 0; i < tassels.length; i++) {
        const tz = tassels[i], swing = tz.spring.update(dt);
        tz.group.rotation.z = swing * 0.1 + Math.sin(t * 1.3 + i * 1.7) * 0.025;
        tz.group.rotation.x = Math.sin(t * 0.9 + i) * 0.03 - audio.sub * 0.05 - Math.abs(swing) * 0.04;
      }
    },
  };
}
