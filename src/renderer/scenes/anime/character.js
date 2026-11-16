import * as THREE from 'three';
import { IdolFace } from './face.js';
import { artMaterial, wireMaterial, ringMaterial, createLight } from './material.js';
import { texture, ledColors, faceArt, blushArt, BLUSH_BOUNDS, crownArt, bangsArt, BANGS_BOUNDS, lockArtL, lockArtR, LOCK_BOUNDS_L, LOCK_BOUNDS_R,
  backHairArt, BACK_HAIR_BOUNDS, BODY_BOUNDS, bodyArt, trimArt, accessoriesArt, CUP, sleepArt, SLEEP_BOUNDS } from './art.js';
import { releaseScratch } from './hair.js';
import { glowSprite } from '../../core/glow.js';

// Aiko: a stack of painted layers (art.js) on planes, parented group -> body -> head. Depth in the
// head frame follows the anatomy: the ears, cups and the skull's outline sit on the head's own
// plane, the face bulges forward on a shell, the bangs on a wider one in front of it and the back
// hair hangs behind. A head turn therefore slides the features across the face and the face
// across the hair. Drawing order is the explicit renderOrder below, never the depth.
const FACE_Z = .26, FACE_SHELL = [.66, 1.15, 0, .30], BANG_SHELL = [.95, 1.35, .2, .34];

export class Aiko {
  constructor(quality = {}) {
    const scale = quality.textureScale ?? 1;
    const art = (bounds, draw, resolution, o) => texture(bounds, draw, resolution, { scale, ...o });
    this.scale = scale;
    this.light = createLight();
    this.light.uAmbient.value.setRGB(.96, .945, 1);    // a breath of the night sky on every painted colour
    this.group = new THREE.Group(); this.body = new THREE.Group(); this.head = new THREE.Group();
    this.group.add(this.body); this.body.add(this.head); this.head.position.y = 2.02;
    this.spring = 0; this.springV = 0; this.lastBeat = -1;
    this.hair = []; this.glows = []; this.rings = [];
    let order = 2;
    const next = (mesh) => { mesh.renderOrder = order++; return mesh; };

    // Long wavy back hair in two mirrored halves rooted at the crown, behind the head and jacket.
    // Both halves share one texture.
    const back = art(BACK_HAIR_BOUNDS, backHairArt, 1024, { hair: true, rim: .07 });
    for (const side of [-1, 1]) {
      const root = new THREE.Group(); root.position.set(0, .6, -.25); root.scale.x = side; this.head.add(root);
      const sway = { value: new THREE.Vector4(0, .035, .010 * side, side < 0 ? 0 : 1.3) };
      next(this.layer(root, BACK_HAIR_BOUNDS, back, 0, { rim: 1, sheen: .5, band2: .55, mirror: side, sway, ripple: .012, segments: [10, 44] }));
      this.hair.push({ root, sway, side, back: true, idle: .16, rate: 1.3, gain: 2.2, yaw: -.6, roll: -.3 });
    }
    next(this.layer(this.body, BODY_BOUNDS, art(BODY_BOUNDS, bodyArt, 2048, { rim: .04 }), 0, { rim: .6, fill: .55 }));
    // EL-wire piping on the jacket: its own light, level with the headphone LEDs.
    this.wire = wireMaterial(this.light, art(BODY_BOUNDS, trimArt, 1280, { aux: false }).map);
    next(this.plane(this.body, BODY_BOUNDS, this.wire, .012));
    next(this.layer(this.head, [-1.06, -.42, 1.06, 1.38], art([-1.06, -.42, 1.06, 1.38], crownArt, 1536, { hair: true }), -.02, { rim: .9, sheen: .55 }));
    next(this.layer(this.head, [-.76, -.86, .76, 1.03], art([-.76, -.86, .76, 1.03], faceArt, 1280, { rim: .035 }), FACE_Z, { rim: .8, fill: .25, shell: FACE_SHELL, segments: [24, 28] }));
    this.blush = next(this.layer(this.head, BLUSH_BOUNDS, art(BLUSH_BOUNDS, blushArt, 512, { aux: false }), FACE_Z + .002, { rim: 0, fill: 0, shell: FACE_SHELL, segments: [24, 6] }));
    this.face = new IdolFace(this.light, FACE_SHELL, FACE_Z); this.head.add(this.face.group);
    next(this.layer(this.head, BANGS_BOUNDS, art(BANGS_BOUNDS, bangsArt, 1536, { hair: true }), .32, { rim: 0, sheen: .6, band2: .4, shell: BANG_SHELL, segments: [24, 28] }));
    // Front locks pour over the shoulders, each with its own sway.
    for (const [side, draw, bounds] of [[-1, lockArtL, LOCK_BOUNDS_L], [1, lockArtR, LOCK_BOUNDS_R]]) {
      const root = new THREE.Group(); this.head.add(root);
      const sway = { value: new THREE.Vector4(0, .03, .008, side < 0 ? 2.1 : 3.4) };
      next(this.layer(root, bounds, art(bounds, draw, 640, { hair: true, rim: .045 }), .14, { rim: .8, sheen: .5, band2: .5, sway, ripple: .010 * side, segments: [6, 40] }));
      this.hair.push({ root, sway, side: 1, back: false, idle: .12, rate: 1.5, gain: 1.8, yaw: -.5, roll: -.25 });
    }
    next(this.layer(this.head, [-1.0, -.5, 1.0, 1.32], art([-1.0, -.5, 1.0, 1.32], accessoriesArt, 1280, { rim: .022 }), .03, { rim: .6 }));
    releaseScratch();
    // LED ring on each cup: her right cup takes the secondary colour, her left the primary.
    for (const s of [-1, 1]) {
      const mat = ringMaterial(this.light), mesh = new THREE.Mesh(new THREE.PlaneGeometry(.40, .60), mat);
      mesh.position.set(s * CUP[0], CUP[1], .04); mesh.renderOrder = 13; this.head.add(mesh); this.rings.push(mat);
    }
    // The explicit stack keeps eyes and mouth above the face and below the bangs; the lash and
    // brow overlay goes just above the bangs.
    this.face.eyeMesh.renderOrder = 8.1; this.face.mouthMesh.renderOrder = 8.2; this.face.overlayMesh.renderOrder = 9.5;
    this.sleepMat = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, depthTest: false, toneMapped: false, fog: false });
    this.sleepGlyph = this.plane(this.head, SLEEP_BOUNDS, this.sleepMat, .3); this.sleepGlyph.renderOrder = 18;
    // Soft light round the sources that answer the music: the cup drivers flare on the kick and
    // glow with her voice, the slider LEDs blink on the beat, the choker catches her voice.
    const glow = (parent, size, x, y, z, order, kind, sy = 1) => { const m = glowSprite(size, order); m.position.set(x, y, z); m.scale.y = sy; parent.add(m); this.glows.push({ m, kind, side: Math.sign(x) }); };
    for (const s of [-1, 1]) { glow(this.head, .66, s * CUP[0], CUP[1], .06, 15.5, 'driver', 1.6); glow(this.head, .16, s * .8, .31, .06, 15.5, 'led'); }
    glow(this.body, .22, 0, 1.07, .03, 5.6, 'gem');
    this.tint = { primary: new THREE.Color(), secondary: new THREE.Color(), accent: new THREE.Color() };
  }

  plane(parent, bounds, material, z, segments = [1, 1]) {
    const [x0, y0, x1, y1] = bounds;
    const geo = new THREE.PlaneGeometry(x1 - x0, y1 - y0, segments[0], segments[1]).translate((x0 + x1) / 2, (y0 + y1) / 2, 0);
    const mesh = new THREE.Mesh(geo, material); mesh.position.z = z; parent.add(mesh);
    return mesh;
  }
  // A painted layer: tex = { map, aux } from art.js; o = the art material's options plus segments.
  layer(parent, bounds, tex, z, o = {}) {
    return this.plane(parent, bounds, artMaterial(this.light, { map: tex.map, aux: tex.aux, ...o }), z, o.segments || [8, 8]);
  }

  setPalette(p) {
    this.palette = p; this.led = ledColors(p);
    const g = p.glow ?? 1;
    this.tint.primary.set(p.primary).multiplyScalar(g); this.tint.secondary.set(p.secondary).multiplyScalar(g); this.tint.accent.set(p.accent).multiplyScalar(g);
    this.wire.uniforms.uLedL.value.copy(this.led.left); this.wire.uniforms.uLedR.value.copy(this.led.right);
    this.rings[0].uniforms.uLed.value.copy(this.led.left); this.rings[1].uniforms.uLed.value.copy(this.led.right);
    // The standby glyphs are the one painted layer in palette colours.
    this.sleepMat.map?.dispose();
    this.sleepMat.map = texture(SLEEP_BOUNDS, (c) => sleepArt(c, p), 512, { scale: this.scale, aux: false }).map;
    this.sleepMat.needsUpdate = true;
    this.face.setPalette(p);
  }

  debug(flags) { this.face.debug(flags); }

  update(dt, t, audio, perf) {
    const k = perf.kick, f = k.flash, v = k.vox, dim = perf.dim, L = this.light;
    // One damped spring carries the follow-through: every kick and nod sets the hair swinging,
    // a new phrase swings it twice as hard.
    if (audio.beatCount !== this.lastBeat) { this.lastBeat = audio.beatCount; this.springV += (perf.phrase ? 3.2 : 1.8) * perf.awake; }
    const h = Math.min(dt, .05);
    this.springV += (-45 * this.spring - 8 * this.springV + perf.nod * 9) * h;
    this.spring += this.springV * h;
    // The torso leans and shifts with the head, so the head never turns on a frozen bust.
    this.body.position.set(perf.yaw * .035, perf.breathe * .014 - audio.beat * .024, 0);
    this.body.rotation.z = perf.roll * .35 + Math.sin(t * 1.1) * .004 * perf.awake;
    this.head.rotation.set(perf.pitch * .55 + perf.nod * .12 + this.spring * .16 - perf.effort * .05, perf.yaw * .72, perf.roll * .65, 'YXZ');
    this.head.position.x = perf.yaw * .07; this.head.position.y = 2.02 + perf.nod * .04 - perf.sleep * .08;
    for (let i = 0; i < this.hair.length; i++) {
      const r = this.hair[i];
      r.sway.value.x = (Math.sin(t * r.rate + i * .8) * r.idle + this.spring * r.gain + perf.yaw * r.yaw) * r.side;
      r.root.rotation.z = (r.back ? r.side * Math.sin(t * 1.1 + i) * .012 : 0) + perf.roll * r.roll;
      if (r.back) r.root.scale.y = 1 + audio.sub * .012;
    }

    // The city lights her edges: the secondary colour from her right, the primary from her left.
    // Kicks alternate which side takes the full flash.
    const tp = this.tint.primary, ts = this.tint.secondary, ta = this.tint.accent, odd = k.count & 1;
    const rim = .26 + v * .25 + audio.mid * .18 + audio.build * .3;
    L.uRimL.value.copy(ts).multiplyScalar((rim + f * (odd ? .6 : 1)) * dim);
    L.uRimR.value.copy(tp).multiplyScalar((rim + f * (odd ? 1 : .6)) * dim);
    L.uDim.value = .15 + .85 * dim; L.uSleep.value = perf.sleep; L.uPitch.value = this.head.rotation.x; L.uTime.value = t;
    L.uKick.value.copy(k.uniform.value);

    // The jacket wire and the cup rings share one level, so they flash equally bright; the cap
    // keeps both colours short of white.
    const led = this.led, gl = (this.palette.glow ?? 1) * led.boost;
    const level = gl * (.5 * dim + perf.glow.core * .2 + v * .45 * dim), flash = gl * 1.3;
    this.wire.uniforms.uLevel.value.set(level, flash, led.cap, .06);
    for (let i = 0; i < 2; i++) {
      const u = this.rings[i].uniforms;
      u.uLevel.value.set(level, flash, led.cap, gl * .9 * dim); u.uVox.value = v * dim;
      const s = u.uSpec.value;
      for (let b = 0; b < 12; b++) s[b] = (audio.spectrum[b * 8 + 1] + audio.spectrum[b * 8 + 4] + audio.spectrum[b * 8 + 6]) / 3;
    }
    for (let i = 0; i < this.glows.length; i++) {
      const { m, kind, side } = this.glows[i], c = m.material.color;
      if (kind === 'driver') c.copy(side < 0 ? led.left : led.right).multiplyScalar(gl * (.02 + f * .4 + v * .16 + audio.bass * .05) * dim);
      else if (kind === 'led') c.copy(ta).multiplyScalar((.15 + k.at(t, .03) * .9 + audio.snare * .9) * dim);
      else c.copy(ts).multiplyScalar((.02 + v * .25 + f * .12) * dim);
    }
    this.blush.material.uniforms.uLook.value.w = .5 + perf.happy * .5;
    this.sleepGlyph.visible = perf.sleep > .15; this.sleepMat.opacity = Math.max(0, (perf.sleep - .15) / .85) * .65;
    this.sleepGlyph.position.y = Math.sin(t * 1.2) * .045;
    this.face.update(dt, t, audio, perf);
  }
  headWorldPosition(out) { this.head.getWorldPosition(out); return out; }
}
