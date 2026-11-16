import * as THREE from 'three';
import { frontGeometry, mergeStatic } from '../../core/geometry.js';
import { KickEnvelope, GlowField, glowSprite } from '../../core/glow.js';
import { moonTexture } from './moon.js';
import { mapleTexture, PETAL_FRAG } from './maple.js';
import { LANTERN_FRAG } from './lantern.js';
import { Sanctuary } from './sanctuary.js';
import { PAGODAS } from './precinct.js';

// Everything in the shrine is authored procedurally. Depth is layered: lantern-lit torii and stone
// toro beside the performer, maple boughs overhead, fog cards, pagodas dissolving into haze, and
// a giant moon in front of a starred sky. The mask stays the brightest, most detailed thing.
const TAU = Math.PI * 2;
// The moon: far behind the performer and centred on the spectrum halo, whose strokes radiate from
// its limb (it is also the source of the light shafts).
export const MOON = [0, 2.25, -17.5];
const MOON_RADIUS = 4.8;
const VERT = `varying vec2 vUv;
void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}`;

function randomSequence(seed) {
  let n = seed >>> 0;
  return () => { n = (1664525 * n + 1013904223) >>> 0; return n / 4294967296; };
}

// The moon's corona: nothing over the disc, brightest at the limb, fading out.
const CORONA_FRAG = `
uniform vec3 uColor;varying vec2 vUv;
void main(){
 float r=length(vUv-.5)*2.0/${(MOON_RADIUS / 13).toFixed(4)};
 float a=smoothstep(.97,1.0,r)*(.26*exp(-(r-1.0)*4.2)+.08*exp(-(r-1.0)*1.3))*(1.0-smoothstep(2.2,2.7,r));
 gl_FragColor=vec4(uColor*a,1.0);
}`;

const MIST_FRAG=`
uniform float uTime;uniform float uIntensity;uniform vec3 uColor;varying vec2 vUv;
float h(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float n(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.0-2.0*f);return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y);}
void main(){
 vec2 p=vUv*vec2(12.0,4.0);p.x-=uTime*.06;
 float f=n(p)+n(p*2.03+uTime*.025)*.5+n(p*4.01)*.25;
 float edges=sin(vUv.x*3.14159265)*sin(vUv.y*3.14159265);
 float bandY=(vUv.y-.34)*4.5+sin(vUv.x*12.0+uTime*.09)*.24;
 float bands=exp(-bandY*bandY);
 float alpha=max(0.0,f-.43)*edges*bands*uIntensity;
 gl_FragColor=vec4(uColor,alpha);
}`;

// Falling maple leaves: sized by their distance, a different red / amber for each.
const PETAL_VERT=`
attribute float aSeed;attribute float aLife;
uniform float uTime;uniform float uScale;uniform float uDim;uniform vec3 uColor;
varying float vSeed;varying float vLife;varying float vTime;varying vec3 vColor;
void main(){
 vec4 p=modelViewMatrix*vec4(position,1.0);gl_Position=projectionMatrix*p;
 gl_PointSize=aLife>0.0?uScale*(.3+aSeed*.6)/max(1.0,-p.z):0.0;
 // Leaves close to the lens are large and soft: keep them faint.
 vSeed=aSeed;vLife=aLife*uDim*smoothstep(2.5,6.0,-p.z);vTime=uTime;
 float k=fract(aSeed*7.31);
 vColor=uColor*mix(vec3(.8),vec3(1.2,1.3,.8),k)+vec3(.05,.03,0.0)*k;
}`;

export class World {
  constructor(scene,quality={}) {
    this.group=new THREE.Group();scene.add(this.group);
    this.lanterns=[];this.palette={petal:new THREE.Color(),warm:new THREE.Color(),moon:new THREE.Color(),torii:new THREE.Color(),leaf:new THREE.Color()};
    this.mat={
      // Shrine lacquer, lit by its own lanterns (a little emission keeps the far gates from going black); the kasagi beams are black.
      torii:new THREE.MeshStandardMaterial({color:0x6e1a1c,emissive:0x6e1a1c,emissiveIntensity:.07,roughness:.5,metalness:.05}),
      toriiTop:new THREE.MeshStandardMaterial({color:0x100a0b,roughness:.4,metalness:.2}),
      leaf:new THREE.MeshStandardMaterial({color:0xffffff,roughness:.7,side:THREE.DoubleSide,alphaTest:.5,emissive:0x5a0e06,emissiveIntensity:.3}),
      branch:new THREE.MeshStandardMaterial({color:0x140c0b,roughness:.9}),
      wood:new THREE.MeshStandardMaterial({color:0x18232a,emissive:0x354b59,emissiveIntensity:.1,roughness:.78,metalness:.18}),
      roof:new THREE.MeshStandardMaterial({color:0x16242b,emissive:0x253b43,emissiveIntensity:.14,roughness:.63,metalness:.27,side:THREE.DoubleSide}),
      window:new THREE.MeshBasicMaterial({color:0x4b3018,toneMapped:false}),
      hemp:new THREE.MeshStandardMaterial({color:0x8a7250,roughness:.91}),
      paper:new THREE.MeshStandardMaterial({color:0xc9d2cf,roughness:.87,side:THREE.DoubleSide}),
      stone:new THREE.MeshStandardMaterial({color:0x28323a,roughness:.94,metalness:.03}),
      metal:new THREE.MeshStandardMaterial({color:0x8a6a36,roughness:.5,metalness:.8}),
      warm:new THREE.MeshBasicMaterial({color:0x9c612c,toneMapped:false}),
    };
    const fx=quality.fx??2;
    this.sanctuary=new Sanctuary(this.group,MOON,MOON_RADIUS);
    this._moon();this._pagodas();this._shrine();this._maples();this._garland();this._mist();this._petals(Math.round((quality.dust??700)*(fx>1?1:.6)));
    mergeStatic(this.group,[...this.lanterns.map(l=>l.group),...this.maples],new Set([this.moon,this.corona,this.mist,this.garland,...this.leafMeshes,...this.sanctuary.meshes]));
    this._wakeLast=false;this._burstIndex=0;this.ownKick=new KickEnvelope(4);this.kick=this.ownKick;
    this.setPalette({primary:'#58eee7',secondary:'#ed5946',accent:'#f4c56f'});
  }

  _add(parent,geometry,material,x=0,y=0,z=0,rx=0,ry=0,rz=0) {
    const m=new THREE.Mesh(geometry,material);m.position.set(x,y,z);m.rotation.set(rx,ry,rz);parent.add(m);return m;
  }

  _moon() {
    this.moonMat=new THREE.MeshBasicMaterial({map:moonTexture(),color:0xffffff,fog:false});
    // The albedo map is gentle: deepen the seas so the moon still reads through haze and a soft focus.
    this.moonMat.onBeforeCompile=(shader)=>{shader.fragmentShader=shader.fragmentShader.replace('#include <map_fragment>','diffuseColor.rgb*=pow(texture2D(map,vMapUv).rgb,vec3(1.8))*2.6;');};
    this.moon=this._add(this.group,new THREE.CircleGeometry(MOON_RADIUS,128),this.moonMat,...MOON);
    this.coronaMat=new THREE.ShaderMaterial({vertexShader:VERT,fragmentShader:CORONA_FRAG,uniforms:{uColor:{value:new THREE.Color()}},transparent:true,depthWrite:false,blending:THREE.AdditiveBlending,fog:false});
    this.corona=this._add(this.group,new THREE.PlaneGeometry(26,26),this.coronaMat,MOON[0],MOON[1],MOON[2]+.05);
  }

  // A great torii: lacquered columns on black sleeves, a black kasagi with upturned ends, a sagging
  // shimenawa with folded shide.
  _gate(x,z,ry) {
    const {metal,torii,toriiTop}=this.mat;
    const gate=new THREE.Group();gate.position.set(x,-1.65,z);gate.rotation.y=ry;this.group.add(gate);
    for(const cx of [-.95,.95]){
      this._add(gate,new THREE.CylinderGeometry(.11,.14,4.1,18),torii,cx,1.95,0,0,0,-Math.sign(cx)*.035);
      this._add(gate,new THREE.CylinderGeometry(.16,.18,.26,18),toriiTop,cx,0,0);
      this._add(gate,new THREE.CylinderGeometry(.125,.13,.14,18),metal,cx,3.0,0);
    }
    const beam=[[-1.5,3.96],[-1.53,4.13],[-1.18,4.09],[-.7,3.99],[.7,3.99],[1.18,4.09],[1.53,4.13],[1.5,3.96],[.8,3.83],[-.8,3.83]];
    this._add(gate,frontGeometry(beam,.3,.025),toriiTop);
    this._add(gate,new THREE.BoxGeometry(2.7,.14,.26),torii,0,3.76,0);
    this._add(gate,new THREE.BoxGeometry(2.62,.12,.22),torii,0,3.42,0);
    this._add(gate,new THREE.BoxGeometry(.26,.42,.1),toriiTop,0,3.6,.16);
    this._add(gate,new THREE.BoxGeometry(.18,.3,.02),metal,0,3.6,.215);
    const ropePts=[];
    for(let i=0;i<=16;i++){const rx=-.86+i/16*1.72;ropePts.push(new THREE.Vector3(rx,3.20+.18*(rx/.86)**2,.17));}
    this._add(gate,new THREE.TubeGeometry(new THREE.CatmullRomCurve3(ropePts),32,.04,7,false),this.mat.hemp);
    for(const sx of [-.64,-.25,.25,.64]){
      const y=3.18+.18*(sx/.86)**2;
      this._add(gate,frontGeometry([[sx-.03,y],[sx+.06,y-.08],[sx+.02,y-.16],[sx+.09,y-.24],[sx+.02,y-.31],[sx-.04,y-.2],[sx-.003,y-.13],[sx-.08,y-.07]],.007,0),this.mat.paper,0,0,.21);
    }
    return gate;
  }

  _shrine() {
    const {stone,warm}=this.mat;
    this.lights=[];
    for(const side of [-1,1]) {
      // Two torii flank the performer, with a second pair further out for wide screens.
      this._gate(side*3.75,-3.6,-side*.20);
      this._gate(side*9.6,-5.6,-side*.42);
      // Stone toro in the foreground corners: a lit firebox in a stone chamber.
      const toro=new THREE.Group();toro.position.set(side*2.85,-1.5,-.95);toro.scale.setScalar(.95);this.group.add(toro);
      this._add(toro,new THREE.BoxGeometry(.76,.13,.69),stone,0,0,0);
      this._add(toro,new THREE.CylinderGeometry(.18,.28,.25,8),stone,0,.16,0);
      this._add(toro,new THREE.CylinderGeometry(.14,.18,.74,8),stone,0,.65,0);
      this._add(toro,new THREE.BoxGeometry(.58,.12,.55),stone,0,1.04,0);
      this._add(toro,new THREE.BoxGeometry(.4,.38,.38),warm,0,1.29,0);
      for(const x of [-.235,.235])for(const z of [-.225,.225])this._add(toro,new THREE.BoxGeometry(.07,.46,.07),stone,x,1.29,z);
      this._add(toro,new THREE.BoxGeometry(.012,.36,.02),stone,0,1.29,.2);
      this._add(toro,new THREE.BoxGeometry(.38,.012,.02),stone,0,1.29,.2);
      this._add(toro,new THREE.CylinderGeometry(.19,.55,.28,4),stone,0,1.66,0,0,Math.PI/4,0);
      this._add(toro,new THREE.SphereGeometry(.09,12,8),stone,0,1.9,0);
      const toroHalo=glowSprite(.95,2);toroHalo.position.set(side*2.85,-1.5+1.29*.95,-.95+.24);this.group.add(toroHalo);(this.toroHalos??=[]).push(toroHalo);
      // Lanterns: the near one under the gate's nuki, a far one deeper in the shrine, one on the outer gate.
      this._lantern(side*3.69,1.68,-3.39,side*.35,.95);
      this._lantern(side*(side<0?4.90:5.25),side<0?2.62:2.35,side<0?-4.6:-5.2,side*1.7,.7);
      this._lantern(side*9.5,1.7,-5.4,side*2.6,.95).wide=true;
      // One warm lamp a side: it lights the gate and reaches the shoulder plates and the hair.
      const lamp=new THREE.PointLight(0xffb070,4.5,8,2);lamp.position.set(side*3.6,1.3,-2.9);this.group.add(lamp);this.lights.push({light:lamp,base:4.5,delay:0});
    }
  }

  // Distant pagodas: dark tiered silhouettes with a few warm windows, deep in the haze.
  _pagodas() {
    const dark=this.mat.wood;
    for(const [x,z,s] of PAGODAS) {
      const p=new THREE.Group();p.position.set(x,-1.7,z);p.scale.setScalar(s);this.group.add(p);
      for(let i=0;i<4;i++){
        const y=.6+i*1.05,w=1.5-i*.22;
        this._add(p,new THREE.BoxGeometry(w*.62,.9,w*.62),dark,0,y,0);
        // Swept tiled eaves turn upward at the corners, with separate deep fascia.
        this._add(p,this._roof(w),this.mat.roof,0,y+.50,0);
        this._add(p,new THREE.BoxGeometry(w*.70,.055,w*.70),dark,0,y+.42,0);
        for(const s of [-1,1])this._add(p,new THREE.BoxGeometry(.038,.88,.038),dark,s*w*.29,y,w*.32);
        if((i+(x<0?0:1))%3===0){
          this._add(p,new THREE.BoxGeometry(.18,.24,.02),this.mat.window,.06,y+.05,w*.31+.012);
          this._add(p,new THREE.BoxGeometry(.016,.25,.022),dark,.06,y+.05,w*.31+.03);
        }
      }
      this._add(p,new THREE.CylinderGeometry(.03,.05,1.1,6),dark,0,4.9,0);
    }
  }

  _roof(w){
    const pos=[],uv=[],idx=[],steps=16,rings=6;
    for(let k=0;k<rings;k++)for(let i=0;i<=steps;i++){
      const t=k/(rings-1),a=i/steps*TAU,cs=Math.cos(a),sn=Math.sin(a);
      const square=1/Math.max(Math.abs(cs),Math.abs(sn));
      const radius=w*(.13+.43*t)*square,corner=Math.pow(Math.abs(Math.sin(a*2)),4);
      pos.push(cs*radius,.26*Math.pow(1-t,1.4)+.10*Math.pow(t,5)*(1+corner*.65),sn*radius);uv.push(i/steps,t);
      if(k&&i){const b=k*(steps+1)+i,a0=b-steps-1;idx.push(a0-1,b-1,b,a0-1,b,a0);}
    }
    const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));g.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));g.setIndex(idx);g.computeVertexNormals();return g;
  }

  // Japanese maple boughs reaching in from the top corners. Each leaf has its own tone; the hue
  // comes from the palette.
  _maples() {
    this.mat.leaf.map=mapleTexture();
    this.maples=[];this.leafMeshes=[];this.boughHome=[];
    const leafGeo=new THREE.PlaneGeometry(.2,.2);
    const rnd=randomSequence(77),tmp=new THREE.Object3D(),col=new THREE.Color();
    for(const side of [-1,1]) {
      const bough=new THREE.Group();bough.position.set(side*(side<0?4.35:4.58),side<0?4.12:4.35,side<0?-1.9:-2.35);bough.scale.setScalar(side<0?1:.90);this.group.add(bough);this.maples.push(bough);
      this.boughHome.push(bough.position.clone());
      const limbs=[
        [[side*1.6,.9,0],[side*.6,.25,.1],[-side*.6,-.3,.15],[-side*1.55,-.55,.1]],
        [[side*.4,.3,0],[-side*.3,.55,.2],[-side*1.1,.45,.25]],
        [[side*.1,0,.1],[-side*.4,-.75,.2],[-side*.6,-1.3,.15]],
      ];
      const leaves=[];
      limbs.forEach((pts,k)=>{
        const curve=new THREE.CatmullRomCurve3(pts.map(p=>new THREE.Vector3(...p)));
        this._add(bough,new THREE.TubeGeometry(curve,24,k?.035:.06,6,false),this.mat.branch);
        for(let i=0;i<150;i++){const t=.25+rnd()*.75;const p=curve.getPoint(t);leaves.push([p.x+(rnd()-.5)*.75,p.y+(rnd()-.4)*.55,p.z+(rnd()-.5)*.5]);}
      });
      const mesh=new THREE.InstancedMesh(leafGeo,this.mat.leaf,leaves.length);
      leaves.forEach((p,i)=>{
        tmp.position.set(...p);tmp.rotation.set(rnd()*1.2-.6,rnd()*1.2-.6,rnd()*TAU);tmp.scale.setScalar(.7+rnd()*.7);tmp.updateMatrix();
        mesh.setMatrixAt(i,tmp.matrix);
        const r=rnd(),warm=rnd();col.setRGB((.45+r*.55)*(1+warm*.25),(.45+r*.55)*(.8+warm*.5),(.45+r*.55)*.85);mesh.setColorAt(i,col);
      });
      bough.add(mesh);this.leafMeshes.push(mesh);
    }
  }

  // Portrait screens: a sagging garland of small paper lanterns across the top of the frame.
  _garland() {
    const n=17;
    this.garland=new GlowField(n,{size:.5,flash:1.1,swell:.2,flicker:.2,core:.34});
    for(let i=0;i<n;i++){
      const u=i/(n-1)*2-1;
      this.garland.set(i,[u*3.3,7.9-(1-u*u)*.75,-3.2],0xffffff,{size:.8+.4*((i*7)%3)/2,delay:.05+Math.abs(u)*.3,level:.7});
    }
    this.garland.visible=false;this.garland.userData.noMerge=true;this.group.add(this.garland);
  }

  _lantern(x,y,z,phase,scale) {
    if(!this.paperMat)this.paperMat=new THREE.ShaderMaterial({vertexShader:VERT,fragmentShader:LANTERN_FRAG,uniforms:{uTime:{value:0},uIntensity:{value:1},uColor:{value:new THREE.Color()}},toneMapped:false});
    const group=new THREE.Group();group.position.set(x,y,z);group.scale.setScalar(scale);this.group.add(group);
    this._add(group,new THREE.CylinderGeometry(.008,.008,.54,5),this.mat.wood,0,-.22,0);
    const mat=this.paperMat.clone();
    const paper=this._add(group,new THREE.SphereGeometry(.29,28,22),mat,0,-.87,0);paper.scale.set(1,1.38,1);
    const halo=glowSprite(1.42,2);halo.position.set(0,-.87,.32);halo.scale.y=1.2;group.add(halo);
    this._add(group,new THREE.CylinderGeometry(.17,.18,.065,20),this.mat.wood,0,-.49,0);
    this._add(group,new THREE.CylinderGeometry(.18,.15,.06,20),this.mat.wood,0,-1.25,0);
    this._add(group,new THREE.CylinderGeometry(.018,.01,.2,6),this.mat.metal,0,-1.38,0);
    const lantern={group,phase,mat,halo,delay:Math.min(.5,Math.max(0,Math.abs(x)-3.3)*.06),swing:0,speed:0,wide:false};
    this.lanterns.push(lantern);return lantern;
  }

  _mist() {
    this.mistMat=new THREE.ShaderMaterial({vertexShader:VERT,fragmentShader:MIST_FRAG,uniforms:{uTime:{value:0},uIntensity:{value:.16},uColor:{value:new THREE.Color(.12,.18,.19)}},transparent:true,depthWrite:false,toneMapped:false});
    this.mist=this._add(this.group,new THREE.PlaneGeometry(13,2.3),this.mistMat,0,-.29,-1.3);
  }

  // Falling leaves in three depths: far behind the torii, around the shrine, and a few big soft
  // ones near the lens at the edges of the frame. A third of the pool is kept for kick bursts.
  _petals(budget) {
    const n=this.count=Math.max(0,Math.min(260,Math.floor(budget)));
    this.ambient=Math.floor(n*.66);this.positions=new Float32Array(n*3);this.seeds=new Float32Array(n);this.life=new Float32Array(n);this.velocity=new Float32Array(n*3);
    const rnd=randomSequence(601);
    for(let i=0;i<n;i++){
      const near=i<this.ambient&&i%9===0;
      let x=(rnd()-.5)*(near?9:15),z=near?1.5+rnd()*2.5:-7+rnd()*6.5;
      if(near&&Math.abs(x)<2)x=Math.sign(x||1)*(2+rnd()*2.5);
      this.positions[i*3]=x;this.positions[i*3+1]=rnd()*8-2;this.positions[i*3+2]=z;
      this.seeds[i]=rnd();this.life[i]=i<this.ambient?(near?.5:.7):0;
    }
    const geo=new THREE.BufferGeometry();geo.setAttribute('position',new THREE.BufferAttribute(this.positions,3).setUsage(THREE.DynamicDrawUsage));geo.setAttribute('aSeed',new THREE.BufferAttribute(this.seeds,1));geo.setAttribute('aLife',new THREE.BufferAttribute(this.life,1).setUsage(THREE.DynamicDrawUsage));
    this.petalMat=new THREE.ShaderMaterial({vertexShader:PETAL_VERT,fragmentShader:PETAL_FRAG,uniforms:{uTime:{value:0},uScale:{value:125},uDim:{value:1},uColor:{value:new THREE.Color()}},transparent:true,depthWrite:false,toneMapped:false});
    this.petals=new THREE.Points(geo,this.petalMat);this.petals.frustumCulled=false;this.group.add(this.petals);
  }

  setPalette(p) {
    const g=p.glow??1;this.sanctuary.setPalette(p);
    this.palette.warm.set(p.lantern||'#ffb46a').multiplyScalar(.72*g);
    this.palette.petal.set(p.petals||'#d2452a');
    this.palette.moon.set(p.moon||'#dfeee8');
    this.palette.torii.set(p.torii||'#6e1a1c');
    this.palette.leaf.set(p.leaves||'#b3261a');
    this.paperMat.uniforms.uColor.value.copy(this.palette.warm);
    for(const l of this.lanterns)l.mat.uniforms.uColor.value.copy(this.palette.warm);
    this.petalMat.uniforms.uColor.value.copy(this.palette.petal);
    this.mistMat.uniforms.uColor.value.set(p.fog||'#11303a').multiplyScalar(2.2).addScalar(.02);
    this.mat.wood.color.set(p.wood||'#18232a');
    this.mat.torii.color.copy(this.palette.torii);this.mat.torii.emissive.copy(this.palette.torii);
    this.mat.leaf.color.copy(this.palette.leaf);this.mat.leaf.emissive.copy(this.palette.leaf);
    for(const l of this.lights||[])l.light.color.set(p.lantern||'#ffb070');
  }

  // Screen shape. Portrait frames are too narrow for the torii and the boughs: the boughs come in
  // over the performer and a lantern garland hangs across the top.
  setView(view) {
    const tall=(view.fit??1)>1.15;
    for(let i=0;i<this.maples.length;i++){
      const home=this.boughHome[i],side=i?1:-1;
      if(tall)this.maples[i].position.set(side*2.7,6.6+i*.5,home.z);else this.maples[i].position.copy(home);
    }
    this.garland.visible=tall;
    // The outer gates' lanterns are only in frame on wide screens.
    for(const l of this.lanterns)if(l.wide)l.group.visible=(view.aspect??1.78)>1.9;
    this.sanctuary.setView(view);
  }

  setPixelScale(heightPx){this.petalMat.uniforms.uScale.value=125*heightPx/1080;this.garland.setPixelScale(heightPx);}

  // A gust of leaves spirals up round the bust on each kick (more on waking).
  _burst(wake=false) {
    const available=this.count-this.ambient;if(available<=0)return;
    const amount=wake?26:10;
    for(let k=0;k<amount;k++) {
      const i=this.ambient+(this._burstIndex++%available),j=i*3;
      const seed=this.seeds[i],a=seed*TAU+k*2.4,rad=1.7+seed*.9;
      this.positions[j]=Math.cos(a)*rad;this.positions[j+1]=-.4+seed*1.2;this.positions[j+2]=-1.3+Math.sin(a)*.7;
      this.velocity[j]=-Math.sin(a)*(.5+seed*.5)+Math.cos(a)*.25;this.velocity[j+1]=.75+seed*1.1+(wake?.45:0);this.velocity[j+2]=Math.cos(a)*.3-.1;this.life[i]=1;
    }
  }

  update(dt,t,audio,perf) {
    const dim=perf.dim;
    const kick=this.kick=perf.kick||this.ownKick.update(dt,t,audio,perf),f=kick.flash,w=this.palette.warm;
    if(!this._followed&&kick){this.garland.follow(kick);this._followed=true;}
    this.sanctuary.update(t,dim,f);
    // The moon brightens a little on every kick, and its corona swells.
    this.moonMat.color.copy(this.palette.moon).multiplyScalar((.5+f*.06+audio.bass*.02)*(.45+.55*dim));
    this.coronaMat.uniforms.uColor.value.copy(this.palette.moon).multiplyScalar((.5+f*.3+audio.bass*.08)*(.4+.6*dim));
    for(const l of this.lanterns){
      const e=kick.at(t,l.delay);
      l.mat.uniforms.uTime.value=t;l.mat.uniforms.uIntensity.value=(.71+e*1.4+audio.bass*.14+perf.wake*.6)*dim;
      l.halo.material.color.copy(w).multiplyScalar((.12+e*.55+audio.bass*.06)*dim);
    }
    this.garland.update(t,dim,w);
    this.mat.warm.color.copy(w).multiplyScalar((.59+kick.at(t,.05)*1.3)*dim);
    this.mat.window.color.copy(w).multiplyScalar((.28+kick.at(t,.12)*.3)*dim);
    this.mat.roof.emissiveIntensity=(.14+kick.at(t,.2)*.12)*dim;
    this.mat.wood.emissiveIntensity=(.1+kick.at(t,.2)*.08)*dim;
    for(const h of this.toroHalos)h.material.color.copy(w).multiplyScalar((.12+kick.at(t,.05)*.6)*dim);
    this.mat.torii.emissiveIntensity=(.07+f*.16)*dim;
    this.mat.leaf.emissiveIntensity=(.22+f*.3)*dim;
    this.mistMat.uniforms.uTime.value=t;this.mistMat.uniforms.uIntensity.value=(.15+audio.sub*.035)*dim;
    // Boughs sway and shiver on the kick; lanterns swing as pendulums that each kick nudges.
    const shiver=kick.at(t,.08);
    for(let i=0;i<this.maples.length;i++)this.maples[i].rotation.z=Math.sin(t*.4+i*2.1)*.012+Math.sin(t*1.1+i)*.004+Math.sin(t*31+i)*.0035*shiver;
    for(const l of this.lights)l.light.intensity=l.base*(.75+kick.at(t,l.delay)*1.1+audio.bass*.15+.04*Math.sin(t*9+l.base))*dim;
    for(let i=0;i<this.lanterns.length;i++){
      const l=this.lanterns[i];
      if(perf.beatHit)l.speed+=(i%2?1:-1)*.22;
      l.speed+=(-l.swing*9-l.speed*1.1)*dt;l.swing+=l.speed*dt;
      l.group.rotation.z=Math.sin(t*.73+l.phase)*.045+Math.sin(t*1.17+l.phase)*.016+l.swing;
      l.group.rotation.x=Math.sin(t*.41+l.phase)*.025;
    }
    if(perf.beatHit&&perf.sleep<.5)this._burst();
    const waking=perf.wake>.8;if(waking&&!this._wakeLast)this._burst(true);this._wakeLast=waking;
    const p=this.positions,v=this.velocity,gust=.25*shiver;
    for(let i=0;i<this.count;i++){
      const j=i*3,seed=this.seeds[i];
      if(i<this.ambient){
        p[j]+=dt*(.06+Math.sin(t*.25+seed*30)*.045+gust);p[j+1]-=dt*(.085+seed*.12);
        if(p[j]>7.5)p[j]=-7.5;if(p[j+1]<-2)p[j+1]=6;
      }else if(this.life[i]>0){
        v[j+1]-=dt*.37;p[j]+=v[j]*dt;p[j+1]+=v[j+1]*dt;p[j+2]+=v[j+2]*dt;this.life[i]=Math.max(0,this.life[i]-dt*.29);
      }
    }
    this.petals.geometry.attributes.position.needsUpdate=true;this.petals.geometry.attributes.aLife.needsUpdate=true;
    this.petalMat.uniforms.uTime.value=t;this.petalMat.uniforms.uDim.value=dim;
  }

  debug(flags) {
    this.sanctuary.debug(flags);this.petals.visible=!flags.has('nodust');this.mist.visible=!flags.has('nobeams');
  }
}
