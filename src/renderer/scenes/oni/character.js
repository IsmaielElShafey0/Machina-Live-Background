import * as THREE from 'three';
import { frontGeometry, mergeStatic } from '../../core/geometry.js';
import { mesh, stroke, hornGeometry, curvedMaskGeometry } from './sculpt.js';
import { buildArmor } from './armor.js';
import { maskFace, maskBrow, maskUpperLip, maskJaw, inlay } from './mask.js';
import { surfacePoint, segmentHit } from '../../core/sdf.js';
import { skinMaterial } from '../../core/skin.js';
import { KickEnvelope } from '../../core/glow.js';
import { mouthMaterial, MouthCavity } from '../../core/mouth.js';

const VERT=`varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`;
// The entire almond is spirit light. A dark slit and cyan collar keep its gaze
// readable through bloom; there is no white sclera or reflected white highlight.
const EYE=`
varying vec2 vUv;uniform vec3 color;uniform vec2 look;uniform float openness,happy,intensity,side,time;
void main(){vec2 p=vUv-.5;
 float h=max(.001,.28*openness);
 float y=p.y+side*p.x*.16-happy*.055*(1.-pow(p.x*2.,2.));
 float shape=pow(max(0.,1.-pow(abs(p.x)/.47,2.)),.7);
 float edge=abs(y)-h*shape;
 if(abs(p.x)>.485||abs(p.y)>.40||edge>.045)discard;
 float aperture=1.-smoothstep(-.012,.004,edge);
 vec2 q=(p-look*vec2(.105,.10))*vec2(1.,.509);
 float r=length(q),ang=atan(q.y,q.x);
 float iris=1.-smoothstep(.128,.158,r);
 float pupil=1.-smoothstep(.85,1.06,length(q/vec2(.036,.122)));
 float collar=1.-smoothstep(.83,1.14,length(q/vec2(.093,.151)));
 float fibers=pow(.5+.5*sin(ang*43.+r*93.+sin(ang*11.-time*.7)*.8),3.);
 fibers+=.36*pow(.5+.5*sin(ang*71.-r*63.+time*.35),5.);
 float ring=exp(-pow((r-.127)*160.,2.));
 float flow=.5+.5*sin(r*81.-time*1.7+sin(ang*7.)*.6);
 float exposure=clamp(intensity,0.,1.6);
 vec3 hue=color/max(.01,max(color.r,max(color.g,color.b)));
 hue=pow(hue,vec3(2.3));
 // Keep the spectral aperture above the same luminance threshold in blue and
 // violet palettes. The dark collar and pupil are composited after this boost.
 float spectralGain=clamp(.78/max(.2,dot(hue,vec3(.2126,.7152,.0722))),1.,3.9);
 float edgeGlow=exp(-pow((edge+.032)*42.,2.));
 // A dimmer almond of spirit light around a blazing iris: the iris and its ring are the hottest.
 float field=.62+.18*flow+.55*edgeGlow;
 vec3 c=hue*(field+iris*(fibers*.75+.85)+ring*1.1)*exposure*spectralGain;
 // The collar absorbs light around the slit before bloom is added by the scene.
 c=mix(c,hue*.038*min(1.,exposure),collar);
 c=mix(c,vec3(.001,.0025,.0035)*min(1.,exposure),pupil);
 c=mix(vec3(.006,.007,.009),c,aperture);
 gl_FragColor=vec4(c,1.);}`;
const FIRE=`
varying vec2 vUv;uniform float time,intensity;uniform vec3 color;
void main(){vec2 p=vUv-.5;float y=p.y+.47;
 float bend=sin(y*7.5-time*2.5)*.022*y+sin(y*15.-time*3.2)*.012*y;
 float width=max(.009,.12*(1.-smoothstep(.05,.9,y)));
 float body=exp(-pow((p.x-bend)/width,2.))*smoothstep(0.,.09,y)*(1.-smoothstep(.58,.96,y));
 float fork=exp(-pow((p.x+.075-bend*.6)/max(.009,width*.35),2.))*smoothstep(.19,.40,y)*(1.-smoothstep(.52,.79,y))*.34;
 float core=exp(-pow((p.x-bend)/max(.014,width*.42),2.))*exp(-pow((y-.19)*5.,2.));
 vec3 hue=color/max(.01,max(color.r,max(color.g,color.b)));
 vec3 c=(pow(hue,vec3(1.35))*(body+fork)*.72+hue*core*.18)*intensity;
 gl_FragColor=vec4(c,1.);}`;
function lacquerGrain(){
 const canvas=document.createElement('canvas');canvas.width=canvas.height=256;
 const ctx=canvas.getContext('2d'),img=ctx.createImageData(256,256);let seed=7291;
 for(let y=0;y<256;y++)for(let x=0;x<256;x++){
  seed=(Math.imul(seed,1664525)+1013904223)>>>0;
  const n=151+(seed/4294967296-.5)*25+Math.sin(y*.4+Math.sin(x*.06))*3,i=(y*256+x)*4;
  img.data[i]=img.data[i+1]=img.data[i+2]=n;img.data[i+3]=255;
 }
 ctx.putImageData(img,0,0);const tex=new THREE.CanvasTexture(canvas);tex.wrapS=tex.wrapT=THREE.RepeatWrapping;tex.repeat.set(3,3);return tex;
}

export class Oni {
 constructor({shadows=false}={}){
  this.group=new THREE.Group();this.body=new THREE.Group();this.group.add(this.body);
  this.head=new THREE.Group();this.head.position.set(0,1.65,0);this.body.add(this.head);
  this.colors={primary:new THREE.Color(),secondary:new THREE.Color(),accent:new THREE.Color()};
  this.materials={
   lacquer:new THREE.MeshPhysicalMaterial({color:0x8d101b,metalness:.25,roughness:.42,clearcoat:1,clearcoatRoughness:.34}),
   black:new THREE.MeshPhysicalMaterial({color:0x10131b,metalness:.5,roughness:.4,clearcoat:.8,clearcoatRoughness:.3}),
   gold:new THREE.MeshStandardMaterial({color:0xc29446,metalness:.78,roughness:.44}),
   hair:new THREE.MeshStandardMaterial({color:0xb9c6cf,metalness:.2,roughness:.65}),
   trim:new THREE.MeshBasicMaterial({toneMapped:false}),cord:new THREE.MeshBasicMaterial({toneMapped:false}),core:new THREE.MeshBasicMaterial({toneMapped:false}),
   dark:new THREE.MeshBasicMaterial({color:0x020207}),
   gums:new THREE.MeshPhysicalMaterial({color:0x3a0a11,roughness:.67,metalness:0,clearcoat:.17,specularIntensity:.21,envMapIntensity:.06,emissive:0x100205,emissiveIntensity:.12})
  };
  // Thin, uneven urushi grain breaks broad synthetic reflections without visible panel seams.
  if(typeof document!=='undefined'){
   const grain=lacquerGrain();this.materials.lacquer.roughnessMap=grain;
   this.materials.lacquer.roughness=.66;this.materials.lacquer.bumpMap=grain;this.materials.lacquer.bumpScale=.002;
  }
  // Aged urushi: fine crazing, worn tone and a soft clearcoat, as on an old ceremonial mask.
  this.materials.mask=skinMaterial(new THREE.MeshPhysicalMaterial({color:0x8d101b,metalness:.09,roughness:.51,clearcoat:.68,clearcoatRoughness:.43,vertexColors:true,envMapIntensity:.48}),
   {relief:'smooth',scale:12,bump:.007,crackle:{scale:5.2,width:.015,depth:.16,wear:.06}});
  skinMaterial(this.materials.lacquer,{relief:'smooth',scale:12,bump:.019,crackle:{scale:4.6,width:.014,depth:.13,wear:.10}});
  this.materials.goldEngraved=this.materials.gold.clone();this.materials.goldEngraved.roughness=.24;this.materials.goldEngraved.metalness=.85;this.materials.goldEngraved.emissive.set(0x4a2c08);this.materials.goldEngraved.emissiveIntensity=.15;
  this.eyes=[];this.brows=[];
  this._face();this._mouth();
  this.armor=buildArmor({body:this.body,head:this.head,materials:this.materials});
  this.group.traverse(o=>{if(o.isMesh&&!o.userData.noShadow&&!o.material.isMeshBasicMaterial&&!o.material.isShaderMaterial){o.castShadow=shadows;o.receiveShadow=shadows;}});
  mergeStatic(this.group,[this.body,this.head,this.jawPivot,this.jawShape,this.upperLip,...this.brows,...this.armor.movers],new Set([this.cavity,this.fire,...this.eyes,...this.armor.keep]));
 }
 _face(){
  const h=this.head,m=this.materials;
  const eyeR=[[.15,.32],[.28,.38],[.58,.43],[.60,.31],[.47,.22],[.26,.23]];
  const eyeL=eyeR.map(([x,y])=>[-x,y]).reverse();
  // The mask is sculpted from distance fields (mask.js): brows, sockets, nose and cheeks in one surface.
  const face=maskFace();this.faceSdf=face.sdf;mesh(h,face.geometry,m.mask).userData.noShadow=true;
  const onFace=(pts,mat,r)=>{const g=inlay(this.faceSdf,pts,r);if(g)mesh(h,g,mat);};
  for(const s of [-1,1]){
   // Cut eye wells are opaque at the back, with tracked slit irises behind the actual holes.
   const mat=new THREE.ShaderMaterial({vertexShader:VERT,fragmentShader:EYE,toneMapped:false,uniforms:{color:{value:new THREE.Color()},look:{value:new THREE.Vector2()},openness:{value:1},happy:{value:0},intensity:{value:1},side:{value:s},time:{value:0}}});
   const eye=mesh(h,new THREE.PlaneGeometry(.57,.29),mat,[s*.377,.33,.73],[1,1,1],[0,s*.18,s*.22]);this.eyes.push(eye);
   const brow=new THREE.Group();h.add(brow);this.brows.push(brow);
   mesh(brow,maskBrow(s),m.mask).userData.noShadow=true;
   stroke(brow,[[s*.07,.535,.9],[s*.3,.65,.87],[s*.52,.665,.77],[s*.62,.64,.68]],m.gold,.02);
   onFace([[s*.2,.21,1],[s*.39,.18,1],[s*.56,.24,1],[s*.64,.31,1]],m.gold,.016);
   // Inlaid contours follow the carved cheek, with a second hairline of gold and a swirl.
   onFace([[s*.66,.12,1],[s*.6,-.04,1],[s*.48,-.17,1]],m.trim,.01);
   onFace([[s*.7,.16,1],[s*.68,-.06,1],[s*.56,-.27,1]],m.gold,.017);
   onFace([[s*.58,.06,1],[s*.5,.02,1],[s*.45,.08,1],[s*.5,.11,1]],m.gold,.009);
   onFace([[s*.08,.66,1],[s*.18,.73,1],[s*.3,.74,1]],m.trim,.009);
   for(let k=0;k<4;k++){const p=surfacePoint(this.faceSdf,s*.67,.06-k*.075,1);if(p)mesh(h,new THREE.SphereGeometry(.022,8,6),m.gold,[p.x,p.y,p.z]);}
  }
  onFace([[-.18,.68,1],[0,.58,1],[.18,.68,1]],m.gold,.013);
  // A crest-shaped gold forehead detail keeps the mask's center calm and legible.
  {const p=surfacePoint(this.faceSdf,0,.62,1);mesh(h,frontGeometry([[0,.70],[.055,.62],[0,.52],[-.055,.62]],.015,.009),m.gold,[0,0,(p?p.z:.84)+.005]);}
 }
 _mouth(){
  const h=this.head,m=this.materials;
  this.upperLip=new THREE.Group();h.add(this.upperLip);
  mesh(this.upperLip,maskUpperLip(),m.mask).userData.noShadow=true;
  stroke(this.upperLip,[[-.43,-.19,.81],[-.27,-.145,.93],[0,-.18,1.015],[.27,-.145,.93],[.43,-.19,.81]],m.gold,.014);
  // Additive flame leaves the sculpted backing visible around its wisps.
  this.fireMat=new THREE.ShaderMaterial({vertexShader:VERT,fragmentShader:FIRE,transparent:true,depthWrite:false,blending:THREE.AdditiveBlending,toneMapped:false,
   uniforms:{time:{value:0},intensity:{value:0},color:{value:new THREE.Color()}}});
  this.fire=mesh(h,new THREE.PlaneGeometry(.49,.43),this.fireMat,[0,-.4,.49]);
  stroke(this.upperLip,[[-.37,-.20,.81],[-.23,-.16,.896],[0,-.162,.94],[.23,-.16,.896],[.37,-.20,.81]],m.gums,.032,24);
  // A tapered crown has a broad face, a softened cutting edge and a narrow root.
  // Five octagonal rings replace each inefficient sphere; uneven crowns catch light separately.
  const crown=()=>{
   const p=[],uv=[],idx=[],rings=[[0,.64,.60],[.13,.91,.91],[.66,1,1],[.91,.93,.86],[1,.70,.51]],n=8;
   for(let k=0;k<rings.length;k++)for(let q=0;q<n;q++){
    const [y,w,d]=rings[k],a=(q+.5)/n*Math.PI*2,c=Math.cos(a),s=Math.sin(a);
    p.push(Math.sign(c)*Math.pow(Math.abs(c),.58)*w,-y,Math.sign(s)*Math.pow(Math.abs(s),.58)*d+.07*y);
    uv.push(q/n,y);if(k){const b=k*n+q,a0=(k-1)*n+q,a1=(k-1)*n+(q+1)%n,b1=k*n+(q+1)%n;idx.push(a0,b1,b,a0,a1,b1);}
   }
   for(let q=1;q<n-1;q++){idx.push(0,q+1,q);const b=(rings.length-1)*n;idx.push(b,b+q,b+q+1);}
   const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(p,3));g.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));g.setIndex(idx);g.computeVertexNormals();return g;
  };
  const toothCrown=crown();
  // The gilded incisors sit within scalloped gum sockets, behind the ceremonial fangs.
  for(let i=0;i<6;i++){
   const x=(i-2.5)*.087,outer=Math.abs(i-2.5)/2.5,z=.943-Math.abs(x)*.20;
   mesh(this.upperLip,toothCrown,m.gold,[x,-.144-outer*.009,z],[.039-outer*.005,.129-outer*.022,.035],[0,-x*.52,x*.11]);
   stroke(this.upperLip,[[x-.027,-.164,z+.018],[x,-.177,z+.024],[x+.027,-.164,z+.018]],m.gums,.010,8);
  }
  // Long curved gilded canines, as on a hannya/oni menpo.
  for(const s of [-1,1])mesh(this.upperLip,hornGeometry([[s*.33,-.12,.9],[s*.365,-.27,.965],[s*.345,-.44,1.0],[s*.28,-.56,.99]],.08,24,12),m.gold);
  this.jawPivot=new THREE.Group();this.jawPivot.position.set(0,-.14,-.18);h.add(this.jawPivot);
  this.jawShape=new THREE.Group();this.jawShape.position.set(0,.14,.18);this.jawPivot.add(this.jawShape);
  const j=this.jawShape;
  const jaw=maskJaw();mesh(j,jaw.geometry,m.mask).userData.noShadow=true;
  for(const [pts,mat,r] of [[[[-.43,-.56,1],[-.25,-.66,1],[0,-.72,1],[.25,-.66,1],[.43,-.56,1]],m.gold,.022],[[[-.36,-.47,1],[-.2,-.53,1],[0,-.555,1],[.2,-.53,1],[.36,-.47,1]],m.gold,.009]]){const g=inlay(jaw.sdf,pts,r);if(g)mesh(j,g,mat);}
  for(let i=0;i<6;i++){
   const x=(i-2.5)*.081,outer=Math.abs(i-2.5)/2.5,z=.916-Math.abs(x)*.17;
   mesh(j,toothCrown,m.gold,[x,-.352+outer*.003,z],[.034-outer*.003,.091-outer*.013,.030],[Math.PI,x*.5,-x*.09]);
   stroke(j,[[x-.025,-.334,z+.016],[x,-.322,z+.022],[x+.025,-.334,z+.016]],m.gums,.009,8);
  }
  for(const s of [-1,1])mesh(j,hornGeometry([[s*.4,-.36,.8],[s*.47,-.2,.88],[s*.47,-.03,.94]],.074,20,12),m.gold);
  // Yodare-kake: a throat guard of four lacquered lames laced in red silk, hanging from the chin
  // and swinging with it, so the mask meets the armour instead of floating over a bare neck.
  const lace=this.materials.lace=new THREE.MeshPhysicalMaterial({color:0x8e2733,roughness:.7,sheen:.6,sheenColor:0xd99889,emissive:0x661921,emissiveIntensity:.05});
  for(let row=0;row<4;row++){
   const r=.5+row*.055,y=-.79-row*.112,arc=1.5+row*.07,z=.32-row*.02;
   const lame=new THREE.CylinderGeometry(r,r+.035,.118,40,1,true,-arc/2,arc);
   mesh(j,lame,row%2?m.black:m.lacquer,[0,y,z]).userData.noShadow=row<1;
   const lip=[];for(let k=0;k<=24;k++){const a=-arc/2+arc*k/24;lip.push([Math.sin(a)*(r+.037),y-.058,z+Math.cos(a)*(r+.037)]);}
   stroke(j,lip,m.gold,.011,32).userData.noShadow=true;
   for(let k=-3;k<=3;k++){const a=k*.16,rr=r+.022;stroke(j,[[Math.sin(a)*rr-.012,y+.04,z+Math.cos(a)*rr],[Math.sin(a)*(rr+.012),y,z+Math.cos(a)*(rr+.012)],[Math.sin(a)*rr+.012,y-.04,z+Math.cos(a)*rr]],lace,.008,6).userData.noShadow=true;}
  }
  stroke(j,[[-.34,-.34,.81],[-.18,-.35,.88],[0,-.35,.90],[.18,-.35,.88],[.34,-.34,.81]],m.gums,.040);
  // Folds recede along the hard palate; they stay on the head side of the hinge.
  for(let i=0;i<4;i++){
   const z=.64+i*.058,w=.20+i*.029;
   stroke(this.upperLip,[[-w,-.157,z],[-w*.52,-.130,z-.019],[0,-.123,z-.029],[w*.52,-.130,z-.019],[w,-.157,z]],m.gums,.0048+i*.00055,18);
  }
  // Sealed mouth (core/mouth.js), crimson flesh lit by the spirit flame. The roof lines the mask's
  // palate behind the upper teeth, the floor lines the jaw's hollow behind the lower lip, and the
  // cheek walls close the sides of the open jaw (the mask has no cheeks there), so neither the
  // background nor the outside of the cavity can show past the mouth corners.
  this.throatMat=mouthMaterial({cavity:true});
  // Local absorption shading follows the continuous lining's depth and roundness.
  // Soft cheek rolls disappear into the gullet; only a narrow wet rim catches direct light.
  this.throatMat.fragmentShader=`
  uniform vec3 uLip,uFlesh,uDeep,uGlow;
  uniform float uGlowPower,uGlowFocus,uPower,uTime,uOutside;
  varying vec2 vUv;
  void main(){
   float t=clamp(vUv.y,0.,1.),d=1.-t,v=sin(vUv.x*6.2831853);
   float floorL=1.-smoothstep(-.90,-.38,v),roof=smoothstep(.25,.86,v);
   float cheek=pow(max(0.,1.-abs(v)),.8),entry=pow(t,2.35);
   float seam=exp(-pow((abs(v)-.60)*10.,2.));
   float roll=.44+.56*pow(.5+.5*cos(v*3.2+t*2.1),2.);
   vec3 col=uDeep*(.68+.32*t);
   col+=uFlesh*entry*(.13+floorL*.92+cheek*roll*.72);
   col+=uLip*exp(-d*19.)*(.26+floorL*.30+cheek*.14);
   // Broad, curved ridges remain subdued enough to read as tissue in shadow.
   float fold=pow(.5+.5*sin(t*32.+abs(v)*5.),7.);
   float cushion=exp(-pow((t-.74)*5.2,2.))*exp(-pow(v*2.1,2.));
   col+=uFlesh*(fold*entry*(roof*.15+cheek*.11)+cushion*.23);
   col*=1.-seam*.38*smoothstep(.02,.20,d);
   float sheen=exp(-pow((v+.74)*8.,2.))*exp(-pow((t-.78)*7.,2.));
   col+=uLip*sheen*.10;
   // Small coherent spirit fire has a restricted cyan reflection deep inside the throat.
   float back=exp(-t*uGlowFocus),pool=floorL*exp(-pow((t-.15)*8.,2.));
   col+=uGlow*uGlowPower*(back*.55+pool*.14);
   float side=gl_FrontFacing?1.:uOutside;
   gl_FragColor=vec4(col*uPower*side,1.);
   #ifdef SIDES
   gl_FragColor=gl_FrontFacing?vec4(0.,1.,0.,1.):vec4(1.,0.,1.,1.);
   #endif
  }`;
  const lipY=(x)=>-.13-.07*Math.min(1,(x/.46)**2),jawTop=(x,z)=>{const f=segmentHit(jaw.sdf,x,-.2,z,x,-.7,z);return f===null?-.4:-.2-.5*f;};
  const half=(t)=>.445*(.18+.82*Math.pow(Math.sin(t*Math.PI/2),.7)),gullet=(t)=>{const k=Math.min(1,t/.40);return k*(2-k);};
  const Z_THROAT=.29,Y_THROAT=-.265;
  this.mouthCavity=new MouthCavity({rows:20,cols:24,sides:8,bulge:.022,material:this.throatMat,
   roof:(u,t,o)=>{const x=u*half(t);o.x=x;o.y=Y_THROAT+(lipY(x)-.006-Y_THROAT)*gullet(t)+.025*(1-u*u)*Math.sin(t*Math.PI);o.z=Z_THROAT+(.91-.57*x*x-Z_THROAT)*t;},
   floor:(u,t,o)=>{const x=u*half(t),z=Z_THROAT+(.935-.59*x*x-Z_THROAT)*t;o.x=x;o.y=Y_THROAT+(Math.max(-.45,Math.min(-.3,jawTop(x,z)))+.007-Y_THROAT)*gullet(t);o.z=z;},
   // The back of the floor stays with the head, the lips go with the jaw.
   follow:(t)=>{const k=Math.min(1,Math.max(0,(t-.1)/.5));return k*k*(3-2*k);}});
  this.cavity=this.mouthCavity.mesh;h.add(this.cavity);
  this._jawMatrix=new THREE.Matrix4();this._roofMatrix=new THREE.Matrix4();this._flame=new THREE.Vector3();
 }
 setPalette(p){
  for(const k of ['primary','secondary','accent'])this.colors[k].set(p[k]).multiplyScalar(p.glow??1);
  this.materials.lacquer.color.set(p.lacquer);if(this.materials.shikoro){this.materials.shikoro[0].color.set(p.lacquer);}this.materials.mask.color.set(p.lacquer);this.materials.goldEngraved.color.set(p.metal);this.materials.goldEngraved.emissive.set(p.metal).multiplyScalar(.28);this.materials.hornCollar?.color.set(p.metal);this.materials.gold.color.set(p.metal);this.materials.gold.emissive.set(p.metal).multiplyScalar(.35);this.materials.hornCollar?.emissive.set(p.metal).multiplyScalar(.35);this.materials.hair.color.set(p.hair);this.materials.hair.emissive?.copy(this.colors.secondary).multiplyScalar(.6);
  for(const e of this.eyes)e.material.uniforms.color.value.copy(this.colors.primary);
  this.materials.goldEtching?.color.set(p.metal).multiplyScalar(.26);
  this.fireMat.uniforms.color.value.copy(this.colors.primary);
  {const mu=this.throatMat.uniforms;mu.uGlow.value.copy(this.colors.primary);
   mu.uLip.value.setRGB(.26,.043,.043);mu.uFlesh.value.setRGB(.15,.023,.029);mu.uGlowFocus.value=26;mu.uDeep.value.setRGB(.010,.0025,.005);}
  // Tongue and gums retain dark red absorption in every palette; only the
  // central flame and its tiny throat reflection take the vocal neon color.
 }
 update(dt,t,a,perf){
  const o=perf.mouth.open,w=perf.mouth.wide,r=perf.mouth.round;
  // Kick: the eyes flare, the gold (crescent, mon, fangs, ring) gleams, cords and hair catch the light.
  const kick=(this.kick??=new KickEnvelope(3.6)).update(dt,t,a,perf),f=kick.flash;
  this.body.position.y=perf.breathe*.018-a.beat*.014;
  this.head.rotation.set(Math.max(-.25,Math.min(.45,perf.pitch))+Math.max(-1,Math.min(1,perf.nod))*.12,Math.max(-.55,Math.min(.55,perf.yaw)),Math.max(-.18,Math.min(.18,perf.roll)),'YXZ');
  this.jawPivot.rotation.x=o*.61;this.jawPivot.position.y=-.14-o*.065;
  this.jawPivot.position.z=-.18+o*.20;
  this.jawShape.scale.x=1+w*.11-r*.13;this.jawShape.position.z=.18+r*.085;
  this.upperLip.scale.x=1+w*.09-r*.085;this.upperLip.position.z=r*.065;
  this.jawPivot.updateMatrix();this.jawShape.updateMatrix();this.upperLip.updateMatrix();
  this.mouthCavity.update(this._jawMatrix.multiplyMatrices(this.jawPivot.matrix,this.jawShape.matrix),this.upperLip.matrix);
  // The spirit flame burns low in the throat, between palate and floor.
  const gap=this.mouthCavity.centre(.28,this._flame);
  this.fire.position.copy(this._flame);this.fire.scale.set(.37,Math.min(.42,gap*1.28),1);this.fire.visible=o>.065;
  this.fireMat.uniforms.time.value=t;this.fireMat.uniforms.intensity.value=(.20+o*.37+perf.glow.mouth*.14)*perf.dim;
  {const mu=this.throatMat.uniforms;mu.uTime.value=t;mu.uPower.value=(.92+o*.24)*perf.dim;mu.uGlowPower.value=(.018+o*.036+f*.025)*perf.dim;}
  this.materials.gums.emissiveIntensity=.12*perf.dim;
  for(let i=0;i<this.eyes.length;i++){
   const u=this.eyes[i].material.uniforms;u.look.value.set(perf.look.x,-perf.look.y);u.openness.value=perf.eyeOpen;u.happy.value=perf.happy*.15;
   u.time.value=t;
   u.intensity.value=(.66+perf.happy*.08+f*.22+kick.vox*.06+perf.wake*.22)*perf.dim;
   this.brows[i].position.y=perf.happy*.035+(1-perf.eyeOpen)*-.015;
  }
  this.materials.trim.color.copy(this.colors.primary).multiplyScalar(.45*perf.glow.trim+f*.63*perf.dim);
  this.materials.cord.color.copy(this.colors.secondary).multiplyScalar(.48*perf.glow.mid+f*.5*perf.dim);
  this.materials.core.color.copy(this.colors.accent).multiplyScalar(.36*perf.glow.core+f*.8*perf.dim);
  this.materials.goldEngraved.emissiveIntensity=(.15+f*.4)*perf.dim;
  this.materials.gold.emissiveIntensity=f*.6*perf.dim;
  if(this.materials.hornCollar)this.materials.hornCollar.emissiveIntensity=f*.8*perf.dim;
  this.materials.hair.emissiveIntensity=(.02+f*.22)*perf.dim;
  this.armor.update(dt,t,a,perf);
 }
}
