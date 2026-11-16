import * as THREE from 'three';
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
