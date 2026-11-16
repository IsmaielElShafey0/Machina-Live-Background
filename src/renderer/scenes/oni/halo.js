import * as THREE from 'three';

// Thin ribbons are baked together once. Their open centres keep the face clear,
// and the shallow offsets read as an engraved ceremonial rim, not a flat HUD.
function rimGeometry(layer){
 const vertices=[];
 const ribbon=(ax,ay,bx,by,width,z)=>{
  const dx=bx-ax,dy=by-ay,n=Math.hypot(dx,dy),ox=-dy/n*width*.5,oy=dx/n*width*.5;
  vertices.push(ax+ox,ay+oy,z,ax-ox,ay-oy,z,bx-ox,by-oy,z,ax+ox,ay+oy,z,bx-ox,by-oy,z,bx+ox,by+oy,z);
 };
 const arc=(radius,start,end,width,z,cx=0,cy=0)=>{
  const steps=Math.max(6,Math.ceil((end-start)*radius*48));
  for(let i=0;i<steps;i++){
   const a=start+(end-start)*i/steps,b=start+(end-start)*(i+1)/steps;
   ribbon(cx+Math.cos(a)*radius,cy+Math.sin(a)*radius,cx+Math.cos(b)*radius,cy+Math.sin(b)*radius,width,z);
  }
 };
 if(layer==='relief'){
  // A dark recessed edge provides depth without a solid disc behind the head.
  arc(1.787,0,Math.PI*2,.026,-.035);
  arc(1.709,0,Math.PI*2,.011,-.045);
 }else if(layer==='gold'){
  for(let i=0;i<12;i++){
   const start=i*Math.PI/6+.018,end=(i+1)*Math.PI/6-.018;
   arc(1.786,start,end,.006,0);
   // Inner engraving stops well short of the four moon-phase medallions.
   if(i%3!==1)arc(1.704,start+.045,end-.045,.003,-.006);
  }
  for(let i=0;i<4;i++){
   const angle=Math.PI/2+i*Math.PI/2,cx=Math.cos(angle)*1.716,cy=Math.sin(angle)*1.716;
   const r=.045;
   // Full, waning, new and waxing moons: quiet geometry rather than labels.
   arc(r,0,Math.PI*2,.0035,.01,cx,cy);
   if(i===0)arc(.027,0,Math.PI*2,.003,.011,cx,cy);
   if(i===1||i===3){
    const direction=i===1?1:-1;
    for(let j=0;j<12;j++){
     const a=-Math.PI/2+j*Math.PI/12,b=a+Math.PI/12;
     ribbon(cx+direction*Math.cos(a)*.018,cy+Math.sin(a)*r,cx+direction*Math.cos(b)*.018,cy+Math.sin(b)*r,.0035,.012);
    }
   }
   // Four small cardinal finials, attached to the rim rather than floating UI.
   const ux=Math.cos(angle),uy=Math.sin(angle),tx=-uy,ty=ux;
   const points=[[1.752,0],[1.785,.018],[1.807,0],[1.785,-.018],[1.752,0]];
   for(let j=0;j<4;j++)ribbon(ux*points[j][0]+tx*points[j][1],uy*points[j][0]+ty*points[j][1],ux*points[j+1][0]+tx*points[j+1][1],uy*points[j+1][0]+ty*points[j+1][1],.0035,.012);
  }
 }else{
  // Four short arcs of spirit-coloured inlay sit between the live spectrum and the inner engraving.
  for(let i=0;i<4;i++){
   const centre=Math.PI/4+i*Math.PI/2;
   arc(1.726,centre-.065,centre+.065,.003,.006);
  }
 }
 const geometry=new THREE.BufferGeometry();geometry.setAttribute('position',new THREE.Float32BufferAttribute(vertices,3));geometry.computeBoundingSphere();return geometry;
}

// A 96-bin mirrored spectrum, rendered as irregular tapered ink strokes.
// Matrices, colors, and pooled bell waves are reused: no render-loop allocation.
export class LunarHalo {
 constructor(scene){
  // Scaled so the ring sits on the limb of the moon behind it.
  this.group=new THREE.Group();this.group.position.set(0,2.05,-2.4);this.group.scale.setScalar(1.137);scene.add(this.group);
  const s=new THREE.Shape();s.moveTo(-.014,0);s.lineTo(.014,0);s.lineTo(.009,.85);s.lineTo(-.002,1);s.lineTo(-.009,.88);s.closePath();
  const mat=new THREE.MeshBasicMaterial({toneMapped:false,side:THREE.DoubleSide,fog:false});
  this.bars=new THREE.InstancedMesh(new THREE.ShapeGeometry(s),mat,192);
  this.caps=new THREE.InstancedMesh(new THREE.PlaneGeometry(.024,.009),mat.clone(),192);
  this.group.add(this.bars,this.caps);this.radius=1.82;
  this.m=new THREE.Matrix4();this.q=new THREE.Quaternion();this.p=new THREE.Vector3();this.s=new THREE.Vector3();this.z=new THREE.Vector3(0,0,1);this.c=new THREE.Color();
  for(let i=0;i<192;i++){this.bars.setColorAt(i,this.c);this.caps.setColorAt(i,this.c);}
  this.primary=new THREE.Color();this.secondary=new THREE.Color();this.waves=[];this.cursor=0;this.lastWake=0;
  for(let i=0;i<5;i++){
   const material=new THREE.MeshBasicMaterial({toneMapped:false,fog:false,transparent:true,opacity:0,depthWrite:false,blending:THREE.AdditiveBlending});
   const m=new THREE.Mesh(new THREE.RingGeometry(.995,1,144),material);m.visible=false;this.group.add(m);this.waves.push({mesh:m,life:1});
  }
  this.brass=new THREE.Color();this.inlayColor=new THREE.Color();this.reliefColor=new THREE.Color();
  this.ring=new THREE.Mesh(rimGeometry('gold'),new THREE.MeshBasicMaterial({toneMapped:false,fog:false,side:THREE.DoubleSide}));
  this.relief=new THREE.Mesh(rimGeometry('relief'),new THREE.MeshBasicMaterial({toneMapped:false,fog:false,side:THREE.DoubleSide}));
  this.inlay=new THREE.Mesh(rimGeometry('cyan'),new THREE.MeshBasicMaterial({toneMapped:false,fog:false,side:THREE.DoubleSide}));
  // A soft band of light under the strokes, so they bloom gently against the moon.
  this.glow=new THREE.Mesh(new THREE.RingGeometry(1.25,2.75,96,1),new THREE.ShaderMaterial({
   uniforms:{uColor:{value:new THREE.Color()}},transparent:true,depthWrite:false,blending:THREE.AdditiveBlending,fog:false,
   vertexShader:`varying float vR;void main(){vR=length(position.xy);gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
   fragmentShader:`uniform vec3 uColor;varying float vR;void main(){float d=vR-1.82;float a=exp(-d*d*(d<0.?26.:7.))*smoothstep(2.75,2.3,vR);gl_FragColor=vec4(uColor*a,1.);}`}));
  this.glow.position.z=-.05;
  this.group.add(this.glow,this.relief,this.ring,this.inlay);
 }
 setPalette(p){
  const glow=p.glow??1;
  this.primary.set(p.primary).multiplyScalar(glow);this.secondary.set(p.accent).multiplyScalar(glow);
  this.c.set(p.accent);this.brass.set('#b99355').lerp(this.c,.12).multiplyScalar(glow);
  this.c.set(p.secondary??p.accent);this.inlayColor.set('#70bdc5').lerp(this.c,.2).multiplyScalar(glow);
  this.reliefColor.set('#3b2e20').multiplyScalar(glow);
 }
 update(dt,t,a,perf){
  // Every part follows the shared kick envelope, so the rim holds its flash as long as the lanterns do.
  const f=perf.kick?perf.kick.flash:a.beat;
  this.glow.material.uniforms.uColor.value.copy(this.primary).multiplyScalar((.07+a.level*.09+f*.12)*perf.dim);
  for(let i=0;i<192;i++){
   const k=i%96, side=i<96?1:-1, ang=Math.PI/2-side*(k+.5)/96*Math.PI,v=a.spectrum[k],pk=a.peaks[k];
   const length=(.022+v*.63)*perf.dim, r=this.radius;
   this.q.setFromAxisAngle(this.z,ang-Math.PI/2);this.p.set(Math.cos(ang)*r,Math.sin(ang)*r,0);this.s.set(.7+.3*Math.sin(k*7.1)**2,length,1);
   this.m.compose(this.p,this.q,this.s);this.bars.setMatrixAt(i,this.m);
   this.c.copy(this.primary).lerp(this.secondary,k/130).multiplyScalar((.4+v*1.15+f*.25)*perf.dim);this.bars.setColorAt(i,this.c);
   const pr=r+(.022+pk*.63)*perf.dim+.025;this.p.set(Math.cos(ang)*pr,Math.sin(ang)*pr,0);this.s.set(1,1,1);this.m.compose(this.p,this.q,this.s);this.caps.setMatrixAt(i,this.m);
   this.c.copy(this.secondary).multiplyScalar((.32+pk*.75)*perf.dim);this.caps.setColorAt(i,this.c);
  }
  this.bars.instanceMatrix.needsUpdate=true;this.bars.instanceColor.needsUpdate=true;this.caps.instanceMatrix.needsUpdate=true;this.caps.instanceColor.needsUpdate=true;
  this.ring.material.color.copy(this.brass).multiplyScalar((.62+f*.3)*perf.dim);
  this.relief.material.color.copy(this.reliefColor).multiplyScalar(perf.dim);
  this.inlay.material.color.copy(this.inlayColor).multiplyScalar((.3+f*.5+a.high*.1)*perf.dim);
  if((perf.beatHit&&a.bass>.55&&perf.sleep<.5)||(perf.wake>.5&&this.lastWake<=.5)){
   // Each kick takes a ring that has finished; one still on screen is never restarted.
   for(let i=0;i<5;i++){const w=this.waves[(this.cursor+i)%5];if(w.mesh.visible)continue;w.life=0;w.mesh.visible=true;this.cursor=(this.cursor+i+1)%5;break;}
  }
  this.lastWake=perf.wake;
  for(const w of this.waves){if(!w.mesh.visible)continue;w.life+=dt/1.6;if(w.life>=1){w.mesh.visible=false;continue;}
   w.mesh.scale.setScalar(this.radius+w.life*1.9);w.mesh.material.opacity=Math.pow(1-w.life,2)*.6*perf.dim;w.mesh.material.color.copy(this.secondary).lerp(this.primary,w.life);
  }
 }
}
