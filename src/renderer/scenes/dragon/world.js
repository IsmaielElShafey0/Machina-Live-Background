import * as THREE from 'three';
import { Hellscape } from './hellscape.js';
import { backdrop, NOISE } from '../../core/backdrop.js';
import { RING } from './stage.js';

// The volcanic underworld (hellscape.js) and what hangs behind the wyrm's head: an eclipsed disc
// with a corona of rays, and the runic ring on its rim (the spectrum shards are the stage's).

// One plane, premultiplied: inside the ring a dark, slightly cool disc that sets the head off from
// the valley; outside it, rays streaming out from behind the ring, flaring on every kick.
const CORONA = /* glsl */ `
uniform float uTime, uDim, uFlash, uRadius;
uniform vec3 uHot, uDeep, uSky;
varying vec3 vL;
${NOISE}
void main(){
  vec2 p = vL.xy;
  float l = max(length(p), 1e-4), r = l / uRadius;
  vec2 d = p / l;
  float disc = 1. - smoothstep(.84, 1.02, r);
  vec3 col = uSky * (.03 + .12 * smoothstep(.25, 1., r)) * disc;
  float rays = vnoise(d * 5. + uTime * .05) * .6 + vnoise(d * 13. - uTime * .08) * .4;
  rays = rays * rays * rays * 3.;
  float fall = smoothstep(.95, 1.06, r) * exp(-(r - 1.) * 1.7);
  col += (uHot * .75 + uDeep * .25) * rays * fall * (.2 + uFlash * .5);
  col += uHot * exp(-abs(r - 1.) * 9.) * (.08 + uFlash * .16);
  gl_FragColor = vec4(col * uDim, disc * .86);
}`;

// The rune alphabet: strokes [ax, ay, bx, by] in a unit box.
const GLYPHS = [
  [[0, -1, 0, 1], [0, 0.6, 0.8, 0.1], [0, 0.1, -0.8, -0.5]],                          // branch
  [[-0.7, -1, -0.7, 1], [-0.7, 1, 0.7, 0], [0.7, 0, -0.7, -0.2]],                     // thorn
  [[-0.8, 1, 0, -1], [0, -1, 0.8, 1], [-0.4, 0, 0.4, 0]],                             // fang
  [[0, 1, -0.8, 0], [-0.8, 0, 0, -1], [0, -1, 0.8, 0], [0.8, 0, 0, 1]],               // eye
  [[-0.8, -1, 0.8, -1], [0, -1, 0, 1], [-0.6, 0.4, 0, 1], [0.6, 0.4, 0, 1]],          // spear
  [[-0.8, 1, 0.8, 1], [0.8, 1, -0.8, -1], [-0.8, -1, 0.8, -1]],                       // bolt
  [[-0.7, -1, -0.7, 1], [0.7, -1, 0.7, 1], [-0.7, 0.3, 0.7, -0.3]],                   // gate
  [[0, -1, 0, 0.2], [0, 0.2, -0.8, 1], [0, 0.2, 0.8, 1], [-0.5, -0.5, 0.5, -0.5]],    // horns
];

function addStroke(vertices, ax, ay, bx, by, width, z = 0) {
  const dx = bx - ax, dy = by - ay;
  const length = Math.hypot(dx, dy) || 1;
  const nx = -dy / length * width * 0.5, ny = dx / length * width * 0.5;
  vertices.push(ax + nx, ay + ny, z, ax - nx, ay - ny, z, bx + nx, by + ny, z,
    bx + nx, by + ny, z, ax - nx, ay - ny, z, bx - nx, by - ny, z);
}

function fromVertices(vertices) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geometry.computeBoundingSphere();
  return geometry;
}

export class DragonWorld {
  constructor(scene, quality = {}) {
    this.group = new THREE.Group();
    this.group.name = 'Draco volcanic night';
    scene.add(this.group);
    this.primary = new THREE.Color();
    this.accent = new THREE.Color();
    this.bolt = 0;
    this.lastBolt = -1;
    this.hell = new Hellscape(this.group, quality);

    this.ring = new THREE.Group();
    this.ring.position.set(0, 2.6, RING.z);
    this.group.add(this.ring);
    const R = RING.radius;

    this.coronaU = {
      uTime: { value: 0 }, uDim: { value: 1 }, uFlash: { value: 0 }, uRadius: { value: R },
      uHot: this.hell.u.uHot, uDeep: this.hell.u.uDeep, uSky: this.hell.u.uSky,
    };
    this.corona = backdrop(CORONA, this.coronaU, { size: [R * 6.4, R * 6.4], z: -0.35, order: -20 });
    this.ring.add(this.corona);

    // Additive strokes that write depth: under depth of field they blur as the ring, not as the
    // far sky behind them.
    const strokeMaterial = () => new THREE.MeshBasicMaterial({
      transparent: true, depthWrite: true, fog: false, toneMapped: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    });
    // Three chiselled bands, each broken in a few places.
    const bandVertices = [];
    for (let band = 0; band < 3; band++) {
      const r = R - 0.2 + band * 0.08;
      for (let i = 0; i < 192; i++) {
        if ((i + band * 3) % 32 < 2) continue;
        const a = i / 192 * Math.PI * 2, b = (i + 1.1) / 192 * Math.PI * 2;
        addStroke(bandVertices, Math.cos(a) * r, Math.sin(a) * r, Math.cos(b) * r, Math.sin(b) * r, band === 1 ? 0.013 : 0.008);
      }
    }
    this.bandMaterial = strokeMaterial();
    this.bands = new THREE.Mesh(fromVertices(bandVertices), this.bandMaterial);
    this.ring.add(this.bands);

    // Forty-eight runes inside the bands, a diamond seal at each quarter.
    const glyphs = [], r = R - 0.34, gw = 0.036, gh = 0.052;
    for (let i = 0; i < 48; i++) {
      const a = (i + 0.5) / 48 * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
      const place = (x, y) => [ca * (r + y * gh) - sa * x * gw, sa * (r + y * gh) + ca * x * gw];
      const strokes = i % 12 === 0 ? [[0, -1.3, -0.9, 0], [-0.9, 0, 0, 1.3], [0, 1.3, 0.9, 0], [0.9, 0, 0, -1.3]] : GLYPHS[(i * 5 + Math.floor(i / 3)) % GLYPHS.length];
      for (const [ax, ay, bx, by] of strokes) addStroke(glyphs, ...place(ax, ay), ...place(bx, by), i % 12 === 0 ? 0.013 : 0.01, 0.01);
    }
    this.runeMaterial = strokeMaterial();
    this.runes = new THREE.Mesh(fromVertices(glyphs), this.runeMaterial);
    this.ring.add(this.runes);
  }

  setPalette(p) {
    const glow = p.glow ?? 1;
    this.primary.set(p.primary).multiplyScalar(glow);
    this.accent.set(p.accent).multiplyScalar(glow);
    this.hell.setPalette(p);
  }

  setPixelScale() { /* No screen-sized points in this module. */ }

  setView(view) { this.hell.setView(view); }

  // The ring rides with the stage's spectrum halo (which follows the head a little).
  follow(halo) {
    this.ring.position.x = halo.position.x;
    this.ring.position.y = halo.position.y;
    this.ring.rotation.z = halo.rotation.z;
  }

  update(dt, t, audio, perf) {
    const dim = perf.dim, kick = perf.kick;
    // Lightning inside the smoke on every fourth kick.
    if (perf.beatHit && audio.bass > 0.55 && audio.beatCount % 4 === 0 && this.lastBolt !== audio.beatCount && perf.sleep < 0.2) {
      this.lastBolt = audio.beatCount;
      this.bolt = 1;
    }
    this.bolt *= Math.exp(-dt * 9);
    this.hell.update(t, audio, perf, kick, this.bolt, this.lastBolt);
    this.coronaU.uTime.value = t;
    this.coronaU.uDim.value = dim;
    this.coronaU.uFlash.value = kick.flash;
    // Bands and runes counter-rotate; the runes light a moment after the bands.
    this.bandMaterial.color.copy(this.primary).multiplyScalar((0.22 + audio.bass * 0.14 + kick.flash * 0.45) * dim);
    this.runeMaterial.color.copy(this.accent).lerp(this.primary, 0.3).multiplyScalar((0.4 + audio.mid * 0.25 + kick.at(t, 0.07) * 0.8) * dim);
    this.bands.rotation.z = t * 0.02;
    this.runes.rotation.z = -t * 0.012;
  }

  debug(flags) {
    this.ring.visible = !flags.has('nohalo');
  }
}
