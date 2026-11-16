# Calavera: La Voz

A glazed sugar-skull singer in a velvet charro jacket serenades a candle-lit courtyard on the Día de Muertos. The picture is built on two lights that never mix: cool moonlight from above and behind (the moon sits behind the skull, inside a punched-tin sunburst) and warm candlelight from below. HUD: **CALAVERA**, **// LA VOZ**, **CANTANDO**, serif.

Everything is procedural: signed-distance sculpts, canvas-painted maps and shaders. Nothing is downloaded.

## Files

| file | what it holds |
| --- | --- |
| `index.js` | builds the scene, the `post` look, camera, palette / view / update plumbing |
| `anatomy.js` | SDF sculpts: skull, mandible, both tooth rows, tongue, brow, jacket torso, vertebra, corazón, bow; the wrapped paint projection |
| `icing.js` | painted maps: the skull's icing and the jacket's embroidery (colour, normal, surface, glow), papel picado, tin, talavera, flower sprites |
| `character.js` | the rig (`Calavera`): materials, eyes, mouth, wreath, acting |
| `flora.js` | instanced petals (the wreath), ribbons, tinted flower sprites |
| `candles.js` | a candle field in three draw calls (wax, flames, halos) |
| `halo.js` | `Retablo`: the Stage (lights, reflections, dust, embers, moon shaft) and the tin sunburst behind the head |
| `plaza.js` | sky and moon, arcade wall, floor, haze, garlands, candle field, jars, lanterns, strings of lights |
| `ofrenda.js` | altar steps and candles, papel picado, petals, copal smoke, out-of-focus lens discs |

## How each required feature is done

| feature | implementation |
| --- | --- |
| Hero, chest-up | Skull with brow ridges, deep orbits, a nasal aperture, cheekbones with arches, temporal hollows and an alveolar ridge; a mandible with chin, angle and ramus; a vertebra neck; a sculpted jacket with padded shoulders, lapels, a satin bow, silver conchos and the corazón. Camera and framing are unchanged. |
| Mouth | `perf.mouth.open` hinges the mandible (0.66 rad at full opening, as before; `sing` rests it slightly ajar, never wider). `wide` / `round` widen or narrow and slide the jaw and reshape the tongue. Two fused rows of eight varied teeth a side (one gold canine). The lining is a `MouthCavity` with the `bone` preset: its rim runs along the inner faces of both rows from last molar to last molar, the roof follows the palate's vault, the floor rides the mandible above the bone, the cheek walls lie inside the rami and the throat stays with the head. `--view=mouthcam,open,mouthsides` is green from every head angle. |
| Eyes | Each iris is a shader-drawn glowing marigold with a pupil and catchlights, set deep in the orbit on a pivot, so the gaze (`perf.eye`) is a rotation and nothing passes the rim. Lids are shells hinged inside the orbit: the upper one blinks and droops (`eyeOpen`, sleep leaves a glowing slit), the lower one rises over the iris with `happy` / `smile`, both squeeze with `effort`, and they snap wide on `wake`. Brows are icing strokes on pivots (`brow`, `effort`, `happy`). |
| Head and body | Head: `yaw / pitch / roll + nod`, a lean into held notes. Body: breath, a dip on every kick and shoulders rocking to alternate kicks (springs), five vertebrae sharing the head's turn. Ribbons and earrings trail the head on springs. |
| Beat glow | Everything that lights up follows `perf.kick`: icing, irises, socket embers, gems (the voice), corazón and its rays (bass and sub), thread, gold and silver, wreath, tin sunburst, spectrum, every flame and halo, wax, lanterns, bulbs, garlands, papel picado, niche candles, floor pools, stars and moon. Fields ripple outward from the singer (delay grows with distance). Compare `--view=nobeat` with `--view=beat`. |
| Spectrum and waves | The Stage's halo: 192 tapering bars (96 log bins mirrored), peak caps and a pool of eight soft rings (one per kick, never restarted), mounted on a physical hojalata sunburst that takes the scene's light and the singer's shadow. |
| Light | A cool moon key with soft shadows, warm candle points from below and both sides (flickering), a moon rim and a palette rim, a night-sky / warm-ground hemisphere, and reflections of a candle sea and the sky. |
| Atmosphere | Depth of field over a layered courtyard, candle haze, copal smoke, warm dust, embers off the altar candles, drifting petals with a burst on each kick, a moon shaft, lens discs near the camera. |
| Standby | Lids close to a slit, candles go out in patches, everything dims with `perf.dim`; waking snaps the eyes open, opens the wreath and throws petals from it. |
| Palettes | Marigold, Neon Muerto, Noche Violeta. `setPalette` repaints the icing and embroidery and retints every field; each palette carries its own split-tone (`shadows`, `highlights`). |
| Any screen shape | The arcade, garlands, candles, jars, lanterns and light strings run out to 4:1; tall screens get the espadaña, a starry sky and a high string of papel picado. The moon is re-seated behind the head in `setView`, and the lens discs are laid out against the frame's edges. |
| Look | `post`: no scanlines, fringe 0.25, bloom threshold 1.15 with warm halation, warm highlights over cool shadows, far-field depth of field, a glory of rays from the sunburst. |
| Quality tiers | Mesh density follows `cellSize`, textures `textureScale`; haze, smoke and lens discs need `fx >= 1`; shadows, depth of field and rays follow the tier. |

## Performance (high tier, 1920x1080)

| view | draw calls | triangles (with the shadow pass) | avgFrameMs |
| --- | ---: | ---: | ---: |
| default | 91 | 226k | 1.7 to 1.8 (up to 3.0 with other renders running) |
| close-up | 90 | 220k | 1.7 to 1.8 |
| 2560x720 / 720x1280 | 93 / 90 | 226k | 1.8 / 2.0 |
| battery tier | 82 | 130k | 1.5 |

No allocations in `update()`. No renderer errors or shader warnings.

Deliverables are in `shots/calavera/` (`full.png`, `mouth-open.png`, `mouth-closed.png`, `standby.png`, `palette-*.png`); working frames in `shots/calavera/work/`.
