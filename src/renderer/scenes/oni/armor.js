import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { frontGeometry } from '../../core/geometry.js';
import { polygonize, chain } from '../../core/sdf.js';
import { skinMaterial } from '../../core/skin.js';

// All ornament is geometry: bowed lacquer lamellae, braided odoshi, raised gilt and
// tapered hair locks. Only shoulders, individual hair clumps and the mon move.
const TAU = Math.PI * 2;

function mesh(parent, geometry, material, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(geometry, material);
  m.position.set(x, y, z);
  parent.add(m);
  return m;
}

function cord(parent, points, material, radius = 0.012, segments = 18) {
  const curve = new THREE.CatmullRomCurve3(points.map(p => new THREE.Vector3(...p)));
  const m = mesh(parent, new THREE.TubeGeometry(curve, segments, radius, 5, false), material);
  // Thin cords cast imperceptible shadows; skipping them keeps the shadow pass in budget.
  m.userData.noShadow = true;
  return m;
}

function band(width, height, thickness, bow = 0.12, rise = 0.02, holes = []) {
  // A small chamfer gives lacquer a crisp rolled edge. Narrow metal bindings must
  // not inherit the old full-size bevel, which made every row look like a pipe.
  const outline = [];
  for (let i = 0; i <= 12; i++) {
    const u = i / 12 * 2 - 1;
    outline.push([u * width / 2, height / 2 + rise * u * u]);
  }
  for (let i = 12; i >= 0; i--) {
    const u = i / 12 * 2 - 1;
    outline.push([u * width / 2, -height / 2 + rise * u * u]);
  }
  const shape = new THREE.Shape(outline.map(([x, y]) => new THREE.Vector2(x, y)));
  // Real pierced slots: the laces enter the plate, with the dark lining visible
  // behind their openings. Eight sides suffice at their small projected size.
  for (const [x, y] of holes) {
    const hole = new THREE.Path();
    for (let k = 0; k <= 8; k++) {
      const a = -k / 8 * TAU;
      const px = x + Math.cos(a) * .034, py = y + Math.sin(a) * .014;
      if (k === 0) hole.moveTo(px, py); else hole.lineTo(px, py);
    }
    shape.holes.push(hole);
  }
  const bevel = Math.min(height * .20, holes.length ? .003 : .009);
  const g = new THREE.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: true,
    bevelSize: bevel, bevelThickness: bevel, bevelSegments: 1, curveSegments: 1 });
  g.translate(0, 0, -thickness / 2);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const u = p.getX(i) / (width / 2);
    p.setZ(i, p.getZ(i) + bow * (1 - u * u));
  }
  g.computeVertexNormals();
  return g;
}

function laceSlots(width, columns, spacing, rise) {
  return columns.flatMap(col => {
    const x = col * spacing, y = rise * (x / (width / 2)) ** 2;
    return [[x, y + .079], [x, y - .081]];
  });
}

function eyelets(parent, slots, material, width, bow, y, z) {
  const parts = slots.map(([x, sy]) => new THREE.RingGeometry(.014, .017, 8)
    .scale(.034 / .014, 1, 1).translate(x, y + sy, z + bow * (1 - (x / (width / 2)) ** 2)));
  mesh(parent, mergeGeometries(parts), material);
  for (const part of parts) part.dispose();
}

function hornGeometry() {
  // A continuous sweep spends polygons on the silhouette, not an invisible SDF
  // voxel grid. Mild lengthwise fluting keeps each horn organic at close range.
  const curve = new THREE.CatmullRomCurve3([[.62, .7, .14], [1.02, .92, .18],
    [1.32, 1.3, .16], [1.36, 1.74, .1], [1.2, 2.08, .04], [.98, 2.26, 0]]
    .map(p => new THREE.Vector3(...p)));
  const radius = new THREE.CatmullRomCurve3([.21, .18, .14, .095, .045, .001]
    .map((r, i) => new THREE.Vector3(r, i, 0)));
  const steps = 56, sides = 20, frames = curve.computeFrenetFrames(steps, false);
  const positions = [], colors = [], uv = [], indices = [];
  for (const side of [-1, 1]) {
    const offset = positions.length / 3;
    for (let j = 0; j <= steps; j++) {
      const t = j / steps, p = curve.getPoint(t), r = radius.getPoint(t).x;
      for (let k = 0; k <= sides; k++) {
        const a = k / sides * TAU;
        const growth = 1 + .018 * Math.cos(a * 5 + t * 3) + .009 * Math.sin(a * 9 - t * 2);
        const n = frames.normals[j].clone().multiplyScalar(Math.cos(a))
          .addScaledVector(frames.binormals[j], Math.sin(a));
        const v = p.clone().addScaledVector(n, r * growth);
        positions.push(v.x * side, v.y, v.z);
        uv.push(k / sides, t);
        const age = THREE.MathUtils.clamp((v.y - .7) / 1.4, 0, 1);
        const grain = .96 + .04 * Math.sin(a * 7 + Math.sin(t * 6) * .45);
        colors.push((.8 - age * .36) * grain, (.46 - age * .18) * grain, (.43 - age * .16) * grain);
        if (j < steps && k < sides) {
          const n = offset + j * (sides + 1) + k, next = n + sides + 1;
          if (side > 0) indices.push(n, n + 1, next, n + 1, next + 1, next);
          else indices.push(n, next, n + 1, n + 1, next, next + 1);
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
    const n = new THREE.Vector3().fromBufferAttribute(normals, a)
      .add(new THREE.Vector3().fromBufferAttribute(normals, b)).normalize();
    normals.setXYZ(a, n.x, n.y, n.z); normals.setXYZ(b, n.x, n.y, n.z);
  }
  return geo;
}

function lockGeometry(points, width, depth, steps = 18, sides = 6, phase = .5, tone = 1) {
  // Transport the ellipse along the curve so bends keep their volume. Horizontal
  // rings made the previous hair kink into ribbons wherever a lock swept outward.
  const curve = new THREE.CatmullRomCurve3(points.map(p => new THREE.Vector3(...p)));
  const positions = [], uv = [], indices = [], colors = [], phases = [];
  const tangent = curve.getTangent(0), previous = tangent.clone();
  const across = new THREE.Vector3(1, 0, 0).addScaledVector(tangent, -tangent.x).normalize();
  const normal = new THREE.Vector3(), rotation = new THREE.Quaternion();
  for (let j = 0; j <= steps; j++) {
    const t = j / steps, p = curve.getPoint(t);
    tangent.copy(curve.getTangent(t));
    rotation.setFromUnitVectors(previous, tangent);
    across.applyQuaternion(rotation).addScaledVector(tangent, -across.dot(tangent)).normalize();
    normal.crossVectors(tangent, across).normalize();
    previous.copy(tangent);
    const taper = Math.max(.004, Math.pow(1 - t, .7)) * (.70 + .43 * Math.sin(t * Math.PI));
    const rootShade = .36 + .64 * THREE.MathUtils.smoothstep(t, .015, .27);
    const shade = tone * rootShade * (1 - .07 * t);
    for (let k = 0; k <= sides; k++) {
      const a = k / sides * TAU + Math.sin(t * 2.8 + phase * TAU) * .10;
      const x = Math.cos(a) * width * taper, z = Math.sin(a) * depth * taper;
      positions.push(p.x + across.x * x + normal.x * z,
        p.y + across.y * x + normal.y * z, p.z + across.z * x + normal.z * z);
      uv.push(k / sides, t);
      colors.push(shade, shade, shade);
      phases.push(phase);
      if (j < steps && k < sides) {
        const n = j * (sides + 1) + k;
        indices.push(n, n + 1, n + sides + 1, n + 1, n + sides + 2, n + sides + 1);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  g.setAttribute('aPhase', new THREE.Float32BufferAttribute(phases, 1));
  g.setIndex(indices);
  g.computeVertexNormals();
  // The duplicated UV seam must share a normal, or every lock gets a bright edge.
  const normals = g.attributes.normal, seam = new THREE.Vector3();
  for (let j = 0; j <= steps; j++) {
    const a = j * (sides + 1), b = a + sides;
    seam.set(normals.getX(a) + normals.getX(b), normals.getY(a) + normals.getY(b),
      normals.getZ(a) + normals.getZ(b)).normalize();
    normals.setXYZ(a, seam.x, seam.y, seam.z); normals.setXYZ(b, seam.x, seam.y, seam.z);
  }
  return g;
}

// Fine locks share twelve larger flows, with staggered tips and occasional loose
// wisps. Root-to-tip UVs and per-lock phase preserve the anchored sway contract.
function hairGeometry(side, count, seed) {
  let n = seed;
  const rnd = () => ((n = (n * 16807) % 2147483647) / 2147483647);
  const parts = [];
  for (let i = 0; i < count; i++) {
    const family = i % 12, u = family / 11, r = rnd(), w = rnd();
    const spread = (rnd() - .5) * .08, loose = i % 9 === 0;
    const x0 = side * (.63 + .28 * u + spread), y0 = .445 - .10 * u + (r - .5) * .025;
    const z0 = .20 - .53 * u + (w - .5) * .075;
    const len = 1.64 + .23 * Math.sin(family * 2.3) - u * .08 + (r - .5) * .25;
    const bend = .075 * Math.sin(family * 1.7), tip = .13 * Math.sin(family * 1.2);
    const drift = loose ? .07 + rnd() * .055 : (rnd() - .5) * .055;
    const pts = [
      [x0, y0, z0],
      [x0 + side * (.15 + .14 * u + bend), y0 - len * .22, z0 + .10],
      [x0 + side * (.31 + .23 * u + bend + drift * .35), y0 - len * .48, z0 + .23 + spread],
      [x0 + side * (.29 + .20 * u + .09 * Math.cos(family * 1.7) + drift), y0 - len * .76, z0 + .34 + spread],
      [x0 + side * (.20 + .11 * u + tip + drift * 1.6), y0 - len, z0 + .40 + .04 * w],
    ];
    const width = loose ? .012 + .009 * w : .026 + .032 * w;
    const g = lockGeometry(pts, width, width * (.48 + .14 * r), 14, 6,
      family / 12 + (rnd() - .5) * .055, .82 + .18 * rnd());
    parts.push(g);
  }
  const merged = mergeGeometries(parts);
  for (const part of parts) part.dispose();
  return merged;
}

// A fusa tassel: a knot, a gilt cap and a fall of silk threads.
function tassel(parent, silk, gold, length = 0.34) {
  const g = new THREE.Group();
  parent.add(g);
  mesh(g, new THREE.SphereGeometry(0.055, 14, 10), silk, 0, 0, 0).scale.set(1, 1.15, 0.8);
  mesh(g, new THREE.CylinderGeometry(0.045, 0.06, 0.06, 14), gold, 0, -0.07, 0);
  const threads = [];
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * TAU, rr = 0.03 + (i % 3) * 0.012;
    const c = new THREE.CylinderGeometry(0.006, 0.004, length * (0.85 + (i % 4) * 0.05), 4).translate(0, -length / 2, 0);
    c.translate(Math.cos(a) * rr, -0.09, Math.sin(a) * rr);
    threads.push(c);
  }
  mesh(g, mergeGeometries(threads), silk);
  return g;
}

function crescentGeometry() {
  // An upward-pointing crescent maedate, with an elegant thin cutout.
  const s = new THREE.Shape();
  s.moveTo(-0.62, 0.52);
  s.bezierCurveTo(-0.52, 0.04, -0.28, -0.13, 0, -0.13);
  s.bezierCurveTo(0.28, -0.13, 0.52, 0.04, 0.62, 0.52);
  s.bezierCurveTo(0.28, 0.12, -0.28, 0.12, -0.62, 0.52);
  return new THREE.ExtrudeGeometry(s, { depth: 0.045, bevelEnabled: true,
    bevelSegments: 2, bevelSize: 0.014, bevelThickness: 0.01, curveSegments: 24 });
}

function tomoeGeometry() {
  const s = new THREE.Shape();
  s.moveTo(0.03, 0.05);
  s.bezierCurveTo(-0.095, 0.035, -0.105, 0.16, -0.025, 0.205);
  s.bezierCurveTo(0.11, 0.278, 0.25, 0.09, 0.21, -0.055);
  s.bezierCurveTo(0.215, 0.11, 0.055, 0.13, 0.03, 0.05);
  return new THREE.ExtrudeGeometry(s, { depth: 0.017, bevelEnabled: true,
    bevelSegments: 2, bevelSize: 0.007, bevelThickness: 0.005, curveSegments: 18 });
}

export function buildArmor({ body, head, materials }) {
  const { lacquer, black, gold, trim, core } = materials;
  const movers = [], keep = [];
  const shoulders = [], tassels = [];
  // Red silk for the hanging cords and tassels.
  const silk = materials.silk = new THREE.MeshPhysicalMaterial({ color: 0x7a1420, roughness: .68, sheen: .52, sheenRoughness: .65, sheenColor: 0xd76863, envMapIntensity: .28 });
  // Keep the palette/audio-controlled cord key, but let actual light describe silk.
  const thread = materials.cord = new THREE.MeshPhysicalMaterial({ color: 0x9c3540, roughness: .68,
    metalness: 0, sheen: .6, sheenRoughness: .62, sheenColor: 0xd99889,
    emissive: 0x661921, emissiveIntensity: .06, envMapIntensity: .3 });
  const lining = materials.armorLining = new THREE.MeshStandardMaterial({ color: 0x08090c, roughness: .9 });
  // Hair sways from the root; the vertex shader bends each strand by its own phase.
  const hairUniforms = { uTime: { value: 0 }, uSway: { value: 1 } };
  const hair = materials.hair = new THREE.MeshPhysicalMaterial({ color: 0xd8dde2,
    roughness: .66, metalness: 0, specularIntensity: .12, anisotropy: .3,
    anisotropyRotation: Math.PI / 2, sheen: .30, sheenRoughness: .60,
    sheenColor: 0xd1dde2, envMapIntensity: .16, vertexColors: true });
  hair.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, hairUniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aPhase;\nuniform float uTime;\nuniform float uSway;\nvarying vec2 vHairUv;\nvarying float vHairPhase;')
      .replace('#include <begin_vertex>', [
        '#include <begin_vertex>',
        'vHairUv = uv; vHairPhase = aPhase; float ht = uv.y * uv.y;',
        'transformed.x += sin(uTime * 1.1 + aPhase * 6.28 + uv.y * 3.0) * 0.05 * ht * uSway;',
        'transformed.z += sin(uTime * 0.83 + aPhase * 9.1 + uv.y * 2.2) * 0.04 * ht * uSway;',
        'transformed.y += sin(uTime * 0.6 + aPhase * 3.0) * 0.01 * ht * uSway;',
      ].join('\n'));
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vHairUv;\nvarying float vHairPhase;')
      .replace('#include <color_fragment>', [
        '#include <color_fragment>',
        // Fine longitudinal filaments fade below pixel size instead of aliasing.
        'float strand = vHairUv.x * 113.097 + sin(vHairUv.y * 8.0 + vHairPhase * 6.28) * .35;',
        'float resolved = 1.0 - smoothstep(.45, 2.6, fwidth(strand));',
        'float fiber = .96 + .04 * sin(strand) * resolved;',
        'diffuseColor.rgb *= fiber;',
      ].join('\n'))
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor += .035 * (1.0 - fiber);')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance *= mix(.12, .65, smoothstep(.04, .32, vHairUv.y));')
      // Nearby shoulder lights should catch silk, not turn the thin tips into
      // blooming white bulbs. A soft shoulder preserves hue and highlight shape.
      .replace('#include <opaque_fragment>', [
        'float hairPeak = max(outgoingLight.r, max(outgoingLight.g, outgoingLight.b));',
        'float hairHighlight = max(0.0, hairPeak - .80);',
        'outgoingLight *= (min(hairPeak, .80) + hairHighlight / (1.0 + hairHighlight / .25)) / max(hairPeak, .001);',
        '#include <opaque_fragment>',
      ].join('\n'));
  };
  hair.customProgramCacheKey = () => 'oni-hair-transported-silk-v3';

  // Deep cloth body and a convex, articulated cuirass. Gold borders are deliberately
  // fine: the mask and its mouth retain the largest areas of light in the portrait.
  const cloth = mesh(body, new THREE.SphereGeometry(1, 28, 18), black, 0, -0.67, -0.12);
  cloth.scale.set(1.3, 1.45, 0.54);
  for (let row = 0; row < 9; row++) {
    const w = 2.32 - row * 0.045;
    const y = 0.46 - row * 0.28;
    const cols = Array.from({ length: 11 }, (_, i) => i - 5)
      .filter(col => !(Math.abs(col) < 2 && row < 4) && Math.abs(col * .177) <= w * .46);
    const slots = laceSlots(w, cols, .177, .055);
    const plateZ = .31 + row * .006;
    mesh(body, band(w - .025, .28, .025, .16, .055), lining, 0, y - .018, plateZ - .024);
    mesh(body, band(w, .258, .055, .16, .055, slots), row % 3 === 2 ? black : lacquer, 0, y, plateZ);
    mesh(body, band(w + .008, .012, .014, .16, .055), gold, 0, y - .12, plateZ + .031);
    eyelets(body, slots, gold, w, .16, y, plateZ + .032);
    // Small rivets and paired lacing cells, with a clear ceremonial center panel.
    for (const col of cols) {
      const x = col * 0.177;
      const cy = .055 * (x / (w / 2)) ** 2;
      const z = plateZ + .034 + .16 * (1 - (x / (w / 2)) ** 2);
      for (const dx of [-0.026, 0.026]) {
        cord(body, [[x + dx, y + .079 + cy, z - .009], [x + dx * .65, y + cy, z + .021],
          [x - dx, y - .081 + cy, z - .009]], thread, .009, 7);
      }
    }
  }

  // Raised leather collar with gilt edge and two folded cloth lapels.
  mesh(body, new THREE.CylinderGeometry(0.38, 0.48, 0.38, 32), black, 0, 0.64, -0.06);
  const collar = mesh(body, new THREE.TorusGeometry(0.415, 0.022, 6, 40), gold, 0, 0.80, -0.06);
  collar.rotation.x = Math.PI / 2;
  for (const side of [-1, 1]) {
    const lapel = mesh(body, frontGeometry([[0.2, 0.59], [0.57, 0.66], [0.91, 0.36],
      [0.45, 0.13]], 0.08, 0.025, side < 0), black, 0, 0, 0.42);
    cord(body, [[side * 0.27, 0.58, 0.51], [side * 0.44, 0.25, 0.59],
      [side * 0.85, 0.39, 0.53]], gold, 0.018, 14);
    // Knotted agemaki loops under the armor fastening.
    cord(body, [[side * 0.83, 0.52, 0.54], [side * 0.98, 0.62, 0.57],
      [side * 1.04, 0.46, 0.58], [side * 0.82, 0.46, 0.59],
      [side * 0.75, 0.62, 0.56], [side * 0.83, 0.52, 0.54]], thread, 0.022, 26);
  }

  // Broad hanging o-sode. Each row curls at its corners instead of reading as a box.
  for (const side of [-1, 1]) {
    const g = new THREE.Group();
    g.position.set(side * 1.62, 0.37, -0.04);
    g.rotation.z = -side * 0.11;
    g.scale.setScalar(1.12);
    body.add(g); movers.push(g); shoulders.push({ group: g, side });
    const sleeve = mesh(g, new THREE.SphereGeometry(1, 20, 14), black, side * 0.05, -0.85, -0.16);
    sleeve.scale.set(0.54, 1.20, 0.46);
    for (let row = 0; row < 6; row++) {
      const y = 0.1 - row * 0.24;
      const w = 1.24 - row * 0.035;
      const z = 0.23 + row * 0.025;
      const slots = laceSlots(w, [-3, -2, -1, 0, 1, 2, 3], .147, .15);
      mesh(g, band(w - .018, .25, .028, .14, .15), lining, 0, y - .014, z - .018);
      mesh(g, band(w, .225, .06, .14, .15, slots), row === 0 ? black : lacquer, 0, y, z);
      mesh(g, band(w + .009, .014, .016, .14, .15), gold, 0, y - .105, z + .033);
      if (row === 0) mesh(g, band(w - .11, .009, .011, .14, .15), trim, 0, y + .093, z + .037);
      eyelets(g, slots, gold, w, .14, y, z + .034);
      for (let col = -3; col <= 3; col++) {
        const x = col * 0.147;
        const curveY = 0.15 * (x / (w / 2)) ** 2;
        const front = z + 0.14 * (1 - (x / (w / 2)) ** 2) + 0.034;
        for (const dx of [-0.027, 0.027]) {
          cord(g, [[x + dx, y + .079 + curveY, front - .009],
            [x - dx, y + curveY, front + .02],
            [x + dx, y - .081 + curveY, front - .009]], thread, .01, 7);
        }
      }
    }
    // Gilt blossom fittings interrupt the repeated lacing in an intentional rhythm.
    for (const x of [-0.5, 0.5]) {
      for (let k = 0; k < 5; k++) {
        const a = k / 5 * TAU;
        const petal = mesh(g, new THREE.SphereGeometry(0.028, 7, 5), gold,
          x + Math.cos(a) * 0.038, 0.08 + Math.sin(a) * 0.038, 0.43);
        petal.scale.set(1, 1.6, 0.38); petal.rotation.z = a - Math.PI / 2;
      }
    }
  }

  // A ceremonial three-comma crest, hovering just above its gilt medallion.
  const mon = new THREE.Group(); mon.position.set(0, -0.06, 0.66);
  body.add(mon); movers.push(mon);
  mesh(mon, new THREE.CylinderGeometry(0.345, 0.36, 0.045, 48), materials.goldEngraved || gold).rotation.x = Math.PI / 2;
  mesh(mon, new THREE.TorusGeometry(0.335, 0.026, 7, 64), gold, 0, 0, 0.04);
  mesh(mon, new THREE.TorusGeometry(0.285, 0.008, 6, 60), core, 0, 0, 0.063);
  const tomoe = tomoeGeometry();
  for (let i = 0; i < 3; i++) mesh(mon, tomoe, black, 0, 0, 0.065).rotation.z = i / 3 * TAU;
  // A restrained dark rebate grounds the mon in the cuirass; the three commas
  // remain the only motif in its face, rather than another radial halo.
  mesh(mon, new THREE.CylinderGeometry(.372, .372, .025, 40), lining, 0, 0, -.016).rotation.x = Math.PI / 2;

  // Kabuto bowl: a shallow lacquer dome, radial gilt suji and a heavy rolled brim.
  const dome = mesh(head, new THREE.SphereGeometry(0.85, 40, 20, 0, TAU, 0, Math.PI / 2), black, 0, 0.49, -0.06);
  dome.scale.set(1, 0.86, 0.84);
  for (let i = 0; i < 12; i++) {
    const a = i / 12 * TAU;
    const pts = [];
    for (let j = 0; j <= 12; j++) {
      const t = j / 12 * Math.PI / 2;
      pts.push([Math.sin(t) * Math.cos(a) * 0.858,
        0.49 + Math.cos(t) * 0.737, -0.06 + Math.sin(t) * Math.sin(a) * 0.721]);
    }
    cord(head, pts, gold, 0.011, 18);
  }
  mesh(head, new THREE.SphereGeometry(0.07, 16, 10), gold, 0, 1.225, -0.06).scale.set(1.1, 0.5, 1.1);
  const brim = mesh(head, new THREE.TorusGeometry(0.85, 0.034, 8, 64), gold, 0, 0.49, -0.06);
  brim.rotation.x = Math.PI / 2; brim.scale.y = 0.84;
  // Front visor stays over the brows while the center crest rises between the oni horns.
  mesh(head, band(1.59, 0.095, 0.19, 0.08, 0.035), lacquer, 0, 0.515, 0.50);
  mesh(head, band(1.62, 0.018, 0.018, 0.08, 0.035), gold, 0, 0.467, 0.61);
  // Maedate: a broad engraved crescent on a gilt boss.
  const crescent = mesh(head, crescentGeometry(), materials.goldEngraved || gold, 0, 1.02, 0.66);
  crescent.scale.set(1.14, 1.14, 1.4);
  // Fine chased borders and radiating chisel marks break up the broad maedate
  // with ornament cut to its curved silhouette, rather than another glowing slab.
  const etching=materials.goldEtching=gold.clone();
  etching.color.set(0x3f2a12);etching.roughness=.65;etching.metalness=.62;
  const chasing=new THREE.Group();head.add(chasing);chasing.position.copy(crescent.position);chasing.scale.copy(crescent.scale);
  cord(chasing,[[-.52,.29,.061],[-.37,.07,.061],[-.2,-.048,.061],[0,-.087,.061],[.2,-.048,.061],[.37,.07,.061],[.52,.29,.061]],etching,.0048,44);
  cord(chasing,[[-.50,.30,.061],[-.30,.204,.061],[0,.175,.061],[.30,.204,.061],[.50,.30,.061]],etching,.004,40);
  for(let i=-8;i<=8;i++){
    const x=i*.05,low=-.055+.31*Math.pow(Math.abs(x)/.46,1.7);
    cord(chasing,[[x,low,.061],[x*1.035,low+.031,.061]],etching,.0036,2);
  }
  mesh(head, new THREE.CylinderGeometry(0.11, 0.12, 0.05, 28), gold, 0, 0.93, 0.74).rotation.x = Math.PI / 2;
  mesh(head, new THREE.SphereGeometry(0.075, 18, 12), gold, 0, 0.93, 0.77).scale.set(1, 1, 0.6);

  // Sculpted keratin horns retain their sweep, with broken longitudinal growth
  // grain instead of perfectly spaced horizontal bands of plastic-like gloss.
  const hornMat = skinMaterial(new THREE.MeshPhysicalMaterial({ color: 0x211417, roughness: .52, metalness: .03,
    clearcoat: .28, clearcoatRoughness: .5, vertexColors: true, envMapIntensity: .46 }),
    { relief: 'skinNoise(vec3(vSkinPos.x * 9.0, vSkinPos.y * 3.5, vSkinPos.z * 9.0)) * 0.84 + skinNoise(vSkinPos * 17.0) * 0.16', scale: 10, bump: .010 });
  // Cylindrical growth coordinates follow the whole bend and meet at the seam;
  // world-axis noise made transverse stripes where the horns swept outward.
  const hornSurface = hornMat.onBeforeCompile;
  hornMat.onBeforeCompile = shader => {
    hornSurface(shader);
    shader.vertexShader = shader.vertexShader.replace('vSkinPos = position;',
      'vSkinPos = vec3(cos(uv.x * 6.28318530718), uv.y, sin(uv.x * 6.28318530718));');
  };
  hornMat.customProgramCacheKey = () => 'oni-horn-growth-v2';
  const hornGeo = hornGeometry();
  mesh(head, hornGeo, hornMat).userData.noShadow = true;
  const collarPath = chain([[0.54, 0.64, 0.15], [0.72, 0.8, 0.18]], [0.235, 0.215], 4);
  const collarGeo = polygonize((x, y, z) => collarPath(Math.abs(x), y, z), {
    min: [-1.02, 0.36, -0.12], max: [1.02, 1.06, 0.45], cell: 0.028, ao: { dist: 0.05 },
  });
  materials.hornCollar = new THREE.MeshStandardMaterial({ color: 0xc29446, metalness: 0.8, roughness: 0.38, vertexColors: true });
  mesh(head, collarGeo, materials.hornCollar).userData.noShadow = true;

  // Gilt horn tips and two engraved rings follow the horn's own sweep.
  {
    const hc = new THREE.CatmullRomCurve3([[.62, .7, .14], [1.02, .92, .18], [1.32, 1.3, .16], [1.36, 1.74, .1], [1.2, 2.08, .04], [.98, 2.26, 0]].map(p => new THREE.Vector3(...p)));
    const hr = new THREE.CatmullRomCurve3([.21, .18, .14, .095, .045, .001].map((r, i) => new THREE.Vector3(r, i, 0)));
    const tipGeo = [], ringGeo = [];
    const steps = 18, sides = 14, t0 = .8;
    const frames = hc.computeFrenetFrames(80, false);
    const frameAt = (t) => Math.min(80, Math.round(t * 80));
    for (const side of [-1, 1]) {
      const pos = [], idx = [];
      for (let j = 0; j <= steps; j++) {
        const t = t0 + (1 - t0) * j / steps, p = hc.getPoint(t), r = hr.getPoint(t).x * 1.07 + .002, f = frameAt(t);
        for (let k = 0; k <= sides; k++) {
          const a = k / sides * TAU, n = frames.normals[f], b = frames.binormals[f];
          pos.push((p.x + r * (Math.cos(a) * n.x + Math.sin(a) * b.x)) * side, p.y + r * (Math.cos(a) * n.y + Math.sin(a) * b.y), p.z + r * (Math.cos(a) * n.z + Math.sin(a) * b.z));
          if (j < steps && k < sides) { const q = j * (sides + 1) + k; if (side > 0) idx.push(q, q + 1, q + sides + 1, q + 1, q + sides + 2, q + sides + 1); else idx.push(q, q + sides + 1, q + 1, q + 1, q + sides + 1, q + sides + 2); }
        }
      }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
      tipGeo.push(g);
      for (const t of [.42, .62]) {
        const p = hc.getPoint(t), tan = hc.getTangent(t), r = hr.getPoint(t).x * 1.04;
        const ring = new THREE.TorusGeometry(r, .016, 6, 28);
        ring.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), tan));
        ring.translate(p.x, p.y, p.z);
        if (side < 0) { ring.scale(-1, 1, 1); const ix = ring.index.array; for (let i = 0; i < ix.length; i += 3) { const tmp = ix[i]; ix[i] = ix[i + 1]; ix[i + 1] = tmp; } ring.computeVertexNormals(); }
        ringGeo.push(ring);
      }
    }
    const gilt = materials.goldEngraved || gold;
    mesh(head, mergeGeometries(tipGeo), gilt).userData.noShadow = true;
    mesh(head, mergeGeometries(ringGeo.map(g => g.toNonIndexed ? g : g)), gilt).userData.noShadow = true;
  }

  // A katana rides across the back; its wrapped hilt rises over the left shoulder.
  {
    const k = new THREE.Group();
    k.position.set(-1.34, .6, -.36);
    k.rotation.set(-.18, 0, .64);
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
    const tsukaMat = new THREE.MeshStandardMaterial({ map: tex, color: tex ? 0xffffff : 0x2a2124, roughness: .8 });
    const tsuka = mesh(k, new THREE.CylinderGeometry(.04, .046, .6, 16, 1), tsukaMat, 0, .37, 0);
    tsuka.scale.set(1, 1, .78);
    mesh(k, new THREE.CylinderGeometry(.044, .042, .05, 16), gold, 0, .69, 0).scale.set(1, 1, .8);
    mesh(k, new THREE.SphereGeometry(.044, 14, 8, 0, TAU, 0, Math.PI / 2), gold, 0, .715, 0).scale.set(1, .5, .8);
    mesh(k, new THREE.CylinderGeometry(.05, .05, .045, 16), gold, 0, .07, 0).scale.set(1, 1, .8);
    const tsuba = mesh(k, new THREE.CylinderGeometry(.115, .115, .022, 32), black, 0, .035, 0);
    tsuba.scale.set(1, 1, .86);
    mesh(k, new THREE.TorusGeometry(.113, .007, 6, 40), gold, 0, .035, 0).rotation.x = Math.PI / 2;
    for (const s of [-1, 1]) mesh(k, new THREE.SphereGeometry(.018, 10, 6), gold, 0, .34 + s * .05, s * .036).scale.set(.7, 1.8, .5);
    // The lacquered scabbard mouth disappears behind the shoulder.
    mesh(k, new THREE.CylinderGeometry(.05, .05, .5, 16), black, 0, -.24, 0).scale.set(1, 1, .7);
    mesh(k, new THREE.CylinderGeometry(.053, .053, .035, 16), gold, 0, .0, 0).scale.set(1, 1, .72);
    cord(k, [[.05, -.05, 0], [.12, -.16, .03], [.09, -.3, .05], [.03, -.36, .03]], silk, .012, 12);
  }

  // Fukigaeshi: folded-back flaps at the temples, black lacquer, gilt border and a gold mon.
  for (const side of [-1, 1]) {
    const f = new THREE.Group();
    f.position.set(side * 0.86, 0.52, 0.36);
    f.rotation.set(0, side * 0.95, side * -0.08);
    f.scale.setScalar(1.3);
    head.add(f);
    mesh(f, band(0.44, 0.36, 0.06, 0.05, 0.02), black, 0, 0, 0);
    mesh(f, new THREE.TorusGeometry(0.2, 0.014, 6, 40), gold, 0, 0, 0.06).scale.set(1.08, 0.88, 1);
    mesh(f, new THREE.CylinderGeometry(0.1, 0.1, 0.02, 28), gold, 0, 0, 0.075).rotation.x = Math.PI / 2;
    for (let k = 0; k < 12; k++) {
      const a = (k / 12) * TAU;
      const petal = mesh(f, new THREE.SphereGeometry(0.03, 8, 6), gold, Math.cos(a) * 0.07, Math.sin(a) * 0.07, 0.09);
      petal.scale.set(0.55, 1.4, 0.5);
      petal.rotation.z = a - Math.PI / 2;
    }
    mesh(f, new THREE.SphereGeometry(0.03, 10, 8), core, 0, 0, 0.1);
  }

  // Shikoro: splayed, nested back-neck guards, visible around the hair and ears.
  let shikoroMats = null;
  // The lames flare outward row by row and wrap forward past the ears, so the helmet frames
  // the mask in the classic bell silhouette; each row is laced and edged in gold.
  for (let row = 0; row < 5; row++) {
    const radius = 0.82 + row * 0.09;
    const y = 0.37 - row * 0.2;
    const wrap = 0.12, start = Math.PI / 2 - wrap, len = Math.PI + wrap * 2;
    const plate = new THREE.CylinderGeometry(radius, radius + 0.1, 0.225, 56, 1, true, start, len);
    shikoroMats ||= [lacquer.clone(), black.clone()].map((m) => { m.side = THREE.DoubleSide; return m; });
    mesh(head, plate, shikoroMats[row % 2], 0, y, -0.09).userData.noShadow = true;
    const rim = [], top = [];
    for (let j = 0; j <= 40; j++) {
      const a = start + j / 40 * len;
      rim.push([Math.sin(a) * (radius + 0.102), y - 0.112, -0.09 + Math.cos(a) * (radius + 0.102)]);
    }
    cord(head, rim, gold, 0.015, 48);
    // Paired lacing down each lame.
    for (let j = 1; j < 14; j++) {
      const a = start + j / 14 * len, r0 = radius + 0.025, r1 = radius + 0.085;
      for (const da of [-0.025, 0.025]) {
        cord(head, [[Math.sin(a + da) * r0, y + 0.085, -0.09 + Math.cos(a + da) * r0],
          [Math.sin(a - da) * (r0 + r1) / 2, y, -0.09 + Math.cos(a - da) * (r0 + r1) / 2],
          [Math.sin(a + da) * r1, y - 0.085, -0.09 + Math.cos(a + da) * r1]], thread, 0.008, 6);
      }
    }
    // Gilt rivets at the ends of the top lame (the fukigaeshi turn-backs).
    if (row === 0) for (const e of [start + 0.04, start + len - 0.04]) {
      mesh(head, new THREE.SphereGeometry(0.03, 10, 8), gold, Math.sin(e) * (radius + 0.06), y + 0.02, -0.09 + Math.cos(e) * (radius + 0.06));
    }
  }

  // Twelve darker underlocks carry the volume, with separated roots tucked under
  // the helmet. The outer locks follow their sweep without becoming a comb.
  for (const side of [-1, 1]) {
    const locks = [];
    for (let i = 0; i < 12; i++) {
      const u = i / 11, x0 = side * (.63 + .28 * u), y0 = .445 - .1 * u, z0 = .16 - .53 * u;
      const len = 1.64 + .23 * Math.sin(i * 2.3) - u * .08, bend = .075 * Math.sin(i * 1.7);
      locks.push(lockGeometry([[x0, y0, z0], [x0 + side * (.15 + .14 * u + bend), y0 - len * .22, z0 + .10],
        [x0 + side * (.31 + .23 * u + bend), y0 - len * .48, z0 + .23],
        [x0 + side * (.29 + .20 * u + .09 * Math.cos(i * 1.7)), y0 - len * .76, z0 + .34],
        [x0 + side * (.20 + .11 * u + .13 * Math.sin(i * 1.2)), y0 - len, z0 + .40]],
      .1 + .03 * (.5 + .5 * Math.sin(i * 2.1)), .055, 18, 6, i / 12, .58 + .08 * (i % 3) / 2));
    }
    const lockGeo = mergeGeometries(locks);
    for (const lock of locks) lock.dispose();
    const under = mesh(head, lockGeo, hair);
    under.userData.noShadow = true;
    keep.push(under);
  }
  for (const side of [-1, 1]) {
    const h = mesh(head, hairGeometry(side, 84, side > 0 ? 7 : 19), hair);
    h.userData.noShadow = true;
    keep.push(h);
  }

  // Red silk cords with agemaki knots and tassels hang down the chest from the collar.
  for (const side of [-1, 1]) {
    cord(body, [[side * 0.36, 0.66, 0.5], [side * 0.48, 0.42, 0.66], [side * 0.56, 0.18, 0.7]], silk, 0.026, 18);
    const t = tassel(body, silk, gold, 0.36);
    t.position.set(side * 0.57, 0.14, 0.72);
    tassels.push({ group: t, side });
    movers.push(t);
  }
  // A short center cord drops from the collar to the mon.
  cord(body, [[0, 0.62, 0.55], [0, 0.42, 0.68], [0, 0.3, 0.7]], silk, 0.02, 10);

  if (shikoroMats) materials.shikoro = shikoroMats;
  return {
    movers,
    keep,
    update(dt, t, audio, perf) {
      const awake = 1 - perf.sleep;
      thread.emissive.copy(thread.color);
      thread.emissiveIntensity = (.035 + audio.beat * .24 + audio.mid * .08) * perf.dim;
      mon.scale.setScalar(1 + audio.bass * 0.065 + audio.beat * 0.045);
      mon.position.z = 0.66 + audio.sub * 0.055;
      for (let i = 0; i < shoulders.length; i++) {
        const s = shoulders[i];
        s.group.position.y = 0.37 + perf.breathe * 0.012 + audio.sub * 0.028;
        const nod = Number.isFinite(perf.nod) ? Math.max(-1, Math.min(1, perf.nod)) : 0;
        s.group.rotation.z = s.side * (-0.11 + audio.sub * 0.025 + nod * 0.035);
      }
      hairUniforms.uTime.value = t;
      hairUniforms.uSway.value = 0.35 + 0.65 * awake + audio.bass * 0.4;
      for (let i = 0; i < tassels.length; i++) {
        const tz = tassels[i];
        tz.group.rotation.z = Math.sin(t * 1.3 + i * 1.7) * 0.06 + audio.beat * 0.05 * tz.side;
        tz.group.rotation.x = Math.sin(t * 0.9 + i) * 0.04 - audio.sub * 0.05;
      }
    },
  };
}
