import * as THREE from 'three';
import { Stage } from '../../core/stage.js';
import { Skyline, NOISE } from './skyline.js';
import { Rooftop } from './rooftop.js';

// Neon city night: sky, procedural skyline and river (skyline.js), a glass-rail rooftop with
// speakers (rooftop.js), the concert halo, mist and petals. Every light follows the shared kick
// envelope (perf.kick), each a little later the further it is from Aiko. All animation storage
// is allocated at construction.
const TAU = Math.PI * 2;

const PETAL_VERT = `
attribute float aSeed; uniform float uTime,uScale,uDim,uNear,uWrap; varying float vSeed,vAngle,vAlpha;
void main(){
 vec3 p=position; float f=aSeed;
 p.y=mod(p.y+5.-uTime*(.10+.18*f),10.)-3.;
 p.x+=sin(uTime*.33+f*30.)*.48+uTime*.035;
 p.x=mod(p.x+uWrap,2.*uWrap)-uWrap; p.z+=sin(uTime*.21+f*90.)*.28;
 vec4 mv=modelViewMatrix*vec4(p,1.); gl_Position=projectionMatrix*mv;
 gl_PointSize=uScale*(.60+f*.65)/max(1.,-mv.z);
 vSeed=f;vAngle=uTime*(.35+f)+f*45.;
 vAlpha=(.42+.34*sin(uTime+f*20.)*sin(uTime+f*20.))*uDim*smoothstep(-.62,-.3,p.y);
 // Petals in front of her drift through the outer parts of the frame, never across her face.
 vAlpha*=mix(1.,smoothstep(.34,.62,abs(gl_Position.x/gl_Position.w))*.6,uNear);
}`;
const PETAL_FRAG = `
uniform vec3 uA,uB; uniform float uSoft,uPink; varying float vSeed,vAngle,vAlpha;
void main(){
 vec2 p=gl_PointCoord-.5; float c=cos(vAngle),s=sin(vAngle);
 p=mat2(c,-s,s,c)*p; p.x/= .66+.30*abs(sin(vAngle*.61));
 float d=length(p*vec2(1.15,1.5))-.39+uSoft*.6;
 float notch=.08-length(p-vec2(0.,.30)); d=max(d,notch);
 float a=1.-smoothstep(-uSoft,uSoft,d); if(a<.01)discard;
 vec3 col=mix(uA,uB,step(.56,vSeed)); col=mix(col,vec3(1.,.65,.78),uPink);
 float vein=1.-smoothstep(.005,.023,abs(p.x+.1*p.y));
 gl_FragColor=vec4(col*(.7+vein*.3),a*vAlpha);
}`;

const BURST_VERT = `
attribute float aLife,aKind,aSize;uniform float uScale;varying float vLife,vKind;
void main(){vec4 mv=modelViewMatrix*vec4(position,1.);gl_Position=projectionMatrix*mv;
gl_PointSize=aLife>0.?uScale*aSize*(.6+.4*aLife)/max(1.,-mv.z):0.;vLife=aLife;vKind=aKind;}`;
const BURST_FRAG = `
uniform vec3 uA,uB;varying float vLife,vKind;
float box(vec2 p,vec2 b){vec2 q=abs(p)-b;return length(max(q,0.))+min(max(q.x,q.y),0.);}
void main(){if(vLife<=0.)discard;vec2 p=gl_PointCoord-.5;float d;
if(vKind<.55){p*=1.75;float a=atan(p.y,p.x);float r=.28+.14*cos(4.*a);d=length(p)-r;}
else {d=length((p-vec2(-.12,.17))*vec2(1.,1.35))-.115;
d=min(d,box(p-vec2(-.02,-.075),vec2(.031,.24)));
d=min(d,box(p-vec2(.09,-.28),vec2(.14,.037)));}
float a=1.-smoothstep(-.015,.023,d);if(a<.01)discard;
vec3 col=mix(uA,uB,step(.55,vKind));gl_FragColor=vec4(col*(1.05+vLife*.5),a*vLife);}`;

// Low mist over the river, between the rail and the towers: it separates the terrace from the
// city and breathes with the bass.
const MIST_VERT = `varying vec3 vL; void main(){vL=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`;
const MIST_FRAG = `
uniform float uTime,uLevel; uniform vec3 uCol; varying vec3 vL;
${NOISE}
void main(){
 float n=fbm(vec2(vL.x*.16+uTime*.02,vL.y*.5-uTime*.012));
 float band=smoothstep(-1.4,-.2,vL.y)*(1.-smoothstep(.4,3.4,vL.y));
 gl_FragColor=vec4(uCol*smoothstep(.3,.8,n)*band*uLevel,1.);
}`;

const HEART_RINGS = 4, HEARTS = 8, HEART_LIFE = 2.3;

function seeded(seed = 1261) {
  return () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
}

export class IdolWorld {
  constructor(renderer, scene, quality = {}) {
    this.scene = scene;
    this.stage = new Stage(renderer, scene, quality, {
      background: 0x010208, fog: { color: 0x030511, density: 0.023 }, env: false,
      lights: {
        // Nothing on the terrace takes or casts a shadow worth a shadow map.
        key: { position: [-3, 5.5, 5.5], target: [0, 1.7, 0], intensity: 105, castShadow: false },
        rims: { left: [-3.6, 3.5, -2.2], right: [3.6, 3, -2.2], target: [0, 1.4, 0], intensity: 75, color: ['secondary', 'primary'], beat: 90 },
        under: { position: [0, -1.6, 2], intensity: 1.5 }, core: false,
      },
      // The spectrum halo behind her head: tapered bars with a faint mirrored stub, and a pool of
      // eight soft-trailed shockwave rings (one per kick, none restarted).
      halo: {
        radius: 1.82, offset: [0, .02, -2.0], bars: 192, barWidth: .028, length: .8, arcs: false, waves: true, follow: .24,
        waveCount: 8, waveLife: 1.45, waveScale: 1.2, waveThreshold: .35, waveSoft: .8, gradient: [.6, 1.45], mirror: .1, taper: .45, flash: .35,
      },
      dust: false, sparks: false,
      beams: { positions: [[-4.3, 5.8, -5.6], [4.3, 5.8, -5.6]], tilt: .32, intensity: .40, colors: ['secondary', 'primary'] },
    });
    // A hairline inner ring: the stock tube is as heavy as a second halo next to her face.
    this.stage.innerRing.geometry.dispose();
    this.stage.innerRing.geometry = new THREE.TorusGeometry(1.77, .0035, 6, 200);
    this.group = new THREE.Group(); scene.add(this.group);
    this._p = new THREE.Vector3(); this._q = new THREE.Quaternion();
    this._s = new THREE.Vector3(); this._m = new THREE.Matrix4(); this._c = new THREE.Color();
    this.palette = { primary: new THREE.Color(), secondary: new THREE.Color(), accent: new THREE.Color() };
    this._lastBurst = -10; this._wake = 0; this._beat = -1;
    // City light waves: six (age, strength) pairs, the oldest slot reused (by then it has faded).
    this.waves = new Float32Array(12); this._wave = 0;
    for (let i = 0; i < 6; i++) this.waves[i * 2] = 99;
    this.skyline = new Skyline(this.group); this.roof = new Rooftop(this.group);
    this._particles(quality); this._hearts(); this._mist(quality);
  }

  _points(positions, seeds, uniforms, order) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3)); geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));
    const mat = new THREE.ShaderMaterial({ vertexShader: PETAL_VERT, fragmentShader: PETAL_FRAG, transparent: true, depthWrite: false,
      uniforms: { uTime: { value: 0 }, uDim: { value: 1 }, uA: { value: new THREE.Color() }, uB: { value: new THREE.Color() }, ...uniforms } });
    const points = new THREE.Points(geo, mat); points.frustumCulled = false; points.renderOrder = order; this.group.add(points);
    return points;
  }

  _particles(quality) {
    const rand = seeded(82731), n = Math.min(170, Math.max(0, Math.floor((quality.dust ?? 2000) * .075)));
    const positions = new Float32Array(n * 3), seeds = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      positions[i * 3] = (rand() - .5) * 18; positions[i * 3 + 1] = rand() * 10 - 3; positions[i * 3 + 2] = -7 + rand() * 8;
      if (Math.abs(positions[i * 3]) < 1.8 && positions[i * 3 + 2] > -1.0) positions[i * 3 + 2] = -3 - rand() * 3;
      seeds[i] = rand();
    }
    this.petals = this._points(positions, seeds, { uScale: { value: 190 }, uNear: { value: 0 }, uWrap: { value: 9 }, uSoft: { value: .025 }, uPink: { value: .32 } }, 0);
    // A few large, out-of-focus petals between her and the camera, drawn over everything.
    const m = [0, 30, 56, 72][quality.fx ?? 2], near = new Float32Array(m * 3), nearSeeds = new Float32Array(m);
    for (let i = 0; i < m; i++) { near[i * 3] = (rand() - .5) * 12; near[i * 3 + 1] = rand() * 10 - 3; near[i * 3 + 2] = 1.4 + rand() * 2.8; nearSeeds[i] = rand(); }
    this.nearPetals = this._points(near, nearSeeds, { uScale: { value: 520 }, uNear: { value: 1 }, uWrap: { value: 6 }, uSoft: { value: .06 }, uPink: { value: .7 } }, 30);
    this.nearPetals.material.depthTest = false;
    this.petalSets = [[this.petals, 190, .68], [this.nearPetals, 520, .95]];

    this.burstCount = 80; this.burstCursor = 0;
    this.burstPos = new Float32Array(240); this.burstVel = new Float32Array(240);
    this.burstLife = new Float32Array(80); this.burstKinds = new Float32Array(80); this.burstSizes = new Float32Array(80);
    for (let i = 0; i < 80; i++) { this.burstKinds[i] = rand(); this.burstSizes[i] = .8 + rand() * .5; }
    const bg = new THREE.BufferGeometry();
    bg.setAttribute('position', new THREE.BufferAttribute(this.burstPos, 3).setUsage(THREE.DynamicDrawUsage));
    bg.setAttribute('aLife', new THREE.BufferAttribute(this.burstLife, 1).setUsage(THREE.DynamicDrawUsage));
    bg.setAttribute('aKind', new THREE.BufferAttribute(this.burstKinds, 1)); bg.setAttribute('aSize', new THREE.BufferAttribute(this.burstSizes, 1));
    this.burstMat = new THREE.ShaderMaterial({ vertexShader: BURST_VERT, fragmentShader: BURST_FRAG,
      uniforms: { uScale: { value: 180 }, uA: { value: new THREE.Color() }, uB: { value: new THREE.Color() } }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
    this.bursts = new THREE.Points(bg, this.burstMat); this.bursts.frustumCulled = false; this.group.add(this.bursts);
  }

  // Rings of neon hearts that drift out past the halo, one ring per bar. A pool: each ring keeps
  // its own clock, and a ring that is still on screen is never restarted.
  _hearts() {
    const shape = new THREE.Shape();
    shape.moveTo(0, -.47); shape.bezierCurveTo(-.78, .08, -.55, .65, 0, .23); shape.bezierCurveTo(.55, .65, .78, .08, 0, -.47);
    const hole = new THREE.Path(); hole.moveTo(0, -.36); hole.bezierCurveTo(.62, .1, .44, .50, 0, .15); hole.bezierCurveTo(-.44, .50, -.62, .1, 0, -.36); shape.holes.push(hole);
    this.heartMat = new THREE.MeshBasicMaterial({ toneMapped: false, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false });
    this.hearts = new THREE.InstancedMesh(new THREE.ShapeGeometry(shape, 12), this.heartMat, HEART_RINGS * HEARTS);
    this.hearts.frustumCulled = false; this.stage.halo.add(this.hearts);
    this.heartT = new Float32Array(HEART_RINGS).fill(99); this.heartTurn = new Float32Array(HEART_RINGS);
    this._m.makeScale(0, 0, 0);
    for (let i = 0; i < HEART_RINGS * HEARTS; i++) { this.hearts.setMatrixAt(i, this._m); this.hearts.setColorAt(i, this._c.setRGB(0, 0, 0)); }
  }

  _mist(quality) {
    if ((quality.fx ?? 2) < 1) return;
    this.mistMat = new THREE.ShaderMaterial({ vertexShader: MIST_VERT, fragmentShader: MIST_FRAG, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { uTime: { value: 0 }, uLevel: { value: 1 }, uCol: { value: new THREE.Color() } } });
    const mist = new THREE.Mesh(new THREE.PlaneGeometry(90, 5).translate(0, 1, 0), this.mistMat);
    mist.position.z = -11; mist.renderOrder = -26; mist.frustumCulled = false; this.group.add(mist);
  }

  setPalette(p) {
    this.stage.setPalette(p);
    const g = p.glow ?? 1;
    this.palette.primary.set(p.primary).multiplyScalar(g);
    this.palette.secondary.set(p.secondary).multiplyScalar(g);
    this.palette.accent.set(p.accent).multiplyScalar(g);
    for (const [points, , level] of this.petalSets) {
      points.material.uniforms.uA.value.copy(this.palette.primary).multiplyScalar(level);
      points.material.uniforms.uB.value.copy(this.palette.secondary).multiplyScalar(level);
    }
    this.burstMat.uniforms.uA.value.copy(this.palette.primary);
    this.burstMat.uniforms.uB.value.copy(this.palette.accent);
    if (this.mistMat) this.mistMat.uniforms.uCol.value.copy(this.palette.primary).lerp(this.palette.secondary, .5).multiplyScalar(.05).add(this._c.setRGB(.012, .01, .03));
    this.skyline.setPalette(this.palette); this.roof.setPalette(this.palette);
  }

  setPixelScale(height) {
    this.stage.setPixelScale(height);
    for (const [points, size] of this.petalSets) points.material.uniforms.uScale.value = size * height / 1080;
    this.burstMat.uniforms.uScale.value = 180 * height / 1080;
  }

  setView(view) { this.stage.setView(view); this.skyline.setView(view); }

  _spawnBurst(t, strength, wake = false) {
    const n = wake ? 32 : 10;
    for (let j = 0; j < n; j++) {
      const i = this.burstCursor++ % 80, k = i * 3;
      const side = j % 2 ? -1 : 1, a = t * 3.18 + j * 2.39996;
      this.burstPos[k] = side * (1.43 + Math.sin(a) * .14); this.burstPos[k + 1] = 1.7 + Math.cos(a) * .35; this.burstPos[k + 2] = -.75;
      this.burstVel[k] = side * (.25 + Math.abs(Math.sin(a)) * .62) * strength;
      this.burstVel[k + 1] = (.32 + Math.cos(a) * .65) * strength; this.burstVel[k + 2] = -.18;
      this.burstLife[i] = 1;
    }
  }

  update(dt, t, audio, perf, anchors) {
    this.stage.update(dt, t, audio, perf, anchors);
    const dim = perf.dim, kick = perf.kick, f = kick.flash, w = this.waves;
    const beatCount = audio.beatCount || 0, kicked = (this._beat !== -1 && beatCount !== this._beat) && perf.sleep < .5;
    this._beat = beatCount;
    for (let i = 0; i < 6; i++) w[i * 2] = Math.min(99, w[i * 2] + dt);
    if (kicked) { const i = this._wave++ % 6; w[i * 2] = 0; w[i * 2 + 1] = .6 + audio.bass * .6; }
    this.skyline.update(t, audio, dim, kick, w, perf.look); this.roof.update(t, audio, dim, kick);
    for (let i = 0; i < this.stage.beams.length; i++) {
      const b = this.stage.beams[i];
      b.mat.uniforms.uIntensity.value = (.1 + audio.level * .12 + f * .32 + audio.drop * .3) * dim * .4; b.mesh.rotation.z = (i ? -1 : 1) * (.30 + Math.sin(t * .23 + i * 2.1) * .14);
      b.mesh.rotation.x = .11 + Math.sin(t * .19 + i) * .10;
    }
    for (let i = 0; i < this.petalSets.length; i++) { const u = this.petalSets[i][0].material.uniforms; u.uTime.value = t; u.uDim.value = dim; }
    if (this.mistMat) { this.mistMat.uniforms.uTime.value = t; this.mistMat.uniforms.uLevel.value = (.8 + audio.bass * .5 + f * .5) * dim; }
    if (kicked && t - this._lastBurst > .28) { this._lastBurst = t; this._spawnBurst(t, 1 + audio.bass * .35); }
    if (perf.wake > .5 && this._wake <= .5) this._spawnBurst(t, 1.8, true);
    this._wake = perf.wake;
    for (let i = 0; i < 80; i++) {
      if (this.burstLife[i] <= 0) continue; const k = i * 3;
      this.burstVel[k + 1] -= dt * .16; this.burstPos[k] += this.burstVel[k] * dt;
      this.burstPos[k + 1] += this.burstVel[k + 1] * dt; this.burstPos[k + 2] += this.burstVel[k + 2] * dt;
      this.burstLife[i] = Math.max(0, this.burstLife[i] - dt * .62);
    }
    this.bursts.geometry.attributes.position.needsUpdate = true; this.bursts.geometry.attributes.aLife.needsUpdate = true;

    // Hearts: a new ring on the first kick of each bar, from a free slot only.
    if (kicked && (perf.barHit || perf.phrase) && audio.bass > .3) {
      for (let r = 0; r < HEART_RINGS; r++) if (this.heartT[r] >= HEART_LIFE) { this.heartT[r] = 0; this.heartTurn[r] = (kick.count % 16) * .31; break; }
    }
    let live = false;
    for (let r = 0; r < HEART_RINGS; r++) {
      if (this.heartT[r] >= HEART_LIFE) continue;
      const was = this.heartT[r]; this.heartT[r] = was + dt;
      const x = Math.min(1, this.heartT[r] / HEART_LIFE), ease = 1 - (1 - x) * (1 - x), radius = 1.9 + ease * 2.3, gone = x >= 1;
      this._c.copy(this.palette.primary).lerp(this.palette.secondary, x).multiplyScalar(gone ? 0 : (1 - x) * (1 - x) * Math.min(1, x * 12) * .8 * dim);
      this._s.setScalar(gone ? 0 : .13 + ease * .16);
      for (let i = 0; i < HEARTS; i++) {
        const a = i * TAU / HEARTS + this.heartTurn[r] + x * .25;
        this._p.set(Math.cos(a) * radius, Math.sin(a) * radius, .01);
        this._m.compose(this._p, this._q, this._s); this.hearts.setMatrixAt(r * HEARTS + i, this._m); this.hearts.setColorAt(r * HEARTS + i, this._c);
      }
      live = true;
    }
    if (live) { this.hearts.instanceMatrix.needsUpdate = true; this.hearts.instanceColor.needsUpdate = true; }
  }

  debug(flags) {
    this.stage.halo.visible = !flags.has('nohalo');
    for (const b of this.stage.beams) b.mesh.visible = !flags.has('nobeams');
    this.skyline.skyMat.uniforms.uBeams.value = flags.has('nobeams') ? 0 : 1;
    this.petals.visible = this.nearPetals.visible = this.bursts.visible = !flags.has('nodust');
  }
}
