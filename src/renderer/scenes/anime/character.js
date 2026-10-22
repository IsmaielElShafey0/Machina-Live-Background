import * as THREE from 'three';
import { IdolFace } from './face.js';
import { ledColors, texture, faceArt, blushArt, crownArt, bangsArt, lockArtL, lockArtR, backHairArt, backHairGlowArt, BACK_HAIR_BOUNDS, BODY_BOUNDS, bodyArt, trimArt, accessoriesArt, earGlowArt, leftRimArt, rightRimArt, sleepArt } from './art.js';
import { glowSprite } from '../../core/glow.js';

// Hair sways from its root: a vertex shader bends each layer by how far below the root it hangs.
function swayMaterial(material, sway, k = .06) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uSway = sway;
    shader.vertexShader = 'uniform float uSway;\n' + shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>\nfloat fall=max(0.0, -position.y); transformed.x += uSway*fall*fall*${k.toFixed(3)};`);
  };
  material.customProgramCacheKey = () => `aiko-sway-${k}`;
}

export class Aiko {
  constructor(){
    this.group=new THREE.Group();this.body=new THREE.Group();this.head=new THREE.Group();
    this.group.add(this.body);this.body.add(this.head);this.head.position.y=2.02;
    this.layers=[];this.tailRig=[];this.locks=[];this.tailSpring=0;this.tailVelocity=0;
    // Long wavy back hair in two mirrored halves rooted at the crown, behind the head and jacket.
    for(const side of [-1,1]){
      const root=new THREE.Group();root.position.set(0,.6,-.19);root.scale.x=side;
      this.head.add(root);const m=this.layer(root,BACK_HAIR_BOUNDS,backHairArt,0,1536);
      const sway={value:0};swayMaterial(m.material,sway,.035);
      // Neon rim light along its outer edge, bent by the same spring.
      const rim=this.layer(root,BACK_HAIR_BOUNDS,backHairGlowArt,.004,1024,true);
      rim.material.blending=THREE.AdditiveBlending;swayMaterial(rim.material,sway,.035);
      this.tailRig.push({root,side,sway,rim});
    }
    this.jacket=this.layer(this.body,BODY_BOUNDS,bodyArt,0,2048);
    this.trim=this.layer(this.body,BODY_BOUNDS,trimArt,.012,1536,true);this.trim.material.blending=THREE.AdditiveBlending;
    this.layer(this.head,[-1.06,-.42,1.06,1.38],crownArt,-.08,2048);
    this.layer(this.head,[-.76,-.86,.76,1.03],faceArt,.02,1536);
    this.blush=this.layer(this.head,[-.68,-.36,.68,-.14],blushArt,.031,1024);
    this.face=new IdolFace();this.head.add(this.face.group);
    this.layer(this.head,[-.92,-.3,.92,1.26],bangsArt,.080,2048);
    // Front locks pour over the shoulders, each with its own sway.
    for(const [side,draw,bounds] of [[-1,lockArtL,[-1.25,-2.45,-.35,.8]],[1,lockArtR,[.4,-2.35,1.25,.3]]]){
      const root=new THREE.Group();this.head.add(root);
      const m=this.layer(root,bounds,draw,.105,1024);const sway={value:0};swayMaterial(m.material,sway,.03);
      this.locks.push({root,side,sway});
    }
    this.layer(this.head,[-1.0,-.5,1.0,1.32],accessoriesArt,.13,1536);
    this.earGlow=this.layer(this.head,[-1.0,-.5,1.0,1.32],earGlowArt,.14,1536,true);this.earGlow.material.blending=THREE.AdditiveBlending;
    // Explicit portrait stack prevents transparent-plane centre sorting from
    // showing eyebrows through the bangs during a cursor-driven head turn.
    const rims=new Set(this.tailRig.map(r=>r.rim));let order=2;
    for(const l of this.layers)if(!rims.has(l.mesh))l.mesh.renderOrder=order++;
    for(const r of rims)r.renderOrder=3.5;
    this.face.eyeMesh.renderOrder=8.1;this.face.mouthMesh.renderOrder=8.2;
    this.rimL=this.layer(this.head,[-.95,-1.12,.95,1.48],leftRimArt,.032,1536,true);this.rimL.renderOrder=8.3;
    this.rimR=this.layer(this.head,[-.95,-1.12,.95,1.48],rightRimArt,.033,1536,true);this.rimR.renderOrder=8.4;
    this.sleepGlyph=this.layer(this.head,[1,.2,1.85,1.10],sleepArt,.02,512,true);this.sleepGlyph.renderOrder=18;
    // Light sources that answer the music: the headphone LED rings flare on the kick and glow
    // with her voice; the slider LEDs blink on the beat.
    this.glows=[];
    const glow=(parent,size,x,y,z,order,kind,sy=1)=>{const m=glowSprite(size,order);m.position.set(x,y,z);m.scale.y=sy;parent.add(m);this.glows.push({m,kind,side:Math.sign(x)});};
    for(const s of [-1,1]){glow(this.head,.62,s*.88,-.12,.16,15.5,'driver',1.7);glow(this.head,.16,s*.8,.31,.16,15.5,'led');}
    glow(this.body,.22,0,1.07,.03,5.6,'gem');
    this.flash=0;this.vox=0;this.tint={primary:new THREE.Color(),secondary:new THREE.Color(),accent:new THREE.Color()};
    this.lastBeat=-1;
    this.anchor=new THREE.Vector3();
  }
  layer(parent,bounds,draw,z,resolution,glow=false){
    const [x0,y0,x1,y1]=bounds;const geo=new THREE.PlaneGeometry(x1-x0,y1-y0,8,24);geo.translate((x0+x1)/2,(y0+y1)/2,0);
    const mat=new THREE.MeshBasicMaterial({transparent:true,depthWrite:false,alphaTest:.003,toneMapped:false,side:THREE.DoubleSide});
    const mesh=new THREE.Mesh(geo,mat);mesh.position.z=z;parent.add(mesh);this.layers.push({mesh,bounds,draw,resolution,glow});return mesh;
  }
  setPalette(p){this.palette=p;this.led=ledColors(p);const g=p.glow??1;this.tint.primary.set(p.primary).multiplyScalar(g);this.tint.secondary.set(p.secondary).multiplyScalar(g);this.tint.accent.set(p.accent).multiplyScalar(g);for(const l of this.layers){if(l.mesh.material.map&&l.draw.length<2)continue;/* art that ignores the palette (hair) is drawn once */l.mesh.material.map?.dispose();l.mesh.material.map=texture(l.bounds,l.draw,p,l.resolution);l.mesh.material.needsUpdate=true;}this.face.setPalette(p);}
  update(dt,t,audio,perf){
    if(audio.beatCount!==this.lastBeat){this.lastBeat=audio.beatCount;this.tailVelocity+=1.8*perf.awake;}
    this.body.position.y=perf.breathe*.014-audio.beat*.024;this.body.rotation.z=Math.sin(t*1.1)*.004*perf.awake;
    this.head.rotation.set(perf.pitch*.55+perf.nod*.12+this.tailSpring*.16,perf.yaw*.56,perf.roll,'YXZ');
    this.head.position.x=perf.yaw*.09;this.head.position.y=2.02+perf.nod*.04-perf.sleep*.08;
    this.tailVelocity+=(-45*this.tailSpring-8*this.tailVelocity+perf.nod*9)*Math.min(dt,.05);
    this.tailSpring+=this.tailVelocity*Math.min(dt,.05);
    for(let i=0;i<this.tailRig.length;i++){const r=this.tailRig[i];r.sway.value=(Math.sin(t*1.3+i*.8)*.16+this.tailSpring*2.2-perf.yaw*.6)*r.side;r.root.rotation.z=r.side*(Math.sin(t*1.1+i)*.012)+perf.roll*-.3;r.root.scale.y=1+audio.sub*.01;}
    for(let i=0;i<this.locks.length;i++){const r=this.locks[i];r.sway.value=Math.sin(t*1.5+i*1.3)*.12+this.tailSpring*1.8-perf.yaw*.5;r.root.rotation.z=perf.roll*-.25;}
    for(let i=0;i<this.layers.length;i++){const l=this.layers[i];if(!l.glow)l.mesh.material.color.setScalar(.88*(.15+.85*perf.dim));}
    this.blush.material.opacity=.22+perf.happy*.60;
    // Kick envelope (longer than audio.beat so the flash reads) and a smoothed voice level.
    if(perf.beatHit&&perf.sleep<.5)this.flash=Math.min(1.5,this.flash*.35+.8+audio.bass*.5);
    this.flash*=Math.exp(-dt*4);this.vox+=(perf.mouth.open*perf.awake-this.vox)*(1-Math.exp(-dt*12));
    const f=this.flash,v=this.vox,dim=perf.dim,tp=this.tint.primary,ts=this.tint.secondary,ta=this.tint.accent,gl=this.palette?.glow??1;
    // The jacket piping and the headphone LEDs share one level, so they flash equally bright.
    const led=this.led?.boost??1,ledLevel=gl*led*(.6*dim+perf.glow.core*.6+f*1.4*dim+v*.6*dim);
    this.trim.material.color.setScalar(ledLevel*.95);
    this.earGlow.material.color.setScalar(ledLevel);
    for(const r of this.tailRig)r.rim.material.color.copy(r.side<0?ts:tp).multiplyScalar((.22+f*.9+v*.25+audio.mid*.15)*dim);
    for(const {m,kind,side} of this.glows){
      const c=m.material.color;
      if(kind==='driver')c.copy(side<0?ts:tp).multiplyScalar((.1+f*.65+v*.35+audio.bass*.1)*dim*Math.min(2.6,side<0?(this.led?.gainLeft??1):(this.led?.gainRight??1)));
      else if(kind==='led')c.copy(ta).multiplyScalar((.15+f*1.2)*dim);
      else c.copy(ts).multiplyScalar((.02+v*.25+f*.12)*dim);
    }
    this.rimL.material.color.setScalar(gl*(.35+perf.glow.mid*.46));
    this.rimR.material.color.setScalar(gl*(.35+perf.glow.core*.33));
    this.sleepGlyph.visible=perf.sleep>.15;this.sleepGlyph.material.opacity=Math.max(0,(perf.sleep-.15)/.85)*.65;
    this.sleepGlyph.position.y=Math.sin(t*1.2)*.045;
    this.face.update(dt,t,audio,perf);
  }
  headWorldPosition(out){this.head.getWorldPosition(out);return out;}
}
