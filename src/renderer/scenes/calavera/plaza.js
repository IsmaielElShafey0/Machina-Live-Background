import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { NOISE, backdrop } from '../../core/backdrop.js';
import { KICK_GLSL, GlowField } from '../../core/glow.js';
import { SpriteField } from './flora.js';
import { CandleField } from './candles.js';
import { flowerSprites, talavera, lanternStars } from './icing.js';

// The courtyard at night, in depth: a far sky with the moon behind the singer's head, an arcade
// wall with an open gateway to that sky (its jambs and the niches either side slide against their
// openings as the camera moves), garlands of cempasúchil hung in front of the wall, a field of
// candles on wet flagstones, talavera jars, tin lanterns and strings of lights.
// Kick: every flame, bulb, lantern, garland and pool of candlelight swells, rippling outward from
// the singer (the delay grows with |x|).

export const FLOOR_Y = -1.4, WALL_Z = -11, SKY_Z = -34;

const COMMON = /* glsl */ `
uniform float uTime, uDim, uFlash;
uniform vec4 uKick;
uniform vec3 uPri, uSec, uAcc;
varying vec3 vL;
${NOISE}
${KICK_GLSL}`;

const SKY = /* glsl */ `${COMMON}
uniform vec3 uMoon;   // centre x, y and radius on this plane
void main(){
  vec2 p = vL.xy;
  float h = clamp((p.y + 4.) / 46., 0., 1.);
  vec3 col = mix(vec3(.03, .045, .1), vec3(.004, .007, .022), smoothstep(0., .8, h));
  col += vec3(.07, .035, .03) * exp(-max(p.y + 3., 0.) * .16);                 // the town's glow on the horizon
  vec2 m = p - uMoon.xy;
  float md = length(m) / uMoon.z, disc = smoothstep(1.012, .985, md), out_ = max(md - 1., 0.);
  float cloud = smoothstep(.48, .8, fbm(vec2(p.x * .045 + uTime * .006, p.y * .11 + 2.))) * smoothstep(-3., 9., p.y);
  vec2 g = p * 1.3, gi = floor(g), gf = fract(g) - .5;
  float s = h21(gi);
  float star = smoothstep(.1 * s + .02, 0., length(gf - (vec2(h21(gi + 3.), h21(gi + 7.)) - .5) * .7)) * step(.7, s)
    * (.55 + .45 * sin(uTime * (1. + s * 3.) + s * 40.));
  col += vec3(.7, .8, 1.) * star * (1. - cloud) * smoothstep(1.2, 2.2, md) * (1. + uFlash * .7);
  // The moon: maria, a darker limb, a wide halo. It stays dimmer than the face in front of it.
  float maria = smoothstep(.3, .7, fbm3(m / uMoon.z * 2.4 + 3.));
  vec3 moon = vec3(.56, .65, .82) * (.5 + .5 * maria) * (1. - .3 * md * md) * (.36 + .05 * uFlash);
  col += vec3(.3, .4, .62) * (exp(-out_ * 2.6) * .32 + exp(-out_ * .55) * .07);
  col = mix(col, moon, disc);
  col = mix(col, vec3(.035, .045, .075) + vec3(.2, .26, .4) * exp(-md * .7) * .5, cloud * .75 * (1. - disc * .6));
  // Hills and the roofs of the town against that glow.
  float ridge = -1.2 + 3.2 * fbm3(vec2(p.x * .035 + 7., .5));
  float roofs = -2.4 + step(.55, h21(vec2(floor(p.x / 1.6), 3.))) * (1.2 + 2.2 * h21(vec2(floor(p.x / 1.6), 9.)));
  col = mix(col, vec3(.006, .008, .014), smoothstep(.15, -.15, p.y - max(ridge, roofs)));
  gl_FragColor = vec4(col * (.6 + .4 * uDim), 1.);
}`;

const WALL = /* glsl */ `${COMMON}
uniform vec3 uCam;
// Signed distance to a round-arched opening standing on the floor (q.y = height above it), springing at s.
float archD(vec2 q, float w, float s){ return q.y < s ? abs(q.x) - w : length(q - vec2(0., s)) - w; }
// Plaster over adobe: stains, hairline cracks, and patches where the brick shows through.
vec3 plaster(vec2 p){
  float n = fbm(p * .55), fine = vnoise(p * 6.);
  vec3 c = mix(vec3(.2, .095, .05), vec3(.28, .145, .08), n) * (.85 + .25 * fine);
  c *= 1. - .5 * smoothstep(.035, 0., cellEdge(p * .7 + n)) * smoothstep(.45, .7, vnoise(p * .3 + 9.));
  vec2 b = vec2(p.x / .8 + .5 * step(1., mod(floor(p.y / .36), 2.)), p.y / .36), bf = fract(b);
  float mortar = smoothstep(0., .08, min(min(bf.x, 1. - bf.x) * .8, min(bf.y, 1. - bf.y) * .36));
  return mix(c, vec3(.17, .07, .04) * (.6 + .5 * h21(floor(b))) * (.5 + .5 * mortar), smoothstep(.62, .72, fbm3(p * .35 + 20.)));
}
void main(){
  vec2 p = vL.xy;
  float fy = p.y + 1.4, ax = abs(p.x), sx = p.x < 0. ? -1. : 1.;
  // Where the eye's ray meets a plane 1.3 behind the wall: the back of an opening, which slides against its mouth.
  vec2 back = p + (p - uCam.xy) * (1.3 / (uCam.z + 11.));
  float kick = kickFlash(uKick, ax * .035, 4.);
  vec3 warm = vec3(1., .56, .24) * (.05 + 1.15 * exp(-fy * .72)) * (1. + kick * .35);   // candlelight from the ground
  vec3 cool = vec3(.1, .15, .3) * smoothstep(0., 7., fy) * .9;                       // moonlight from above
  // The roofline: a tiled parapet over the arcade, an espadaña stepping up over the gateway.
  float top = 5.9 + .12 * abs(sin(ax * 3.)) * step(5.2, ax)
    + .9 * smoothstep(4.7, 4.2, ax) + 1.2 * smoothstep(3.5, 3., ax) + 1.2 * smoothstep(2.2, 1.7, ax) + .3 * smoothstep(1.7, 0., ax);
  float bell = archD(vec2(p.x, p.y - 7.3), .5, .7);
  if (p.y > top) discard;
  if (bell < 0.) {
    // the bell in its arch, a silhouette against the sky
    if (length(vec2(p.x, (p.y - 7.85) * .9)) > .27 && !(abs(p.x) < .04 && p.y > 7.9)) discard;
    gl_FragColor = vec4(vec3(.02, .017, .016) + vec3(.1, .13, .2) * smoothstep(.1, .27, length(vec2(p.x + .12, p.y - 7.95))) * .3, 1.);
    return;
  }
  vec3 albedo = plaster(p);
  float lit = 1.;
  // Pilasters between the bays, with capitals under the cornice.
  float pd = abs(mod(ax - 4.5 + 2.7, 5.4) - 2.7), cap = step(5.55, fy) * step(fy, 6.05);
  float pw = .3 + .1 * cap;
  if (ax > 3.6 && pd < pw && fy < 6.6) { albedo *= 1.22; lit *= 1.1 - .3 * smoothstep(pw - .1, pw, pd); }
  lit *= 1. - .35 * smoothstep(pw + .16, pw, pd) * step(pw, pd) * step(3.6, ax) * step(fy, 6.6);     // their shadow on the wall
  // Cornice, and the shadow it throws.
  float corn = smoothstep(6.55, 6.62, fy) * smoothstep(7.0, 6.93, fy) * step(4.8, ax);
  albedo = mix(albedo, vec3(.3, .17, .1), corn);
  lit *= 1. + .5 * corn - .4 * smoothstep(6.56, 6.4, fy) * smoothstep(6.1, 6.4, fy) * step(4.8, ax);
  // Talavera dado along the bottom metre.
  if (fy < 1.06) {
    vec2 t = fract(p / .53) - .5;
    float motif = smoothstep(.06, .03, abs(length(t) - .27)) + smoothstep(.1, .07, length(abs(t) - .5)) + smoothstep(.09, .06, length(t));
    vec3 tile = mix(vec3(.36, .33, .26), vec3(.05, .11, .36), clamp(motif, 0., 1.));
    tile = mix(tile, vec3(.62, .4, .1), smoothstep(.05, .03, length(t)));
    tile *= .6 + .4 * smoothstep(0., .03, min(.5 - abs(t.x), .5 - abs(t.y)));
    albedo = fy > 1. ? vec3(.06, .11, .34) : tile;
  }
  vec3 col = albedo * (warm + cool) * lit;
  // Niches either side: a candle shelf and a framed picture set back in the wall.
  float cx = (floor((ax - 4.5) / 5.4) + .5) * 5.4 + 4.5;
  vec2 q = vec2(p.x - sx * cx, fy);
  float nd = ax > 4.5 ? archD(q, 1.5, 2.9) : 1.;
  if (nd < 0.) {
    vec2 qb = vec2(back.x - sx * cx, back.y + 1.4);
    float nb = archD(qb, 1.5, 2.9), seed = cx * sx;
    if (nb < 0.) {
      vec3 r = plaster(qb * 1.3 + seed) * .5;
      vec3 glow = vec3(0.);
      for (int i = 0; i < 5; i++) {
        vec2 f = qb - vec2((float(i) - 2.) * .5 + (h11(float(i) + seed) - .5) * .2, .22 + h11(float(i) * 3. + seed) * .4);
        float fl = .9 + .1 * sin(uTime * 9. + float(i) * 2.1 + seed);
        glow += vec3(1., .55, .18) * (exp(-dot(f * vec2(1., .5), f * vec2(1., .5)) / .0016) * 1.5 + exp(-dot(f, f) / .5) * .16) * fl;
      }
      // the picture: a gold frame round a dark portrait
      vec2 fr = abs(qb - vec2(0., 2.25)) - vec2(.5, .68);
      float frame = max(fr.x, fr.y);
      r = mix(r, vec3(.2, .13, .08) * (1. - .7 * smoothstep(.2, .34, length((qb - vec2(0., 2.3)) * vec2(1., .8)))), step(frame, -.07));
      r = mix(r, vec3(.5, .32, .1), step(frame, 0.) * step(-.07, frame));
      col = r * (vec3(.12, .09, .1) + vec3(1., .6, .3) * (.25 + .9 * exp(-qb.y * .6))) * (1. + kick * .5) + glow * (1. + kick);
    } else {
      // the reveal: the niche's own side wall, lit by its candles
      col = plaster(p * 1.7 + 3.) * (warm * .7 + vec3(1., .55, .22) * .25 * exp(-fy * .5) * (1. + kick)) * (qb.x * sx > 0. ? 1.15 : .55);
    }
  }
  // The gateway: sky beyond, and the thickness of the wall where the back of the arch shows.
  float gd = archD(vec2(p.x, fy), 3.3, 4.6);
  if (gd < 0.) {
    float gb = archD(vec2(back.x, back.y + 1.4), 3.3, 4.6);
    if (gb < 0.) discard;
    float s = clamp(-gd / max(gb - gd, 1e-3), 0., 1.);
    col = plaster(vec2(p.x * 2.2, p.y) + 11.) * (warm * (1. - .6 * s) + vec3(.16, .22, .42) * s * s * 1.4);
  }
  col = mix(col, vec3(.012, .018, .04), smoothstep(9., 30., ax) * .55);       // the far bays sink into the night
  gl_FragColor = vec4(col * uDim, 1.);
}`;

const FLOOR = /* glsl */ `${COMMON}
void main(){
  float x = vL.x, z = -vL.y, ax = abs(x);
  vec2 q = vec2(x, z) * vec2(.9, 1.15);
  vec3 stone = vec3(.2, .11, .065) * (.6 + .5 * h21(floor(q * 1.3))) * (.3 + .7 * smoothstep(0., .07, cellEdge(q))) * (.75 + .35 * vnoise(vec2(x, z) * 2.3));
  float kick = kickFlash(uKick, ax * .035, 4.);
  // Pools of candlelight where the candles stand, moonlit stone between.
  float pool = exp(-pow((ax - 4.6) / 3.2, 2.)) * smoothstep(-13., -2., z) + .5 * exp(-pow((ax - 13.) / 6., 2.)) + .16;
  vec3 col = stone * (vec3(1., .58, .26) * pool * 1.5 * (1. + kick * .4) + vec3(.07, .1, .2));
  // Wet stone draws the flames out into streaks towards the viewer.
  float streak = pow(vnoise(vec2(x * 3.3, 4.)), 5.) * smoothstep(2.2, 3.6, ax) * smoothstep(-11., -3., z) * (.6 + .4 * vnoise(vec2(x * 9., z * .6 + uTime * .3)));
  col += vec3(1., .5, .16) * streak * .5 * (1. + kick);
  // Strewn cempasúchil petals.
  vec2 g = vec2(x, z) * 3., gi = floor(g), gf = fract(g) - .5;
  if (h21(gi) > .74) {
    float a = h21(gi + 5.) * 6.28, c = cos(a), s = sin(a);
    vec2 r = mat2(c, -s, s, c) * (gf - (vec2(h21(gi + 1.), h21(gi + 2.)) - .5) * .5);
    col = mix(col, mix(uPri, vec3(1., .72, .2), h21(gi + 9.)) * (.2 + .6 * pool), smoothstep(1., .8, length(r / vec2(.17, .09))) * .9);
  }
  gl_FragColor = vec4(col * uDim, 1.);
}`;

// Candle haze hanging low over the field, and a breath of moonlit mist above it.
const HAZE = /* glsl */ `${COMMON}
void main(){
  vec2 p = vL.xy;
  float n = fbm3(vec2(p.x * .22 + uTime * .02, p.y * .5 - uTime * .015));
  vec3 c = vec3(1., .55, .25) * n * smoothstep(4.5, -1., p.y) * (.04 + .03 * uFlash) + vec3(.2, .3, .55) * n * smoothstep(1., 7., p.y) * .016;
  gl_FragColor = vec4(c * uDim, 1.);
}`;

const lcg = (seed) => () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);

export class Plaza {
  // kick: anything with a live `uniform` (KickEnvelope.uniform's twin); camera: the app's camera
  constructor(scene, quality, kick, camera) {
    this.group = new THREE.Group(); scene.add(this.group);
    this.camera = camera;
    const col = () => ({ value: new THREE.Color() });
    this.u = {
      uTime: { value: 0 }, uDim: { value: 1 }, uFlash: { value: 0 }, uKick: kick.uniform, uPri: col(), uSec: col(), uAcc: col(),
      uMoon: { value: new THREE.Vector3(0, 6.24, 5.8) }, uCam: { value: new THREE.Vector3(0, 1.38, 9.6) },
    };
    // Sized for 4:1 screens and tall portrait ones, with room for the camera to move.
    this.sky = backdrop(SKY, this.u, { size: [190, 96], center: [0, 16], z: SKY_Z, order: -110, transparent: false });
    this.wall = backdrop(WALL, this.u, { size: [72, 32], center: [0, 9], z: WALL_Z, order: -100, transparent: false, depthWrite: true });
    this.floor = backdrop(FLOOR, this.u, { size: [72, 28], center: [0, 3.5], y: FLOOR_Y, ground: true, order: -90, transparent: false, depthWrite: true });
    this.haze = backdrop(HAZE, this.u, { size: [64, 12], center: [0, 2.6], z: -5.5, order: -20, blending: THREE.AdditiveBlending });
    this.group.add(this.sky, this.wall, this.floor);
    if ((quality.fx ?? 2) >= 1) this.group.add(this.haze);
    this.candles = this._candles(kick);
    this._flowers(quality, kick);
    this._jars();
    this._lanterns(kick);
    this._lights(kick);
  }

  _candles(kick) {
    const rnd = lcg(7741), spots = [];
    const tints = [new THREE.Color(0.95, 0.86, 0.7), new THREE.Color(1, 0.68, 0.3), new THREE.Color(0.95, 0.4, 0.5), new THREE.Color(0.62, 0.46, 0.92)];
    for (const side of [-1, 1]) for (let i = 0; i < 70; i++) {
      // The first half fills a 16:9 frame; the rest carries the field out to the edges of 4:1 screens.
      const z = -1.6 - rnd() * 8.4, x = side * (2.8 + rnd() * (i < 36 ? 4.6 : 17) + -z * 0.12), pick = rnd();
      const spot = { x, y: FLOOR_Y, z, h: 0.12 + rnd() * 0.75 * (0.5 + rnd()), r: 0.05 + rnd() * 0.06, tint: tints[pick < 0.6 ? 0 : pick < 0.8 ? 1 : pick < 0.9 ? 2 : 3], delay: Math.max(0, Math.abs(x) - 2.5) * 0.035, out: rnd() * 0.7 };
      if (side > 0 && z > -2.6 && x < 4.2) continue;        // the status readout's corner stays dark
      spots.push(spot);
    }
    const field = new CandleField(spots, { kick, radial: 8, halo: 4.2 });
    this.group.add(field.group);
    return field;
  }

  // Garlands of cempasúchil round the gateway and the niches and down the pilasters, and the
  // bouquets in the jars: tinted sprites in one draw call, hung a little in front of the wall.
  _flowers(quality, kick) {
    const rnd = lcg(991), list = [];
    const add = (x, y, z, size, kind) => list.push({ x, y, z, size, kind, r: rnd(), lit: 0.22 + 0.78 * Math.exp(-(y - FLOOR_Y) * 0.34) });
    const strand = (points, step, size, z) => {
      for (let pass = 0; pass < 2; pass++) for (let i = 0; i < points.length - 1; i++) {
        const [ax, ay] = points[i], [bx, by] = points[i + 1], n = Math.max(1, Math.round(Math.hypot(bx - ax, by - ay) / step));
        for (let k = 0; k < n; k++) {
          if (pass === 0 && k % 3) continue;                  // a sprig of leaves behind every third bloom
          const f = (k + rnd()) / n, j = (rnd() - 0.5) * size * 0.6;
          add(ax + (bx - ax) * f + j, ay + (by - ay) * f + (rnd() - 0.5) * size * 0.6, z + pass * 0.05 + rnd() * 0.1, size * (0.75 + rnd() * 0.5) * (pass ? 1 : 1.5), pass ? (rnd() < 0.2 ? 'rose' : 'marigold') : 'leaf');
        }
      }
    };
    const arc = (cx, w, spring, from, n = 14) => {
      const pts = [[cx - w, FLOOR_Y + from]];
      for (let i = 0; i <= n; i++) { const a = Math.PI - (i / n) * Math.PI; pts.push([cx + Math.cos(a) * w, FLOOR_Y + spring + Math.sin(a) * w]); }
      pts.push([cx + w, FLOOR_Y + from]);
      return pts;
    };
    for (const cx of [-23.4, -18, -12.6, -7.2, 7.2, 12.6, 18, 23.4]) strand(arc(cx, 1.78, 2.9, 1.5, 9), 0.25, 0.34, WALL_Z + 0.25);
    for (const px of [-20.7, -15.3, -9.9, -4.5, 4.5, 9.9, 15.3, 20.7]) strand([[px, FLOOR_Y + 5.5], [px + 0.1, FLOOR_Y + 3.4], [px - 0.05, FLOOR_Y + 1.3]], 0.27, 0.32, WALL_Z + 0.4);
    strand(arc(0, 3.62, 4.6, 0.2, 18), 0.25, 0.42, WALL_Z + 0.35);
    // Jars with their bouquets (placed here so the bouquets draw over the far garlands).
    this.jars = [[-5.2, -2.0, 0.95], [-3.6, -3.1, 0.75], [-6.6, -4.4, 0.85], [6.4, -5.6, 0.85], [7.6, -3.8, 0.9], [-11, -3.2, 0.9], [-14.5, -5, 0.8], [11.5, -3.5, 0.9], [15, -5.2, 0.8]];
    for (const [x, z, s] of this.jars) for (let i = 0; i < 11; i++) {
      const a = rnd() * Math.PI * 2, r = rnd() * 0.4 * s;
      add(x + Math.cos(a) * r, FLOOR_Y + 1.2 * s + rnd() * 0.42 * s, z + 0.1 + i * 0.01, (0.3 + rnd() * 0.16) * s, i < 3 ? 'leaf' : rnd() < 0.25 ? 'rose' : 'marigold');
      list[list.length - 1].lit = 0.75;
    }
    this.blooms = list;
    this.flowers = new SpriteField(list.length, flowerSprites(quality), { kick, flash: 0.45, renderOrder: 1 });
    const cell = { marigold: [0, 1], rose: [1, 1], leaf: [0, 0] };
    list.forEach((b, i) => this.flowers.set(i, b.x, b.y, b.z, b.size, cell[b.kind], b.r * 6.28, Math.abs(b.x) * 0.035));
    this.group.add(this.flowers);
  }

  _jars() {
    const profile = [[0, 0], [0.32, 0], [0.42, 0.12], [0.5, 0.42], [0.46, 0.7], [0.3, 0.92], [0.24, 1.02], [0.3, 1.1], [0.27, 1.12]].map(([r, y]) => new THREE.Vector2(r, y));
    const map = talavera();
    this.jarMat = new THREE.MeshStandardMaterial({ map, color: 0x9a9a9a, roughness: 0.32, metalness: 0.05, emissiveMap: map, emissive: 0xffd9b0, emissiveIntensity: 0.06 });
    const mesh = new THREE.InstancedMesh(new THREE.LatheGeometry(profile, 24), this.jarMat, this.jars.length), tmp = new THREE.Object3D();
    this.jars.forEach(([x, z, s], i) => { tmp.position.set(x, FLOOR_Y, z); tmp.scale.setScalar(s); tmp.rotation.set(0, i * 1.9, 0); tmp.updateMatrix(); mesh.setMatrixAt(i, tmp.matrix); });
    mesh.frustumCulled = false;
    this.group.add(mesh);
  }

  _lanterns(kick) {
    const at = [[-6.1, 2.9, -4.6], [6.2, 2.7, -4.6], [-12.5, 3.3, -6], [12.8, 3.1, -6], [-19, 3.4, -7.5], [19.3, 3.2, -7.5]];
    const tin = new THREE.MeshStandardMaterial({ color: 0x3a2a1c, roughness: 0.45, metalness: 0.8 });
    this.lanternMat = new THREE.MeshBasicMaterial({ map: lanternStars(), toneMapped: false, side: THREE.DoubleSide });
    const parts = [new THREE.ConeGeometry(0.31, 0.26, 6).translate(0, 0.41, 0), new THREE.SphereGeometry(0.05, 8, 6).translate(0, 0.57, 0),
      new THREE.ConeGeometry(0.26, 0.2, 6).rotateX(Math.PI).translate(0, -0.38, 0), new THREE.CylinderGeometry(0.008, 0.008, 3, 4).translate(0, 2.1, 0)];
    for (let k = 0; k < 6; k++) { const a = (k / 6) * Math.PI * 2 + Math.PI / 6; parts.push(new THREE.BoxGeometry(0.025, 0.58, 0.025).translate(Math.cos(a) * 0.245, 0, Math.sin(a) * 0.245)); }
    const frame = new THREE.InstancedMesh(mergeGeometries(parts.map((g) => g.toNonIndexed())), tin, at.length);
    const body = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.24, 0.24, 0.56, 6, 1, true), this.lanternMat, at.length), tmp = new THREE.Object3D();
    this.lanternGlow = new GlowField(at.length, { size: 2.2, flash: 0.9, swell: 0.15, flicker: 0.1, kick });
    at.forEach(([x, y, z], i) => {
      tmp.position.set(x, y, z); tmp.scale.setScalar(1.25); tmp.updateMatrix();
      frame.setMatrixAt(i, tmp.matrix); body.setMatrixAt(i, tmp.matrix);
      this.lanternGlow.set(i, [x, y, z + 0.35], [1, 0.58, 0.22], { delay: Math.abs(x) * 0.035, level: 0.45 });
    });
    frame.frustumCulled = body.frustumCulled = false;
    this.group.add(frame, body, this.lanternGlow);
  }

  // Strings of bulbs swagged from the gateway out along the arcade, and one high across the yard
  // that only tall screens see.
  _lights(kick) {
    const bulbs = [], swag = (x0, y0, x1, y1, z, sag, n) => { for (let i = 0; i <= n; i++) { const f = i / n; bulbs.push([x0 + (x1 - x0) * f, y0 + (y1 - y0) * f - sag * 4 * f * (1 - f), z]); } };
    for (const s of [-1, 1]) { swag(s * 3.9, 6.5, s * 11, 5.3, -9, 0.6, 15); swag(s * 11, 5.3, s * 21, 6.3, -8.5, 0.8, 19); }
    swag(-7, 9, 7, 9, -7, 1.0, 26);
    this.bulbs = bulbs;
    this.strings = new GlowField(bulbs.length, { size: 0.34, core: 0.2, flash: 0.9, swell: 0.15, flicker: 0.06, minPixels: 2.5, kick });
    this.group.add(this.strings);
  }

  setPalette(p) {
    const g = p.glow ?? 1, pri = this.u.uPri.value.set(p.primary).multiplyScalar(g), sec = this.u.uSec.value.set(p.secondary).multiplyScalar(g);
    const acc = this.u.uAcc.value.set(p.accent).multiplyScalar(g), yellow = new THREE.Color(1, 0.72, 0.18), leaf = new THREE.Color(0.1, 0.26, 0.1), c = new THREE.Color();
    this.blooms.forEach((b, i) => {
      if (b.kind === 'leaf') c.copy(leaf); else if (b.kind === 'rose') c.copy(sec); else c.copy(pri).lerp(yellow, b.r * 0.7);
      this.flowers.tint(i, c, b.lit * (b.kind === 'leaf' ? 0.8 : 0.7));
    });
    const warm = new THREE.Color(1, 0.8, 0.5), cycle = [warm, pri, warm, sec, warm, acc];
    this.bulbs.forEach((b, i) => this.strings.set(i, b, c.copy(cycle[i % 6]).multiplyScalar(0.9), { delay: Math.abs(b[0]) * 0.035, level: 0.6 }));
    this.candles.setPalette(p);
  }

  // The moon sits where the line from the camera through the singer's head meets the sky, on every screen shape.
  setView(view) {
    const cam = view.camera.position, k = (cam.z - SKY_Z) / cam.z;
    this.u.uMoon.value.set(cam.x * (1 - k), cam.y + (2.45 - cam.y) * k, 1.27 * k);
  }

  setPixelScale(h) { this.candles.setPixelScale(h); this.strings.setPixelScale(h); this.lanternGlow.setPixelScale(h); }

  update(dt, t, audio, perf) {
    const dim = perf.dim, k = perf.kick, f = k ? k.flash : audio.beat;
    this.u.uTime.value = t; this.u.uDim.value = dim; this.u.uFlash.value = f;
    this.u.uCam.value.copy(this.camera.position);
    this.candles.update(t, perf.awake, dim);
    this.flowers.update(t, 0.45 + 0.55 * dim);
    this.strings.update(t, dim);
    this.lanternGlow.update(t, dim);
    const e = k ? k.at(t, 0.2) : f;
    this.lanternMat.color.setRGB(2.0, 1.15, 0.45).multiplyScalar((1 + e * 0.8) * (0.45 + 0.55 * dim));
    this.jarMat.emissiveIntensity = (0.06 + f * 0.1) * dim;
  }

  debug(flags) {
    if (flags.has('nobeams')) this.haze.visible = false;
  }
}
