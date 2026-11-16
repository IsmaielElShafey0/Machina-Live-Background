import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Stage } from '../../core/stage.js';
import { KICK_GLSL } from '../../core/glow.js';
import { random } from '../../core/random.js';
import { DeepSea } from './deepsea.js';

// The water round the angler: the light rig (the lantern itself is the key, see angler.js; the
// stage adds a cold light from the surface and two rims), the sonar spectrum ring, marine snow,
// bubbles, jellyfish and a school of lanternfish, in front of the trench painted by deepsea.js.

const TAU = Math.PI * 2;

// Marine snow falls slowly. It is deliberately distinct from the rising bubbles. Flakes close to
// the lens are out of focus (large faint discs); the ones round the lantern are lit by it.
const SNOW_VERTEX = /* glsl */ `
  attribute float aSeed;
  uniform float uTime, uScale, uDim, uBeat, uTall;
  uniform vec4 uLure;
  varying float vAlpha, vWarm, vSoft;
  void main() {
    vec3 p = position;
    float span = 15.0 * uTall;
    p.y = mod(p.y * uTall + 5.0 - uTime * (0.045 + aSeed * 0.065), span) - 5.0;
    p.x += sin(uTime * 0.17 + aSeed * 63.0) * 0.19;
    p.z += sin(uTime * 0.13 + aSeed * 19.0) * 0.22;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    float depth = max(1.0, -mv.z);
    float near = smoothstep(5.5, 2.2, depth);
    float sharp = clamp(uScale * (19.0 + pow(aSeed, 7.0) * 55.0) / depth, 0.65, 6.5);
    float size = sharp + near * uScale * 36.0;
    gl_PointSize = size;
    vSoft = near;
    vec3 d = p - uLure.xyz;
    float lit = uLure.w * 2.2 / (1.0 + dot(d, d) * 1.2);
    vAlpha = (0.08 + aSeed * 0.13 + uBeat * 0.12) * uDim * (1.0 + lit) * (sharp * sharp) / (size * size) * (1.0 + near * 6.0);
    vAlpha *= smoothstep(-5.0, -3.0, p.y) * (1.0 - smoothstep(span - 8.0, span - 5.0, p.y));
    vWarm = clamp(step(0.96, aSeed) + lit * 0.45, 0.0, 1.0);
  }
`;
const SNOW_FRAGMENT = /* glsl */ `
  uniform vec3 uColor, uWarm;
  varying float vAlpha, vWarm, vSoft;
  void main() {
    float d = length(gl_PointCoord - 0.5) * 2.0;
    float point = 1.0 - smoothstep(0.08, 1.0, d);
    float disc = (1.0 - smoothstep(0.8, 1.0, d)) * (0.6 + 0.4 * d * d);
    gl_FragColor = vec4(mix(uColor, uWarm, vWarm) * 0.85, mix(point * point, disc, vSoft) * vAlpha);
  }
`;
const BUBBLE_VERTEX = /* glsl */ `
  attribute float aLife, aSize;
  uniform float uScale;
  varying float vLife;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = aLife > 0.0 ? uScale * aSize * (1.1 + (1.0 - aLife) * 0.55) / max(1.0, -mv.z) : 0.0;
    vLife = aLife;
  }
`;
const BUBBLE_FRAGMENT = /* glsl */ `
  uniform vec3 uColor;
  uniform float uDim;
  varying float vLife;
  void main() {
    if (vLife <= 0.0) discard;
    vec2 p = gl_PointCoord * 2.0 - 1.0;
    float r = length(p);
    if (r > 1.0) discard;
    float rim = exp(-pow((r - 0.77) * 15.0, 2.0));
    float shine = exp(-dot(p - vec2(-0.29, -0.45), p - vec2(-0.29, -0.45)) * 65.0);
    float a = (rim * (0.19 + 0.22 * max(0.0, -p.y)) + shine * 0.65) * min(1.0, vLife * 3.0) * uDim;
    gl_FragColor = vec4(mix(uColor, vec3(0.78, 0.96, 1.0), shine * 0.7) * 1.25, a);
  }
`;

// Jellyfish: a scalloped bell that contracts fast and refills slowly, four ruffled oral arms and
// long trailing tentacles. Each kick reaches a jelly as a wave leaving the lure.
const JELLY_VERTEX = /* glsl */ `
  attribute vec3 aCenter;
  attribute vec3 aInfo;     // seed, part (0 bell, 1 tentacle, 2 oral arm), size
  uniform float uTime, uLift, uSqueeze;
  uniform vec4 uKick, uLure;
  varying vec3 vNormal, vView;
  varying float vPart, vSeed, vFlash;
  varying vec2 vUv;
  ${KICK_GLSL}
  void main() {
    vec3 p = position;
    float seed = aInfo.x, size = aInfo.z;
    float phase = uTime * (1.1 + seed * 0.5) + seed * 12.0;
    float squeeze = pow(0.5 + 0.5 * sin(phase), 3.0);
    float y01 = p.y / size;
    if (aInfo.y < 0.5) {
      float edge = smoothstep(0.2, -0.05, y01);
      p.xz *= 1.0 - squeeze * 0.22 * edge + 0.05 * sin(atan(p.z, p.x) * 8.0) * edge;
      p.y *= 1.0 + squeeze * 0.12;
    } else {
      float down = max(0.0, -y01), amp = (aInfo.y > 1.5 ? 0.05 : 0.09) * size;
      p.x += sin(uTime * 1.3 + down * 7.0 + seed * 17.0 + p.z * 9.0) * amp * down;
      p.z += cos(uTime * 1.1 + down * 6.0 + seed * 11.0) * amp * 0.6 * down;
      p.xz *= 1.0 - squeeze * 0.15;
    }
    p += aCenter * vec3(uSqueeze, 1.0, 1.0);
    // every stroke lifts the jelly a little; it sinks back while the bell refills
    p.y += sin(phase - 0.9) * 0.07 * size + sin(uTime * 0.21 + seed * 10.0) * 0.3 + uLift * step(0.5, fract(seed * 7.3));
    p.x += sin(uTime * 0.17 + seed * 7.0) * 0.25;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    vNormal = normalize(normalMatrix * normal);
    vView = normalize(-mv.xyz);
    vPart = aInfo.y;
    vSeed = seed;
    vFlash = kickFlash(uKick, min(length(aCenter.xy - uLure.xy) * 0.045, 0.42), 3.2);
    vUv = uv;
  }
`;
const JELLY_FRAGMENT = /* glsl */ `
  uniform vec3 uPri, uSec, uAcc;
  uniform float uDim;
  varying vec3 vNormal, vView;
  varying float vPart, vSeed, vFlash;
  varying vec2 vUv;
  void main() {
    vec3 col = mix(uSec, uPri, fract(vSeed * 3.7));
    float alpha;
    if (vPart < 0.5) {
      float rim = pow(1.0 - abs(dot(normalize(vNormal), normalize(vView))), 2.0);
      float veins = pow(0.5 + 0.5 * cos(vUv.x * 6.2831853 * 16.0), 10.0) * smoothstep(0.1, 0.9, vUv.y);
      float crown = 1.0 - smoothstep(0.0, 0.45, vUv.y);
      float gonad = pow(abs(cos(vUv.x * 6.2831853 * 2.0)), 3.0) * smoothstep(0.12, 0.25, vUv.y) * (1.0 - smoothstep(0.38, 0.55, vUv.y));
      float margin = smoothstep(0.82, 1.0, vUv.y);
      alpha = 0.04 + rim * 0.3 + veins * 0.08 + crown * 0.05 + margin * 0.2 + gonad * 0.2;
      col = col * (0.9 + margin * 0.6) + uAcc * gonad * 0.5;
    } else if (vPart < 1.5) alpha = 0.15 * (1.0 - 0.6 * vUv.x);
    else alpha = 0.09 + 0.1 * abs(sin(vUv.y * 22.0));
    gl_FragColor = vec4(col * 0.9, alpha * uDim * (1.0 + vFlash * 1.5));
  }
`;

// Lanternfish: small dark fish circling in loose schools, a row of photophores along each belly.
const SCHOOL_VERTEX = /* glsl */ `
  attribute vec4 aFish;     // place along the loop, sideways offset, height offset, seed (+1: the second school)
  uniform float uTime, uRise;
  uniform vec4 uKick;
  varying vec3 vL;
  varying float vFlash, vHaze, vSeed;
  ${KICK_GLSL}
  void main() {
    float seed = fract(aFish.w), far = step(1.0, aFish.w), dir = 1.0 - 2.0 * far;
    vec3 centre = mix(vec3(6.4, 3.4, -10.0), vec3(-15.5, 2.2, -12.0), far);
    vec3 radii = mix(vec3(4.6, 0.7, 2.6), vec3(3.6, 0.9, 2.2), far);
    float a = (aFish.x + uTime * (0.016 + seed * 0.004)) * 6.2831853 * dir;
    vec3 c = centre + vec3(cos(a) * radii.x, sin(a * 2.0 + seed * 3.0) * radii.y * 0.5 + aFish.z + uRise, sin(a) * radii.z);
    vec2 fwd = normalize(vec2(-sin(a) * radii.x, cos(a) * radii.z)) * dir;
    c.xz += vec2(-fwd.y, fwd.x) * aFish.y;
    vec3 p = position * (0.55 + seed * 0.5);
    p.z += sin(uTime * (7.0 + seed * 3.0) + seed * 30.0 + p.x * 6.0) * 0.1 * clamp(0.25 - p.x, 0.0, 1.0);
    vec4 mv = viewMatrix * vec4(c + vec3(fwd.x * p.x - fwd.y * p.z, p.y, fwd.y * p.x + fwd.x * p.z), 1.0);
    gl_Position = projectionMatrix * mv;
    vL = position;
    vSeed = seed;
    vFlash = kickFlash(uKick, 0.2 + seed * 0.25, 4.0);
    vHaze = 1.0 - exp(-max(0.0, -mv.z - 8.0) * 0.05);
  }
`;
const SCHOOL_FRAGMENT = /* glsl */ `
  uniform vec3 uPri, uSec, uWater;
  uniform float uDim;
  varying vec3 vL;
  varying float vFlash, vHaze, vSeed;
  void main() {
    vec3 col = uWater * (1.6 + 7.0 * smoothstep(-0.08, 0.1, vL.y));      // dark, lit from the surface
    float row = smoothstep(0.0, -0.05, vL.y) * smoothstep(-0.13, -0.07, vL.y) * step(-0.4, vL.x);
    vec2 eye = vL.xy - vec2(0.36, 0.03);
    col += mix(uPri, uSec, fract(vSeed * 5.3)) * (pow(0.5 + 0.5 * cos(vL.x * 22.0), 8.0) * row * (0.35 + vFlash * 1.6) + exp(-dot(eye, eye) * 900.0) * 0.5);
    gl_FragColor = vec4(mix(col, uWater * 1.1, vHaze) * uDim, 1.0);
  }
`;

export class Ocean {
  constructor(ctx, kick) {
    this.scene = ctx.scene;
    this.kick = kick;
    const fx = ctx.quality.fx ?? 2;
    this.stage = new Stage(ctx.renderer, ctx.scene, ctx.quality, {
      kick,
      background: 0x000103,
      fog: { color: 0x000306, density: 0.03 },
      lights: {
        // Cold light from the surface, above and a little behind: it shapes the crown and back and
        // leaves the face to the lantern. No shadows of its own (the lantern casts them).
        hemi: { sky: 0x16304a, ground: 0x010305, intensity: 0.32 },
        key: { position: [-2.6, 7.5, 1.0], target: [0, 1.3, 0.2], intensity: 36, color: 0x86b6dc, beat: 14, angle: 0.5, penumbra: 0.9, distance: 18, castShadow: false },
        rims: { left: [-4.4, 2.6, -3.4], right: [4.4, 3.0, -3.0], target: [0, 1.2, 0], intensity: 56, beat: 60 },
        under: { position: [0.6, -1.3, 2.6], intensity: 2, beat: 3 },
        core: false,
      },
      env: {
        panels: [
          { color: 'primary', intensity: 1.2, size: [1.5, 6.0], position: [-5, 1.5, -1.5] },
          { color: 'secondary', intensity: 0.9, size: [1.5, 6.0], position: [5, 1.5, -2] },
          { color: 'accent', intensity: 2.4, size: [1.1, 1.1], position: [-0.4, 3.4, 4.2] },      // the lantern, in every wet surface
          { color: 0x7fb4d6, intensity: 0.8, size: [6, 3], position: [0, 7, 0.5] },
        ],
        intensity: 0.35,
      },
      halo: {
        radius: 2.05, offset: [0, 0.2, -1.9], bars: 192, barWidth: 0.016, length: 0.6, arcs: false, follow: 0.14, waves: true,
        waveCount: 8, waveLife: 1.5, waveScale: 1.2, waveThreshold: 0.4, waveSoft: 0.22, gradient: [0.5, 1.2], taper: 0.35, minPixels: 1.6, flash: 0.6,
      },
      dust: false,
      sparks: false,
      beams: {
        style: 'moon', positions: [[-4.2, 9.5, -6], [4.6, 9.8, -6.4]], wide: [[-12, 10, -8], [12.5, 10, -8.5]],
        tilt: 0.2, lean: 0.1, radius: 2.3, length: 14, intensity: 0.34, colors: ['primary', 'secondary'],
      },
    });
    // The sonar ring sits back in the water: it is scenery, not a light on the fish.
    this.stage.bars.material.color.setScalar(0.5);
    this.stage.caps.material.color.setScalar(0.55);
    this.stage.innerRing.material.depthWrite = true;     // or the far-field blur smears it into a band
    this.sea = new DeepSea(ctx.scene, ctx.quality, ctx.camera);
    this._bubbleCursor = 0;
    this._bubbleAcc = 0;
    this._lastWake = false;
    this._snow(Math.round((ctx.quality.dust ?? 1400) * 1.5));
    this._bubbles(256);
    this._jellies(fx);
    this._school(fx >= 3 ? 150 : fx === 2 ? 110 : fx === 1 ? 56 : 0);
    this.debug(ctx.debug || new Set());
  }

  _snow(count) {
    const positions = new Float32Array(count * 3);
    const seeds = new Float32Array(count);
    // Fixed seeded initial state keeps art reviews comparable between snapshots.
    let seed = 94217;
    const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    for (let i = 0; i < count; i++) {
      positions[i * 3] = rand() * 36 - 18;
      positions[i * 3 + 1] = rand() * 15 - 5;
      positions[i * 3 + 2] = rand() * 16 - 10;
      // a clear pocket in front of the face
      if (Math.abs(positions[i * 3]) < 2.8 && positions[i * 3 + 2] > -0.5) positions[i * 3 + 2] -= 5;
      seeds[i] = rand();
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));
    this.snowMat = new THREE.ShaderMaterial({
      vertexShader: SNOW_VERTEX, fragmentShader: SNOW_FRAGMENT,
      uniforms: {
        uTime: { value: 0 }, uScale: { value: 1 }, uDim: { value: 1 }, uBeat: { value: 0 }, uTall: { value: 1 },
        uLure: { value: new THREE.Vector4(0, 2.5, 2, 1) }, uColor: { value: new THREE.Color() }, uWarm: { value: new THREE.Color() },
      },
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
    });
    this.snow = new THREE.Points(geometry, this.snowMat);
    this.snow.frustumCulled = false;
    this.scene.add(this.snow);
  }

  _bubbles(count) {
    this.bubbleCount = count;
    this.bubblePositions = new Float32Array(count * 3);
    this.bubbleVelocities = new Float32Array(count * 3);
    this.bubbleLife = new Float32Array(count);
    this.bubbleDecay = new Float32Array(count);
    this.bubbleSizes = new Float32Array(count);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(this.bubblePositions, 3).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute('aLife', new THREE.BufferAttribute(this.bubbleLife, 1).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute('aSize', new THREE.BufferAttribute(this.bubbleSizes, 1).setUsage(THREE.DynamicDrawUsage));
    this.bubbleMat = new THREE.ShaderMaterial({
      vertexShader: BUBBLE_VERTEX, fragmentShader: BUBBLE_FRAGMENT,
      uniforms: { uScale: { value: 680 }, uDim: { value: 1 }, uColor: { value: new THREE.Color() } },
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
    });
    this.bubbles = new THREE.Points(geometry, this.bubbleMat);
    this.bubbles.frustumCulled = false;
    this.scene.add(this.bubbles);
  }

  _jellies(fx) {
    // [x, y, z, seed, size]: a few around the fish, two large soft ones close to the lens at the
    // sides, small ones deep in the trench, and more beyond a 16:9 frame for wider screens.
    const placements = [
      [-5.9, 4.4, -8.2, 0.21, 1], [-4.9, 2.3, -7.4, 0.37, 0.8], [5.8, 4.5, -8.6, 0.58, 1.1], [4.8, 3.1, -7.6, 0.73, 0.7], [4.3, 0.9, -7.0, 0.89, 0.9],
      [-7.4, -0.3, -9.4, 0.14, 1.2], [7.6, 1.6, -9.6, 0.46, 0.85], [-6.6, 3.3, -3.6, 0.31, 1.7], [6.9, 0.2, -4.4, 0.67, 1.45],
      [-13.5, 3.2, -12, 0.27, 0.9], [14, 5.2, -13, 0.61, 1.0], [-17.5, 1.5, -15, 0.39, 0.8], [18, 3.8, -16, 0.79, 0.75], [13, -0.5, -11, 0.91, 0.95], [-21, 4.6, -17, 0.56, 0.9], [21.5, 1.2, -18, 0.08, 0.85],
      [-3.4, 6.0, -15, 0.33, 0.55], [2.9, 6.6, -16, 0.69, 0.5], [-9.6, 3.6, -16, 0.83, 0.6], [10.6, -0.4, -15, 0.52, 0.55], [-1.6, 8.2, -20, 0.44, 0.42], [6.6, 7.4, -19, 0.12, 0.45], [-7.2, 7.0, -21, 0.95, 0.4], [-12, 6.8, -18, 0.17, 0.5],
    ].slice(0, fx >= 1 ? 24 : 16);
    const profile = [[0.001, 0.2], [0.1, 0.19], [0.2, 0.155], [0.28, 0.1], [0.33, 0.03], [0.34, -0.03], [0.31, -0.06]].map(([r, y]) => new THREE.Vector2(r, y));
    const parts = [];
    for (const [x, y, z, seed, size] of placements) {
      const append = (geo, part) => {
        geo.scale(size, size, size);
        const count = geo.attributes.position.count;
        const centers = new Float32Array(count * 3), info = new Float32Array(count * 3);
        for (let i = 0; i < count; i++) {
          centers.set([x, y, z], i * 3);
          info.set([seed, part, size], i * 3);
        }
        geo.setAttribute('aCenter', new THREE.BufferAttribute(centers, 3));
        geo.setAttribute('aInfo', new THREE.BufferAttribute(info, 3));
        parts.push(geo);
      };
      append(new THREE.LatheGeometry(profile, size < 0.7 ? 14 : 22), 0);
      for (let i = 0; i < 4; i++) {
        const arm = new THREE.PlaneGeometry(0.08, 0.55, 1, 8).translate(0, -0.3, 0.05).rotateY((i / 4) * TAU + seed);
        append(arm, 2);
      }
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * TAU, cx = Math.cos(a) * 0.27, cz = Math.sin(a) * 0.27, len = 0.9 + ((i * 0.37 + seed) % 1) * 0.6;
        const points = [new THREE.Vector3(cx, -0.05, cz), new THREE.Vector3(cx * 1.05, -len * 0.3, cz * 1.05), new THREE.Vector3(cx * 0.7 + 0.04, -len * 0.65, cz * 0.7), new THREE.Vector3(cx * 0.4 - 0.03, -len, cz * 0.4)];
        append(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), 10, 0.006, 3, false), 1);
      }
    }
    const geometry = mergeGeometries(parts, false);
    for (const geo of parts) geo.dispose();
    const color = () => ({ value: new THREE.Color() });
    this.jellyMat = new THREE.ShaderMaterial({
      vertexShader: JELLY_VERTEX, fragmentShader: JELLY_FRAGMENT,
      uniforms: { uTime: { value: 0 }, uDim: { value: 1 }, uLift: { value: 0 }, uSqueeze: { value: 1 }, uKick: this.kick.uniform, uLure: { value: new THREE.Vector4() }, uPri: color(), uSec: color(), uAcc: color() },
      transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, toneMapped: false,
    });
    this.jellies = new THREE.Mesh(geometry, this.jellyMat);
    this.jellies.frustumCulled = false;
    this.scene.add(this.jellies);
  }

  _school(count) {
    this.schoolMat = null;
    if (!count) return;
    const body = new THREE.SphereGeometry(1, 8, 5).scale(0.5, 0.13, 0.065);
    const tail = new THREE.BufferGeometry();
    tail.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-0.44, 0, 0, -0.74, 0.17, 0, -0.74, -0.17, 0]), 3));
    tail.setAttribute('normal', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), 3));
    tail.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(6), 2));
    tail.setIndex([0, 1, 2]);
    const geometry = mergeGeometries([body, tail], false);
    const fish = new Float32Array(count * 4);
    let seed = 4711;
    const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    for (let i = 0; i < count; i++) {
      const far = i % 3 === 2 ? 1 : 0;     // a third of them school beyond the 16:9 frame, for wide screens
      // bunched along a part of the loop, not spread evenly round it
      fish.set([rand() * 0.34 + (rand() < 0.2 ? rand() * 0.4 : 0), (rand() - 0.5) * 1.6, (rand() - 0.5) * 1.3, rand() * 0.98 + far], i * 4);
    }
    geometry.setAttribute('aFish', new THREE.InstancedBufferAttribute(fish, 4));
    this.schoolMat = new THREE.ShaderMaterial({
      vertexShader: SCHOOL_VERTEX, fragmentShader: SCHOOL_FRAGMENT, side: THREE.DoubleSide,
      uniforms: { uTime: { value: 0 }, uRise: { value: 0 }, uDim: { value: 1 }, uKick: this.kick.uniform, uPri: { value: new THREE.Color() }, uSec: { value: new THREE.Color() }, uWater: this.sea.u.uWater },
    });
    this.school = new THREE.InstancedMesh(geometry, this.schoolMat, count);
    this.school.frustumCulled = false;
    this.scene.add(this.school);
  }

  _spawnBubble(origin, spread, speed) {
    const i = this._bubbleCursor;
    this._bubbleCursor = (i + 1) % this.bubbleCount;
    const j = i * 3;
    const angle = random() * TAU;
    this.bubblePositions[j] = origin.x + (random() - 0.5) * spread;
    this.bubblePositions[j + 1] = origin.y + (random() - 0.5) * spread * 0.12;
    this.bubblePositions[j + 2] = origin.z + random() * 0.08;
    this.bubbleVelocities[j] = Math.cos(angle) * (0.04 + random() * 0.11);
    this.bubbleVelocities[j + 1] = speed * (0.5 + random() * 0.5);
    this.bubbleVelocities[j + 2] = 0.03 + random() * 0.08;
    this.bubbleLife[i] = 1;
    this.bubbleDecay[i] = 0.13 + random() * 0.18;
    this.bubbleSizes[i] = 0.04 + random() * 0.095;
  }

  setPalette(p) {
    this.stage.setPalette(p);
    const { primary, secondary, accent } = this.stage.palette;
    this.snowMat.uniforms.uColor.value.copy(primary).lerp(new THREE.Color(0x8ba2ae), 0.65);
    this.snowMat.uniforms.uWarm.value.copy(accent);
    this.bubbleMat.uniforms.uColor.value.copy(primary).lerp(new THREE.Color(0xb8d3d9), 0.28);
    const j = this.jellyMat.uniforms;
    j.uPri.value.copy(primary); j.uSec.value.copy(secondary); j.uAcc.value.copy(accent);
    this.sea.setPalette(p);
    if (this.schoolMat) { this.schoolMat.uniforms.uPri.value.copy(primary); this.schoolMat.uniforms.uSec.value.copy(secondary); }
  }

  setPixelScale(heightPx) {
    this.stage.setPixelScale(heightPx);
    this.snowMat.uniforms.uScale.value = heightPx / 1080;
    this.bubbleMat.uniforms.uScale.value = 680 * heightPx / 1080;
  }

  // Portrait screens open a lot of water above the fish: the snow column grows, half the jellies
  // and the lanternfish rise into it, and the trench raises its spires (deepsea.js).
  setView(view) {
    const tall = (view.fit ?? 1) > 1.001;
    this.stage.setView(view);
    this.snowMat.uniforms.uTall.value = tall ? 1.7 : 1;
    this.jellyMat.uniforms.uLift.value = tall ? 5.5 : 0;
    this.jellyMat.uniforms.uSqueeze.value = tall ? 0.45 : 1;     // the narrow frame gathers them in
    if (this.schoolMat) this.schoolMat.uniforms.uRise.value = tall ? 5 : 0;
    if (this.sea.setView) this.sea.setView(view);
  }

  // anchors: head, mouth (Vector3), roll, and the lantern { world, level } and gill vents of the fish.
  update(dt, t, audio, perf, anchors) {
    const kick = this.kick, lantern = anchors.lantern, dim = perf.dim;
    this.stage.update(dt, t, audio, perf, anchors);
    this.stage.innerRing.material.color.multiplyScalar(0.3);
    for (let i = 0; i < this.stage.beams.length; i++) this.stage.beams[i].mat.uniforms.uIntensity.value *= 1 + kick.flash * 0.9;
    this.sea.update(t, audio, perf, kick, lantern);
    const s = this.snowMat.uniforms;
    s.uTime.value = t; s.uDim.value = dim; s.uBeat.value = kick.flash;
    s.uLure.value.set(lantern.world.x, lantern.world.y, lantern.world.z, lantern.level);
    const j = this.jellyMat.uniforms;
    j.uTime.value = t; j.uDim.value = dim;
    j.uLure.value.set(lantern.world.x, lantern.world.y, lantern.world.z, lantern.level);
    if (this.schoolMat) { this.schoolMat.uniforms.uTime.value = t; this.schoolMat.uniforms.uDim.value = 0.55 + 0.45 * dim; }

    // Bubbles: breath from the mouth while it sings, a burst from the gill slits on each kick, a
    // cloud from the lantern on waking.
    this.bubbleMat.uniforms.uDim.value = dim;
    if (perf.mouth.open > 0.35 && audio.voice > 0.35 && perf.sleep < 0.5) {
      this._bubbleAcc += dt * (audio.voice - 0.28) * 15;
      while (this._bubbleAcc >= 1) {
        this._bubbleAcc -= 1;
        this._spawnBubble(anchors.mouth, 0.4, 0.48);
      }
    }
    if (perf.beatHit && perf.sleep < 0.5) {
      for (let g = 0; g < anchors.gills.length; g++) for (let i = 0; i < 6; i++) this._spawnBubble(anchors.gills[g], 0.3, 0.55 + audio.sub * 0.65);
    }
    if (perf.wake > 0.65 && !this._lastWake) for (let i = 0; i < 18; i++) this._spawnBubble(lantern.world, 0.7, 0.8);
    this._lastWake = perf.wake > 0.65;
    for (let i = 0; i < this.bubbleCount; i++) {
      if (this.bubbleLife[i] <= 0) continue;
      const k = i * 3;
      this.bubbleVelocities[k + 1] += dt * 0.035;
      this.bubblePositions[k] += (this.bubbleVelocities[k] + Math.sin(t * 2 + i * 1.72) * 0.025) * dt;
      this.bubblePositions[k + 1] += this.bubbleVelocities[k + 1] * dt;
      this.bubblePositions[k + 2] += this.bubbleVelocities[k + 2] * dt;
      this.bubbleLife[i] = Math.max(0, this.bubbleLife[i] - dt * this.bubbleDecay[i]);
    }
    const attr = this.bubbles.geometry.attributes;
    attr.position.needsUpdate = true;
    attr.aLife.needsUpdate = true;
    attr.aSize.needsUpdate = true;
  }

  debug(flags) {
    this.stage.halo.visible = !flags.has('nohalo');
    this.stage._noBeams = flags.has('nobeams');
    for (const b of this.stage.beams) if (!b.wide) b.mesh.visible = !flags.has('nobeams');
    this.snow.visible = !flags.has('nodust');
    this.bubbles.visible = !flags.has('nodust');
    this.sea.water.visible = !flags.has('nowater');
    this.sea.far.visible = !flags.has('nofar');
    this.sea.rocks.visible = !flags.has('norocks');
    if (this.sea.fore) this.sea.fore.visible = !flags.has('nofore');
  }
}
