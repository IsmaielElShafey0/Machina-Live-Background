import * as THREE from 'three';
import { Stage } from '../../core/stage.js';
import { roundedRectShape } from '../../core/geometry.js';
import { Skyline } from './skyline.js';
import { Rooftop } from './rooftop.js';

// Neon city night: sky, procedural skyline and river (skyline.js), a glass-rail rooftop
// (rooftop.js), the concert halo and particles. One beat/voice envelope (this.fx) drives
// every light. All animation storage is allocated at construction.
const TAU = Math.PI * 2;
const VERT = `varying vec2 vUv; void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`;

const PETAL_VERT = `
attribute float aSeed; uniform float uTime,uScale,uDim; varying float vSeed,vAngle,vAlpha;
void main(){
 vec3 p=position; float f=aSeed;
 p.y=mod(p.y+5.-uTime*(.10+.18*f),10.)-3.;
 p.x+=sin(uTime*.33+f*30.)*.48+uTime*.035;
 p.x=mod(p.x+9.,18.)-9.; p.z+=sin(uTime*.21+f*90.)*.28;
 vec4 mv=modelViewMatrix*vec4(p,1.); gl_Position=projectionMatrix*mv;
 gl_PointSize=uScale*(.60+f*.65)/max(1.,-mv.z);
 vSeed=f;vAngle=uTime*(.35+f)+f*45.;
 vAlpha=(.42+.34*sin(uTime+f*20.)*sin(uTime+f*20.))*uDim*smoothstep(-.62,-.3,p.y);
}`;
const PETAL_FRAG = `
uniform vec3 uA,uB; varying float vSeed,vAngle,vAlpha;
void main(){
 vec2 p=gl_PointCoord-.5; float c=cos(vAngle),s=sin(vAngle);
 p=mat2(c,-s,s,c)*p; p.x/= .66+.30*abs(sin(vAngle*.61));
 float d=length(p*vec2(1.15,1.5))-.39;
 float notch=.08-length(p-vec2(0.,.30)); d=max(d,notch);
 float a=1.-smoothstep(-.025,.025,d); if(a<.01)discard;
 vec3 col=mix(uA,uB,step(.56,vSeed)); col=mix(col,vec3(1.,.65,.78),.32);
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

class IdolStage extends Stage {
  constructor(renderer, scene, quality) {
    super(renderer, scene, quality, {
      background: 0x010208, fog: { color: 0x030511, density: 0.023 }, env: false,
      lights: {
        key: { position: [-3, 5.5, 5.5], target: [0, 1.7, 0], intensity: 105 },
        rims: { left: [-3.6, 3.5, -2.2], right: [3.6, 3, -2.2], target: [0, 1.4, 0], intensity: 75 },
        under: { position: [0, -1.6, 2], intensity: 1.5 }, core: false,
      },
      halo: { radius: 1.82, offset: [0, .02, -2.0], bars: 192, barWidth: .025, length: .65, arcs: false, waves: true, follow: .24 },
      dust: false, sparks: false,
      beams: { positions: [[-4.3, 5.8, -5.6], [4.3, 5.8, -5.6]], tilt: .32, intensity: .40, colors: ['secondary', 'primary'] },
    });
    this._hm = new THREE.Matrix4(); this._hq = new THREE.Quaternion();
    this._hp = new THREE.Vector3(); this._hs = new THREE.Vector3();
    this._hz = new THREE.Vector3(0, 0, 1); this._hc = new THREE.Color();
    this._cos = new Float32Array(192); this._sin = new Float32Array(192);
    this._waveBeatCount = 0;
    this._qs = [];
    for (let i = 0; i < 192; i++) {
      const k = i % 96, side = i < 96 ? 1 : -1;
      const a = Math.PI / 2 - side * (k + .5) / 96 * Math.PI;
      this._cos[i] = Math.cos(a); this._sin[i] = Math.sin(a);
      this._qs.push(new THREE.Quaternion().setFromAxisAngle(this._hz, a - Math.PI / 2));
    }
    this.bars.geometry.dispose();
    this.bars.geometry = new THREE.ShapeGeometry(roundedRectShape(.025, 1, .012), 3).translate(0, .5, 0);
    this.caps.geometry.dispose();
    this.caps.geometry = new THREE.CircleGeometry(.014, 8);
    this.bars.frustumCulled = this.caps.frustumCulled = false;
    this.innerRing.geometry.dispose();
    this.innerRing.geometry = new THREE.RingGeometry(1.805, 1.817, 160);
  }

  // Stage's original updater creates math objects per frame. This version reuses
  // all vectors, colors and matrices and precomputes each bar's fixed direction.
  _updateHalo(dt, t, audio, perf, anchors) {
    const o = this.opts.halo, dim = perf.dim, R = this.haloRadius;
    const a = this.palette.primary, b = this.palette.secondary;
    const m = this._hm, p = this._hp, s = this._hs, c = this._hc;
    for (let i = 0; i < 192; i++) {
      const k = i % 96, v = audio.spectrum[k], peak = audio.peaks[k];
      const idle = .022 + .008 * Math.sin(t * 1.7 + k * .3);
      const len = (idle + v * o.length) * dim;
      p.set(this._cos[i] * R, this._sin[i] * R, 0); s.set(1, len, 1);
      m.compose(p, this._qs[i], s); this.bars.setMatrixAt(i, m);
      c.copy(a).lerp(b, k / 96).lerp(this._white, .12).multiplyScalar((.28 + v * 1.15) * dim);
      this.bars.setColorAt(i, c);
      const cap = R + (idle + peak * o.length) * dim + .033;
      p.set(this._cos[i] * cap, this._sin[i] * cap, .005); s.setScalar(1);
      m.compose(p, this._qs[i], s); this.caps.setMatrixAt(i, m);
      c.copy(a).lerp(b, k / 96).lerp(this._white, .5).multiplyScalar((.35 + peak * .8) * dim);
      this.caps.setColorAt(i, c);
    }
    this.bars.instanceMatrix.needsUpdate = this.caps.instanceMatrix.needsUpdate = true;
    this.bars.instanceColor.needsUpdate = this.caps.instanceColor.needsUpdate = true;
    const d = 1 - Math.exp(-3 * dt);
    if (anchors.head) {
      this.halo.position.x += (anchors.head.x * o.follow - this.halo.position.x) * d;
      this.halo.position.y += (anchors.head.y + o.offset[1] - this.halo.position.y) * d;
    }
    this.halo.rotation.z += ((anchors.roll ?? perf.roll) * .35 - this.halo.rotation.z) * d;
    this.innerRing.material.color.copy(a).multiplyScalar((.38 + audio.bass * .32 + audio.beat * .35) * dim);
    this.innerRing.scale.setScalar(1 + audio.sub * .012);
    const beatCount = audio.beatCount || 0;
    const newBeat = beatCount !== this._waveBeatCount;
    this._waveBeatCount = beatCount;
    if ((newBeat || perf.beatHit) && t - this._lastWave > .25 && audio.bass > .35 && perf.sleep < .5) {
      this._lastWave = t;
      const w = this.waves[this._waveIndex++ % this.waves.length];
      w.t = 0; w.strength = .4 + audio.bass * .3; w.mesh.visible = true;
    }
    for (const w of this.waves) {
      if (!w.mesh.visible) continue;
      w.t += dt / 1.45;
      if (w.t >= 1) { w.mesh.visible = false; continue; }
      const e = 1 - (1 - w.t) ** 3;
      w.mesh.scale.setScalar(R * (1 + e * 1.2));
      w.mesh.material.opacity = (1 - w.t) ** 3 * w.strength * dim;
      w.mesh.material.color.copy(b).lerp(a, w.t).multiplyScalar(1.1);
    }
  }
}
IdolStage.prototype._white = new THREE.Color(1, 1, 1);

function seeded(seed = 1261) {
  return () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
}

export class IdolWorld {
  constructor(renderer, scene, quality = {}) {
    this.scene = scene; this.stage = new IdolStage(renderer, scene, quality);
    this.group = new THREE.Group(); scene.add(this.group);
    this._p = new THREE.Vector3(); this._q = new THREE.Quaternion();
    this._s = new THREE.Vector3(); this._m = new THREE.Matrix4();
    this.palette = { primary: new THREE.Color(), secondary: new THREE.Color(), accent: new THREE.Color() };
    this._lastBurst = -10; this._heartT = 10; this._wake = 0; this._burstBeatCount = 0;
    this.skyline = new Skyline(this.group); this.roof = new Rooftop(this.group);
    this._particles(quality); this._hearts();
    // Shared beat/voice envelope: every light in the world reads it.
    this.fx = { flash: 0, vox: 0, waves: new THREE.Vector4(), wave: [99, 0, 99, 0] };
  }

  _particles(quality) {
    const rand=seeded(82731), n=Math.min(170,Math.max(0,Math.floor((quality.dust??2000)*.075)));
    const positions=new Float32Array(n*3),seeds=new Float32Array(n);
    for(let i=0;i<n;i++){
      positions[i*3]=(rand()-.5)*18;positions[i*3+1]=rand()*10-3;positions[i*3+2]=-7+rand()*8;
      if(Math.abs(positions[i*3])<1.8&&positions[i*3+2]>-1.0)positions[i*3+2]=-3-rand()*3;
      seeds[i]=rand();
    }
    const geo=new THREE.BufferGeometry();geo.setAttribute('position',new THREE.BufferAttribute(positions,3));geo.setAttribute('aSeed',new THREE.BufferAttribute(seeds,1));
    this.petalMat=new THREE.ShaderMaterial({vertexShader:PETAL_VERT,fragmentShader:PETAL_FRAG,
      uniforms:{uTime:{value:0},uScale:{value:190},uDim:{value:1},uA:{value:new THREE.Color()},uB:{value:new THREE.Color()}},transparent:true,depthWrite:false});
    this.petals=new THREE.Points(geo,this.petalMat);this.petals.frustumCulled=false;this.group.add(this.petals);
    this.burstCount=80;this.burstCursor=0;
    this.burstPos=new Float32Array(240);this.burstVel=new Float32Array(240);
    this.burstLife=new Float32Array(80);this.burstKinds=new Float32Array(80);this.burstSizes=new Float32Array(80);
    for(let i=0;i<80;i++){this.burstKinds[i]=rand();this.burstSizes[i]=.8+rand()*.5;}
    const bg=new THREE.BufferGeometry();
    bg.setAttribute('position',new THREE.BufferAttribute(this.burstPos,3).setUsage(THREE.DynamicDrawUsage));
    bg.setAttribute('aLife',new THREE.BufferAttribute(this.burstLife,1).setUsage(THREE.DynamicDrawUsage));
    bg.setAttribute('aKind',new THREE.BufferAttribute(this.burstKinds,1));bg.setAttribute('aSize',new THREE.BufferAttribute(this.burstSizes,1));
    this.burstMat=new THREE.ShaderMaterial({vertexShader:BURST_VERT,fragmentShader:BURST_FRAG,
      uniforms:{uScale:{value:180},uA:{value:new THREE.Color()},uB:{value:new THREE.Color()}},transparent:true,depthWrite:false,blending:THREE.AdditiveBlending});
    this.bursts=new THREE.Points(bg,this.burstMat);this.bursts.frustumCulled=false;this.group.add(this.bursts);
  }

  _hearts() {
    const shape=new THREE.Shape();
    shape.moveTo(0,-.47);shape.bezierCurveTo(-.78,.08,-.55,.65,0,.23);shape.bezierCurveTo(.55,.65,.78,.08,0,-.47);
    const hole=new THREE.Path();hole.moveTo(0,-.36);hole.bezierCurveTo(.62,.1,.44,.50,0,.15);hole.bezierCurveTo(-.44,.50,-.62,.1,0,-.36);shape.holes.push(hole);
    this.heartMat=new THREE.MeshBasicMaterial({toneMapped:false,transparent:true,opacity:0,depthWrite:false,blending:THREE.AdditiveBlending,side:THREE.DoubleSide});
    this.hearts=new THREE.InstancedMesh(new THREE.ShapeGeometry(shape,12),this.heartMat,8);
    this.hearts.frustumCulled=false;this.stage.halo.add(this.hearts);
  }

  setPalette(p) {
    this.stage.setPalette(p);
    const g=p.glow??1;
    this.palette.primary.set(p.primary).multiplyScalar(g);
    this.palette.secondary.set(p.secondary).multiplyScalar(g);
    this.palette.accent.set(p.accent).multiplyScalar(g);
    this.petalMat.uniforms.uA.value.copy(this.palette.primary).multiplyScalar(.68);
    this.petalMat.uniforms.uB.value.copy(this.palette.secondary).multiplyScalar(.68);
    this.burstMat.uniforms.uA.value.copy(this.palette.primary);
    this.burstMat.uniforms.uB.value.copy(this.palette.accent);
    this.skyline.setPalette(this.palette); this.roof.setPalette(this.palette);
  }

  setPixelScale(height) {
    this.stage.setPixelScale(height);this.petalMat.uniforms.uScale.value=190*height/1080;
    this.burstMat.uniforms.uScale.value=180*height/1080;
  }

  _spawnBurst(t, strength, wake=false) {
    const n=wake?32:10;
    for(let j=0;j<n;j++){
      const i=this.burstCursor++%80,k=i*3;
      const side=j%2?-1:1,a=t*3.18+j*2.39996;
      this.burstPos[k]=side*(1.43+Math.sin(a)*.14);this.burstPos[k+1]=1.7+Math.cos(a)*.35;this.burstPos[k+2]=-.75;
      this.burstVel[k]=side*(.25+Math.abs(Math.sin(a))*.62)*strength;
      this.burstVel[k+1]=(.32+Math.cos(a)*.65)*strength;this.burstVel[k+2]=-.18;
      this.burstLife[i]=1;
    }
  }

  update(dt,t,audio,perf,anchors) {
    this.stage.update(dt,t,audio,perf,anchors);
    const dim=perf.dim;
    const beatCount = audio.beatCount || 0;
    const newBeat = beatCount !== this._burstBeatCount;
    this._burstBeatCount = beatCount;
    const fx=this.fx,w=fx.wave;
    if((newBeat||perf.beatHit)&&perf.sleep<.5){
      fx.flash=Math.min(1.5,fx.flash*.35+.8+audio.bass*.5);
      w[2]=w[0];w[3]=w[1];w[0]=0;w[1]=.6+audio.bass*.6;
    }
    fx.flash*=Math.exp(-dt*4);
    fx.vox+=(perf.mouth.open*perf.awake-fx.vox)*(1-Math.exp(-dt*12));
    w[0]+=dt;w[2]+=dt;
    fx.waves.set(w[0]*15,w[1]*Math.exp(-w[0]*1.3),w[2]*15,w[3]*Math.exp(-w[2]*1.3));
    this.skyline.update(t,audio,dim,fx);this.roof.update(t,audio,dim,fx);
    // Parallax: the far city drifts less than the near towers.
    this.skyline.far.position.x=-perf.look.x*.25;
    this.skyline.mid.position.x=-perf.look.x*.4;this.skyline.spire.position.x=11-perf.look.x*.32;
    this.skyline.far.position.y=this.skyline.mid.position.y=perf.look.y*.08;
    for(let i=0;i<this.stage.beams.length;i++){
      const b=this.stage.beams[i];
      b.mat.uniforms.uIntensity.value=(.1+audio.level*.12+fx.flash*.32)*dim*.4;b.mesh.rotation.z=(i?-1:1)*(.30+Math.sin(t*.23+i*2.1)*.14);
      b.mesh.rotation.x=.11+Math.sin(t*.19+i)*.10;
    }
    this.petalMat.uniforms.uTime.value=t;this.petalMat.uniforms.uDim.value=dim;
    if((newBeat||perf.beatHit)&&t-this._lastBurst>.28&&perf.sleep<.5){
      this._lastBurst=t;this._spawnBurst(t,1+audio.bass*.35);if(audio.bass>.35)this._heartT=0;
    }
    if(perf.wake>.5&&this._wake<=.5)this._spawnBurst(t,1.8,true);
    this._wake=perf.wake;
    for(let i=0;i<80;i++){
      if(this.burstLife[i]<=0)continue;const k=i*3;
      this.burstVel[k+1]-=dt*.16;this.burstPos[k]+=this.burstVel[k]*dt;
      this.burstPos[k+1]+=this.burstVel[k+1]*dt;this.burstPos[k+2]+=this.burstVel[k+2]*dt;
      this.burstLife[i]=Math.max(0,this.burstLife[i]-dt*.62);
    }
    this.bursts.geometry.attributes.position.needsUpdate=true;this.bursts.geometry.attributes.aLife.needsUpdate=true;
    this._heartT+=dt;
    this.hearts.visible=this._heartT<1.3;
    if(this.hearts.visible){
      const f=this._heartT/1.3,r=1.9+f*1.9;
      this.heartMat.color.copy(this.palette.primary).lerp(this.palette.secondary,f);
      this.heartMat.opacity=(1-f)*(1-f)*.45*dim;
      for(let i=0;i<8;i++){
        const a=i*TAU/8+.20;this._p.set(Math.cos(a)*r,Math.sin(a)*r,.01);
        this._s.setScalar(.12+f*.14);this._m.compose(this._p,this._q,this._s);this.hearts.setMatrixAt(i,this._m);
      }
      this.hearts.instanceMatrix.needsUpdate=true;
    }
  }

  debug(flags) {
    this.stage.halo.visible=!flags.has('nohalo');
    for(const b of this.stage.beams)b.mesh.visible=!flags.has('nobeams');
    this.petals.visible=this.bursts.visible=!flags.has('nodust');
  }
}
