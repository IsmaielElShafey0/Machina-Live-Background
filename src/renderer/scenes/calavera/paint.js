import * as THREE from 'three';

// Hand-drawn, resolution-independent sugar icing. Coordinates match the sculpt.
export function facePaint() {
  const canvas = document.createElement('canvas');
  canvas.width = 1024; canvas.height = 1228;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace; texture.anisotropy = 8;
  const glowCanvas=document.createElement('canvas');glowCanvas.width=1024;glowCanvas.height=1228;
  const glowTexture=new THREE.CanvasTexture(glowCanvas);glowTexture.colorSpace=THREE.SRGBColorSpace;
  const g = canvas.getContext('2d');
  const dot = (x,y,r,c) => { g.fillStyle=c; g.beginPath();g.arc(x,y,r,0,Math.PI*2);g.fill(); };
  const ellipse=(x,y,rx,ry,a,c)=>{g.fillStyle=c;g.beginPath();g.ellipse(x,y,rx,ry,a,0,Math.PI*2);g.fill();};
  const stroke=(pts,c,w=.013)=>{g.strokeStyle=c;g.lineWidth=w;g.beginPath();pts(g);g.stroke();};
  return { texture, glowTexture, update(p) {
    g.setTransform(1,0,0,1,0,0);g.fillStyle='#f3e7cf';g.fillRect(0,0,1024,1228);
    g.setTransform(512,0,0,-512,512,716.8);g.lineCap='round';g.lineJoin='round';
    const gold=p.primary, rose=p.secondary, teal=p.accent, ink='#2d143d';
    for(const s of [-1,1]) {
      const cx=s*.39,cy=.35;
      for(let i=0;i<16;i++) {
        const a=i*Math.PI*2/16;
        const x=cx+Math.cos(a)*.313,y=cy+Math.sin(a)*.326;
        ellipse(x,y,.049,.095,a-Math.PI/2,i%2?rose:gold);
        ellipse(x,y,.020,.059,a-Math.PI/2,i%2?gold:rose);
        dot(cx+Math.cos(a)*.389,cy+Math.sin(a)*.409,.0105,teal);
      }
      stroke(q=>q.ellipse(cx,cy,.288,.308,0,0,Math.PI*2),ink,.025);
      stroke(q=>q.ellipse(cx,cy,.305,.321,0,0,Math.PI*2),teal,.008);
      // Mirrored cheek arabesques, lashes and pearl drops.
      stroke(q=>{q.moveTo(s*.51,-.14);q.bezierCurveTo(s*.83,-.30,s*.87,.09,s*.65,.025);q.bezierCurveTo(s*.54,-.02,s*.64,-.16,s*.71,-.1);},rose,.025);
      stroke(q=>{q.moveTo(s*.50,-.17);q.bezierCurveTo(s*.64,-.27,s*.80,-.15,s*.78,-.03);},gold,.009);
      for(let i=0;i<7;i++)dot(s*(.50+i*.037),-.22+Math.sin(i*.45)*.064,.010+(i%2)*.002,ink);
      for(let i=0;i<5;i++){
        const x=s*(.37+i*.061),y=.755-i*.024;
        stroke(q=>{q.moveTo(x,y);q.quadraticCurveTo(x+s*.055,y+.06,x+s*.025,y+.13);},ink,.015);
      }
      stroke(q=>{q.moveTo(s*.10,.69);q.bezierCurveTo(s*.21,1.01,s*.53,1.02,s*.5,.86);q.bezierCurveTo(s*.47,.76,s*.36,.85,s*.42,.89);},rose,.02);
      for(let i=0;i<12;i++){const a=i*.22;dot(s*(.28+.25*Math.cos(a)),.89+.15*Math.sin(a),.009,teal);}
      stroke(q=>{q.moveTo(s*.08,-.23);q.quadraticCurveTo(s*.29,-.18,s*.43,-.27);},ink,.009);
    }
    // A small forehead blossom and teardrop crown of dots.
    for(let i=0;i<8;i++){const a=i*Math.PI/4;ellipse(Math.sin(a)*.115,.83+Math.cos(a)*.115,.035,.085,-a,i%2?teal:rose);}
    dot(0,.83,.045,gold);dot(0,.83,.016,ink);
    for(let i=0;i<6;i++){dot(0,1.035+i*.027,.015-i*.0015,i%2?rose:teal);}
    const pixels=g.getImageData(0,0,1024,1228);
    for(let i=0;i<pixels.data.length;i+=4){const d=pixels.data;if(Math.abs(d[i]-243)+Math.abs(d[i+1]-231)+Math.abs(d[i+2]-207)<55){d[i]=d[i+1]=d[i+2]=0;}}
    glowCanvas.getContext('2d').putImageData(pixels,0,0);glowTexture.needsUpdate=true;texture.needsUpdate=true;
  }};
}

export function clothWeave() {
  const c=document.createElement('canvas');c.width=c.height=128;
  const g=c.getContext('2d');g.fillStyle='#808080';g.fillRect(0,0,128,128);
  for(let i=0;i<128;i+=4){g.fillStyle=i%8?'#707070':'#949494';g.fillRect(i,0,1,128);g.fillRect(0,i,128,1);}
  const t=new THREE.CanvasTexture(c);t.wrapS=t.wrapT=THREE.RepeatWrapping;t.repeat.set(8,8);return t;
}
