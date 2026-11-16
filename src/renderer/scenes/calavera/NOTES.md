# Notes

## Requests to manager

None are blocking. Three things in the shared core were worked around locally:

1. **`perf.kick` does not exist when a scene is built.** Fields that flash on the GPU (`GlowField`, the candle, sprite and paper shaders) need a kick uniform at construction. `index.js` keeps a `{ uniform }` twin and copies `perf.kick.uniform` into it every frame. A `ctx.kick` (the Performer's envelope, available in `createScene`) would remove the copy.
2. **Only the key light casts shadows**, so the rim lights shine through the skull into the mouth. The tongue is therefore shaded like the lining (its own small shader) instead of by the scene's lights, and the palette rim is kept low (36).
3. **`Stage` sets the halo's inner ring and bar levels itself.** `Retablo.update` scales them after `super.update` so the sunburst glows without burning out.

## Open points

- The corazón is still the hottest thing below the face on a kick; it could take a second, deeper glass layer.
- The wall's niches are painted with a parallax offset rather than modelled; at the edge of a 4:1 screen they are flat when seen very obliquely.
- Blinks, the wake flourish and long-run motion were checked in code and in single frames (`sleep`, `wake`, `happy`), not as sequences.
