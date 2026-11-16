import { Stage } from '../../core/stage.js';
import { random } from '../../core/random.js';

// The stage of the resonance chamber: the light rig, the spectrum halo behind the envoy's head with
// its sonar pings, drifting spores and the two shafts that fall from the vault.
//
// Lighting is a character showcase: a warm-neutral key from the upper left puts a terminator across
// the nose, two narrow rims graze the silhouette from behind (primary left, secondary right), a back
// light sits where the shaft of light is painted, a secondary bounce comes off the floor, the
// resonance organ lights chin and chest from below, and a weak frontal fill keeps the shadows open.

// A translucent cell membrane round a nucleus makes each mote read as living plankton, not a spark;
// the ones in front of the focus plane open into soft discs.
const SPORE_FRAGMENT = /* glsl */ `
  uniform float uDim;
  varying vec3 vColor;
  varying float vAlpha;
  varying float vBlur;
  void main() {
    vec2 p = gl_PointCoord - 0.5;
    float d = length(p);
    float membrane = exp(-abs(d - 0.29) * 33.0) * 0.35;
    float nucleus = exp(-length(p + vec2(0.04, -0.05)) * 19.0);
    float halo = exp(-d * 9.0) * 0.22;
    float cell = (membrane + nucleus + halo) * (1.0 - smoothstep(0.38, 0.5, d));
    float disc = (1.0 - smoothstep(0.42, 0.5, d)) * (0.3 + 0.7 * smoothstep(0.2, 0.5, d)) * 0.45;
    gl_FragColor = vec4(vColor * mix(cell, disc, vBlur) * vAlpha * 2.1 * uDim, 1.0);
  }
`;

const BURST_FRAGMENT = /* glsl */ `
  uniform float uDim;
  varying vec3 vColor;
  varying float vLife;
  void main() {
    if (vLife <= 0.0) discard;
    float d = length(gl_PointCoord - 0.5);
    float shell = exp(-abs(d - 0.25) * 35.0) * 0.24;
    float core = exp(-d * 20.0);
    float edge = 1.0 - smoothstep(0.35, 0.5, d);
    gl_FragColor = vec4(vColor * (core + shell) * edge * vLife * 2.2 * uDim, 1.0);
  }
`;

const FOG_DENSITY = 0.04;

export class AlienStage extends Stage {
  constructor(renderer, scene, quality = {}, kick) {
    super(renderer, scene, quality, {
      kick,
      background: 0x000102,
      fog: { color: 0x000204, density: FOG_DENSITY },
      lights: {
        hemi: { intensity: 0.3 },
        key: { position: [-4.4, 5.4, 4.2], target: [0, 1.75, 0], intensity: 84, color: 0xfff1e2, beat: 10, angle: 0.36, penumbra: 0.9, shadow: { radius: 2.5, normalBias: 0.03 } },
        rims: { left: [-3.3, 4.2, -5], right: [3.3, 4.0, -5], target: [0, 1.75, 0], intensity: 44, beat: 22, angle: 0.34, penumbra: 0.7 },
        under: { position: [1.4, 0.1, 2.4], intensity: 2.5, color: 'secondary', beat: 5, distance: 7 },
        core: { position: [0, 0.12, 1.5], color: 'secondary', distance: 3.4 },
        extra: [
          { type: 'spot', color: 'primary', intensity: 38, position: [0, 7.5, -4.5], target: [0, 1.6, 0], angle: 0.4, penumbra: 0.8, beat: 26 },
          { type: 'dir', color: 0x93a8c4, intensity: 0.28, position: [0.8, 3, 6], target: [0, 1.5, 0] },
        ],
      },
      // What the lenses and the carapace reflect: a soft key window, two coloured strips and the vault.
      env: { panels: [
        { color: 0xcfe4ff, intensity: 2.2, size: [2.2, 3], position: [-4, 4.5, 5] },
        { color: 'primary', intensity: 1.0, size: [1, 6], position: [-6, 2, -2] },
        { color: 'secondary', intensity: 0.9, size: [0.8, 6], position: [6, 1.5, -2] },
        { color: 'primary', intensity: 0.5, size: [6, 0.5], position: [0, 7, -3] },
        { color: 'accent', intensity: 0.35, size: [3, 0.35], position: [1, -3, 3] },
      ] },
      // The spectrum halo is the one line motif round the head. Its pings start behind the first
      // rib bay, so they pass behind the architecture instead of slicing across it.
      halo: {
        radius: 1.52, offset: [0, 0.35, -1.9], bars: 192, barWidth: 0.012, length: 0.62, arcs: false, follow: 0.24, waves: true,
        waveCount: 10, waveLife: 1.8, waveScale: 1.2, waveThreshold: 0.3, waveSoft: 0.4, waveDepth: -4,
        gradient: [0.5, 1.3], taper: 0.55, mirror: 0.06, flash: 0.35,
      },
      dust: { count: Math.min(quality.dust ?? 900, 900), area: { x: [-7, 7], y: [-2.5, 6], z: [-8, 1.5] }, clear: { x: 1.5, z: -1.2 }, size: 58, colors: ['primary', 'accent'], bokeh: 0.5 },
      // Continuous drift stays shared; one explicit burst below owns each kick.
      sparks: { max: 200, gravity: -0.065, rate: 0.32, burst: 0, color: 'primary', warm: 0, streak: 0 },
      beams: { style: 'moon', positions: [[-3.6, 8.2, -6.5], [3.6, 8.2, -6.5]], wide: [[-11, 8.6, -9], [11, 8.6, -9]], tilt: 0.3, lean: 0.1, radius: 2.2, length: 12, colors: ['primary', 'accent'] },
    });
    this._emptyEmitters = [];
    this._defaultAnchors = { emitters: this._emptyEmitters, roll: 0 };
    this._lastWake = 0;
    this.dustMat.fragmentShader = SPORE_FRAGMENT;
    this.sparkMat.fragmentShader = BURST_FRAGMENT;
    this.dustMat.needsUpdate = true;
    this.sparkMat.needsUpdate = true;
  }

  setPalette(p) {
    super.setPalette(p);
    this.scene.environmentIntensity = 0.75;
    // Distance fades into luminous haze of the chamber's own colour, not into black.
    this.scene.fog.color.copy(this.palette.primary).multiplyScalar(0.03);
    if (p.fog) this.scene.fog.color.set(p.fog);
    this.caps.material.color.copy(this.palette.primary).lerp(this.palette.accent, 0.5);
    this.sparkMat.uniforms.uColor.value.copy(this.palette.primary).lerp(this.palette.accent, 0.3);
  }

  // A narrow screen pulls the camera back; the haze must not thicken with it.
  setView(view) {
    super.setView(view);
    this.scene.fog.density = FOG_DENSITY / (view.fit ?? 1);
  }

  // Spores drift: slower and longer-lived than the shared sparks.
  spawnSpark(origin, spread = 0.12, up = 1, speed = 0.9, size = 0.8, dir = null) {
    super.spawnSpark(origin, spread, up, speed * 0.35, size, dir);
    const i = (this._sparkCursor + this.sparkCount - 1) % this.sparkCount;
    this.sparkDecay[i] = 0.22 + random() * 0.22;
  }

  update(dt, t, audio, perf, anchors = this._defaultAnchors) {
    if (!anchors.emitters) anchors.emitters = this._emptyEmitters;
    super.update(dt, t, audio, perf, anchors);
    const dim = perf.dim, flash = this.kick.flash;
    // The organ's light on chin and chest follows the sub bass, the kick and the voice; the ring
    // round the head stays a thin line.
    this.coreLight.intensity = (0.35 + audio.sub * 0.8 + flash * 1.5 + this.kick.vox * 0.6) * dim;
    this.innerRing.material.color.multiplyScalar(0.4);
    for (let i = 0; i < this.waves.length; i++) this.waves[i].mesh.material.opacity *= 0.55;
    // The shafts from the vault swell with every kick.
    const level = (0.07 + audio.level * 0.06 + flash * 0.14 + perf.wake * 0.1) * dim;
    for (let i = 0; i < this.beams.length; i++) this.beams[i].mat.uniforms.uIntensity.value = level;
    // Each kick shakes a puff of spores off the shoulders; waking releases a cloud.
    if (perf.beatHit && perf.sleep < 0.5) {
      for (let i = 0; i < anchors.emitters.length; i++) for (let n = 0; n < 8; n++) this.spawnSpark(anchors.emitters[i], 0.8, 1, 1.25, 1.05);
    }
    if (perf.wake > this._lastWake + 0.1) {
      for (let i = 0; i < anchors.emitters.length; i++) for (let n = 0; n < 16; n++) this.spawnSpark(anchors.emitters[i], 0.8, 1, 0.7, 0.9);
    }
    this._lastWake = perf.wake;
  }

  debug(flags) {
    this.halo.visible = !flags.has('nohalo');
    this.dust.visible = !flags.has('nodust');
    this.sparks.visible = !flags.has('nodust');
    this._noBeams = flags.has('nobeams');
    for (let i = 0; i < this.beams.length; i++) if (this._noBeams) this.beams[i].mesh.visible = false;
  }
}
