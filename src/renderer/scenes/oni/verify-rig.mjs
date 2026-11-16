// Run with: node --no-warnings src/renderer/scenes/oni/verify-rig.mjs
// CPU geometry/rig checks complement the rendered snapshots; they do not claim
// to validate shader appearance, GPU timing, or all oblique viewing angles.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as THREE from 'three';
import { Oni } from './character.js';
import { createSafeSignals, updateSafeSignals } from './signals.js';
import { AudioEngine } from '../../audio.js';
import { Performer } from '../../core/performer.js';

const manifest = JSON.parse(fs.readFileSync(new URL('./scene.json', import.meta.url), 'utf8'));
const oni = new Oni({ shadows: true });
const audio = { beat: 0, bass: 0, sub: 0, mid: 0, high: 0, jaw: 0, silentFor: 0 };
let perf = createSafeSignals();
const report = { checks: [], geometry: {}, mouth: {}, palettes: [] };
const check = (name, fn) => { fn(); report.checks.push(name); };
let deformedGeometryChecks = 0;

// collapsedNormals: the cavity's throat row meets in one point and keeps zero normals by design
// (core/mouth.js shades those from the facet).
function inspectGeometry(g, label, normalsRequired = false, collapsedNormals = false) {
  const p = g.attributes.position, normal = g.attributes.normal;
  assert.ok(p?.itemSize === 3, `${label}: missing 3D positions`);
  assert.ok(!normalsRequired || normal, `${label}: lit geometry is missing normals`);
  assert.ok(!normal || (normal.itemSize === 3 && normal.count === p.count), `${label}: mismatched normals`);
  const elements = g.index?.count ?? p.count;
  assert.equal(elements % 3, 0, `${label}: incomplete triangle`);
  const active = new Set();
  for (let i = 0; i < elements; i++) {
    const vertex = g.index ? g.index.getX(i) : i;
    assert.ok(Number.isInteger(vertex) && vertex >= 0 && vertex < p.count, `${label}: invalid vertex index ${vertex}`);
    active.add(vertex);
  }
  // Indexed primitives may contain unused duplicated poles. Only those unused
  // vertices are excluded; every referenced vertex is checked, for all materials.
  for (const i of active) {
    for (const [name, a] of [['position', p], ['normal', normal]]) {
      if (!a) continue; // The unlit cavity shader does not consume normals.
      assert.ok(Number.isFinite(a.getX(i)) && Number.isFinite(a.getY(i)) && Number.isFinite(a.getZ(i)), `${label}: nonfinite ${name} at vertex ${i}`);
    }
    if (normal && !collapsedNormals) assert.ok(Math.hypot(normal.getX(i), normal.getY(i), normal.getZ(i)) >= 0.5, `${label}: short normal at vertex ${i}`);
  }
  return { triangles: elements / 3, positions: p.count, activePositions: active.size, unreferencedPositions: p.count - active.size };
}

function update(t = 1) {
  oni.update(1 / 60, t, audio, perf);
  oni.group.updateMatrixWorld(true);
  oni.cavity.geometry.computeBoundingSphere();
  inspectGeometry(oni.cavity.geometry, 'deformed mouth cavity', false, true);
  deformedGeometryChecks++;
}

function reset() {
  perf = createSafeSignals();
  Object.assign(audio, { beat: 0, bass: 0, sub: 0, mid: 0, high: 0, jaw: 0 });
  oni.kick = undefined; // Each independent pose starts with an untriggered envelope.
  update();
}

function point(group, x, y, z) {
  return group.localToWorld(new THREE.Vector3(x, y, z));
}

function visibleMeshes() {
  const meshes = [];
  oni.group.traverseVisible(o => { if (o.isMesh) meshes.push(o); });
  return meshes;
}

function frontHit(worldPoint, meshes = visibleMeshes()) {
  const ray = new THREE.Raycaster(worldPoint.clone().add(new THREE.Vector3(0, 0, 4)), new THREE.Vector3(0, 0, -1));
  return ray.intersectObjects(meshes, false)[0];
}

function descendsFrom(object, ancestor) {
  for (let p = object; p; p = p.parent) if (p === ancestor) return true;
  return false;
}

oni.setPalette({ ...manifest.palettes[0], glow: 0.8 });
update();

check('Every referenced position and normal is finite, and every referenced normal has length', () => {
  let meshes = 0, triangles = 0, positions = 0, activePositions = 0, unreferencedPositions = 0;
  const geometries = new Set();
  oni.group.traverse(o => {
    if (!o.isMesh) return;
    meshes++;
    const g = o.geometry;
    geometries.add(g);
    const stats = inspectGeometry(g, `mesh ${meshes}`, o.material.isMeshStandardMaterial, o === oni.cavity);
    triangles += stats.triangles;
    positions += stats.positions;
    activePositions += stats.activePositions;
    unreferencedPositions += stats.unreferencedPositions;
  });
  report.geometry = { meshes, geometries: geometries.size, triangles, positions, activePositions, unreferencedPositions };
  assert.ok(meshes < 95, 'static ornaments should remain merged');
  // The reference character already contained 267,822 triangles. This rounded
  // CPU ceiling catches growth beyond it; snapshots still enforce the complete
  // scene's 400k rendered-triangle budget, including environment and shadow passes.
  assert.ok(triangles <= 270000, 'character geometry exceeds its reference budget');
});

check('Open mouth has a substantially larger world-space lip gap and a sealed central interior', () => {
  reset();
  const closedTop = point(oni.upperLip, 0, -0.135, 1.01);
  const closedBottom = point(oni.jawShape, 0, -0.33, 0.99);
  const closedGap = closedTop.y - closedBottom.y;
  assert.equal(oni.fire.visible, false);
  perf.mouth.open = 1;
  update();
  const openTop = point(oni.upperLip, 0, -0.135, 1.01);
  const openBottom = point(oni.jawShape, 0, -0.33, 0.99);
  const openGap = openTop.y - openBottom.y;
  report.mouth.closedGap = closedGap;
  report.mouth.openGap = openGap;
  report.mouth.gapRatio = openGap / closedGap;
  assert.ok(openGap > closedGap * 3.5);
  assert.equal(oni.fire.visible, true);
  // Raycasts through the middle of the exposed aperture must hit opaque
  // backing/fire rather than exit through to the chest or background.
  let sampled = 0;
  for (const x of [-0.22, 0, 0.22]) for (const fy of [0.3, 0.5, 0.7]) {
    const hit = frontHit(new THREE.Vector3(x, openTop.y - openGap * fy, 0));
    assert.ok(hit, `unsealed aperture at x=${x}, fraction=${fy}`);
    assert.ok(descendsFrom(hit.object, oni.head), 'mouth ray escaped onto torso');
    sampled++;
  }
  report.mouth.interiorRays = sampled;
});

check('Wide and rounded visemes move both lips; rounded lips narrow and move forward', () => {
  reset(); perf.mouth.open = 0.55; update();
  const neutralX = point(oni.upperLip, 0.43, -0.19, 0.81).x;
  const neutralZ = point(oni.upperLip, 0, -0.135, 1.01).z;
  perf.mouth.wide = 1; update();
  const wideX = point(oni.upperLip, 0.43, -0.19, 0.81).x;
  const wideJawX = point(oni.jawShape, 0.43, -0.29, 0.73).x;
  perf.mouth.wide = 0; perf.mouth.round = 1; update();
  const roundX = point(oni.upperLip, 0.43, -0.19, 0.81).x;
  const roundZ = point(oni.upperLip, 0, -0.135, 1.01).z;
  const roundJawX = point(oni.jawShape, 0.43, -0.29, 0.73).x;
  assert.ok(wideX > neutralX && roundX < neutralX && wideJawX > roundJawX);
  assert.ok(roundZ > neutralZ + 0.04);
  report.mouth.upperHalfWidths = { neutral: neutralX, wide: wideX, round: roundX };
});

check('There is no tongue; vocals drive spirit fire and the shaded lining responds to opening and standby', () => {
  reset(); perf.mouth.open = 1; perf.glow.mouth = 3.45; update();
  assert.ok(!oni.materials.tongue, 'the tongue was removed at the user request');
  assert.equal(oni.fire.material.transparent, true);
  assert.equal(oni.fire.material.depthWrite, false);
  assert.ok(oni.cavity.geometry.attributes.uv.count === oni.cavity.geometry.attributes.position.count);
  const loud = oni.fireMat.uniforms.intensity.value;
  perf.glow.mouth = .25; update();
  const quiet = oni.fireMat.uniforms.intensity.value;
  assert.ok(loud > quiet * 1.5, 'vocal energy no longer brightens spirit fire');
  const lining = oni.throatMat.uniforms;
  const openPower = lining.uPower.value, openGlow = lining.uGlowPower.value;
  assert.ok(Number.isFinite(openPower) && openPower > 0 && Number.isFinite(openGlow) && openGlow > 0);
  perf.mouth.open = 0; update();
  assert.ok(openPower > lining.uPower.value && openGlow > lining.uGlowPower.value * 2, 'opening no longer lights the lining');
  perf.mouth.open = 1; perf.dim = .4; update();
  assert.ok(Math.abs(lining.uPower.value / openPower - .4) < 1e-9);
  assert.ok(Math.abs(lining.uGlowPower.value / openGlow - .4) < 1e-9);
  report.mouth.vocalFire = { quiet, loud };
  report.mouth.lining = { openPower, openGlow, standbyPower: lining.uPower.value, standbyGlow: lining.uGlowPower.value };
});

check('Fire and throat do not appear in front of the visible chin across 12 viseme poses', () => {
  let rays = 0;
  const externalOcclusions = [];
  for (const opening of [0, 0.25, 0.6, 1]) for (const viseme of ['neutral', 'wide', 'round']) {
    reset(); perf.mouth.open = opening;
    if (viseme !== 'neutral') perf.mouth[viseme] = 1;
    update();
    for (const x of [-0.18, 0, 0.18]) {
      const chin = point(oni.jawShape, x, -0.59, 0.82);
      const hit = frontHit(chin);
      assert.ok(hit, `missing chin at ${opening}/${viseme}/${x}`);
      assert.notEqual(hit.object, oni.fire, `fire in front of chin at ${opening}/${viseme}/${x}`);
      assert.notEqual(hit.object, oni.cavity, `cavity in front of chin at ${opening}/${viseme}/${x}`);
      if (!descendsFrom(hit.object, oni.jawShape)) externalOcclusions.push({
        opening, viseme, x, material: Object.keys(oni.materials).find(k => oni.materials[k] === hit.object.material) ?? 'other',
        chinWorld: chin.toArray(), firstSurfaceWorld: hit.point.toArray(),
      });
      rays++;
    }
  }
  report.mouth.chinRays = rays;
  report.mouth.chinExternalOcclusions = externalOcclusions;
});

check('Cursor changes turn the face and move both irises; happy, sleep and wake remain expressive', () => {
  reset();
  const shared = new Performer();
  const control = { ...audio, active: true, energy: 0, sibilance: 0, tone: 0 };
  const safe = createSafeSignals();
  for (let i = 0; i < 180; i++) shared.update(1 / 60, i / 60, control, { active: true, look: { x: 1, y: 0.5 } });
  updateSafeSignals(safe, shared, control, 3); perf = safe; update(3);
  assert.ok(oni.head.rotation.y > 0.25 && oni.head.rotation.x > 0.02);
  for (const eye of oni.eyes) {
    // The irises lead the head: once it has turned toward the cursor they sit a little past centre.
    assert.ok(eye.material.uniforms.look.value.x > 0.4);
    assert.ok(eye.material.uniforms.look.value.y < -0.4);
  }
  perf = createSafeSignals(); perf.eyeOpen = 0; update();
  for (const eye of oni.eyes) assert.equal(eye.material.uniforms.openness.value, 0);
  perf.happy = 1; perf.eyeOpen = 1; update();
  for (const brow of oni.brows) assert.ok(brow.position.y > 0.02);
  for (const eye of oni.eyes) assert.equal(eye.material.uniforms.happy.value, .15);
  const awake = oni.eyes.map(eye => eye.material.uniforms.intensity.value);
  perf.sleep = 1; perf.awake = 0; perf.dim = 0.4; perf.eyeOpen = 0.12; perf.pitch = 0.2; update();
  for (const [i, eye] of oni.eyes.entries()) {
    assert.equal(eye.material.uniforms.openness.value, .12);
    assert.ok(eye.material.uniforms.intensity.value < awake[i] * .45, 'standby eyes did not dim');
  }
  assert.ok(oni.head.rotation.x > 0.15);
  perf.sleep = 0; perf.awake = 1; perf.dim = 1; perf.wake = 1; perf.eyeOpen = 1.3; update();
  for (const [i, eye] of oni.eyes.entries()) {
    assert.equal(eye.material.uniforms.openness.value, 1.3);
    assert.ok(eye.material.uniforms.intensity.value > awake[i] * 1.15, 'wake eyes did not flare above the awake baseline');
  }
});

check('Breathing, nods, bass, sub and kick flashes animate the body and its accents', () => {
  reset(); perf.breathe = -1; update(10);
  const lowBody = oni.body.position.y;
  perf.breathe = 1; update(10);
  assert.ok(oni.body.position.y > lowBody + .03, 'body stopped breathing');
  perf.pitch = .1; perf.yaw = .2; perf.roll = .1; update(10);
  const noNod = oni.head.rotation.x;
  assert.equal(oni.head.rotation.y, .2); assert.equal(oni.head.rotation.z, .1);
  perf.nod = 1; update(10);
  assert.ok(oni.head.rotation.x > noNod + .1, 'head stopped nodding');
  const calmScale = oni.armor.movers.map(m => m.scale.x);
  audio.bass = 1; update(10);
  assert.ok(oni.armor.movers.some((m, i) => m.scale.x > calmScale[i] + .05), 'bass stopped pulsing the core');
  const calmPosition = oni.armor.movers.map(m => m.position.clone());
  audio.sub = 1; update(10);
  assert.ok(oni.armor.movers.some((m, i) => m.position.z > calmPosition[i].z + .04), 'sub stopped pumping the core');
  assert.ok(oni.armor.movers.filter((m, i) => m.position.y > calmPosition[i].y + .02).length >= 2, 'sub stopped lifting the shoulders');
  const colorEnergy = key => oni.materials[key].color.toArray().reduce((sum, v) => sum + v, 0);
  // The lacing and cords glow in their own colour (emissive); their albedo is never touched.
  const colorKeys = ['trim', 'core'], emissiveKeys = ['gold', 'goldEngraved', 'hair', 'cord'].filter(key => oni.materials[key]);
  const colors = colorKeys.map(colorEnergy), emission = emissiveKeys.map(key => oni.materials[key].emissiveIntensity);
  const eyes = oni.eyes.map(eye => eye.material.uniforms.intensity.value), throat = oni.throatMat.uniforms.uGlowPower.value;
  const beforeBeatY = oni.body.position.y;
  audio.beat = 1; perf.beatHit = true; update(10.25);
  for (const [i, key] of colorKeys.entries()) assert.ok(colorEnergy(key) > colors[i], `${key} no longer flashes on kicks`);
  for (const [i, key] of emissiveKeys.entries()) assert.ok(oni.materials[key].emissiveIntensity > emission[i], `${key} no longer flashes on kicks`);
  for (const [i, eye] of oni.eyes.entries()) assert.ok(eye.material.uniforms.intensity.value > eyes[i], 'eyes no longer flash on kicks');
  assert.ok(oni.throatMat.uniforms.uGlowPower.value > throat, 'throat no longer flashes on kicks');
  assert.ok(oni.body.position.y < beforeBeatY - .01, 'body stopped bobbing on kicks');
});

check('Live palettes reuse the rig and change lacquer, gold, hair, eyes and spirit fire', () => {
  reset();
  assert.ok(manifest.palettes.length >= 3, 'at least three live palettes are required');
  const geometryRefs = [];
  oni.group.traverse(o => { if (o.isMesh) geometryRefs.push(o.geometry); });
  for (const p of manifest.palettes) {
    oni.setPalette({ ...p, glow: 0.75 }); update();
    for (const [key, field] of [['lacquer', 'lacquer'], ['gold', 'metal'], ['hair', 'hair']]) {
      assert.ok(oni.materials[key].color.equals(new THREE.Color(p[field])));
    }
    const color = new THREE.Color(p.primary).multiplyScalar(0.75);
    assert.ok(oni.eyes[0].material.uniforms.color.value.equals(color));
    assert.ok(oni.fireMat.uniforms.color.value.equals(color));
    report.palettes.push(p.id);
  }
  const current = []; oni.group.traverse(o => { if (o.isMesh) current.push(o.geometry); });
  assert.deepEqual(current, geometryRefs);
});

check('Safe signals preserve 600 shared frames and beat events, and bound synthetic invalid input', () => {
  const a = new AudioEngine({ demo: true }), p = new Performer(), safe = createSafeSignals();
  const refs = [safe.look, safe.mouth, safe.glow];
  for (let i = 0; i < 600; i++) {
    const t = i / 60; a.update(1 / 60); p.update(1 / 60, t, a, { active: false });
    updateSafeSignals(safe, p, a, t);
    for (const key of ['sleep', 'awake', 'wake', 'dim', 'happy', 'nod', 'yaw', 'pitch', 'roll', 'eyeOpen', 'blink']) assert.equal(safe[key], p[key]);
    assert.deepEqual(safe.mouth, p.mouth);
    assert.equal(safe.beatHit, p.beatHit);
    perf = safe; Object.assign(audio, a); update(t);
  }
  assert.equal(refs[0], safe.look); assert.equal(refs[1], safe.mouth); assert.equal(refs[2], safe.glow);
  // The manager fixed the shared startup delta; do not require that old bug
  // to reproduce. Inject bad signals directly to test Oni's retained boundary.
  const brokenPerf = createSafeSignals();
  brokenPerf.nod = 1e20; brokenPerf.pitch = NaN; brokenPerf.mouth.open = Infinity;
  updateSafeSignals(safe, brokenPerf, audio, -0.4);
  assert.ok(Math.abs(safe.nod) <= 0.3 && Math.abs(safe.pitch) <= 0.5);
  assert.ok(safe.mouth.open >= 0 && safe.mouth.open <= 1);
});

report.geometry.deformedGeometryChecks = deformedGeometryChecks;
console.log(JSON.stringify(report, null, 2));
