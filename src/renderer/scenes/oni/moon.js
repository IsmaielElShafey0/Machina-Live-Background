import * as THREE from 'three';

const TAU = Math.PI * 2;
const clamp = x => Math.max(0, Math.min(1, x));
const smooth = x => { x = clamp(x); return x * x * (3 - 2 * x); };

function sequence(seed) {
  let state = seed >>> 0;
  return () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296);
}

function noiseGrid(cells, random) {
  const stride = cells + 1, values = new Float32Array(stride * stride);
  for (let i = 0; i < values.length; i++) values[i] = random();
  return (x, y) => {
    const px = clamp(x) * (cells - .00001), py = clamp(y) * (cells - .00001);
    const ix = Math.floor(px), iy = Math.floor(py), fx = smooth(px - ix), fy = smooth(py - iy);
    const k = iy * stride + ix;
    return (values[k] * (1 - fx) + values[k + 1] * fx) * (1 - fy)
      + (values[k + stride] * (1 - fx) + values[k + stride + 1] * fx) * fy;
  };
}

// A deliberately composed near-side geography. Joined basins make broad, quiet seas;
// the mostly unbroken southern highlands keep this from reading as mottled noise.
const SEAS = [
  [-.47, -.24, .30, .40, -.35], [-.27, -.49, .30, .21, -.12],
  [-.53, .10, .21, .26, -.33], [-.23, -.12, .20, .20, .24],
  [.14, -.33, .22, .21, -.36], [.35, -.07, .24, .20, .24],
  [.55, -.02, .13, .26, -.18], [.21, .13, .15, .16, -.1],
  [.72, -.31, .12, .16, .05], [-.17, .29, .13, .15, .15],
].map(([x, y, rx, ry, angle]) => ({ x, y, rx, ry, c: Math.cos(angle), s: Math.sin(angle) }));

/** Procedural lunar albedo for CircleGeometry UVs; generated once, no animation cost. */
export function moonTexture() {
  const size = 512, radius = size / 2, random = sequence(163);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  const broad = noiseGrid(7, random), coast = noiseGrid(22, random);
  const terrain = noiseGrid(57, random), grain = noiseGrid(149, random);
  const albedo = new Float32Array(size * size), seas = new Float32Array(size * size);

  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = (x + .5) / size, v = (y + .5) / size;
    const px = u * 2 - 1, py = v * 2 - 1, i = y * size + x;
    const large = broad(u, v), middle = coast(u, v);
    const wx = px + (large - .5) * .20 + (middle - .5) * .055;
    const wy = py + (broad(v, 1 - u) - .5) * .18 + (middle - .5) * .055;
    let distance = 10;
    for (const sea of SEAS) {
      const dx = wx - sea.x, dy = wy - sea.y;
      const ax = (dx * sea.c + dy * sea.s) / sea.rx;
      const ay = (dy * sea.c - dx * sea.s) / sea.ry;
      distance = Math.min(distance, Math.sqrt(ax * ax + ay * ay));
    }
    const detail = terrain(u, v);
    const maria = smooth((1.12 - distance + (middle - .5) * .55 + (detail - .5) * .1) / .36);
    seas[i] = maria;
    const z = Math.sqrt(Math.max(0, 1 - px * px - py * py));
    const highland = (detail - .5) * (10 - maria * 5);
    albedo[i] = 199 - maria * (24 + large * 22 + middle * 9) + highland
      + (grain(u, v) - .5) * 4.5 + (random() - .5) * 2
      - 29 * Math.pow(1 - z, 1.7) + (z - px * .18 - py * .12) * 4;
  }

  // Craters are shaded relief, not opaque circles. Their radial axis shortens toward
  // the limb, while the north-west lighting remains consistent across the whole disk.
  const crater = (cx, cy, r, strength = 1, rays = false) => {
    const rr = Math.hypot(cx, cy), z = Math.sqrt(Math.max(.025, 1 - rr * rr));
    const angle = Math.atan2(cy, cx), c = Math.cos(angle), s = Math.sin(angle);
    const cxp = radius * (cx + 1), cyp = radius * (cy + 1), rp = radius * r;
    const extent = Math.ceil(rp * (rays ? 6.4 : 1.65));
    for (let y = Math.max(0, Math.floor(cyp - extent)); y < Math.min(size, cyp + extent); y++) {
      for (let x = Math.max(0, Math.floor(cxp - extent)); x < Math.min(size, cxp + extent); x++) {
        const dx = (x + .5 - cxp) / rp, dy = (y + .5 - cyp) / rp;
        const radial = (dx * c + dy * s) / Math.max(.22, z), tangent = dy * c - dx * s;
        const d = Math.hypot(radial, tangent), i = y * size + x;
        if (d < 1.65) {
          const direction = (dx * .64 + dy * .77) / Math.max(.15, Math.hypot(dx, dy));
          const rim = Math.exp(-Math.pow((d - 1.02) / .14, 2));
          const innerWall = Math.exp(-Math.pow((d - .76) / .2, 2));
          const basin = 1 - smooth((d - .25) / .6);
          const weathering = .77 + .23 * Math.sin(Math.atan2(tangent, radial) * 7 + cx * 39);
          albedo[i] += strength * weathering * (rim * (3.8 - direction * 5.6)
            + innerWall * direction * 5.5 - basin * 2.5);
        }
        if (rays && d > 1.1 && d < 6.4) {
          const a = Math.atan2(tangent, radial);
          const streak = Math.pow(Math.max(0, Math.sin(a * 11.0 + Math.sin(a * 3) * 1.8)), 18)
            + .35 * Math.pow(Math.max(0, Math.cos(a * 19.0 + .8)), 24);
          albedo[i] += strength * 3.6 * streak * Math.exp(-(d - 1.1) * .65)
            * smooth((6.4 - d) / 2);
        }
      }
    }
  };

  // Older highland impacts are numerous but subtle; smooth basalt has far fewer.
  for (let i = 0; i < 520; i++) {
    const angle = random() * TAU, distance = Math.sqrt(random()) * .97;
    const cx = Math.cos(angle) * distance, cy = Math.sin(angle) * distance;
    const index = Math.floor(radius * (cy + 1)) * size + Math.floor(radius * (cx + 1));
    if (random() < seas[index] * .8) continue;
    const r = .0027 + Math.pow(random(), 3.4) * .024;
    crater(cx, cy, r, .42 + random() * .4);
  }
  crater(-.30, -.03, .045, 1.15, true);
  crater(.13, .57, .035, 1.32, true);
  crater(-.50, -.28, .032, .8, true);
  crater(-.10, -.64, .044, .82);
  crater(.34, .45, .048, .55);
  crater(.42, .53, .035, .48);

  const image = ctx.createImageData(size, size);
  for (let i = 0; i < albedo.length; i++) {
    const value = Math.max(0, Math.min(255, albedo[i])), p = i * 4;
    image.data[p] = value;
    image.data[p + 1] = value + 2;
    image.data[p + 2] = value + .5;
    // Opaque by design: drop-in compatibility with the existing CircleGeometry material.
    image.data[p + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);
  const texture = new THREE.CanvasTexture(canvas);
  texture.name = 'Oni procedural lunar highlands and maria';
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}
