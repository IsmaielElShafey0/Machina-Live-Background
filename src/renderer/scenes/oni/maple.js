import * as THREE from 'three';

// Neutral albedo lets the canopy's existing red/amber instance colors do the tinting.
// Seven uneven, sharply separated lobes keep the silhouette recognisably momiji.
export function mapleTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 512;
  const ctx = canvas.getContext('2d');
  ctx.scale(2, 2);
  const root = [130, 164];
  const tips = [[41,184],[13,127],[43,58],[124,11],[191,43],[242,107],[224,177]];
  const valleys = [[121,177],[77,151],[77,124],[98,108],[145,102],[172,115],[181,145],[139,181]];

  // Slightly bowed shoulders and irregular small teeth avoid a geometric star cutout.
  const edge = (from, to, phase) => {
    const dx = to[0] - from[0], dy = to[1] - from[1];
    const length = Math.hypot(dx, dy), nx = dy / length, ny = -dx / length;
    const steps = Math.max(10, Math.round(length / 3.8));
    for (let j = 1; j <= steps; j++) {
      const t = j / steps, taper = Math.sin(Math.PI * t);
      const tooth = j % 2 ? 1.3 + .75 * Math.sin(j * 2.1 + phase) : -.25;
      const shoulder = taper * (3.7 + length * .025 + tooth);
      ctx.lineTo(from[0] + dx * t + nx * shoulder, from[1] + dy * t + ny * shoulder);
    }
  };
  ctx.beginPath();
  ctx.moveTo(...valleys[0]);
  tips.forEach((tip, i) => {
    edge(valleys[i], tip, i * 1.7);
    edge(tip, valleys[i + 1], i * 1.7 + .8);
  });
  ctx.quadraticCurveTo(131, 190, ...valleys[0]);
  ctx.closePath();
  const leaf = ctx.createLinearGradient(70, 25, 166, 199);
  leaf.addColorStop(0, '#fffaf0');
  leaf.addColorStop(.46, '#e9e3d8');
  leaf.addColorStop(1, '#b5b0a5');
  ctx.fillStyle = leaf;
  ctx.fill();
  ctx.save();
  ctx.clip();

  tips.forEach((tip, i) => {
    const dx = tip[0] - root[0], dy = tip[1] - root[1];
    const length = Math.hypot(dx, dy), nx = -dy / length, ny = dx / length;
    const fold = ctx.createLinearGradient(root[0] - nx * 12, root[1] - ny * 12,
      root[0] + nx * 12, root[1] + ny * 12);
    fold.addColorStop(0, 'rgba(74,69,59,0)');
    fold.addColorStop(.45, 'rgba(74,69,59,.10)');
    fold.addColorStop(.51, 'rgba(255,253,239,.13)');
    fold.addColorStop(1, 'rgba(255,253,239,0)');
    ctx.fillStyle = fold;
    ctx.beginPath();
    ctx.moveTo(root[0] - nx * 20, root[1] - ny * 20);
    ctx.lineTo(...tip);
    ctx.lineTo(root[0] + nx * 20, root[1] + ny * 20);
    ctx.closePath();
    ctx.fill();

    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(97,88,70,.40)';
    ctx.lineWidth = i === 3 ? 1.05 : .78;
    ctx.beginPath();
    ctx.moveTo(...root);
    ctx.quadraticCurveTo(root[0] + dx * .53 + nx * 1.9,
      root[1] + dy * .53 + ny * 1.9, tip[0], tip[1]);
    ctx.stroke();
    // Forward-swept secondary veins remain fine enough to disappear into a dark mass.
    ctx.lineWidth = .4;
    ctx.strokeStyle = 'rgba(109,100,82,.28)';
    for (let k = 1; k <= 5; k++) {
      const t = .24 + k * .105;
      for (const side of [-1, 1]) {
        const width = (1 - t) * (i === 3 ? 22 : 17);
        const x = root[0] + dx * t, y = root[1] + dy * t;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.quadraticCurveTo(x + dx * .065 + nx * width * side * .65,
          y + dy * .065 + ny * width * side * .65,
          x + dx * .13 + nx * width * side, y + dy * .13 + ny * width * side);
        ctx.stroke();
      }
    }
  });
  // Deterministic mottling softens the albedo without punching holes in the canopy.
  let state = 877;
  const random = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 4294967296; };
  for (let i = 0; i < 1250; i++) {
    ctx.fillStyle = i % 2 ? 'rgba(88,79,64,.035)' : 'rgba(255,253,242,.055)';
    ctx.fillRect(random() * 256, random() * 210, .5 + random() * 1.2, .4 + random() * .8);
  }
  ctx.restore();
  ctx.strokeStyle = '#c1b9a6';
  ctx.lineCap = 'round';
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.moveTo(130, 165);
  ctx.bezierCurveTo(131, 189, 145, 216, 139, 243);
  ctx.stroke();
  const texture = new THREE.CanvasTexture(canvas);
  texture.name = 'oni-maple';
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

// Matches world.js PETAL_VERT: lifetime already contains the standby dim multiplier.
// Pointed, unequal lobes and a seed-dependent torn corner replace round flower dots.
export const PETAL_FRAG = `
varying float vSeed;varying float vLife;varying float vTime;varying vec3 vColor;
float blade(vec2 p,vec2 tip,float width){
  float len=length(tip);vec2 axis=tip/len;
  float along=dot(p,axis),across=abs(dot(p,vec2(-axis.y,axis.x)));
  return max(-along,max(along-len,(across-width*(1.0-along/len))*.85));
}
void main(){
  vec2 q=gl_PointCoord-.5;float a=vSeed*31.4+vTime*(.28+vSeed*.36);
  q=mat2(cos(a),-sin(a),sin(a),cos(a))*q;
  float flutter=sin(vTime*.9+vSeed*90.0);
  q.x*=1.0+abs(flutter)*1.2;
  q.y+=q.x*q.x*sin(vTime*1.37+vSeed*21.0)*.65;
  vec2 p=q-vec2(0.0,-.08);
  float d=blade(p,vec2(.025,.49),.105);
  d=min(d,blade(p,vec2(-.245,.365),.115));
  d=min(d,blade(p,vec2(.295,.325),.107));
  d=min(d,blade(p,vec2(-.435,.14),.105));
  d=min(d,blade(p,vec2(.415,.12),.12));
  d=min(d,blade(p,vec2(-.30,-.105),.078));
  d=min(d,blade(p,vec2(.305,-.14),.065));
  d=min(d,length(p*vec2(.88,1.0))-.075);
  // A broken lower lobe varies by seed while leaving the long crown intact.
  float tear=length((p-vec2(.30,-.10))*vec2(1.0,1.45))-(.026+vSeed*.065);
  d=max(d,-tear);
  vec2 stem=q-vec2(.005,-.225);
  float stalk=max(abs(stem.x+stem.y*.11)-.009,abs(stem.y)-.135);
  d=min(d,stalk);
  float alpha=(1.0-smoothstep(-.012,.014,d))*vLife;
  if(alpha<.008)discard;
  float vein=exp(-abs(p.x-p.y*.051)*170.0)*smoothstep(-.10,.02,p.y);
  float fold=.5+.5*sin(q.x*13.0+flutter*1.8);
  gl_FragColor=vec4(vColor*(.69+fold*.18+vein*.15),alpha*.9);
}`;
