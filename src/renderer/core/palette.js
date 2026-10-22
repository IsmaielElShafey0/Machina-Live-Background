import * as THREE from 'three';

// Palettes come from each scene's scene.json. Green/yellow neon is several times brighter than
// magenta at the same RGB values, so every palette gets a `glow` factor that scales its emissive
// energy to match the reference (Machina / Neon Noir), which the bloom is tuned for.

const luminance = (hex) => {
  const c = new THREE.Color(hex);
  return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
};

const REFERENCE = (luminance('#00eaff') + luminance('#ff1f6d')) / 2;

export function resolvePalette(p) {
  const avg = (luminance(p.primary) + luminance(p.secondary)) / 2;
  return { ...p, glow: p.glow ?? Math.min(1.3, Math.max(0.55, REFERENCE / avg)) };
}
