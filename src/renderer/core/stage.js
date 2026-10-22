import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// Shared "venue" every scene can use: light rig, neon reflection environment, the spectrum halo
// (bars + peak caps + rings + beat shockwaves), floating dust, sparks/embers and light shafts.
// Every block is configurable or can be switched off and replaced by a scene's own version.
//
//   const stage = new Stage(renderer, scene, quality, options);
//   stage.setPalette(palette);                 // { primary, secondary, accent, glow }
//   stage.update(dt, t, audio, perf, anchors); // anchors: { head: Vector3, roll, emitters: Vector3[] }
//   stage.spawnSpark(origin, spread, up, speed, size);
//
// Options (all optional; defaults are the Machina look):
//   background, fog: { color, density } | false
//   lights: { key: { position, target, intensity }, rims: { left, right, target, intensity },
//             under: { position, intensity }, core: { position, intensity } } — any can be false
//   env: { panels: [{ color: 'primary'|'secondary'|'accent'|hex, intensity, size: [w,h], position }] }
//   halo: { radius, offset: [x,y,z] from the head anchor, bars, barWidth, length, arcs, follow, waves } | false
//   dust: { count, area: { x: [a,b], y: [a,b], z: [a,b] }, clear: { x, z }, size, colors: [role, role] } | false
//   sparks: { max, gravity, rate, burst, color: role } | false
//   beams: { positions: [[x,y,z], …], tilt, intensity, colors: [role, …], wide: [[x,y,z], …] } | false
//     (`wide` beams are shown only on screens wider than 2:1; call stage.setView(view) from setView)

const TAU = Math.PI * 2;
const damp = (a, b, lambda, dt) => a + (b - a) * (1 - Math.exp(-lambda * dt));
const merge = (base, over) => (over === false ? false : { ...base, ...(over || {}) });

const DUST_VERT = /* glsl */ `
  attribute float aSeed;
  uniform float uTime;
  uniform float uBass;
  uniform float uScale;
  uniform vec3 uColorA;
  uniform vec3 uColorB;
  uniform vec2 uYRange;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vec3 p = position;
    float span = uYRange.y - uYRange.x;
    float speed = 0.05 + aSeed * 0.12;
    p.y = mod(p.y - uYRange.x + uTime * speed, span) + uYRange.x;
    p.x += sin(uTime * 0.21 + aSeed * 40.0) * 0.3;
    p.z += cos(uTime * 0.17 + aSeed * 23.0) * 0.3;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    float twinkle = 0.5 + 0.5 * sin(uTime * (0.8 + aSeed * 2.5) + aSeed * 90.0);
    gl_PointSize = uScale * (0.35 + aSeed * aSeed * aSeed * 1.4) * (1.0 + uBass * 0.6) / -mv.z;
    vColor = aSeed > 0.96 ? vec3(1.0) : mix(uColorA, uColorB, step(0.5, fract(aSeed * 7.0)));
    vAlpha = twinkle * (0.12 + uBass * 0.45) * smoothstep(uYRange.x, uYRange.x + 1.5, p.y) * smoothstep(uYRange.y, uYRange.y - 1.5, p.y);
  }
`;
const DUST_FRAG = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    float d = length(gl_PointCoord - 0.5);
    float a = smoothstep(0.5, 0.0, d);
    gl_FragColor = vec4(vColor * a * a * vAlpha * 1.6, 1.0);
  }
`;

const SPARK_VERT = /* glsl */ `
  attribute float aLife;
  attribute float aSize;
  uniform float uScale;
  uniform vec3 uColor;
  varying vec3 vColor;
  varying float vLife;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = aLife > 0.0 ? uScale * aSize * (0.4 + aLife) / -mv.z : 0.0;
    vLife = aLife;
    vColor = mix(uColor, vec3(1.0, 0.95, 0.85), aLife * aLife);
  }
`;
const SPARK_FRAG = /* glsl */ `
  varying vec3 vColor;
  varying float vLife;
  void main() {
    if (vLife <= 0.0) discard;
    float d = length(gl_PointCoord - 0.5);
    float a = smoothstep(0.5, 0.05, d);
    gl_FragColor = vec4(vColor * a * vLife * 4.0, 1.0);
  }
`;

const BEAM_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vN;
  varying vec3 vV;
  varying float vAlong;
  void main() {
    vUv = uv;
    vAlong = clamp(1.0 + position.y / 10.0, 0.0, 1.0); // 1 at the lamp, 0 at the far end
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vN = normalize(normalMatrix * normal);
    vV = normalize(-mv.xyz);
    gl_Position = projectionMatrix * mv;
  }
`;
const BEAM_FRAG = /* glsl */ `
  uniform vec3 uColor;
  uniform float uIntensity;
  uniform float uTime;
  varying vec2 vUv;
  varying vec3 vN;
  varying vec3 vV;
  varying float vAlong;
  void main() {
    float facing = abs(dot(vN, vV));
    float edge = pow(facing, 2.5);
    float along = vAlong * vAlong * smoothstep(0.0, 0.35, vAlong);
    float flicker = 0.85 + 0.15 * sin(uTime * 7.0 + vAlong * 20.0);
    float dust = 0.75 + 0.25 * sin(vAlong * 40.0 - uTime * 1.5 + vUv.x * 30.0);
    gl_FragColor = vec4(uColor * edge * along * uIntensity * flicker * dust, 1.0);
  }
`;

const DEFAULTS = {
  background: 0x000000,
  fog: { color: 0x010103, density: 0.045 },
  lights: {
    key: { position: [-3.2, 5.2, 5.6], target: [0, 1.2, 0], intensity: 140 },
    rims: { left: [-3.6, 3.2, -3.6], right: [3.6, 3.2, -3.6], target: [0, 1.0, 0], intensity: 130 },
    under: { position: [0, -1.6, 2.6], intensity: 3 },
    core: { position: [0, -0.1, 1.1], intensity: 1 },
  },
  env: {
    panels: [
      { color: 'primary', intensity: 4, size: [1.2, 7], position: [-6, 1, -1] },
      { color: 'secondary', intensity: 4, size: [1.2, 7], position: [6, 1, -1] },
      { color: 0xffffff, intensity: 2.2, size: [7, 0.5], position: [0, 6, 2] },
      { color: 0x9fb4ff, intensity: 0.9, size: [3, 2], position: [-3, 2, 6] },
      { color: 'accent', intensity: 0.6, size: [6, 0.3], position: [0, -5, 3] },
      { color: 'primary', intensity: 1.2, size: [0.25, 4], position: [-2, 0, 6] },
      { color: 'secondary', intensity: 1.2, size: [0.25, 4], position: [2.5, 0, 6] },
    ],
  },
  halo: { radius: 1.5, offset: [0, 0.5, -1.7], bars: 192, barWidth: 0.017, length: 0.85, arcs: true, follow: 0.4, waves: true },
  dust: { count: 2000, area: { x: [-8, 8], y: [-4, 6], z: [-7, 2.5] }, clear: { x: 1.2, z: -0.5 }, size: 42, colors: ['primary', 'secondary'] },
  sparks: { max: 420, gravity: 2.2, rate: 1, burst: 7, color: 'accent' },
  beams: { positions: [[-3.4, 6.5, -4.5], [3.4, 6.5, -4.5]], tilt: 0.42, intensity: 1, colors: ['primary', 'secondary'] },
};

export class Stage {
  constructor(renderer, scene, quality = {}, options = {}) {
    this.renderer = renderer;
    this.scene = scene;
    this.quality = quality;
    this.opts = {
      background: options.background ?? DEFAULTS.background,
      fog: merge(DEFAULTS.fog, options.fog),
      lights: { ...DEFAULTS.lights, ...(options.lights || {}) },
      env: merge(DEFAULTS.env, options.env),
      halo: merge(DEFAULTS.halo, options.halo),
      dust: merge({ ...DEFAULTS.dust, count: quality.dust ?? DEFAULTS.dust.count }, options.dust),
      sparks: merge(DEFAULTS.sparks, options.sparks),
      beams: merge(DEFAULTS.beams, options.beams),
    };
    this.palette = { primary: new THREE.Color(), secondary: new THREE.Color(), accent: new THREE.Color() };
    scene.background = new THREE.Color(this.opts.background);
    if (this.opts.fog) scene.fog = new THREE.FogExp2(this.opts.fog.color, this.opts.fog.density);

    this.pmrem = new THREE.PMREMGenerator(renderer);
    this._lights(quality.shadows, quality.shadowSize || 1024);
    if (this.opts.halo) this._halo(this.opts.halo);
    if (this.opts.dust) this._dust(this.opts.dust);
    if (this.opts.sparks) this._sparks(this.opts.sparks);
    if (this.opts.beams) this._beams(this.opts.beams);
    this._sparkAcc = 0;
    this._lastWave = 0;
    this._lastBurst = 0;
    this._v = new THREE.Vector3();
  }

  _role(c) {
    return typeof c === 'string' ? this.palette[c] : new THREE.Color(c);
  }

  // ------------------------------------------------------------------ lights

  _lights(shadows, shadowSize) {
    const s = this.scene;
    const L = this.opts.lights;
    this.hemi = new THREE.HemisphereLight(0x223355, 0x000000, 0.35);
    s.add(this.hemi);

    if (L.key) {
      this.key = new THREE.SpotLight(0xdfe8ff, L.key.intensity ?? 140, 16, 0.42, 0.75, 2);
      this.key.position.set(...L.key.position);
      this.key.target.position.set(...L.key.target);
      s.add(this.key, this.key.target);
      if (shadows) {
        this.key.castShadow = true;
        this.key.shadow.mapSize.set(shadowSize, shadowSize);
        this.key.shadow.bias = -0.0004;
        this.key.shadow.normalBias = 0.02;
        this.key.shadow.camera.near = 3;
        this.key.shadow.camera.far = 14;
      }
    }
    if (L.rims) {
      this.rimL = new THREE.SpotLight(0xffffff, L.rims.intensity ?? 130, 14, 0.55, 0.6, 2);
      this.rimL.position.set(...L.rims.left);
      this.rimL.target.position.set(...L.rims.target);
      this.rimR = new THREE.SpotLight(0xffffff, L.rims.intensity ?? 130, 14, 0.55, 0.6, 2);
      this.rimR.position.set(...L.rims.right);
      this.rimR.target.position.set(...L.rims.target);
      s.add(this.rimL, this.rimL.target, this.rimR, this.rimR.target);
    }
    if (L.under) {
      this.under = new THREE.PointLight(0xffffff, L.under.intensity ?? 3, 8, 2);
      this.under.position.set(...L.under.position);
      s.add(this.under);
    }
    if (L.core) {
      this.coreLight = new THREE.PointLight(0xffffff, L.core.intensity ?? 1, 3.5, 2);
      this.coreLight.position.set(...L.core.position);
      s.add(this.coreLight);
    }
  }

  _environment() {
    if (!this.opts.env) return;
    // Dark room lit by a few neon panels → colored streaks in every glossy reflection.
    const env = new THREE.Scene();
    env.background = new THREE.Color(0x000000);
    for (const p of this.opts.env.panels) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(...p.size), new THREE.MeshBasicMaterial({
        color: this._role(p.color).clone().multiplyScalar(p.intensity), side: THREE.DoubleSide,
      }));
      m.position.set(...p.position);
      m.lookAt(0, 0, 0);
      env.add(m);
    }
    const rt = this.pmrem.fromScene(env, 0.035);
    if (this.envRT) this.envRT.dispose();
    this.envRT = rt;
    this.scene.environment = rt.texture;
    this.scene.environmentIntensity = 0.9;
    env.traverse((o) => { if (o.isMesh) { o.geometry.dispose(); o.material.dispose(); } });
  }

  // ------------------------------------------------------------------ halo visualizer

  _halo(o) {
    const halo = (this.halo = new THREE.Group());
    halo.position.set(o.offset[0], 1.55 + o.offset[1], o.offset[2]);
    this.scene.add(halo);
    this.haloRadius = o.radius;
    this.barCount = o.bars;

    const barGeo = new THREE.BoxGeometry(o.barWidth, 1, 0.01).translate(0, 0.5, 0);
    const mat = new THREE.MeshBasicMaterial({ toneMapped: false, fog: false });
    this.bars = new THREE.InstancedMesh(barGeo, mat, this.barCount);
    this.caps = new THREE.InstancedMesh(new THREE.BoxGeometry(o.barWidth * 1.75, 0.012, 0.01), mat.clone(), this.barCount);
    const c = new THREE.Color(1, 1, 1);
    for (let i = 0; i < this.barCount; i++) {
      this.bars.setColorAt(i, c);
      this.caps.setColorAt(i, c);
    }
    halo.add(this.bars, this.caps);

    const glowMat = (opacity = 1) => new THREE.MeshBasicMaterial({
      toneMapped: false, fog: false, transparent: opacity < 1, opacity, blending: THREE.AdditiveBlending, depthWrite: false,
    });
    const R = this.haloRadius;
    this.innerRing = new THREE.Mesh(new THREE.TorusGeometry(R - 0.05, 0.008, 6, 200), glowMat());
    halo.add(this.innerRing);

    // HUD arcs: dashed rings rotating at different speeds
    this.hud = [];
    if (o.arcs) {
      const arcs = (r, w, count, fill, seed) => {
        const parts = [];
        let s = seed;
        for (let i = 0; i < count; i++) {
          s = (s * 9301 + 49297) % 233280;
          const len = ((TAU / count) * fill) * (0.4 + (s / 233280) * 0.6);
          parts.push(new THREE.RingGeometry(r, r + w, Math.max(2, Math.ceil(len * 40)), 1, (i / count) * TAU, len));
        }
        return mergeGeometries(parts);
      };
      const k = R / 1.5;
      this.hud = [
        { mesh: new THREE.Mesh(arcs(2.45 * k, 0.012, 48, 0.55, 7), glowMat(0.5)), speed: 0.03 },
        { mesh: new THREE.Mesh(arcs(2.6 * k, 0.03, 6, 0.7, 3), glowMat(0.35)), speed: -0.05 },
        { mesh: new THREE.Mesh(arcs(1.32 * k, 0.02, 3, 0.8, 5), glowMat(0.6)), speed: 0.12 },
        { mesh: new THREE.Mesh(arcs(2.85 * k, 0.006, 120, 0.3, 11), glowMat(0.4)), speed: -0.015 },
      ];
      for (const h of this.hud) halo.add(h.mesh);
    }

    // Shockwave rings on strong kicks
    this.waves = [];
    if (o.waves) {
      for (let i = 0; i < 5; i++) {
        const m = new THREE.Mesh(new THREE.RingGeometry(0.985, 1, 160), glowMat(0));
        m.visible = false;
        halo.add(m);
        this.waves.push({ mesh: m, t: 1, strength: 0 });
      }
    }
    this._waveIndex = 0;
  }

  // ------------------------------------------------------------------ dust

  _dust(o) {
    // The configured area covers a 16:9 frame; extra motes at the same density carry on past both
    // sides, so ultrawide screens are not empty at the edges.
    const { x, y, z } = o.area, wide = o.wide ?? 12;
    const base = o.count, count = base + Math.round(base * 2 * wide / (x[1] - x[0]));
    const pos = new Float32Array(count * 3);
    const seed = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      pos[i * 3] = i < base ? x[0] + Math.random() * (x[1] - x[0])
        : Math.random() < 0.5 ? x[0] - Math.random() * wide : x[1] + Math.random() * wide;
      pos[i * 3 + 1] = y[0] + Math.random() * (y[1] - y[0]);
      pos[i * 3 + 2] = z[0] + Math.random() * (z[1] - z[0]);
      // keep a clear pocket in front of the character's face
      if (o.clear && Math.abs(pos[i * 3]) < o.clear.x && pos[i * 3 + 2] > o.clear.z) pos[i * 3 + 2] -= 2.5;
      seed[i] = Math.random();
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
    this.dustMat = new THREE.ShaderMaterial({
      vertexShader: DUST_VERT,
      fragmentShader: DUST_FRAG,
      uniforms: {
        uTime: { value: 0 }, uBass: { value: 0 }, uScale: { value: o.size },
        uColorA: { value: new THREE.Color() }, uColorB: { value: new THREE.Color() },
        uYRange: { value: new THREE.Vector2(y[0], y[1]) },
      },
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    this.dust = new THREE.Points(geo, this.dustMat);
    this.dust.frustumCulled = false;
    this.scene.add(this.dust);
  }

  // ------------------------------------------------------------------ sparks

  _sparks(o) {
    const n = (this.sparkCount = o.max);
    this.sparkPos = new Float32Array(n * 3);
    this.sparkVel = new Float32Array(n * 3);
    this.sparkLife = new Float32Array(n);
    this.sparkDecay = new Float32Array(n);
    this.sparkSize = new Float32Array(n);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.sparkPos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aLife', new THREE.BufferAttribute(this.sparkLife, 1).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aSize', new THREE.BufferAttribute(this.sparkSize, 1));
    this.sparkMat = new THREE.ShaderMaterial({
      vertexShader: SPARK_VERT,
      fragmentShader: SPARK_FRAG,
      uniforms: { uScale: { value: 60 }, uColor: { value: new THREE.Color() } },
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    this.sparks = new THREE.Points(geo, this.sparkMat);
    this.sparks.frustumCulled = false;
    this.scene.add(this.sparks);
    this._sparkCursor = 0;
  }

  // Public: emit one spark/ember from a world-space origin.
  spawnSpark(origin, spread = 0.12, up = 1, speed = 0.9, size = 0.8) {
    if (!this.sparkCount) return;
    const i = this._sparkCursor;
    this._sparkCursor = (i + 1) % this.sparkCount;
    this.sparkPos[i * 3] = origin.x + (Math.random() - 0.5) * 0.08;
    this.sparkPos[i * 3 + 1] = origin.y;
    this.sparkPos[i * 3 + 2] = origin.z + (Math.random() - 0.5) * 0.08;
    const a = Math.random() * TAU;
    const r = Math.random() * spread;
    this.sparkVel[i * 3] = Math.cos(a) * r;
    this.sparkVel[i * 3 + 1] = up * (0.6 + Math.random() * 0.8) * speed;
    this.sparkVel[i * 3 + 2] = Math.sin(a) * r - 0.2;
    this.sparkLife[i] = 1;
    this.sparkDecay[i] = 0.7 + Math.random() * 1.3;
    this.sparkSize[i] = size * (0.5 + Math.random());
  }

  // ------------------------------------------------------------------ light shafts

  _beams(o) {
    this.beams = [];
    const geo = new THREE.CylinderGeometry(0.04, 1.5, 10, 40, 1, true).translate(0, -5, 0);
    o.positions.concat(o.wide || []).forEach((pos, i) => {
      const side = pos[0] < 0 ? -1 : 1;
      const mat = new THREE.ShaderMaterial({
        vertexShader: BEAM_VERT,
        fragmentShader: BEAM_FRAG,
        uniforms: { uColor: { value: new THREE.Color() }, uIntensity: { value: 0.12 }, uTime: { value: 0 } },
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      });
      const m = new THREE.Mesh(geo, mat);
      m.position.set(...pos);
      m.rotation.z = side * o.tilt;
      m.rotation.x = 0.12;
      m.frustumCulled = false;
      this.scene.add(m);
      const wide = i >= o.positions.length;
      if (wide) m.visible = false;
      this.beams.push({ mesh: m, mat, role: o.colors[i % o.colors.length], wide });
    });
  }

  // Screen shape (see main.js frameCamera): extra beams light up the sides of wide screens.
  setView(view) {
    for (const b of this.beams || []) if (b.wide) b.mesh.visible = view.aspect > 2.05 && !this._noBeams;
  }

  // ------------------------------------------------------------------ palette + update

  setPalette(p) {
    const g = p.glow ?? 1;
    this.palette.primary.set(p.primary).multiplyScalar(g);
    this.palette.secondary.set(p.secondary).multiplyScalar(g);
    this.palette.accent.set(p.accent).multiplyScalar(g);
    if (this.rimL) this.rimL.color.copy(this.palette.primary);
    if (this.rimR) this.rimR.color.copy(this.palette.secondary);
    if (this.under) this.under.color.copy(this.palette.secondary).lerp(this.palette.primary, 0.3);
    if (this.coreLight) this.coreLight.color.copy(this.palette.secondary);
    this.hemi.color.copy(this.palette.primary).multiplyScalar(0.25).add(new THREE.Color(0x101420));
    if (this.dustMat) {
      const [a, b] = this.opts.dust.colors;
      this.dustMat.uniforms.uColorA.value.copy(this._role(a));
      this.dustMat.uniforms.uColorB.value.copy(this._role(b));
    }
    if (this.sparkMat) this.sparkMat.uniforms.uColor.value.copy(this._role(this.opts.sparks.color)).lerp(new THREE.Color(1, 0.4, 0.1), 0.35);
    for (const b of this.beams || []) b.mat.uniforms.uColor.value.copy(this._role(b.role));
    this._environment();
  }

  setPixelScale(heightPx) {
    // Point sizes are in pixels; keep them proportional to the render height.
    const s = heightPx / 1080;
    if (this.dustMat) this.dustMat.uniforms.uScale.value = this.opts.dust.size * s;
    if (this.sparkMat) this.sparkMat.uniforms.uScale.value = 80 * s;
  }

  update(dt, t, audio, perf, anchors = {}) {
    const dim = perf.dim;
    const sleep = perf.sleep;
    const { primary, secondary } = this.palette;
    const L = this.opts.lights;

    // lights breathe with the music
    if (this.rimL) {
      const k = (L.rims.intensity ?? 130) / 130;
      this.rimL.intensity = (130 + audio.mid * 90 + audio.beat * 120) * dim * k;
      this.rimR.intensity = (130 + audio.bass * 110 + audio.beat * 120) * dim * k;
    }
    if (this.coreLight) this.coreLight.intensity = ((L.core.intensity ?? 1) + audio.bass * 4 + audio.beat * 3) * dim;
    if (this.under) this.under.intensity = ((L.under.intensity ?? 3) + audio.level * 5) * dim;
    if (this.key) this.key.intensity = (L.key.intensity ?? 140) + audio.beat * 25;

    if (this.halo) this._updateHalo(dt, t, audio, perf, anchors);

    if (this.dustMat) {
      this.dustMat.uniforms.uTime.value = t;
      this.dustMat.uniforms.uBass.value = (audio.bass * 0.7 + audio.beat * 0.5) * dim;
    }

    if (this.sparkCount) this._updateSparks(dt, t, audio, perf, anchors.emitters || []);

    for (const b of this.beams || []) {
      b.mat.uniforms.uTime.value = t;
      b.mat.uniforms.uIntensity.value = (0.1 + audio.level * 0.12 + audio.beat * 0.08) * dim * this.opts.beams.intensity;
    }
  }

  _updateHalo(dt, t, audio, perf, anchors) {
    const o = this.opts.halo;
    const dim = perf.dim;
    const { primary, secondary } = this.palette;
    // low frequencies at the crown, mirrored left/right
    const spec = audio.spectrum;
    const peaks = audio.peaks;
    const half = this.barCount / 2;
    const R = this.haloRadius;
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const z = new THREE.Vector3(0, 0, 1);
    const p = this._v;
    const s = new THREE.Vector3(1, 1, 1);
    const c = new THREE.Color();
    for (let i = 0; i < this.barCount; i++) {
      const side = i < half ? 1 : -1;
      const k = i % half;
      const bin = Math.min(spec.length - 1, Math.floor((k / half) * spec.length));
      const v = spec[bin];
      const ang = Math.PI / 2 - side * ((k + 0.5) / half) * Math.PI;
      const idle = 0.02 + 0.015 * Math.sin(t * 2 + k * 0.4) * (1 - audio.level);
      const len = (idle + v * o.length) * dim;
      q.setFromAxisAngle(z, ang - Math.PI / 2);
      p.set(Math.cos(ang) * R, Math.sin(ang) * R, 0);
      s.set(1, len, 1);
      m.compose(p, q, s);
      this.bars.setMatrixAt(i, m);
      c.copy(primary).lerp(secondary, k / half).multiplyScalar((0.32 + v * 1.5) * dim);
      this.bars.setColorAt(i, c);

      const pk = (idle + peaks[bin] * o.length) * dim + 0.03;
      p.set(Math.cos(ang) * (R + pk), Math.sin(ang) * (R + pk), 0);
      s.set(1, 1, 1);
      m.compose(p, q, s);
      this.caps.setMatrixAt(i, m);
      c.setRGB(1, 1, 1).lerp(primary, 0.3).multiplyScalar((0.35 + peaks[bin] * 1.3) * dim);
      this.caps.setColorAt(i, c);
    }
    this.bars.instanceMatrix.needsUpdate = true;
    this.bars.instanceColor.needsUpdate = true;
    this.caps.instanceMatrix.needsUpdate = true;
    this.caps.instanceColor.needsUpdate = true;

    // the halo follows the head a little, for parallax
    if (anchors.head) {
      this.halo.position.x = damp(this.halo.position.x, anchors.head.x * o.follow + o.offset[0], 3, dt);
      this.halo.position.y = damp(this.halo.position.y, anchors.head.y + o.offset[1], 3, dt);
    }
    this.halo.rotation.z = damp(this.halo.rotation.z, (anchors.roll ?? perf.roll) * 0.6, 3, dt);

    this.innerRing.material.color.copy(primary).multiplyScalar((0.6 + audio.bass * 1.0 + audio.beat * 1.0) * dim);
    this.innerRing.scale.setScalar(1 + audio.beat * 0.02);
    for (const h of this.hud) {
      h.mesh.rotation.z += dt * h.speed * (1 + audio.energy * 3);
      h.mesh.material.color.copy(primary).lerp(secondary, 0.35).multiplyScalar((0.4 + audio.high * 0.6) * dim);
    }

    // shockwaves on strong kicks
    if (this.waves.length && audio.beat > 0.95 && t - this._lastWave > 0.2 && audio.bass > 0.55 && perf.sleep < 0.5) {
      this._lastWave = t;
      const w = this.waves[this._waveIndex++ % this.waves.length];
      w.t = 0;
      w.mesh.visible = true;
      w.strength = 0.5 + audio.bass * 0.8;
    }
    for (const w of this.waves) {
      if (!w.mesh.visible) continue;
      w.t += dt / 1.1;
      if (w.t >= 1) { w.mesh.visible = false; continue; }
      const e = 1 - (1 - w.t) ** 3;
      w.mesh.scale.setScalar(R * (1 + e * 1.25));
      w.mesh.material.opacity = (1 - w.t) ** 3 * w.strength;
      w.mesh.material.color.copy(secondary).lerp(primary, w.t).multiplyScalar(1.6);
    }
  }

  _updateSparks(dt, t, audio, perf, emitters) {
    const o = this.opts.sparks;
    if (emitters.length) {
      // continuous embers, bursts on kicks
      this._sparkAcc += dt * (2 + audio.energy * 30) * perf.dim * o.rate;
      while (this._sparkAcc > 1) {
        this._sparkAcc -= 1;
        this.spawnSpark(emitters[Math.floor(Math.random() * emitters.length)], 0.12, 1, 0.9, 0.8);
      }
      if (audio.beat > 0.95 && audio.bass > 0.6 && t - this._lastBurst > 0.2) {
        this._lastBurst = t;
        for (const e of emitters) for (let k = 0; k < o.burst; k++) this.spawnSpark(e, 0.5, 1, 2.2, 1.1);
      }
    }
    for (let i = 0; i < this.sparkCount; i++) {
      if (this.sparkLife[i] <= 0) continue;
      const j = i * 3;
      this.sparkVel[j + 1] -= o.gravity * dt;
      this.sparkVel[j] *= 1 - dt * 0.6;
      this.sparkVel[j + 2] *= 1 - dt * 0.6;
      this.sparkPos[j] += this.sparkVel[j] * dt;
      this.sparkPos[j + 1] += this.sparkVel[j + 1] * dt;
      this.sparkPos[j + 2] += this.sparkVel[j + 2] * dt;
      this.sparkLife[i] = Math.max(0, this.sparkLife[i] - dt * this.sparkDecay[i]);
    }
    this.sparks.geometry.attributes.position.needsUpdate = true;
    this.sparks.geometry.attributes.aLife.needsUpdate = true;
  }
}
