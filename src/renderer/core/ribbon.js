import * as THREE from 'three';
import { KICK_GLSL } from './glow.js';

// Lines with a real width. GL lines are one pixel wide at every resolution, so they vanish at 4K and
// shimmer when scaled; a ribbon is a camera-facing strip expanded in the vertex shader, with
// anti-aliased edges, optional dashes that flow along it and a kick flash that travels down it.
//
//   const wires = ribbon([[a, b, c], [d, e]], { width: 0.012, color: 0x66ddff, intensity: 2 });
//   group.add(wires);
//   wires.material.uniforms.uTime.value = t;                 // only for dashes
//   wires.material.uniforms.uColor.value.copy(palette.primary);
//
// width is in the ribbon's local units (it shrinks with distance like any object); pixels is a
// constant on-screen width, given for a 1080-px-high frame and scaled with the frame; minPixels
// keeps a far ribbon from thinning below a visible stroke (it fades instead). The widest wins.

const VERT = /* glsl */ `
attribute vec3 aPrev, aNext;
attribute vec4 aLine;    // side (-1 | 1), distance along the polyline, the same as 0..1, width scale
uniform vec2 uResolution;
uniform vec4 uKick;
uniform float uWidth, uPixels, uMinPixels, uFlash, uKickDelay, uDecay;
varying vec3 vColor;
varying vec4 vLine;      // across (px), half width (px), along, coverage of a sub-pixel stroke
varying float vFlash;
${KICK_GLSL}
// Screen direction (in pixels) of a clip-space step d taken from c: valid even when the far end
// of the step lies behind the camera.
vec2 screenDir(vec4 c, vec4 d) {
  vec2 s = (d.xy * c.w - c.xy * d.w) * uResolution;
  float l = length(s);
  return l > 1e-9 ? s / l : vec2(0.0);
}
void main() {
  mat4 mvp = projectionMatrix * modelViewMatrix;
  vec4 c = mvp * vec4(position, 1.0);
  vec2 t1 = screenDir(c, c - mvp * vec4(aPrev, 1.0)), t2 = screenDir(c, mvp * vec4(aNext, 1.0) - c);
  vec2 tangent = t1 + t2;
  float tl = length(tangent);
  tangent = tl > 1e-4 ? tangent / tl : (dot(t1, t1) > 0.0 ? t1 : vec2(1.0, 0.0));
  // Mitre the joint so the stroke keeps its width through a bend (capped at sharp corners).
  float mitre = 1.0 / max(dot(tangent, dot(t1, t1) > 0.0 ? t1 : tangent), 0.4);
  float px = max(uWidth * aLine.w * projectionMatrix[1][1] * uResolution.y * 0.5 / max(c.w, 1e-4), uPixels * aLine.w * uResolution.y / 1080.0);
  float width = max(px, uMinPixels);
  float half_ = width * 0.5 + 1.0;                  // one pixel of feather for the edge
  vec2 offset = vec2(-tangent.y, tangent.x) * aLine.x * half_ * mitre;
  c.xy += offset / (uResolution * 0.5) * c.w;
  gl_Position = c;
  // A stroke asked to be thinner than minPixels keeps its energy: it dims instead of aliasing.
  vLine = vec4(aLine.x * half_, width * 0.5, aLine.y, uMinPixels > 0.0 ? clamp(px / uMinPixels, 0.0, 1.0) : 1.0);
  vFlash = uFlash * kickFlash(uKick, aLine.z * uKickDelay, uDecay);
  vColor = vec3(1.0);
#ifdef USE_COLOR
  vColor = color;
#endif
}`;

const FRAG = /* glsl */ `
uniform vec3 uColor;
uniform vec4 uDash;      // period, lit share (0..1), speed (units / s), edge softness (0..1)
uniform float uIntensity, uOpacity, uTime, uSoft;
varying vec3 vColor;
varying vec4 vLine;
varying float vFlash;
void main() {
  float across = abs(vLine.x);
  float a = clamp(vLine.y + 0.5 - across, 0.0, 1.0) * vLine.w;
  // Soft profile: brightest down the middle, fading to the edge (a glowing filament).
  float mid = clamp(1.0 - across / max(vLine.y, 0.5), 0.0, 1.0);
  a *= mix(1.0, mid * mid * (3.0 - 2.0 * mid), uSoft);
  if (uDash.x > 0.0) {
    float ph = fract((vLine.z - uTime * uDash.z) / uDash.x), e = max(uDash.w * uDash.y * 0.5, 1e-3);
    a *= smoothstep(0.0, e, ph) * (1.0 - smoothstep(uDash.y - e, uDash.y, ph));
  }
  gl_FragColor = vec4(vColor * uColor * (uIntensity + vFlash), a * uOpacity);
}`;

const toVec = (p, out) => (p.isVector3 ? out.copy(p) : out.fromArray(p));

// lines: one polyline ([p0, p1, …] of Vector3 or [x, y, z]) or an array of them. Options:
//   colors  one colour per polyline (Color | hex | CSS string), or (lineIndex, u) => colour
//   taper   [start, end] width scale along each polyline (default [1, 1]), or (u, lineIndex) => scale
//   closed  join each polyline's last point back to its first
export function ribbonGeometry(lines, { colors = null, taper = null, closed = false } = {}) {
  const first = lines[0];
  if (first && (first.isVector3 || typeof first[0] === 'number')) lines = [lines];
  let count = 0, quads = 0;
  for (const l of lines) {
    if (l.length < 2) continue;
    const n = l.length + (closed ? 1 : 0);
    count += n * 2; quads += n - 1;
  }
  const pos = new Float32Array(count * 3), prev = new Float32Array(count * 3), next = new Float32Array(count * 3);
  const line = new Float32Array(count * 4), col = colors ? new Float32Array(count * 3) : null;
  const index = count > 65535 ? new Uint32Array(quads * 6) : new Uint16Array(quads * 6);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), tint = new THREE.Color();
  let v = 0, ii = 0;
  lines.forEach((l, li) => {
    if (l.length < 2) return;
    const m = l.length, n = m + (closed ? 1 : 0);
    const at = (i, out) => toVec(l[closed ? ((i % m) + m) % m : Math.min(m - 1, Math.max(0, i))], out);
    let total = 0;
    for (let i = 1; i < n; i++) total += at(i, a).distanceTo(at(i - 1, b));
    let along = 0;
    for (let i = 0; i < n; i++) {
      at(i, a); at(i - 1, b); at(i + 1, c);
      if (i > 0) along += a.distanceTo(b);
      // Open ends continue straight on, so the end cap is square to the stroke.
      if (!closed && i === 0) b.copy(a).multiplyScalar(2).sub(c);
      if (!closed && i === n - 1) c.copy(a).multiplyScalar(2).sub(b);
      const u = total > 0 ? along / total : 0;
      const scale = typeof taper === 'function' ? taper(u, li) : taper ? taper[0] + (taper[1] - taper[0]) * u : 1;
      if (col) {
        const spec = typeof colors === 'function' ? colors(li, u) : Array.isArray(colors) ? colors[li % colors.length] : colors;
        if (spec && spec.isColor) tint.copy(spec); else tint.set(spec);
      }
      for (let side = -1; side <= 1; side += 2, v++) {
        a.toArray(pos, v * 3); b.toArray(prev, v * 3); c.toArray(next, v * 3);
        line[v * 4] = side; line[v * 4 + 1] = along; line[v * 4 + 2] = u; line[v * 4 + 3] = scale;
        if (col) tint.toArray(col, v * 3);
      }
      if (i > 0) {
        const o = v - 4;
        index.set([o, o + 1, o + 2, o + 2, o + 1, o + 3], ii); ii += 6;
      }
    }
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aPrev', new THREE.BufferAttribute(prev, 3));
  geo.setAttribute('aNext', new THREE.BufferAttribute(next, 3));
  geo.setAttribute('aLine', new THREE.BufferAttribute(line, 4));
  if (col) geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setIndex(new THREE.BufferAttribute(index, 1));
  geo.computeBoundingSphere();
  return geo;
}

// Options (each also a uniform to animate: uWidth, uPixels, uMinPixels, uColor, uIntensity, uOpacity,
// uSoft, uDash, uTime, uFlash, uKickDelay, uDecay, uKick):
//   width 0.02 | pixels 0 | minPixels 1.25   stroke width (see the top of this file)
//   color, intensity 1, opacity 1            colour × intensity is HDR: above ~1.1 it blooms
//   soft 0..1                                0 = flat stroke, 1 = glowing filament profile
//   dash { period, duty 0.5, speed 0, soft 0.3 }   period in local units; speed flows along the line
//   kick, flash 0, kickDelay 0, decay 4      a KickEnvelope; flash adds to intensity on each kick and
//                                            reaches the far end of every polyline kickDelay s later
//   additive true, depthTest true, vertexColors false
export function ribbonMaterial({
  width = 0.02, pixels = 0, minPixels = 1.25, color = 0xffffff, intensity = 1, opacity = 1, soft = 0,
  dash = null, kick = null, flash = 0, kickDelay = 0, decay = 4, additive = true, depthTest = true, vertexColors = false,
} = {}) {
  return new THREE.ShaderMaterial({
    vertexShader: VERT, fragmentShader: FRAG, vertexColors,
    transparent: true, depthWrite: false, depthTest, fog: false, side: THREE.DoubleSide,
    blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    uniforms: {
      uResolution: { value: new THREE.Vector2(1920, 1080) },
      uWidth: { value: width }, uPixels: { value: pixels }, uMinPixels: { value: minPixels },
      uColor: { value: new THREE.Color(color) }, uIntensity: { value: intensity }, uOpacity: { value: opacity },
      uSoft: { value: soft }, uTime: { value: 0 },
      uDash: { value: new THREE.Vector4(dash?.period ?? 0, dash?.duty ?? 0.5, dash?.speed ?? 0, dash?.soft ?? 0.3) },
      uKick: kick ? kick.uniform : { value: new THREE.Vector4(99, 0, 99, 0) },
      uFlash: { value: flash }, uKickDelay: { value: kickDelay }, uDecay: { value: decay },
    },
  });
}

const trackResolution = (renderer, _scene, _camera, _geometry, material) => {
  const target = renderer.getRenderTarget(), res = material.uniforms.uResolution.value;
  if (target) res.set(target.width, target.height); else renderer.getDrawingBufferSize(res);
};

// A ready mesh: ribbonGeometry + ribbonMaterial (pass an existing ribbonMaterial as options.material
// to share one between meshes). It follows the render resolution by itself.
export function ribbon(lines, options = {}) {
  const mesh = new THREE.Mesh(ribbonGeometry(lines, options), options.material || ribbonMaterial({ ...options, vertexColors: !!options.colors }));
  mesh.onBeforeRender = trackResolution;
  mesh.userData.noShadow = true;
  mesh.userData.noMerge = true;   // aPrev / aNext are positions too: mergeStatic must leave it alone
  if (options.renderOrder !== undefined) mesh.renderOrder = options.renderOrder;
  return mesh;
}
