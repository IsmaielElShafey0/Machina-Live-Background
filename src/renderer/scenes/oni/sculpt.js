import * as THREE from 'three';
import { TessellateModifier } from 'three/addons/modifiers/TessellateModifier.js';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

export function mesh(parent, geometry, material, position = [0,0,0], scale = [1,1,1], rotation = [0,0,0]) {
  const m = new THREE.Mesh(geometry, material);
  m.position.set(...position); m.scale.set(...scale); m.rotation.set(...rotation); parent.add(m); return m;
}

export function stroke(parent, points, material, radius = .012, segments = 32) {
  return mesh(parent, new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points.map(p => new THREE.Vector3(...p))), segments, radius, 6, false), material);
}

// Variable-radius swept sculpture. A transported frame avoids seams at curled horn tips.
export function hornGeometry(points, radius, steps = 40, sides = 12) {
  const curve = new THREE.CatmullRomCurve3(points.map(p => new THREE.Vector3(...p)));
  const frames = curve.computeFrenetFrames(steps, false), pos = [], uv = [], ids = [];
  for (let i=0;i<=steps;i++) {
    const u=i/steps, p=curve.getPointAt(u), r=radius*Math.pow(1-u,.78)+.001;
    for(let j=0;j<=sides;j++) {
      const a=j/sides*Math.PI*2, n=frames.normals[i], b=frames.binormals[i];
      pos.push(p.x+r*(Math.cos(a)*n.x+Math.sin(a)*b.x),p.y+r*(Math.cos(a)*n.y+Math.sin(a)*b.y),p.z+r*(Math.cos(a)*n.z+Math.sin(a)*b.z));
      uv.push(j/sides,u);
      if(i<steps&&j<sides){const k=i*(sides+1)+j;ids.push(k,k+sides+1,k+1,k+1,k+sides+1,k+sides+2);}
    }
  }
  const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));g.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));g.setIndex(ids);g.computeVertexNormals();return g;
}

export function shape(points) {
  const s=new THREE.Shape();s.moveTo(...points[0]);
  for(let i=1;i<points.length;i++)s.lineTo(...points[i]);s.closePath();return s;
}

export function curvedMaskGeometry(outline, holes = []) {
  const s=shape(outline); for(const h of holes)s.holes.push(new THREE.Path(h.map(p=>new THREE.Vector2(...p))));
  const raw=new THREE.ExtrudeGeometry(s,{depth:.095,bevelEnabled:true,bevelSize:.035,bevelThickness:.035,bevelSegments:3,curveSegments:24});
  const g=new TessellateModifier(.12,5).modify(raw);raw.dispose();
  const p=g.attributes.position;
  for(let i=0;i<p.count;i++) {
    const x=p.getX(i), y=p.getY(i);
    const cheek=.045*Math.exp(-Math.pow((Math.abs(x)-.47)/.17,2)-Math.pow((y-.06)/.16,2));
    p.setZ(i,p.getZ(i)+.54+.17*Math.max(0,1-x*x/0.59)+.035*Math.cos(y*5)+cheek);
  }
  g.deleteAttribute('normal');const smooth=mergeVertices(g,.0001);g.dispose();smooth.computeVertexNormals();return smooth;
}
