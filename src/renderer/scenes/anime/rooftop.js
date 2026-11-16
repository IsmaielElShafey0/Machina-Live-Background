import * as THREE from 'three';
import { mergeStatic } from '../../core/geometry.js';
import { NOISE } from './skyline.js';
import { glowSprite } from '../../core/glow.js';

// Rooftop terrace in front of the skyline: a glass balustrade with neon handrails and floor
// lamps, a speaker stack on each side of the stage, planters at the corners and a rain-wet tiled
// floor with real puddles. The floor reflection is traced analytically against the rail plane
// (neon strip, lamps, glass, sky above), so the streaks flash with the same uniforms as the
// lights that cast them. The kick reaches the terrace a moment after it leaves Aiko: rail,
// then lamps (outward), then planters.

export const FLOOR_Y = -0.61, RAIL_Z = -3.4, RAIL_TOP = 0.97;
const LAMPS = [-4.05, -2.7, 2.7, 4.05];
const SPEAKER_X = 3.5, SPEAKER_Z = -2.5;

const VERT = /* glsl */ `
varying vec3 vW;
void main(){ vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`;

const FLOOR_FRAG = /* glsl */ `
uniform float uTime, uDim;
uniform vec3 uNeonL, uNeonR, uHorizon, uLampL, uLampR, uPlantL, uPlantR, uSpkL, uSpkR;
uniform vec4 uLampX;
varying vec3 vW;
${NOISE}
vec3 lampCol(float x){ return x < 0. ? uLampL : uLampR; }
void main(){
  const float FY = ${FLOOR_Y.toFixed(3)}, RZ = ${RAIL_Z.toFixed(3)}, TOP = ${RAIL_TOP.toFixed(3)};
  vec3 P = vW, V = normalize(P - cameraPosition), R = reflect(V, vec3(0., 1., 0.));
  vec2 tc = P.xz / .95, ti = floor(tc), tf = fract(tc), fw = fwidth(tc);
  float grout = 1. - clamp(min(min(tf.x, 1. - tf.x) / max(fw.x, 1e-4), min(tf.y, 1. - tf.y) / max(fw.y, 1e-4)) * .6, 0., 1.);
  // Puddles: standing water with a crisp edge is a mirror; the damp tile around it only smears.
  float pool = fbm(P.xz * vec2(.45, .9) + 3.);
  float wet = smoothstep(.36, .70, pool), puddle = smoothstep(.535, .56, pool) * (1. - grout * .5);
  vec3 base = vec3(.005, .006, .014) * (.7 + .6 * h21(ti)) * (1. - grout * .6) * (1.5 - puddle);
  // Mirror ray traced to the balustrade plane.
  float s = (RZ - P.z) / min(R.z, -1e-3);
  vec3 Q = P + R * s;
  float h = Q.y - FY, rough = mix(mix(.08, .03, wet), .006, puddle);
  float bh = .012 + rough * s * .5, bx = .02 + rough * s * .1;
  vec3 neon = mix(uNeonL, uNeonR, smoothstep(-.4, .4, Q.x));
  vec3 refl = neon * exp(-sq((h - TOP - .07) / bh));
  refl += neon * .3 * exp(-sq((h - .015) / (bh * 1.5)));
  // The city beyond the rail reflects as vertical colour streaks (dimmer through the glass).
  float cn = vnoise(vec2(Q.x * 2.4, 3.)), cm = vnoise(vec2(Q.x * .6, 9.));
  vec3 city = mix(uNeonL, uNeonR, step(.5, cm)) * cn * cn * cn * .55 + uHorizon * .25;
  refl += city * (smoothstep(0., .08, h) * (1. - smoothstep(TOP - .05, TOP, h)) * .35 + smoothstep(TOP + .1, TOP + .6, h) * exp(-(h - TOP) * .25));
  for (int i = 0; i < 4; i++) {
    float dx = (Q.x - uLampX[i]) / (bx + .1), dh = (h - .05) / (bh * 2.5 + .05);
    refl += lampCol(uLampX[i]) * exp(-dx * dx - dh * dh) * .9;
  }
  float pp = abs(fract(Q.x / 1.35 + .5) - .5) * 1.35;
  refl *= mix(.3, 1., smoothstep(.03, .07 + bx, pp));
  float fres = .04 + .96 * pow(1. - clamp(-V.y, 0., 1.), 5.);
  float streak = mix(.5 + .5 * vnoise(vec2(P.x * 9., P.z * .7)), 1., puddle);
  vec3 col = base + refl * fres * mix(mix(.6, 1.5, wet), 2.6, puddle) * streak * (1. - grout * .6);
  // Light pools from the lamps, the planter strips and the speakers' rings.
  for (int i = 0; i < 4; i++) { vec2 d = vec2(P.x - uLampX[i], (P.z - RZ) * 1.5); col += lampCol(uLampX[i]) * .03 * exp(-dot(d, d) * 2.2); }
  for (int k = 0; k < 4; k++) {
    float sx = (k < 2 ? 5.25 : 10.6) * (mod(float(k), 2.) < .5 ? -1. : 1.);
    vec2 d = vec2(max(abs(P.x - sx) - .85, 0.), max(P.z - (-2.35), 0.) * 2.);
    col += (mod(float(k), 2.) < .5 ? uPlantL : uPlantR) * .07 * exp(-dot(d, d) * 2.5) * step(-2.35, P.z);
  }
  for (int k = 0; k < 2; k++) {
    float sx = k == 0 ? ${(-SPEAKER_X).toFixed(2)} : ${SPEAKER_X.toFixed(2)};
    vec2 d = vec2(P.x - sx, (P.z - ${(SPEAKER_Z + .5).toFixed(2)}) * 1.3);
    col += (k == 0 ? uSpkL : uSpkR) * .05 * exp(-dot(d, d) * 1.6) * step(${(SPEAKER_Z + .3).toFixed(2)}, P.z);
  }
  gl_FragColor = vec4(col * uDim, 1.);
}`;

const GLASS_FRAG = /* glsl */ `
uniform float uDim;
uniform vec3 uNeonL, uNeonR, uLampL, uLampR;
uniform vec4 uLampX;
varying vec3 vW;
void main(){
  float h = (vW.y - ${FLOOR_Y.toFixed(3)}) / ${RAIL_TOP.toFixed(3)};
  vec3 neon = mix(uNeonL, uNeonR, smoothstep(-.4, .4, vW.x));
  vec3 col = neon * (.12 * exp(-(1. - h) * 8.) + .035 * exp(-h * 7.));
  for (int i = 0; i < 4; i++) { float dx = vW.x - uLampX[i]; col += (uLampX[i] < 0. ? uLampL : uLampR) * .07 * exp(-dx * dx * 5. - h * 4.); }
  float sheen = smoothstep(.6, 1., sin((vW.x * .55 + h * 1.6) * 3.1 + 1.));
  col += vec3(.012, .016, .035) * sheen;
  float a = .45;
  gl_FragColor = vec4((vec3(.004, .006, .02) * a + col) * uDim, a);
}`;

function leafTexture() {
  const c = document.createElement('canvas'); c.width = 64; c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.beginPath(); g.moveTo(32, 252);
  g.bezierCurveTo(4, 180, 6, 70, 32, 4); g.bezierCurveTo(58, 70, 60, 180, 32, 252); g.fill();
  g.strokeStyle = 'rgba(0,0,0,.55)'; g.lineWidth = 3; g.beginPath(); g.moveTo(32, 250); g.lineTo(32, 10); g.stroke();
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}

const WHITE = new THREE.Color(1, 1, 1), DUSK = new THREE.Color(.03, .015, .05);
const _c = new THREE.Color();

export class Rooftop {
  constructor(parent) {
    this.group = new THREE.Group(); parent.add(this.group);
    const lampX = new THREE.Vector4(...LAMPS);
    const col = () => ({ value: new THREE.Color() });
    // The floor is opaque and writes depth, so the depth of field focuses it by its own distance.
    this.floorMat = new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: FLOOR_FRAG,
      uniforms: { uTime: { value: 0 }, uDim: { value: 1 }, uNeonL: col(), uNeonR: col(), uHorizon: col(), uLampL: col(), uLampR: col(),
        uPlantL: col(), uPlantR: col(), uSpkL: col(), uSpkR: col(), uLampX: { value: lampX } },
    });
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(40, 5.4).rotateX(-Math.PI / 2).translate(0, FLOOR_Y, RAIL_Z + 2.7), this.floorMat);
    floor.renderOrder = -20; floor.frustumCulled = false; this.group.add(floor);
    this.glassMat = new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: GLASS_FRAG, transparent: true, premultipliedAlpha: true, depthWrite: false,
      uniforms: { uDim: { value: 1 }, uNeonL: this.floorMat.uniforms.uNeonL, uNeonR: this.floorMat.uniforms.uNeonR,
        uLampL: this.floorMat.uniforms.uLampL, uLampR: this.floorMat.uniforms.uLampR, uLampX: { value: lampX } },
    });
    const glass = new THREE.Mesh(new THREE.PlaneGeometry(40, RAIL_TOP).translate(0, FLOOR_Y + RAIL_TOP / 2, RAIL_Z), this.glassMat);
    glass.renderOrder = -19; this.group.add(glass);

    // Balustrade: posts, handrail, neon strips on top and along the base, lamps at the posts.
    const rail = new THREE.Group(); this.group.add(rail);
    const metal = new THREE.MeshStandardMaterial({ color: 0x0b0e1a, roughness: .35, metalness: .7 });
    const add = (geo, mat, x, y, z, g = rail) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); g.add(m); return m; };
    for (let k = -14; k <= 14; k++) add(new THREE.BoxGeometry(.07, RAIL_TOP + .05, .07), metal, k * 1.35, FLOOR_Y + (RAIL_TOP + .05) / 2, RAIL_Z);
    add(new THREE.BoxGeometry(40, .055, .1), metal, 0, FLOOR_Y + RAIL_TOP + .03, RAIL_Z);
    add(new THREE.BoxGeometry(40, .04, .08), metal, 0, FLOOR_Y + .02, RAIL_Z);
    const neon = () => new THREE.MeshBasicMaterial({ toneMapped: false });
    this.neonL = neon(); this.neonR = neon(); this.baseL = neon(); this.baseR = neon(); this.lampL = neon(); this.lampR = neon();
    for (const side of [-1, 1]) {
      add(new THREE.BoxGeometry(20, .022, .03), side < 0 ? this.neonL : this.neonR, side * 10, FLOOR_Y + RAIL_TOP + .068, RAIL_Z);
      add(new THREE.BoxGeometry(20, .012, .02), side < 0 ? this.baseL : this.baseR, side * 10, FLOOR_Y + .045, RAIL_Z + .05);
    }
    this.lampGlows = [];
    for (const x of LAMPS) {
      add(new THREE.BoxGeometry(.24, .07, .05), x < 0 ? this.lampL : this.lampR, x, FLOOR_Y + .05, RAIL_Z + .07);
      const g = glowSprite(.7, -15); g.scale.y = .5; g.position.set(x, FLOOR_Y + .08, RAIL_Z + .12); this.group.add(g); this.lampGlows.push(g);
    }
    mergeStatic(rail, []);
    this._speakers();
    this._planters();
  }

  // A speaker stack each side of her: the scene's bass core. The woofer cones pump with the sub
  // bass, the rings round them burn with the bass and flare on the kick.
  _speakers() {
    const box = new THREE.MeshStandardMaterial({ color: 0x0a0c15, roughness: .55, metalness: .35 });
    const cone = new THREE.MeshStandardMaterial({ color: 0x14161f, roughness: .7, metalness: .2, side: THREE.DoubleSide });
    this.spkL = new THREE.MeshBasicMaterial({ toneMapped: false }); this.spkR = new THREE.MeshBasicMaterial({ toneMapped: false });
    this.woofers = []; this.spkGlows = [];
    const cabinets = new THREE.Group(); this.group.add(cabinets);
    for (const side of [-1, 1]) {
      const s = new THREE.Group(); s.position.set(side * SPEAKER_X, FLOOR_Y, SPEAKER_Z); s.rotation.y = -side * .38; cabinets.add(s);
      const led = side < 0 ? this.spkL : this.spkR;
      const add = (geo, mat, y, z = 0) => { const m = new THREE.Mesh(geo, mat); m.position.set(0, y, z); s.add(m); return m; };
      add(new THREE.BoxGeometry(.78, 1.08, .5), box, .54);
      add(new THREE.BoxGeometry(.82, .045, .54), box, 1.1);
      add(new THREE.BoxGeometry(.82, .045, .54), box, .022);
      // Front baffle: a woofer with its LED ring, a small horn above it and a status bar.
      for (const [y, r] of [[.4, .24], [.86, .1]]) {
        const w = add(new THREE.ConeGeometry(r, r * .45, 28, 1, true).rotateX(-Math.PI / 2), cone, y, .17);
        add(new THREE.SphereGeometry(r * .32, 14, 10), cone, y, .13);
        add(new THREE.TorusGeometry(r + .012, .012, 8, 36), box, y, .252);
        if (r > .2) { add(new THREE.TorusGeometry(r + .04, .007, 8, 48), led, y, .256); this.woofers.push(w); }
      }
      add(new THREE.BoxGeometry(.3, .01, .01), led, 1.03, .256);
      const g = glowSprite(1.1, -14); g.position.set(side * SPEAKER_X - side * .1, FLOOR_Y + .42, SPEAKER_Z + .4); this.group.add(g); this.spkGlows.push(g);
    }
    mergeStatic(cabinets, [], new Set(this.woofers));
  }

  _planters() {
    const box = new THREE.MeshStandardMaterial({ color: 0x0a0c16, roughness: .5, metalness: .45 });
    this.plantL = new THREE.MeshBasicMaterial({ toneMapped: false });
    this.plantR = new THREE.MeshBasicMaterial({ toneMapped: false });
    // Leaves sway from their base, each planter's blades out of step with the next.
    this.leafTime = { value: 0 };
    this.leafMat = new THREE.MeshBasicMaterial({ map: leafTexture(), alphaTest: .5, side: THREE.DoubleSide });
    this.leafMat.onBeforeCompile = (shader) => {
      shader.uniforms.uLeafTime = this.leafTime;
      shader.vertexShader = 'uniform float uLeafTime;\n' + shader.vertexShader.replace('#include <begin_vertex>',
        `#include <begin_vertex>
        #ifdef USE_INSTANCING
          float leafPhase = instanceMatrix[3].x * 1.7 + instanceMatrix[3].z * 2.3 + instanceMatrix[0].x * 9.0;
          transformed.x += sin(uLeafTime * 1.3 + leafPhase) * 0.09 * transformed.y * transformed.y;
          transformed.z += sin(uLeafTime * 0.9 + leafPhase * 1.7) * 0.05 * transformed.y * transformed.y;
        #endif`);
    };
    this.leafMat.customProgramCacheKey = () => 'aiko-leaf';
    const leafGeo = new THREE.PlaneGeometry(.13, .78, 1, 4).translate(0, .39, 0);
    // Gentle droop: bend the blade toward its tip.
    const p = leafGeo.attributes.position;
    for (let i = 0; i < p.count; i++) { const y = p.getY(i); p.setZ(i, y * y * .5); }
    leafGeo.computeVertexNormals();
    const planters = new THREE.Group(); this.group.add(planters);
    this.leavesL = []; this.leavesR = [];
    let seed = 4242; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    const tmp = new THREE.Object3D(), c = new THREE.Color();
    // A planter at each corner of the portrait, and another pair further out for ultrawide screens.
    for (const [side, x] of [[-1, -5.25], [1, 5.25], [-1, -10.6], [1, 10.6]]) {
      const z = -2.75;
      const add = (geo, mat, px, py, pz) => { const m = new THREE.Mesh(geo, mat); m.position.set(px, py, pz); planters.add(m); return m; };
      add(new THREE.BoxGeometry(1.7, .6, .75), box, x, FLOOR_Y + .3, z);
      add(new THREE.BoxGeometry(1.74, .05, .79), box, x, FLOOR_Y + .62, z);
      add(new THREE.BoxGeometry(1.7, .018, .02), side < 0 ? this.plantL : this.plantR, x, FLOOR_Y + .585, z + .385);
      add(new THREE.BoxGeometry(1.7, .012, .02), side < 0 ? this.plantL : this.plantR, x, FLOOR_Y + .01, z + .39);
      const n = 120, leaves = new THREE.InstancedMesh(leafGeo, this.leafMat, n);
      leaves.userData.base = [];
      for (let i = 0; i < n; i++) {
        const a = rnd() * Math.PI * 2, r = rnd() * .55;
        tmp.position.set(x + Math.cos(a) * r * 1.2, FLOOR_Y + .62, z + Math.sin(a) * r * .5);
        tmp.rotation.set(0, 0, 0);
        tmp.rotateY(Math.PI / 2 - a + (rnd() - .5) * .6);
        tmp.rotateX((.15 + rnd() * .75) * (.6 + r));
        tmp.scale.setScalar(.8 + rnd() * .9);
        tmp.updateMatrix(); leaves.setMatrixAt(i, tmp.matrix);
        const k = rnd();
        c.setRGB(.012 + k * .02, .03 + k * .045, .028 + k * .03);
        leaves.setColorAt(i, c); leaves.userData.base.push(c.clone());
      }
      planters.add(leaves);
      (side < 0 ? this.leavesL : this.leavesR).push(leaves);
    }
    mergeStatic(planters, [], new Set([...this.leavesL, ...this.leavesR]));
  }

  setPalette(pal) {
    this.palette = pal;
    // Leaves nearest the neon pick up a rim of its colour.
    for (const [list, tint] of [[this.leavesL, pal.secondary], [this.leavesR, pal.primary]]) {
      for (const leaves of list) {
        for (let i = 0; i < leaves.count; i++) {
          _c.copy(leaves.userData.base[i]); if (i % 4 === 0) _c.lerp(tint, .16);
          leaves.setColorAt(i, _c);
        }
        leaves.instanceColor.needsUpdate = true;
      }
    }
    this.floorMat.uniforms.uHorizon.value.copy(pal.primary).lerp(pal.secondary, .5).multiplyScalar(.08).add(DUSK);
  }

  // kick: the shared KickEnvelope. Every level stops short of white so the neon keeps its hue.
  update(t, audio, dim, kick) {
    const p = this.palette, u = this.floorMat.uniforms, vox = kick.vox;
    const rail = kick.at(t, .10), lamps = kick.at(t, .16), plants = kick.at(t, .22), f = kick.flash;
    const left = Math.min(2.6, 1.0 + vox * .8 + audio.high * .3 + rail * 1.6) * dim;
    const right = Math.min(2.6, 1.0 + audio.bass * .5 + rail * 1.8) * dim;
    this.neonL.color.copy(p.secondary).multiplyScalar(left);
    this.neonR.color.copy(p.primary).multiplyScalar(right);
    this.baseL.color.copy(p.secondary).multiplyScalar(left * .45);
    this.baseR.color.copy(p.primary).multiplyScalar(right * .45);
    const lamp = Math.min(2.3, .9 + lamps * 1.7) * dim;
    this.lampL.color.copy(p.secondary).lerp(WHITE, .15).multiplyScalar(lamp);
    this.lampR.color.copy(p.primary).lerp(WHITE, .15).multiplyScalar(lamp);
    this.plantL.color.copy(p.secondary).multiplyScalar(Math.min(2.4, .8 + vox * .5 + plants * 1.4) * dim);
    this.plantR.color.copy(p.primary).multiplyScalar(Math.min(2.4, .8 + audio.bass * .4 + plants * 1.5) * dim);
    // Speakers: rings on the bass and the kick, cones on the sub.
    const ring = Math.min(2.4, .22 + audio.bass * .8 + f * 1.3) * dim;
    this.spkL.color.copy(p.secondary).multiplyScalar(ring); this.spkR.color.copy(p.primary).multiplyScalar(ring);
    const pump = 1 + (audio.sub * .22 + f * .06) * dim;
    for (let i = 0; i < this.woofers.length; i++) { const w = this.woofers[i]; w.scale.set(1, 1, pump * pump); w.position.z = .17 + (pump - 1) * .2; }
    for (let i = 0; i < this.spkGlows.length; i++) this.spkGlows[i].material.color.copy(i ? p.primary : p.secondary).multiplyScalar((.015 + audio.bass * .06 + f * .16) * dim);
    u.uNeonL.value.copy(this.neonL.color); u.uNeonR.value.copy(this.neonR.color);
    u.uLampL.value.copy(this.lampL.color); u.uLampR.value.copy(this.lampR.color);
    u.uPlantL.value.copy(this.plantL.color); u.uPlantR.value.copy(this.plantR.color);
    u.uSpkL.value.copy(this.spkL.color); u.uSpkR.value.copy(this.spkR.color);
    u.uTime.value = t;
    for (let i = 0; i < this.lampGlows.length; i++) { const g = this.lampGlows[i]; g.material.color.copy(g.position.x < 0 ? p.secondary : p.primary).multiplyScalar((.08 + lamps * .5) * dim); }
    this.leafMat.color.setScalar(.8 + .6 * dim + f * .25);
    this.leafTime.value = t;
  }
}
