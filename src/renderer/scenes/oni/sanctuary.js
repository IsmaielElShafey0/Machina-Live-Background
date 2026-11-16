import * as THREE from 'three';
import { backdrop, NOISE } from '../../core/backdrop.js';

// Painted far layers, each at its own depth so the shrine keeps real parallax: a starred sky with
// a moon-lit cloud bank and two fogged ridges, wisps of cloud across the moon, wet paving that
// mirrors the lanterns and the moon, and three drifting fog cards between the hero and the hills.
// All of them are sized for 4:1 ultrawide and for tall portrait screens.
const SQUARE=`float sq(float x){return x*x;}`;
const HEAD=`varying vec3 vL;uniform float uTime,uDim,uPulse;uniform vec3 uCool,uWarm,uFog,uMoonCol,uMoon;${NOISE}${SQUARE}`;

const SKY=`${HEAD}
float stars(vec2 p,float scale,float thr,float size){
 vec2 g=p*scale,id=floor(g),f=fract(g)-.5;float h=h21(id);
 vec2 o=(vec2(h21(id+3.1),h21(id+7.7))-.5)*.7;
 float tw=.65+.35*sin(uTime*(1.+h*3.)+h*40.);
 return step(thr,h)*smoothstep(size,0.,length(f-o))*tw*(.35+.65*h21(id+11.3));}
void main(){vec2 p=vL.xy;
 float up=clamp((p.y+2.)/30.,0.,1.);
 vec3 c=mix(uFog*.62,uCool*.025,pow(up,.4));
 float md=length(p-uMoon.xy)/uMoon.z;
 // The moon's light scattered in the air round it.
 c+=uMoonCol*(.035*exp(-md*md*.4)+.012*exp(-md*.8))*(1.+uPulse*.2);
 float cl=fbm3(vec2(p.x*.06-uTime*.004,p.y*.15+3.));
 float bank=smoothstep(.42,.78,cl)*smoothstep(-1.,6.,p.y)*(1.-smoothstep(16.,34.,p.y));
 float st=stars(p,1.3,.80,.07)+stars(p+7.3,2.3,.72,.09)*.7+stars(p+21.7,3.9,.62,.12)*.45;
 st*=smoothstep(1.02,1.5,md)*smoothstep(1.,9.,p.y)*(1.-bank);
 c+=mix(vec3(1.),uCool*3.,.35)*st*.9;
 // Clouds with a silver lining toward the moon.
 c=mix(c,uFog*.7+uMoonCol*(.015+.11*exp(-md*.7)),bank*.7);
 float far=3.4+2.8*fbm3(vec2(p.x*.09,7.))-abs(p.x)*.012;
 float near=1.1+2.1*fbm3(vec2(p.x*.13+11.,19.));
 c=mix(c,uFog*.95,1.-smoothstep(far-.12,far+.12,p.y));
 c=mix(c,uFog*.45,1.-smoothstep(near-.07,near+.07,p.y));
 c=mix(c,uFog*1.1,exp(-max(p.y+1.7,0.)*.45)*.5);
 gl_FragColor=vec4(c*(.3+.7*uDim),1.);}`;

const GROUND=`${HEAD}
void main(){vec2 p=vL.xy;
 float row=floor(p.y/1.05);vec2 tile=vec2(p.x/.85+mod(row,2.)*.5,p.y/1.05);
 vec2 f=fract(tile),edge=min(f,1.-f);float seam=1.-smoothstep(.012,.035,min(edge.x,edge.y));
 float grain=fbm3(p*4.3),stone=h21(floor(tile));
 vec3 c=uCool*(.03+.016*stone+.008*grain)*(1.-.76*seam);
 float wet=smoothstep(.3,.7,fbm3(p*.86+3.));
 float ripple=.55+.45*pow(.5+.5*sin(p.y*37.+fbm3(p*7.)*5.+uTime*.11),5.);
 // Lantern light pooled on the wet stone under each gate, and the moon's path toward the viewer.
 float lan=exp(-sq((abs(p.x)-3.6)/(.3+.07*abs(p.y))))+.6*exp(-sq((abs(p.x)-9.5)/(.4+.07*abs(p.y))));
 c+=uWarm*lan*exp(-abs(p.y-3.)*.22)*wet*ripple*(.3+.3*uPulse);
 c+=uMoonCol*exp(-sq((p.x-uMoon.x*.35)/(.7+.12*p.y)))*wet*ripple*.05;
 c+=uCool*wet*.02*exp(-sq(p.x/6.));
 // Distance haze: the paving dissolves into the same fog as everything standing on it.
 c=mix(c,uFog,1.-exp(-sq(.03*(p.y+8.75))));
 gl_FragColor=vec4(c*(.2+.8*uDim),1.);}`;

// Fog cards: uCard = (height of the band, its thickness, drift speed, opacity).
const VEIL=`${HEAD}uniform vec4 uCard;
void main(){vec2 p=vL.xy;
 float n=fbm3(vec2(p.x*.3-uTime*uCard.z,p.y*.9+uCard.x*3.));
 float band=exp(-sq((p.y-uCard.x+sin(p.x*.7+uTime*.03)*.15)/uCard.y));
 float a=smoothstep(.3,.75,n)*band*uCard.w*uDim*(1.+uPulse*.25);
 a*=1.-smoothstep(16.,22.,abs(p.x));
 float warm=exp(-sq((abs(p.x)-3.7)/1.5));
 vec3 col=mix(uFog*2.4+uMoonCol*.04,uWarm*.22,warm*.6);
 gl_FragColor=vec4(col*a,a);}`;

const CLOUD=`${HEAD}
void main(){vec2 p=vL.xy;
 float n=fbm3(vec2(p.x*.16-uTime*.006,p.y*.5+1.7));
 float band=exp(-sq((p.y-uMoon.y+1.5+sin(p.x*.25)*.8)/1.4))+.6*exp(-sq((p.y-uMoon.y-2.7)/1.1));
 float a=smoothstep(.42,.8,n)*band*.5*uDim;
 a*=1.-smoothstep(11.,16.,abs(p.x-uMoon.x));
 gl_FragColor=vec4((uFog*1.5+uMoonCol*.16)*a,a);}`;

export class Sanctuary {
 constructor(parent,moon=[0,3,-17.5],moonRadius=4.8){
  this.uniforms={uTime:{value:0},uDim:{value:1},uPulse:{value:0},uCool:{value:new THREE.Color(.15,.27,.33)},uWarm:{value:new THREE.Color(.8,.43,.14)},
   uFog:{value:new THREE.Color(.006,.03,.042)},uMoonCol:{value:new THREE.Color(.8,.9,.88)},uMoon:{value:new THREE.Vector3(moon[0],moon[1],moonRadius)}};
  const card=(x,y,z,w)=>({...this.uniforms,uCard:{value:new THREE.Vector4(x,y,z,w)}});
  this.sky=backdrop(SKY,this.uniforms,{size:[170,84],center:[0,24],z:-18,transparent:false,depthWrite:true,order:-100});
  this.ground=backdrop(GROUND,this.uniforms,{size:[90,34],center:[0,11],y:-1.71,ground:true,transparent:false,depthWrite:true,order:-90});
  this.cloud=backdrop(CLOUD,this.uniforms,{size:[36,14],center:[moon[0],moon[1]],z:moon[2]+.6,order:-80});
  this.veils=[
   backdrop(VEIL,card(1.0,1.5,.006,.22),{size:[48,8],center:[0,1.5],z:-9.5,order:-70}),
   backdrop(VEIL,card(.1,.9,.009,.19),{size:[44,5],center:[0,.4],z:-5.6,order:-60}),
   backdrop(VEIL,card(-.6,.6,.013,.15),{size:[40,4],center:[0,-.4],z:-2.7,order:1}),
  ];
  this.meshes=[this.sky,this.ground,this.cloud,...this.veils];
  for(const m of this.meshes){m.material.toneMapped=false;parent.add(m);}
 }
 setPalette(p){
  this.uniforms.uCool.value.set(p.primary).lerp(new THREE.Color(p.sky||'#3d5969'),.82);
  this.uniforms.uWarm.value.set(p.lantern||'#ffb46a');
  this.uniforms.uFog.value.set(p.fog||'#11303a');
  this.uniforms.uMoonCol.value.set(p.moon||'#dfeee8');
 }
 setView(){}
 update(t,dim,pulse){this.uniforms.uTime.value=t;this.uniforms.uDim.value=dim;this.uniforms.uPulse.value=pulse;}
 debug(flags){const on=!flags.has('nobeams');this.cloud.visible=on;for(const v of this.veils)v.visible=on;}
}
