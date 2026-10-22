import * as THREE from 'three';
import { backdrop, NOISE } from '../../core/backdrop.js';

// Distant painted terrain and shallow wet paving are deliberately quieter than
// the mask. Each layer has its own depth, so the shrine keeps real parallax.
const SQUARE=`float sq(float x){return x*x;}`;
const SKY=`varying vec3 vL;uniform float uTime,uDim;uniform vec3 uCool;${NOISE}${SQUARE}
void main(){vec2 p=vL.xy;
 float haze=exp(-sq((p.y-.3)*.29));
 vec3 c=mix(vec3(.002,.004,.007),uCool*.15,haze);
 float farRidge=2.+1.45*fbm3(vec2(p.x*.19,7.))-abs(p.x)*.019;
 float nearRidge=.45+1.3*fbm3(vec2(p.x*.23+11.,19.));
 c=mix(c,uCool*.084,1.-smoothstep(farRidge-.08,farRidge+.08,p.y));
 c=mix(c,uCool*.036,1.-smoothstep(nearRidge-.05,nearRidge+.05,p.y));
 float cloud=fbm3(vec2(p.x*.20-uTime*.002,p.y*.51));
 c+=uCool*.020*pow(max(0.,cloud-.34),2.)*haze;
 float edge=1.-.36*smoothstep(5.,16.,abs(p.x));
 gl_FragColor=vec4(c*edge*(.25+.75*uDim),1.);}`;

const GROUND=`varying vec3 vL;uniform float uTime,uDim,uPulse;uniform vec3 uCool,uWarm;${NOISE}${SQUARE}
void main(){vec2 p=vL.xy;
 float row=floor(p.y/1.05);vec2 tile=vec2(p.x/.85+mod(row,2.)*.5,p.y/1.05);
 vec2 f=fract(tile),edge=min(f,1.-f);float seam=1.-smoothstep(.012,.035,min(edge.x,edge.y));
 float grain=fbm3(p*4.3),stone=h21(floor(tile));
 vec3 c=uCool*(.018+.011*stone+.006*grain)*(1.-.76*seam);
 float wet=smoothstep(.36,.7,fbm3(p*.86+3.));
 float ripple=.55+.45*pow(.5+.5*sin(p.y*37.+fbm3(p*7.)*5.+uTime*.11),5.);
 float beams=exp(-sq((abs(p.x)-2.85)/( .16+.035*abs(p.y))));
 float depth=exp(-abs(p.y+.15)*.28);
 c+=uWarm*beams*depth*wet*ripple*(.047+.023*uPulse);
 c+=uCool*wet*.017*exp(-sq(p.x/5.));
 gl_FragColor=vec4(c*(.2+.8*uDim),1.);}`;

const VEIL=`varying vec3 vL;uniform float uTime,uDim,uPulse;uniform vec3 uCool;${NOISE}${SQUARE}
void main(){vec2 p=vL.xy;
 float n=fbm3(vec2(p.x*.36-uTime*.009,p.y*.94));
 float band=exp(-sq((p.y-.3+sin(p.x*.8+uTime*.026)*.13)*1.5));
 float a=max(0.,n-.27)*band*.20*uDim*(1.+uPulse*.12);
 a*=1.-smoothstep(5.,10.,abs(p.x));
 gl_FragColor=vec4(uCool*.25*a,a);}`;

const CLOUD=`varying vec3 vL;uniform float uTime,uDim,uPulse;uniform vec3 uCool;${NOISE}${SQUARE}
void main(){vec2 p=vL.xy;
 float wave=sin(p.x*1.7-uTime*.019)*.14;
 float band=exp(-sq((p.y-2.86+wave)*7.));
 float n=fbm3(vec2(p.x*2.-uTime*.021,p.y*5.));
 float a=band*smoothstep(.25,.75,n)*.10*(1.-smoothstep(1.0,2.2,abs(p.x)))*uDim;
 gl_FragColor=vec4(uCool*.10*a,a);}`;

export class Sanctuary {
 constructor(parent){
  // Sky and paving are sized for 4:1 ultrawide and tall portrait screens.
  this.uniforms={uTime:{value:0},uDim:{value:1},uPulse:{value:0},uCool:{value:new THREE.Color(.15,.27,.33)},uWarm:{value:new THREE.Color(.8,.43,.14)}};
  this.sky=backdrop(SKY,this.uniforms,{size:[66,28],center:[0,4],z:-18,transparent:false,depthWrite:true,order:-100});
  this.ground=backdrop(GROUND,this.uniforms,{size:[50,30],center:[0,9],y:-1.71,ground:true,transparent:false,depthWrite:true,order:-90});
  this.veil=backdrop(VEIL,this.uniforms,{size:[20,4.2],center:[0,.35],z:-6.2,order:1});
  this.cloud=backdrop(CLOUD,this.uniforms,{size:[4.6,3.6],center:[0,1.6],z:-2.49,order:2});
  this.meshes=[this.sky,this.ground,this.veil,this.cloud];
  for(const m of this.meshes){m.material.toneMapped=false;parent.add(m);}
 }
 setPalette(p){
  this.uniforms.uCool.value.set(p.primary).lerp(new THREE.Color('#3d5969'),.82);
  this.uniforms.uWarm.value.set(p.lantern||'#eeb06b');
 }
 update(t,dim,pulse){this.uniforms.uTime.value=t;this.uniforms.uDim.value=dim;this.uniforms.uPulse.value=pulse;}
 debug(flags){this.veil.visible=this.cloud.visible=!flags.has('nobeams');}
}
