# Requests to manager

None blocking. Worked round locally:

- **Stage core light and halo levels.** `Stage.update` adds a fixed `audio.bass × 4` to the core light and gives the inner ring and the shockwaves fixed levels. `AlienStage.update` sets the core light's intensity itself and scales the ring and wave opacity after `super.update`. Options for those (`lights.core.bass`, `halo.ring`, `halo.waveLevel`) would remove the overrides.
- **Fog and screen shape.** `FogExp2` is measured from the camera, so the pull-back on tall screens thickens it. `AlienStage.setView` divides the density by `view.fit`, and the hero's materials set `fog: false`.
- **Ribbon kick delay.** `kickDelay` runs along each polyline. The script on the gate arch is many two-point strokes, so `nexus.js` rewrites `aLine.z` with each glyph's height on the arch.

# Open points

- Mouth corners: a speck of specular light can sit on the last cell of each corner when the mouth is shut (the lips meet at an angle the mesh resolves in one cell).
- The lower teeth are seated on the lining at 0.955 of its depth; change that depth and `RIM_EMBED` together.
- `render-cycle.ps1` is an old helper for a previous pass and is not used.
