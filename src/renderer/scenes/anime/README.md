# Aiko: Neon Idol

Aiko is an original virtual pop performer singing on a glass-railed rooftop above a neon city at night: long dyed twin-tails, cat-ear headphones with a headset mic, a techwear jacket with neon trim, and a concert spectrum ring behind her. HUD: **AIKO / // NEON IDOL / SINGING**.

## Reference pass

The world was rebuilt toward a reference painting of the same character on a rooftop over a river city:

- **Sky (`skyline.js`):** a deep violet gradient with drifting cloud banks lit from below by the city, twinkling stars (brighter with the highs) and three searchlight shafts sweeping up from the skyline.
- **City (`skyline.js`):** two procedural skyline layers evaluated per pixel in a shader, so they stay crisp at any resolution for one draw call each. Buildings have setbacks, slanted and pitched crowns, masts with blinking aviation lights, roof neon, edge tubes, vertical signboards and grids of lit windows in the palette's two neon colours plus warm white. A few towers are live equaliser facades whose lit rows climb with the spectrum.
- **River:** the far layer stands on a river that mirrors it with rippling, vertically smeared reflections. It has an embankment with lamps and a moving light trail, an arched bridge on the left and a suspension bridge with lit cables on the right. The near towers reflect onto the same water.
- **Spire:** a broadcast tower on the right, with a banded hex shaft, neon edge strips, a lit deck, a tilted halo ring and a needle with an aviation light.
- **Rooftop (`rooftop.js`):** a glass balustrade (tinted glass, metal posts and handrail) with a neon strip along the top (secondary colour on the left, primary on the right), a base strip and floor lamps at the posts. Planters at the corners hold drooping leaves rim-lit by the neon. The rain-wet tiled floor reflects the neon strip, lamps, glass and city as streaks; the reflection is traced against the rail plane, so it flashes with the same uniforms as the lights.
- **Character:** the art is unchanged apart from new glow layers. A neon rim light runs inside the outer edge of each twin-tail (secondary on the left, primary on the right) and bends with the hair spring.

## Beat glow

One shared envelope drives every light: a kick flash that lasts about 0.4 s, light waves that run outward from Aiko across the city, and a smoothed vocal level.

| On the kick | With her voice |
| --- | --- |
| City windows brighten, extra windows flick on, signs flare, and rings of light sweep outward through the skyline | Secondary-colour windows brighten |
| Rail neon, base strips, planter strips and floor lamps flash, and so do their floor reflections and glass spill | The left rail neon rises with the vocal |
| Spire ring, bands and needle light flare; the searchlights surge | The mic LED glows as she sings |
| Ear fins, headphone drivers, jacket trim and hair rims flare | The choker gem and headphone drivers glow |

Check it with `--view=nobeat` (calm baseline) against `--view=beat` (a kick lands just before the capture). `shots/beat-glow-calm-vs-kick.jpg` shows both.

## Techniques and required features

| Requirement | Implementation |
| --- | --- |
| 1. Centered chest-up hero, dark world | Layered canvas vector artwork on transparent planes. Full camera at `[0,1.35,8.8]` looking at `[0,1.33,0]`. |
| 2. Continuous singing mouth | `face.js` shapes width, height, corners and roundness from `perf.mouth.open/wide/round`. Teeth and tongue are clipped to a dark cavity in one shader pass; a collapsed curve becomes the closed smile. |
| 3. Expressive eyes | Shader lids use `eyeOpen`; `perf.look` moves pupils and highlights; high `happy` adds blush and a closed-eye smile; sleep shuts the lids; wake adds glints. |
| 4. Head and body motion | Head uses `yaw/pitch/roll + nod`; breathing and kick bob move the body; a damped spring bends the twin-tails. |
| 5. Beat flashes, bass core, sub pump | See *Beat glow*. `audio.sub` pumps the hair length and halo radius. |
| 6. Spectrum and shockwaves | `IdolStage` subclasses `Stage`: 96 log bins mirrored into 192 rounded bars with peak caps; strong kicks emit ring waves and heart accents. |
| 7. Neon key/rim/bloom | Painted cel key light; palette rim layers respond to `perf.glow.mid/core`; Stage key, rim and under lights; emissive accents feed the bloom. |
| 8. Atmosphere | Cherry-blossom petals (they fade below the rooftop floor), note/star bursts, light shafts, searchlights, clouds and stars. |
| 9. Standby and wake | `perf.dim` dims the art, city, neon and effects; she droops and closes her eyes with floating z/Z glyphs; wake adds glints, flashes and a 32-particle flourish. |
| 10. Three live palettes | Sakura Neon, Midnight Aqua, Citrus Pop. The city, rooftop and glows take their colours from the palette. |
| 11. Performance | City and sky are three shader planes; rooftop and spire geometry is merged; particles are pooled; no per-frame allocations. |
| 12. No renderer errors | All seven final logs are clean (`shots/anime/work/final-*.log`). |

## Final stats

Sequential renders, high quality, demo audio. Every capture has zero renderer errors.

| Snapshot | Draw calls | Triangles | avgFrameMs | FPS | Luma | Clipped |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `full.png` | 97 | 21,510 | 1.82 | 58.5 | 63 | 0.0% |
| `mouth-open.png` | 90 | 21,314 | 1.94 | 58.8 | 92 | 0.1% |
| `mouth-closed.png` | 90 | 21,314 | 1.73 | 58.8 | 89 | 0.1% |
| `standby.png` | 94 | 20,422 | 1.67 | 59.4 | 20 | 0.0% |
| `palette-sakura.png` | 97 | 21,510 | 1.81 | 58.8 | 61 | 0.0% |
| `palette-aqua.png` | 97 | 21,510 | 1.65 | 58.8 | 66 | 0.0% |
| `palette-citrus.png` | 97 | 21,510 | 1.68 | 58.5 | 65 | 0.0% |

Before this pass the full shot measured luma 25 with 69 draw calls; the brighter city brings it close to the reference.

## Known limitations

- This is a 2.5D portrait for the supplied cameras and modest head turns. The skyline layers are flat planes with parallax, not a 3D city.
- The city's per-pixel shader is cheap at 1080p (58+ fps in snapshots); very large or high-DPI wallpapers run it per pixel too.
- Snapshots do not prove continuous mouse tracking or every kick; those are covered in code and the `beat`/`nobeat` views.
- The Windows shader compiler prints warning X3577 about an unnecessary `isnan()` check in the shared render pipeline. It is a warning, not an error.

## New character from the user's reference (2026-10-13)

The idol was redrawn from a reference portrait supplied by the user: long, wavy dark-brown hair with full side-swept bangs parted on her right and a fine lock between the eyes, pale blue eyes with soft round catch-lights, a thin black choker, a black camisole with fine straps, and an oversized navy denim jacket worn off her left shoulder (standing collar on her right, brass buttons, flap chest pockets, topstitching and twill). Her hair is built from procedural wavy locks (`lock()` in `art.js`): a back-hair mass in two swaying halves, two front locks pouring over the shoulders, and the bangs.

She wears over-ear headphones: the padded band rides over the crown of her hair, metal sliders and yokes come down at the temples, and the cups sit over her ears at the side of the head (between eye and mouth level) with the cushions against her head. The LED rings on the cups (secondary on her right, primary on her left) flare on kicks and glow with her voice; slider LEDs blink on the beat. The jacket's outer edges catch the city's neon and pulse with the kick.

The character's colours are fixed to the reference in every palette; the palettes change the city, the neon and the headphone LEDs. The cat-ear fins and headset mic of the previous design are gone.

Follow-up (2026-10-13): no hair area is a flat fill any more: the crown and the back-hair mass are painted as flowing strands (`strandFill`), and the bangs are three depths of pointed locks (no solid fringe). A long lock falls over the outer part of her left eye. The two headphone LED colours are balanced to the same luminance (`ledColors` in `art.js`), so neither cup outshines the other in any palette. The jacket's neon lines are now piping sewn just inside the edges of each panel, collar and pocket flap (clipped to the fabric), and they flash at the same level as the headphone LEDs.

Hair rework (2026-10-15): the hair is no longer built from separately outlined locks stacked on each other. Each piece (crown, bangs, back hair, front locks) is one continuous sheet (`hair.js`): a surface spanned by guide curves, with strands flowing from the part and crown into pointed locks cut from the same surface, so the locks gather into their points without seams. It is painted as hundreds of overlapping strands shaded by lock volume, a root shadow and an anime sheen band, softened on a scratch canvas, with fine fibres and sheen streaks on top; only the outer edge is inked. The crown stands slightly proud of the headphone band all round (no gap at the top left), the band casts a soft shadow on the hair, and the bangs cast a soft shadow on the forehead. Hair textures ignore the palette, so they are drawn once and kept across palette switches.
