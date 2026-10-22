import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeStatic, frontGeometry } from '../../core/geometry.js';
import { facePaint, clothWeave } from './paint.js';
import { skullHead, skullJaw, onSurface } from './skull.js';
import { sculptPorcelain } from './sculpt.js';
import { mouthMaterial, MouthCavity } from '../../core/mouth.js';
import { segmentHit } from '../../core/sdf.js';

const TAU=Math.PI*2;
const bound=(v,lo,hi)=>Number.isFinite(v)?Math.min(hi,Math.max(lo,v)):0;
const sphere=new THREE.SphereGeometry(1,24,16);
const smallSphere=new THREE.SphereGeometry(1,10,6);
const petalSphere=new THREE.SphereGeometry(1,10,6);
function heartGeometry(size,depth=.035) {
  const s=new THREE.Shape();s.moveTo(0,-.7);s.bezierCurveTo(-.16,-.48,-.85,-.01,-.65,.43);s.bezierCurveTo(-.5,.8,-.08,.75,0,.43);s.bezierCurveTo(.13,.78,.55,.77,.67,.4);s.bezierCurveTo(.82,-.06,.16,-.53,0,-.7);
  return new THREE.ExtrudeGeometry(s,{depth,bevelEnabled:true,bevelSize:.035,bevelThickness:.025,bevelSegments:3,curveSegments:16}).scale(size,size,1);
}
const VERT='varying vec2 vUv; void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}';
export class Calavera {
  constructor(quality={}) {
    this.group=new THREE.Group();this.body=new THREE.Group();this.group.add(this.body);
    this.head=new THREE.Group();this.head.position.set(0,1.95,0);this.body.add(this.head);
    this.body.scale.x=1.15;this.head.scale.x=1/1.15;
    this.colors={primary:new THREE.Color(),secondary:new THREE.Color(),accent:new THREE.Color()};
    this.glows=[];this.flowers=[];this.cheeks=[];this.eyes=[];this.flames=[];
    this.facePaint=facePaint();
    this.bone=new THREE.MeshPhysicalMaterial({color:0xf4e8d4,roughness:.46,metalness:.02,clearcoat:.24,clearcoatRoughness:.35});
    this.faceMat=new THREE.MeshPhysicalMaterial({map:this.facePaint.texture,emissiveMap:this.facePaint.glowTexture,emissive:0xffffff,emissiveIntensity:.10,roughness:.53,metalness:0,clearcoat:.18,clearcoatRoughness:.42});
    this.dark=new THREE.MeshBasicMaterial({color:0x100914});
    this.silver=new THREE.MeshStandardMaterial({color:0xd4c7b2,metalness:.72,roughness:.36});
    this.gold=new THREE.MeshStandardMaterial({color:0xd6a657,metalness:.65,roughness:.4});
    this.cloth=new THREE.MeshStandardMaterial({color:0x180d23,roughness:.87,bumpMap:clothWeave(),bumpScale:.035});
    this.velvet=new THREE.MeshStandardMaterial({color:0x280e24,roughness:.78});
    this.petals=[0,1,2].map(()=>new THREE.MeshStandardMaterial({roughness:.6,metalness:.05,emissiveIntensity:.12,side:THREE.DoubleSide}));
    this.ink=this.glow('secondary',.42,'trim');this.aqua=this.glow('accent',.6,'trim');
    this.ember=this.glow('primary',.42,'core');this.eyeLight=this.glow('accent',.36,'mid');
    this.buildBody();this.buildHead();this.buildCrown();
    this.group.traverse(o=>{if(o.isMesh&&!o.material.isMeshBasicMaterial&&!o.material.isShaderMaterial){o.castShadow=!!quality.shadows;o.receiveShadow=!!quality.shadows;}});
    mergeStatic(this.group,[this.body,this.head,this.jawPivot,this.smile,this.core,this.bow,...this.flowers,...this.cheeks,...this.eyes,...this.flames],new Set([this.cavity,this.throat]));
  }
  add(parent,geo,mat,x=0,y=0,z=0,sx=1,sy=sx,sz=sx){const m=new THREE.Mesh(geo,mat);m.position.set(x,y,z);m.scale.set(sx,sy,sz);parent.add(m);return m;}
  glow(role,gain,bus){const mat=new THREE.MeshBasicMaterial({toneMapped:false});this.glows.push({mat,role,gain,bus});return mat;}
  line(parent,points,mat,r=.01){const curve=new THREE.CatmullRomCurve3(points.map(p=>new THREE.Vector3(...p)));return this.add(parent,new THREE.TubeGeometry(curve,Math.max(16,points.length*7),r,6,false),mat);}
  buildBody(){
    this.add(this.body,frontGeometry([[-1.22,.46],[-.52,.73],[.52,.73],[1.22,.46],[1.56,.16],[1.45,-1.5],[-1.45,-1.5],[-1.56,.16]],.74,.14),this.cloth,0,-.07,-.13);
    this.add(this.body,new THREE.CylinderGeometry(.19,.22,.56,24),this.bone,0,.93,-.08);
    for(let i=0;i<4;i++)this.add(this.body,new THREE.TorusGeometry(.21,.026,8,24),this.gold,0,.7+i*.13,-.08).rotation.x=Math.PI/2;
    this.add(this.body,frontGeometry([[-.32,.8],[.32,.8],[.43,-1.5],[-.43,-1.5]],.07,.035),this.velvet,0,-.06,.42);
    this.shoulders=[];
    for(const s of [-1,1]){
      this.add(this.body,sphere,this.cloth,s*1.25,-.17,-.12,.60,.72,.51);
      const lapel=frontGeometry([[.25,.76],[.86,.50],[.55,.14],[.69,-.13],[.18,-.72]],.1,.035,s<0);
      this.add(this.body,lapel,this.velvet,0,-.02,.43);
      this.line(this.body,[[s*.27,.72,.53],[s*.8,.49,.55],[s*.52,.13,.55],[s*.65,-.14,.56],[s*.2,-.71,.55]],this.gold,.015);
      this.line(this.body,[[s*.92,.5,.34],[s*1.34,.38,.39],[s*1.64,.14,.29],[s*1.72,-.21,.15]],this.aqua,.012);
      // Charro silver botonadura, each button engraved with a floral center.
      for(let i=0;i<7;i++){
        const x=s*(1.46-.018*i),y=.12-i*.20;
        this.add(this.body,sphere,this.silver,x,y,.31,.046,.057,.025);
        this.add(this.body,sphere,this.ink,x,y,.338,.018,.025,.008);
      }
      // Embroidered vines on chest and shoulders, in fine gold and teal thread.
      for(let j=0;j<3;j++){
        const cx=s*(.79+j*.23),cy=.03-j*.17;
        const points=[];for(let i=0;i<36;i++){const a=i/35*TAU*1.45,r=.015+i/35*.15;points.push([cx+s*Math.cos(a)*r,cy+Math.sin(a)*r,.52-j*.055]);}
        this.line(this.body,points,j%2?this.aqua:this.gold,.008);
        for(let k=0;k<5;k++){const a=k*TAU/5;const m=this.add(this.body,smallSphere,this.gold,cx+Math.sin(a)*.07,cy+.22+Math.cos(a)*.07,.51-j*.055,.018,.045,.009);m.rotation.z=-a;}
      }
      for(let i=0;i<3;i++)this.line(this.body,[[s*.77,-.39-i*.17,.5],[s*.92,-.33-i*.17,.51],[s*1.09,-.41-i*.17,.47]],this.ink,.006);
    }
    this.bow=new THREE.Group();this.bow.position.set(0,.67,.5);this.body.add(this.bow);
    for(const s of [-1,1]){
      const wing=this.add(this.bow,frontGeometry([[.06,.03],[.49,.23],[.56,-.11],[.38,-.21],[.09,-.03]],.07,.04,s<0),this.petals[1]);wing.rotation.z=s*.07;
      this.line(this.bow,[[s*.1,.01,.095],[s*.45,.13,.10],[s*.49,-.1,.1],[s*.14,-.04,.1]],this.gold,.008);
      this.add(this.bow,frontGeometry([[.06,-.06],[.25,-.15],[.30,-.56],[.14,-.44],[-.02,-.51]],.04,.015,s<0),this.petals[1],0,0,-.03);
    }
    this.add(this.bow,sphere,this.silver,0,0,.04,.1,.12,.07);
    this.core=new THREE.Group();this.core.position.set(0,-.12,.63);this.body.add(this.core);
    this.add(this.core,heartGeometry(.22),this.ember,0,0,.05);
    this.add(this.core,heartGeometry(.28),this.gold,0,0,0);
    for(let i=0;i<28;i++){const a=i*TAU/28;this.line(this.core,[[Math.sin(a)*.28,Math.cos(a)*.29,-.03],[Math.sin(a)*(.36+(i%2)*.05),Math.cos(a)*(.36+(i%2)*.05),-.03]],this.gold,.009);}
    this.line(this.body,[[0,.53,.57],[-.13,.28,.61],[0,.21,.62],[.13,.28,.61],[0,.53,.57]],this.silver,.012);
  }
  buildHead(){
    // A sculpted skull (skull.js) carries the painted icing through the same planar projection.
    const skull=skullHead();this.skullSdf=skull.sdf;this.faceMat.vertexColors=true;this.add(this.head,skull.geometry,this.faceMat);
    const on=(x,y,z,lift)=>onSurface(this.skullSdf,x,y,z,lift);
    // The skull back stays behind the front of the dark sockets.
    for(const s of [-1,1]){
      this.add(this.head,sphere,this.dark,s*.39,.35,.50,.288,.303,.085);
      const eye=new THREE.Group();eye.position.set(s*.39,.35,.6);eye.userData.side=s;this.head.add(eye);this.eyes.push(eye);
      for(let i=0;i<9;i++){
        const a=i*TAU/9;const petal=this.add(eye,smallSphere,this.eyeLight,Math.sin(a)*.081,Math.cos(a)*.081,0,.028,.07,.018);petal.rotation.z=-a;
      }
      this.add(eye,new THREE.TorusGeometry(.064,.013,8,32),this.ember,0,0,.013);
      this.add(eye,sphere,this.dark,0,0,.018,.049,.064,.018);
      this.add(eye,smallSphere,this.bone,-.022,.031,.04,.014,.016,.009);
      const flame=new THREE.Group();flame.position.set(s*.39,.33,.62);this.head.add(flame);this.flames.push(flame);
      const flameShape=new THREE.Shape();flameShape.moveTo(0,-.045);flameShape.bezierCurveTo(-.045,-.03,-.036,.014,0,.078);flameShape.bezierCurveTo(-.012,.028,.044,.006,.031,-.02);flameShape.quadraticCurveTo(.027,-.043,0,-.045);
      this.add(flame,new THREE.ShapeGeometry(flameShape,12),new THREE.MeshBasicMaterial({color:new THREE.Color(1.7,.48,.055),toneMapped:false}),0,0,0);
      this.add(flame,smallSphere,new THREE.MeshBasicMaterial({color:new THREE.Color(1.4,1.02,.40),toneMapped:false}),0,-.015,.008,.010,.023,.005);
      // Small lifted cheekbone icing follows the joyful expression.
      const cheek=new THREE.Group();cheek.position.set(...on(s*.65,-.095,.56,.006));cheek.userData.side=s;this.head.add(cheek);this.cheeks.push(cheek);
      for(let i=0;i<5;i++){const a=i*TAU/5;const m=this.add(cheek,smallSphere,this.aqua,Math.sin(a)*.055,Math.cos(a)*.05,0,.014,.035,.012);m.rotation.z=-a;}
      this.add(cheek,smallSphere,this.ink,0,0,.009,.023,.023,.012);
      // Drop earrings extend the elegant silhouette.
      this.add(this.head,new THREE.TorusGeometry(.107,.012,7,36),this.gold,s*.88,-.19,.22,1,1.4,1);
      this.add(this.head,heartGeometry(.063),this.ink,s*.88,-.37,.24);
    }
    {const p=on(0,.034,.6,.004);this.add(this.head,heartGeometry(.15,.015),this.dark,p[0],p[1],p[2]);this.add(this.head,heartGeometry(.075,.012),this.ink,0,.058,p[2]+.018);}
    this.smile=new THREE.Group();this.head.add(this.smile);
    const toothGeo=new RoundedBoxGeometry(.1,.13,.13,4,.042);
    for(let i=0;i<9;i++){
      const x=(i-4)*.107,z=.66-.28*x*x,y=-.302+.11*x*x;
      const tooth=this.add(this.smile,toothGeo,this.bone,x,y,z);tooth.rotation.y=-x*.35;
    }
    this.jawPivot=new THREE.Group();this.jawPivot.position.set(0,-.16,.06);this.head.add(this.jawPivot);
    this.jaw=new THREE.Group();this.jaw.position.set(0,.16,-.06);this.jawPivot.add(this.jaw);
    // Sculpted mandible: chin, mental ridge and rami up to the hinge (skull.js).
    const jaw=skullJaw();const jawBone=this.bone.clone();jawBone.vertexColors=true;this.jawBone=jawBone;this.add(this.jaw,jaw.geometry,jawBone);
    // Sealed mouth (core/mouth.js), warm like a lantern inside. The roof lines the skull just behind
    // the upper teeth, the floor lines the mandible's trough behind the lower teeth, and the cheek
    // walls run inside the rami from the last teeth back to the throat, closing the gaps between
    // skull and mandible that used to show the courtyard and the cavity's outside.
    this.mouthMat=mouthMaterial({cavity:true});
    const height=(sdf,x,z,y0,y1,miss)=>{const f=segmentHit(sdf,x,y0,z,x,y1,z);return f===null?miss:y0+(y1-y0)*f;};
    const half=(t)=>.5*(.2+.8*Math.sin(Math.min(1,t/.3)*Math.PI/2)),gullet=(t)=>{const k=Math.min(1,t/.25);return k*(2-k);};
    const Z_THROAT=.12,Y_THROAT=-.38;
    this.mouthCavity=new MouthCavity({rows:14,cols:18,sides:6,bulge:.04,material:this.mouthMat,
      roof:(u,t,o)=>{const x=u*half(t),z=Z_THROAT+(.6-.28*x*x-Z_THROAT)*t;o.x=x;o.y=Y_THROAT+(Math.min(-.3,height(this.skullSdf,x,z,-.9,.2,-.3))-.004-Y_THROAT)*gullet(t);o.z=z;},
      floor:(u,t,o)=>{const x=u*half(t),z=Z_THROAT+(.59-.28*x*x-Z_THROAT)*t,y=height(jaw.sdf,x,z,-.25,-.9,-.43);o.x=x;o.y=Y_THROAT+(Math.max(-.55,Math.min(-.4,y))+.004-Y_THROAT)*gullet(t);o.z=z;}});
    this.head.add(this.mouthCavity.mesh);this.cavity=this.throat=this.mouthCavity.mesh;this._jawMatrix=new THREE.Matrix4();
    const onJaw=(x,y,z,lift)=>onSurface(jaw.sdf,x,y,z,lift);
    for(let i=0;i<9;i++){const x=(i-4)*.105;const tooth=this.add(this.jaw,toothGeo,this.bone,x,-.424+.1*x*x,.655-.28*x*x,1,.86,1);tooth.rotation.y=-x*.35;}
    this.add(this.jaw,heartGeometry(.083,.01),this.ink,...onJaw(0,-.6,.7,.006));
    for(const s of [-1,1]){
      this.line(this.jaw,[onJaw(s*.12,-.65,.7,.008),onJaw(s*.23,-.62,.7,.008),onJaw(s*.35,-.56,.7,.008)],this.aqua,.009);
      for(let i=0;i<4;i++)this.add(this.jaw,smallSphere,this.gold,...onJaw(s*(.13+i*.071),-.52+i*.009,.7,.006),.011,.011,.007);
    }
    this.tongue=this.add(this.jaw,sphere,new THREE.MeshPhysicalMaterial({color:0x9a3a2c,roughness:.42,clearcoat:.7,clearcoatRoughness:.3,emissive:0x6b2108,emissiveIntensity:.2}),0,-.386,.47,.2,.028,.11);
  }
  buildCrown(){
    this.line(this.head,[[-.91,.54,-.01],[-.78,.94,.02],[0,1.16,.02],[.78,.94,.02],[.91,.54,-.01]],this.gold,.035);
    for(let f=0;f<9;f++){
      const a=(f-4)*.255;
      const flower=new THREE.Group();flower.position.set(Math.sin(a)*1.0,.69+Math.cos(a)*.59,.54+Math.cos(a)*.04);flower.rotation.set(-.12,Math.sin(a)*.18,-a*.35);flower.userData.phase=f*1.6;this.head.add(flower);this.flowers.push(flower);
      const size=f%2?.19:.225, rose=f%3===1;
      for(let layer=0;layer<3;layer++){
        const n=rose?9:13,r=size*(1-layer*.28);
        for(let i=0;i<n;i++){
          const ang=i*TAU/n+layer*.28;
          const p=this.add(flower,petalSphere,this.petals[rose?1:0],Math.sin(ang)*r*.59,Math.cos(ang)*r*.59,layer*.045,.071*(1-layer*.14),r*.71,.036);
          p.rotation.set(.24*Math.cos(ang),.24*Math.sin(ang),-ang);
        }
      }
      this.add(flower,smallSphere,this.gold,0,0,.142,.045,.045,.024);
      for(let i=0;i<5;i++){const ang=i*TAU/5;this.add(flower,smallSphere,this.ember,Math.sin(ang)*.025,Math.cos(ang)*.025,.16,.008,.008,.008);}
      for(const s of [-1,1]){const l=this.add(flower,smallSphere,this.petals[2],s*.16,-.12,-.03,.04,.16,.025);l.rotation.z=s*-.65;}
    }
  }
  setPalette(p){
    for(const role of ['primary','secondary','accent'])this.colors[role].set(p[role]).multiplyScalar(p.glow??1);
    // Lantern-warm mouth: bone-shadowed lips, dark interior, the palette's flame colour at the back.
    const mu=this.mouthMat.uniforms;mu.uLip.value.setRGB(.2,.085,.035);mu.uFlesh.value.setRGB(.12,.05,.022);mu.uDeep.value.setRGB(.008,.003,.001);
    mu.uGlow.value.copy(this.colors.primary).lerp(new THREE.Color(1,.45,.1),.5);
    // Through the gaps between skull and mandible the cheek walls show the same lantern-lit inside.
    mu.uOutside.value=1;
    this.facePaint.update(p);this.cloth.color.set(p.cloth);this.velvet.color.set(p.secondary).multiplyScalar(.115);
    for(let i=0;i<3;i++){const role=['primary','secondary','accent'][i];this.petals[i].color.set(p[role]);this.petals[i].emissive.copy(this.colors[role]);}
  }
  update(dt,t,a,p){
    this.body.position.y=p.breathe*.012-a.beat*.012;this.body.rotation.z=Math.sin(t*.62)*.006*p.awake;
    this.head.rotation.set(bound(p.pitch,-.25,.26)+bound(p.nod,-1,1)*.12+a.beat*.024*p.awake,bound(p.yaw,-.45,.45),bound(p.roll,-.12,.12),'YXZ');
    const open=bound(p.mouth.open,0,1),wide=bound(p.mouth.wide,0,1),round=bound(p.mouth.round,0,1);
    this.jawPivot.rotation.x=open*.66+round*.045;this.jawPivot.position.y=-.16-open*.025;
    this.jawPivot.scale.x=1+wide*.09-round*.14;this.smile.scale.x=1+wide*.075-round*.07;
    this.jawPivot.updateMatrix();this.jaw.updateMatrix();this.smile.updateMatrix();
    this.mouthCavity.update(this._jawMatrix.multiplyMatrices(this.jawPivot.matrix,this.jaw.matrix),this.smile.matrix);
    const mu=this.mouthMat.uniforms;mu.uTime.value=t;mu.uPower.value=(.75+open*.35)*p.dim;
    mu.uGlowPower.value=(.18+open*.4+(this.kick?.flash??0)*.3)*p.dim;
    this.faceMat.emissiveIntensity=.09*p.glow.trim;
    for(let i=0;i<this.eyes.length;i++){
      const eye=this.eyes[i],s=eye.userData.side;
      eye.position.set(s*.39+p.look.x*.087,.35-p.look.y*.061,.60);
      const size=(1+p.happy*.14+p.wake*.45)*(1-p.sleep*.76);
      eye.scale.set(size,size*Math.max(.10,p.eyeOpen),1);eye.rotation.z=Math.sin(t*.7)*.06;
      eye.visible=p.sleep<.8;
      const flame=this.flames[i];flame.visible=p.sleep>.35;flame.scale.setScalar(p.sleep*(.8+.10*Math.sin(t*7+i)));flame.rotation.z=Math.sin(t*2.7+i)*.12;
    }
    for(const cheek of this.cheeks){cheek.position.y=-.095+p.happy*.025;cheek.scale.x=1+wide*.12;}
    for(let i=0;i<this.flowers.length;i++){const f=this.flowers[i];f.rotation.z=-(i-4)*.255*.35+Math.sin(t*2+f.userData.phase)*.035*(a.beat+p.wake+.15);f.scale.setScalar(1+a.beat*.035+p.wake*.09);}
    // Kick (shared envelope from index.js): flower eyes, inks and the sacred heart surge.
    const kf=this.kick?.flash??0;
    for(const gl of this.glows)gl.mat.color.copy(this.colors[gl.role]).multiplyScalar(gl.gain*(p.glow[gl.bus]+kf*1.1*p.dim));
    for(const petal of this.petals)petal.emissiveIntensity=(.075+a.beat*.12+p.wake*.3)*p.dim;
    this.core.scale.setScalar(1+a.bass*.12+a.beat*.045);this.core.position.z=.63+a.sub*.06;
    this.bow.scale.x=1+a.sub*.035;this.bow.rotation.z=Math.sin(t*1.3)*.015*p.awake;
  }
}
