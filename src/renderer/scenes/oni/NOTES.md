# Oni implementation notes

## Requests to manager

None outstanding. Things worked around locally:

- **Stage under light.** `Stage` adds `audio.level × 5` to the under light with no option to turn
  that off, which floods the bust with the palette colour. The scene sets `under: false` and uses
  an `extra` point light for the spirit's light from below.
- **Cheek walls of `MouthCavity`.** From a turned head the outside of a cheek wall shows between the
  lip corners and whatever covers the cheek. The mask has a sculpted blade at each mouth corner
  that stands in front of the wall (`flange` in `mask.js`); the walls are kept nearly flat.
- **Hot highlights.** The key light on gilt and on clear-coated lacquer blooms easily: the gilt is
  satin (roughness 0.48), the black lacquer has a soft coat, and `post.bloomFireflies` is 0.5.

## Rig contracts (checked by `verify-rig.mjs`)

- `perf.mouth.open` is never re-widened; the jaw swing is 0.61 rad as before, with no forward slide.
- `lipY` lives in `mask.js` and is imported by `character.js` (the cavity's rim runs along it).
- The jaw's upper shelf (above y = -0.49) is what the cavity floor is fitted to with `segmentHit`.
- The cavity's throat row keeps zero normals by design (`core/mouth.js` shades it from the facet).
- `signals.js` passes the shared `perf.kick` through; without one the character and the world fall
  back to envelopes of their own.
- Animated meshes carry `userData.noMerge` or sit in a mover / the keep set of `mergeStatic`.
- No tongue (owner's request).
