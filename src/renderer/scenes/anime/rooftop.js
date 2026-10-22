import * as THREE from 'three';
import { mergeStatic } from '../../core/geometry.js';
import { NOISE } from './skyline.js';
import { glowSprite } from '../../core/glow.js';

// Rooftop terrace in front of the skyline: a glass balustrade with neon handrails and floor
// lamps, planters at the corners and a rain-wet tiled floor. The floor reflection is traced
// analytically against the rail plane (neon strip, lamps, glass, sky above), so the streaks
// flash with the same uniforms as the lights that cast them.

export const FLOOR_Y = -0.61, RAIL_Z = -3.4, RAIL_TOP = 0.97;
const LAMPS = [-4.05, -2.7, 2.7, 4.05];

const VERT = /* glsl */ `
varying vec3 vW;
void main(){ vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`;

const FLOOR_FRAG = /* glsl */ `
uniform float uTime, uDim;
uniform vec3 uNeonL, uNeonR, uHorizon, uLampL, uLampR, uPlantL, uPlantR;
uniform vec4 uLampX;
varying vec3 vW;
${NOISE}
vec3 lampCol(float x){ return x < 0. ? uLampL : uLampR; }
void main(){
  const float FY = ${FLOOR_Y.toFixed(3)}, RZ = ${RAIL_Z.toFixed(3)}, TOP = ${RAIL_TOP.toFixed(3)};
  vec3 P = vW, V = normalize(P - cameraPosition), R = reflect(V, vec3(0., 1., 0.));
  vec2 tc = P.xz / .95, ti = floor(tc), tf = fract(tc), fw = fwidth(tc);
  float grout = 1. - clamp(min(min(tf.x, 1. - tf.x) / max(fw.x, 1e-4), min(tf.y, 1. - tf.y) / max(fw.y, 1e-4)) * .6, 0., 1.);
  float wet = smoothstep(.36, .70, fbm(P.xz * vec2(.45, .9) + 3.));
  vec3 base = vec3(.005, .006, .014) * (.7 + .6 * h21(ti)) * (1. - grout * .6);
  // Mirror ray traced to the balustrade plane.
  float s = (RZ - P.z) / min(R.z, -1e-3);
  vec3 Q = P + R * s;
  float h = Q.y - FY, rough = mix(.08, .02, wet);
  float bh = .012 + rough * s * .5, bx = .02 + rough * s * .1;
  vec3 neon = mix(uNeonL, uNeonR, smoothstep(-.4, .4, Q.x));
  vec3 refl = neon * exp(-pow((h - TOP - .07) / bh, 2.));
  refl += neon * .3 * exp(-pow((h - .015) / (bh * 1.5), 2.));
  // The city beyond the rail reflects as vertical colour streaks (dimmer through the glass).
  float cn = vnoise(vec2(Q.x * 2.4, 3.)), cm = vnoise(vec2(Q.x * .6, 9.));
  vec3 city = mix(uNeonL, uNeonR, step(.5, cm)) * pow(cn, 3.) * .55 + uHorizon * .25;
  refl += city * (smoothstep(0., .08, h) * (1. - smoothstep(TOP - .05, TOP, h)) * .35 + smoothstep(TOP + .1, TOP + .6, h) * exp(-(h - TOP) * .25));
  for (int i = 0; i < 4; i++) {
    float dx = (Q.x - uLampX[i]) / (bx + .1), dh = (h - .05) / (bh * 2.5 + .05);
    refl += lampCol(uLampX[i]) * exp(-dx * dx - dh * dh) * .9;
  }
  float pp = abs(fract(Q.x / 1.35 + .5) - .5) * 1.35;
  refl *= mix(.3, 1., smoothstep(.03, .07 + bx, pp));
  float fres = .04 + .96 * pow(1. - clamp(-V.y, 0., 1.), 5.);
  float streak = .5 + .5 * vnoise(vec2(P.x * 9., P.z * .7));
  vec3 col = base + refl * fres * mix(.6, 1.9, wet) * streak * (1. - grout * .6);
  // Light pools from the lamps and the planter strips.
  for (int i = 0; i < 4; i++) { vec2 d = vec2(P.x - uLampX[i], (P.z - RZ) * 1.5); col += lampCol(uLampX[i]) * .03 * exp(-dot(d, d) * 2.2); }
  for (int k = 0; k < 4; k++) {
    float sx = (k < 2 ? 5.25 : 10.6) * (mod(float(k), 2.) < .5 ? -1. : 1.);
    vec2 d = vec2(max(abs(P.x - sx) - .85, 0.), max(P.z - (-2.35), 0.) * 2.);
    col += (k == 0 ? uPlantL : uPlantR) * .07 * exp(-dot(d, d) * 2.5) * step(-2.35, P.z);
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

export class Rooftop {
  constructor(parent) {
    this.group = new THREE.Group(); parent.add(this.group);
    const lampX = new THREE.Vector4(...LAMPS);
    const col = () => ({ value: new THREE.Color() });
    this.floorMat = new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: FLOOR_FRAG, transparent: true, depthWrite: false,
      uniforms: { uTime: { value: 0 }, uDim: { value: 1 }, uNeonL: col(), uNeonR: col(), uHorizon: col(), uLampL: col(), uLampR: col(),
        uPlantL: col(), uPlantR: col(), uLampX: { value: lampX } },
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
    this.neonL = new THREE.MeshBasicMaterial({ toneMapped: false });
    this.neonR = new THREE.MeshBasicMaterial({ toneMapped: false });
    this.baseL = new THREE.MeshBasicMaterial({ toneMapped: false });
    this.baseR = new THREE.MeshBasicMaterial({ toneMapped: false });
    this.lampL = new THREE.MeshBasicMaterial({ toneMapped: false });
    this.lampR = new THREE.MeshBasicMaterial({ toneMapped: false });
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
    this._planters();
  }

  _planters() {
    const box = new THREE.MeshStandardMaterial({ color: 0x0a0c16, roughness: .5, metalness: .45 });
    this.plantL = new THREE.MeshBasicMaterial({ toneMapped: false });
    this.plantR = new THREE.MeshBasicMaterial({ toneMapped: false });
    this.leafMat = new THREE.MeshBasicMaterial({ map: leafTexture(), alphaTest: .5, side: THREE.DoubleSide });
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
        leaves.setColorAt(i, c);
      }
      planters.add(leaves);
      (side < 0 ? this.leavesL : this.leavesR).push(leaves);
    }
    mergeStatic(planters, [], new Set([...this.leavesL, ...this.leavesR]));
  }

  setPalette(pal) {
    this.palette = pal;
    // Leaves nearest the neon pick up a rim of its colour.
    const c = new THREE.Color();
    for (const [leaves, tint] of [...this.leavesL.map((l) => [l, pal.secondary]), ...this.leavesR.map((l) => [l, pal.primary])]) {
      for (let i = 0; i < leaves.count; i++) {
        leaves.getColorAt(i, c);
        if (!leaves.userData.base) leaves.userData.base = [];
        const b = leaves.userData.base[i] ??= c.clone();
        c.copy(b); if (i % 4 === 0) c.lerp(tint, .16);
        leaves.setColorAt(i, c);
      }
      leaves.instanceColor.needsUpdate = true;
    }
    this.floorMat.uniforms.uHorizon.value.copy(pal.primary).lerp(pal.secondary, .5).multiplyScalar(.08).add(new THREE.Color(.03, .015, .05));
  }

  update(t, audio, dim, fx) {
    const p = this.palette, u = this.floorMat.uniforms;
    const left = (1.0 + fx.vox * .8 + audio.high * .3 + fx.flash * 1.9) * dim;
    const right = (1.0 + audio.bass * .5 + fx.flash * 2.1) * dim;
    this.neonL.color.copy(p.secondary).multiplyScalar(left);
    this.neonR.color.copy(p.primary).multiplyScalar(right);
    this.baseL.color.copy(p.secondary).multiplyScalar(left * .45);
    this.baseR.color.copy(p.primary).multiplyScalar(right * .45);
    const lamp = (.9 + fx.flash * 2.6) * dim;
    this.lampL.color.copy(p.secondary).lerp(new THREE.Color(1, 1, 1), .45).multiplyScalar(lamp);
    this.lampR.color.copy(p.primary).lerp(new THREE.Color(1, 1, 1), .45).multiplyScalar(lamp);
    this.plantL.color.copy(p.secondary).multiplyScalar(left * .8);
    this.plantR.color.copy(p.primary).multiplyScalar(right * .8);
    u.uNeonL.value.copy(this.neonL.color); u.uNeonR.value.copy(this.neonR.color);
    u.uLampL.value.copy(this.lampL.color); u.uLampR.value.copy(this.lampR.color);
    u.uPlantL.value.copy(this.plantL.color); u.uPlantR.value.copy(this.plantR.color);
    u.uTime.value = t; u.uDim.value = 1; this.glassMat.uniforms.uDim.value = 1;
    for (const g of this.lampGlows) g.material.color.copy(g.position.x < 0 ? p.secondary : p.primary).multiplyScalar((.1 + fx.flash * .8) * dim);
    this.leafMat.color.setScalar(.8 + .6 * dim + fx.flash * .25);
  }
}
