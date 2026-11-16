# Draco notes

## Worked around locally (no shared code was changed)

- `core/skin.js` draws its emissive cracks on a second cell grid that is unrelated to the relief.
  `scuteMaterial` (wyrm.js) replaces that one shader line through `extend` and lights the relief's
  own grooves instead. If the line's text changes in core, the replacement stops matching and the
  old crack grid comes back on top of the seams (it shares the glow uniform): re-check the skin then.
- `Stage` gives the peak caps no kick term and paints a new spark near-white. `RunicStage` tints the
  caps' material each frame and swaps the spark's birth colour for a hotter shade of its own.
- `MouthCavity` has no "inside only" option: the scene sets `mouthMaterial().side = FrontSide`.

## Open

- The ventral plates are sculpted but read weakly under the scute relief at the default distance.
- The frill and wing bones share the horn material; a darker keratin of their own would separate them.
