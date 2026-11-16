import * as THREE from 'three';

// Palettes come from each scene's scene.json. Green/yellow neon is several times brighter than
// magenta at the same RGB values, so every palette gets a `glow` factor that scales its emissive
// energy to match the reference (Machina / Neon Noir), which the bloom is tuned for.

// Relative luminance of a colour (hex string / number, or a Color).
export const luminance = (color) => {
  const c = color && color.isColor ? color : new THREE.Color(color);
  return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
};

const REFERENCE = (luminance('#00eaff') + luminance('#ff1f6d')) / 2;

export function resolvePalette(p) {
  const avg = (luminance(p.primary) + luminance(p.secondary)) / 2;
  return { ...p, glow: p.glow ?? Math.min(1.3, Math.max(0.55, REFERENCE / avg)) };
}

// One colour from any of the forms the core accepts, written to `target` (a Color):
//   'primary' | 'secondary' | 'accent' (or any other key of the palette), a hex number, a CSS string,
//   a Color, or [r, g, b] linear floats (which may exceed 1 for HDR).
// So a scene option can say `color: 'accent'` and follow the palette.
export function resolveColor(spec, palette = null, target = new THREE.Color()) {
  if (spec == null) return target;
  if (spec.isColor) return target.copy(spec);
  if (Array.isArray(spec)) return target.setRGB(spec[0], spec[1], spec[2]);
  if (typeof spec === 'string' && palette && palette[spec] != null && spec !== 'glow') return resolveColor(palette[spec], null, target);
  return target.set(spec);
}

// A palette colour as an emissive: resolved, then scaled by the palette's glow equaliser and by
// `level` (above ~1.1 it blooms). emissive('primary', palette, 2.4, material.color)
export function emissive(spec, palette, level = 1, target = new THREE.Color()) {
  return resolveColor(spec, palette, target).multiplyScalar(level * ((palette && palette.glow) ?? 1));
}
