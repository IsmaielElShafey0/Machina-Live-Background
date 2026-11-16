// Randomness for the shared core (Performer glances and blinks, Stage sparks, ...).
//
//   import { random } from './random.js';
//   random()              // 0..1, like Math.random()
//
// random() is Math.random until the page seeds it. Machina seeds it in snapshot mode (and steps time
// in fixed 1/60 s frames there), so two review frames taken at the same --at come out identical.
// Scenes may use it too; anything that still calls Math.random is seeded separately in snapshot mode.

// Small, fast, well-distributed 32-bit generator.
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

let source = Math.random;

export const random = () => source();

// Fixed sequence from now on; seedRandom() with no seed goes back to Math.random.
export function seedRandom(seed) {
  source = seed === undefined || seed === null ? Math.random : mulberry32(seed);
}
