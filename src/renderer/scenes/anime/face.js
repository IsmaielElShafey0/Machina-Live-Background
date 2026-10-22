import * as THREE from 'three';

// Aiko's inked features are analytic geometry in the fragment shader. They stay
// sharp in the face camera, and eyelids actually occlude both iris and sclera.
const VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const INK = /* glsl */ `
float coverage(float d) {
  float aa = max(fwidth(d), 0.00055);
  return 1.0 - smoothstep(-aa, aa, d);
}
float segment(vec2 p, vec2 a, vec2 b) {
  vec2 ab = b - a;
  return length(p - a - ab * clamp(dot(p-a, ab) / dot(ab,ab), 0.0, 1.0));
}
void paint(inout vec4 ink, vec3 col, float alpha) {
  alpha = clamp(alpha, 0.0, 1.0);
  ink.rgb = col * alpha + ink.rgb * (1.0-alpha);
  ink.a = alpha + ink.a * (1.0-alpha);
}
float ellipse(vec2 p, vec2 r) {
  return (length(p / r) - 1.0) * min(r.x, r.y);
}
`;

const EYES = /* glsl */ `
uniform vec3 uEye;
uniform vec3 uAccent;
uniform vec3 uHair;
uniform vec2 uLook;
uniform float uOpen;
uniform float uHappy;
uniform float uJoy;
uniform float uSleep;
uniform float uWake;
uniform float uDim;
uniform float uTime;
varying vec2 vUv;
${INK}

void main() {
  vec2 p = (vUv - 0.5) * vec2(1.25, 0.8);
  p.y += 0.03;
  vec4 ink = vec4(0.0);
  vec3 lash = vec3(0.033, 0.015, 0.043);
  float side = p.x < 0.0 ? -1.0 : 1.0;
  vec2 q = vec2((p.x - side * 0.30) * side, p.y + 0.015);
  float nx = q.x / 0.218;
  float arch = max(0.0, 1.0 - nx*nx);
  float tilt = nx * 0.025;
  float closedY = -0.037 + tilt - arch * 0.010;
  float joyY = 0.104 * arch - 0.038 + tilt * 0.25;
  float open = clamp(uOpen, 0.0, 1.15) * (1.0-uJoy);
  float closeY = mix(closedY, joyY, uJoy);
  float top = mix(closeY, 0.128 * pow(arch, 0.62) + tilt, open);
  float bottom = mix(closeY, -0.098 * pow(arch, 0.76) + tilt, open);
  float eyeD = max(abs(q.x)-0.218, max(q.y-top, bottom-q.y));
  float whiteMask = coverage(eyeD) * smoothstep(0.018, 0.085, open);

  // Restrained warm blush is broad pigment, never an emissive cheek sticker.
  vec2 cheek = vec2(abs(p.x)-0.435, p.y+0.235);
  float blush = exp(-dot(cheek / vec2(0.106,0.050), cheek / vec2(0.106,0.050)) * 1.6);
  paint(ink, vec3(0.66,0.18,0.26), blush * (0.05+uHappy*0.105));

  vec3 whiteCol = mix(vec3(0.52,0.43,0.57), vec3(0.86,0.79,0.76), 1.0-smoothstep(-0.035,0.115,q.y));
  float lidShade = 1.0-smoothstep(0.002,0.045,top-q.y);
  whiteCol = mix(whiteCol,vec3(0.29,0.20,0.33),lidShade*0.42);
  paint(ink, whiteCol, whiteMask);

  // Elliptical irises are shaded at the top under the lash and catch the stage
  // color below. Both highlights move with the iris, not the surrounding lid.
  vec2 ip = q - vec2(uLook.x * side * 0.036, -uLook.y*0.030 + 0.012);
  vec2 ir = vec2(0.105,0.135 + uWake*0.010);
  float radial = length(ip / ir);
  float iris = coverage((radial-1.0)*0.105) * whiteMask;
  float down = smoothstep(0.10,-0.10,ip.y);
  float theta = atan(ip.y/ir.y,ip.x/ir.x);
  float rays = (0.5+0.5*sin(theta*31.0+radial*7.0)) * smoothstep(0.30,0.65,radial) * 0.16;
  vec3 eyeCol = mix(vec3(0.039,0.020,0.103)+uEye*0.06, uEye*0.69 + uAccent*0.037, down);
  eyeCol += uEye * rays * down;
  float rim = smoothstep(0.77,0.97,radial);
  eyeCol = mix(eyeCol,vec3(0.014,0.013,0.044)+uEye*0.045,rim*0.96);
  paint(ink, eyeCol, iris);
  float ring = coverage(abs(radial-0.75)*0.105-0.0045) * iris;
  paint(ink, uEye*0.58 + uAccent*0.11, ring*0.87*down);
  float innerRing = coverage(abs(radial-0.57)*0.105-0.0024) * iris;
  paint(ink, uEye*0.35+vec3(0.066,0.021,0.14),innerRing*0.74);
  float facet = pow(max(0.0,sin(theta*13.0+0.4)),7.0);
  facet *= smoothstep(0.46,0.59,radial)*(1.0-smoothstep(0.67,0.80,radial));
  paint(ink,uEye*0.88+uAccent*0.075,facet*iris*down*0.54);
  float pupil = coverage(ellipse(ip-vec2(0.0,0.011),vec2(0.038,0.071))) * iris;
  paint(ink, vec3(0.014,0.017,0.040), pupil);
  float bottomGlint = coverage(ellipse(ip-vec2(0.0,-0.085),vec2(0.039,0.009))) * iris;
  paint(ink, uEye*0.78 + uAccent*0.15, bottomGlint*0.82);

  // Soft round catch-lights: a large one up and to the side, a small one opposite.
  float catchA = coverage(ellipse(ip - vec2(-0.034*side, 0.05), vec2(0.026, 0.03))) * iris;
  paint(ink, vec3(1.00,0.99,0.96), catchA*0.95);
  float catchB = coverage(ellipse(ip - vec2(0.035*side, -0.012), vec2(0.011, 0.012))) * iris;
  paint(ink, vec3(0.94,1.0,0.98), catchB*0.8);
  float glint = coverage(ellipse(ip-vec2(0.033*side,-0.030),vec2(0.012,0.017))) * iris;
  paint(ink, vec3(0.90,0.98,1.0),glint*0.92);
  float wakeDiamond = coverage((abs(ip.x)/0.028 + abs(ip.y+0.025)/0.052-1.0)*0.025) * iris;
  paint(ink, vec3(1.25,1.15,0.87),wakeDiamond*uWake);

  // Lash weights taper toward the nose; the outer wings give the design its
  // mature almond silhouette instead of using circular mascot eyes.
  float upperInk = coverage(abs(q.y-top)-(0.011+0.009*smoothstep(-0.6,0.85,nx))) * coverage(abs(q.x)-0.219);
  paint(ink, lash, upperInk);
  float lowerInk = coverage(abs(q.y-bottom)-0.004) * coverage(abs(q.x)-0.218);
  paint(ink, mix(lash,vec3(0.27,0.12,0.20),0.35),lowerInk*open*0.75);
  float tail = coverage(segment(q,vec2(0.182,0.024+0.037*open),vec2(0.258,0.067+0.032*open))-0.010);
  float tail2 = coverage(segment(q,vec2(0.184,0.032+0.044*open),vec2(0.230,0.106+0.025*open))-0.005);
  float tail3 = coverage(segment(q,vec2(0.147,0.065+0.040*open),vec2(0.179,0.116+0.033*open))-0.004);
  paint(ink, lash, max(tail,max(tail2,tail3))*smoothstep(0.18,0.65,open));
  float crease = coverage(abs(q.y-top-0.035)-0.0023) * coverage(abs(q.x+0.02)-0.176);
  paint(ink,vec3(0.42,0.22,0.25),crease*open*0.29);

  // Fine brows are integrated in this pass and lift subtly with her mood.
  vec2 b = vec2(q.x, p.y-0.254-uHappy*0.016+uSleep*0.009);
  float bx = b.x/0.181;
  float by = 0.014*(1.0-bx*bx) - bx*0.010;
  float brow = coverage(abs(b.y-by)-(0.0045+0.0035*(1.0-smoothstep(-0.8,1.0,bx)))) * coverage(abs(b.x)-0.182);
  paint(ink,mix(lash,uHair,0.28),brow*0.9);

  if (ink.a < 0.002) discard;
  // Standby dims pigment moderately; the stage's emissive buses dim farther.
  gl_FragColor = vec4(ink.rgb/max(ink.a,0.0001) * mix(0.54,1.0,uDim),ink.a);
}`;

const MOUTH = /* glsl */ `
uniform float uOpen;
uniform float uWide;
uniform float uRound;
uniform float uHappy;
uniform float uDim;
varying vec2 vUv;
${INK}

void main() {
  vec2 p = (vUv - 0.5) * vec2(0.7,0.5);
  float o = clamp(uOpen,0.0,1.0);
  float w = clamp(uWide,0.0,1.0);
  float r = clamp(uRound,0.0,1.0);
  float rx = (0.139 + o*0.037 + w*0.042) * (1.0-r*0.34);
  float h = 0.003 + o*(0.139-w*0.037) + r*o*0.008;
  float nx = p.x / rx;
  float arch = pow(max(0.0,1.0-nx*nx),mix(0.60,0.50,r));
  float smile = (0.005+uHappy*0.014)*(1.0-r*0.78)*nx*nx;
  // A singing mouth opens mainly downward. The upper lip remains anchored to
  // the face; round vowels purse both corners continuously, with no sprites.
  float top = 0.007 + smile + h*mix(0.40,0.82,r)*arch;
  float bottom = 0.007 + smile - h*mix(1.38,1.10,r)*arch;
  float d = max(abs(p.x)-rx,max(p.y-top,bottom-p.y));
  float mouthMask = coverage(d);
  vec4 ink = vec4(0.0);

  float lip = coverage(d-mix(0.0019,0.0055,smoothstep(0.03,0.18,o)));
  paint(ink,vec3(0.34,0.075,0.12),lip*0.93);
  float depth = smoothstep(top,bottom,p.y);
  vec3 cavity = mix(vec3(0.061,0.010,0.025),vec3(0.19,0.024,0.053),depth);
  cavity *= 0.91 + 0.09*arch;
  paint(ink,cavity,mouthMask);

  // One clean upper tooth ribbon. It is curved and recessed beneath the lip,
  // with no outlined individual teeth or unconfined floating white patch.
  float teethThickness = (0.011+o*0.020)*(1.0-r*0.82);
  float toothArch = sqrt(max(0.0,1.0-p.x*p.x/(rx*rx*0.86*0.86)));
  float teethBottom = top-teethThickness*toothArch;
  float teethD = max(abs(p.x)-rx*0.86,max(p.y-top+0.003,teethBottom-p.y));
  float teethMask = coverage(teethD)*mouthMask*smoothstep(0.045,0.20,o);
  vec3 teeth = mix(vec3(0.67,0.55,0.58),vec3(0.99,0.89,0.79),smoothstep(top,teethBottom,p.y));
  paint(ink,teeth,teethMask);

  // The tongue is round and rises from the floor of the cavity. It remains
  // clipped by the animated mouth boundary through every intermediate viseme.
  vec2 tp = p-vec2(rx*0.04,-h*mix(1.28,1.00,r)+0.008);
  vec2 tr = vec2(rx*0.69,max(0.008,h*0.51));
  float tongueD = ellipse(tp,tr);
  float tongue = coverage(tongueD)*mouthMask*smoothstep(0.12,0.38,o);
  float tongueLight = smoothstep(-0.05,0.04,tp.y);
  paint(ink,mix(vec3(0.52,0.071,0.13),vec3(0.89,0.23,0.32),tongueLight),tongue);
  float tongueCrease = coverage(segment(tp,vec2(0.001,0.0),vec2(-0.003,max(0.003,h*0.18)))-0.0019);
  paint(ink,vec3(0.57,0.11,0.20),tongueCrease*tongue*0.45);

  // At rest the cavity collapses to a delicate upward-cornered smile. The
  // lower-lip light is pigment, subtle enough to retain the anime ink style.
  float closed = 1.0-smoothstep(0.01,0.11,o);
  float smileY = 0.007+(0.005+uHappy*0.014)*nx*nx;
  float smileLine = coverage(abs(p.y-smileY)-0.0028)*coverage(abs(p.x)-rx);
  paint(ink,vec3(0.26,0.047,0.085),smileLine*closed);
  float lowerLip = coverage(abs(p.y-(bottom-0.014))-0.0025)*coverage(abs(p.x)-rx*0.48);
  paint(ink,vec3(0.97,0.59,0.56),lowerLip*(0.21+o*0.11));

  if (ink.a < 0.002) discard;
  gl_FragColor=vec4(ink.rgb/max(ink.a,0.0001)*mix(0.54,1.0,uDim),ink.a);
}`;

function featureMaterial(fragmentShader, uniforms) {
  return new THREE.ShaderMaterial({
    vertexShader: VERT, fragmentShader, uniforms,
    transparent: true, depthWrite: false, toneMapped: false,
    side: THREE.DoubleSide,
  });
}

export class IdolFace {
  constructor() {
    this.group = new THREE.Group();
    this.eyes = featureMaterial(EYES, {
      uEye: { value: new THREE.Color('#50d6e2') },
      uAccent: { value: new THREE.Color('#fff0bd') },
      uHair: { value: new THREE.Color('#303757') },
      uLook: { value: new THREE.Vector2() },
      uOpen: { value: 1 }, uHappy: { value: 0 }, uJoy: { value: 0 },
      uSleep: { value: 0 }, uWake: { value: 0 }, uDim: { value: 1 }, uTime: { value: 0 },
    });
    this.mouth = featureMaterial(MOUTH, {
      uOpen: { value: 0 }, uWide: { value: 0 }, uRound: { value: 0 },
      uHappy: { value: 0 }, uDim: { value: 1 },
    });
    this.eyeMesh = new THREE.Mesh(new THREE.PlaneGeometry(1.25,0.8),this.eyes);
    this.eyeMesh.position.set(0,0.03,0.045);
    this.mouthMesh = new THREE.Mesh(new THREE.PlaneGeometry(0.7,0.5),this.mouth);
    this.mouthMesh.position.set(0,-0.48,0.05);
    this.eyeMesh.renderOrder = 0;
    this.mouthMesh.renderOrder = 0;
    this.group.add(this.eyeMesh,this.mouthMesh);
    this._joy = 0;
  }

  setPalette(p) {
    this.eyes.uniforms.uEye.value.set(p.eye || p.secondary);
    this.eyes.uniforms.uAccent.value.set(p.accent);
    this.eyes.uniforms.uHair.value.set(p.hair || '#303757');
  }

  update(dt,t,audio,perf) {
    const e=this.eyes.uniforms;
    const m=this.mouth.uniforms;
    // A held ^ ^ smile is an acting accent at the end of every other phrase;
    // the detailed irises remain visible during most of the performance.
    const phrase = Math.sin(t*1.37+0.6);
    const joyful = perf.happy > 0.72 && phrase > 0.73 ? (perf.happy-0.72)/0.12 : 0;
    this._joy += (Math.min(1,joyful)-this._joy)*(1-Math.exp(-dt*14));
    e.uJoy.value=this._joy*(1-perf.sleep)*(1-perf.wake);
    e.uHappy.value=perf.happy;
    e.uOpen.value=perf.eyeOpen*(1-Math.max(0,(perf.sleep-0.65)/0.35));
    e.uSleep.value=perf.sleep;
    e.uWake.value=perf.wake;
    e.uDim.value=perf.dim;
    e.uTime.value=t;
    e.uLook.value.set(perf.look.x,perf.look.y);
    m.uOpen.value=perf.mouth.open;
    m.uWide.value=perf.mouth.wide;
    m.uRound.value=perf.mouth.round;
    m.uHappy.value=perf.happy;
    m.uDim.value=perf.dim;
  }
}
