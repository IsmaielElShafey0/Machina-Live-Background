import * as THREE from 'three';

// Procedural backdrop layers: big planes whose fragment shaders paint scenery (skies, cities,
// cliffs, ruins, ground) in world units. They stay crisp at any resolution and cost one draw
// call each. Shaders receive `vL`, the plane-local position (equal to world xy/xz at rest, so
// moving the mesh for parallax moves the painting with it).
//
//   const sky = backdrop(SKY_FRAG, { uTime: { value: 0 } }, { size: [90, 34], center: [0, 2], z: -45, order: -100 });
//   const ground = backdrop(GROUND_FRAG, uniforms, { size: [60, 34], center: [0, 14], y: -2.5, ground: true });
// Ground planes lie in xz with vL.xy = (x, -z): center [0, 14] spans z around -14.

export const NOISE = /* glsl */ `
float h11(float p){ p = fract(p * .1031); p *= p + 33.33; p *= p + p; return fract(p); }
float h21(vec2 p){ vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y); }
float fbm(vec2 p){ float v = 0., a = .5; for (int i = 0; i < 5; i++) { v += a * vnoise(p); p = p * 2.03 + vec2(1.7, 9.2); a *= .5; } return v; }
float fbm3(vec2 p){ float v = 0., a = .5; for (int i = 0; i < 3; i++) { v += a * vnoise(p); p = p * 2.03 + vec2(1.7, 9.2); a *= .5; } return v; }
// Distance to the nearest edge of a 2D cell grid (F2 - F1), for cracks and cobbles.
float cellEdge(vec2 x){
  vec2 p = floor(x), f = fract(x); float d1 = 8., d2 = 8.;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec2 b = vec2(float(i), float(j)), r = b - f + vec2(h21(p + b), h21(p + b + 17.3)) * .9;
    float d = dot(r, r); if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d;
  }
  return sqrt(d2) - sqrt(d1);
}
`;

const VERT = /* glsl */ `
varying vec3 vL;
void main(){ vL = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

export function backdrop(fragmentShader, uniforms, { size, center = [0, 0], z = 0, y = 0, ground = false, order = 0, transparent = true, depthWrite = false, blending } = {}) {
  const material = new THREE.ShaderMaterial({
    vertexShader: VERT, fragmentShader, uniforms, transparent, depthWrite, premultipliedAlpha: transparent,
    ...(blending ? { blending } : {}),
  });
  const geo = new THREE.PlaneGeometry(size[0], size[1]);
  geo.translate(center[0], center[1], 0);
  const mesh = new THREE.Mesh(geo, material);
  if (ground) { mesh.rotation.x = -Math.PI / 2; mesh.position.y = y; }
  else mesh.position.z = z;
  mesh.renderOrder = order; mesh.frustumCulled = false;
  return mesh;
}

// JavaScript twins of the GLSL noise above, for placing things on procedural terrain
// (e.g. an object resting on a shader-drawn ridge) without evaluating it per pixel.
const fract = (x) => x - Math.floor(x);
export function h21(x, y) {
  let a = fract(x * 0.1031), b = fract(y * 0.1031), c = fract(x * 0.1031);
  const d = a * (b + 33.33) + b * (c + 33.33) + c * (a + 33.33);
  a += d; b += d; c += d;
  return fract((a + b) * c);
}
export function vnoise(x, y) {
  const ix = Math.floor(x), iy = Math.floor(y);
  let fx = x - ix, fy = y - iy;
  fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy);
  const a = h21(ix, iy), b = h21(ix + 1, iy), c = h21(ix, iy + 1), d = h21(ix + 1, iy + 1);
  return (a + (b - a) * fx) + ((c + (d - c) * fx) - (a + (b - a) * fx)) * fy;
}
export function fbm(x, y, octaves = 5) {
  let v = 0, a = 0.5;
  for (let i = 0; i < octaves; i++) { v += a * vnoise(x, y); x = x * 2.03 + 1.7; y = y * 2.03 + 9.2; a *= 0.5; }
  return v;
}
