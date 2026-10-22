# Calavera: La Voz

A joyful porcelain sugar-skull singer serenades a candlelit ofrenda, wearing a crown of cempasúchil and roses, an embroidered charro jacket and a radiant corazón charm. Procedural papel picado, falling petals and a musical retablo frame the portrait. HUD: **CALAVERA**, **// LA VOZ**, **CANTANDO**.

## Finishing pass (2026-10-06)

- Reduced the right altar from ten candles to four. After visual review the manager moved this group onto the same two shelves as the left altar (bases at y −1.13 and −0.87, x 2.2–2.66) at 70% of the left wax height, so it sits to the right of the torso and balances the left cluster. It ends at about 78% of the frame width, left of the status readout, which starts at about 82%. The trays, wax drips, flame materials and flicker match the left group, and the plinths and the right point light follow the new placement.
- Reduced flower-petal and small-bead sphere segments from 12x8 to 10x6. Kept the sculpted skull, flower count, teeth, mouth rig, framing and ornamentation. The final open close-up uses 257,998 triangles versus the manager's previous approximately 318,000, a reduction of about 19%.
- Added this documentation and all seven final PNG deliverables. Source edits in this pass are confined to `singer.js`, `world.js`, `NOTES.md` and this file; captures and logs are confined to `shots/calavera/`.

## Techniques and required features

The skull is a beveled extruded outline with genuine eye apertures, adaptive front-face tessellation, shallow convex relief and analytic front normals (`sculpt.js`). `paint.js` draws colored sugar icing and its emissive mask into canvas textures; the jacket uses a procedural weave. All artwork and geometry are generated locally. Static meshes merge by material with `mergeStatic`; movable jaw, flowers, eyes, chest charm and bow retain independent transforms. Flames, falling petals, bursts, spectrum bars and peak caps use instancing.

| Required feature | Implementation and verification |
| --- | --- |
| 1. Centered chest-up hero, dark world | `index.js` supplies full and close cameras; the shoulders and jacket fill the bottom of the full portrait. The full brightness map has a centered bright skull and dark surround; full-frame black share is recorded below. |
| 2. Syllabic mouth and visemes | `perf.mouth.open` rotates the hinged mandible through up to 0.66 radians with additional downward travel. `wide` widens both tooth rows and cheek ornaments; `round` narrows and tilts the jaw. Upper/lower teeth, jaw arms, tongue, floor, closed opaque back-facing cavity box and an inset warm throat shader enclose the opening. `mouth-open.png` and `mouth-closed.png` show a dark mouth gap versus continuous bright closed teeth in their lower central map rows. |
| 3. Blinking, gaze, joy, sleep and wake eyes | Flower irises track `perf.look`, compress vertically with `eyeOpen`, enlarge with `happy`, and pop with `wake`; cheeks lift with happiness. Sleep hides the flowers and reveals tiny candle flames. Active/sleep snapshots corroborate the change; interactive cursor, blink timing and wake transition were checked in code. |
| 4. Head and body motion | Head uses bounded `pitch/yaw/roll`, `nod * 0.12` and an extra beat lift. Body breathes and bobs; bow and crown flutter. The default and `--at=2.0` working maps show changed head/mouth pose and surrounding effects. |
| 5. Beat flashes, bass core and sub response | Beat/wake flash crown, paper, rims and halo. The heart scales with bass and beat; sub-bass pushes it forward and widens the bow. Petal kicks and wave triggers use a single combined onset condition, preventing duplicate reactions after the shared beat fix. |
| 6. Spectrum and expanding waves | `Retablo` replaces the shared halo with 192 pointed petal bars: 96 log bins mirrored across the head, with independently positioned peak caps. Five pooled scalloped rings expand on strong kicks (`bass > 0.48`) with a 0.20-second gate and 1.25-second lifetime. Full/palette/alternate-time maps show the surrounding spectrum and ring structure; trigger behavior is verified in code. |
| 7. Neon lighting and bloom | Warm key, primary/secondary rim spots, warm underlight, candle lights and procedural reflection environment. Rims pulse with mid/bass/beat, trim/core/eye materials follow `perf.glow`, and palette colors incorporate `palette.glow`. All final captures report 0.0% clipped pixels. |
| 8. Atmosphere | Instanced drifting marigold petals, six-petal kick bursts, a 34-petal wake burst, flickering candle flames, swaying perforated paper and two shader light shafts. Particle arrays, matrices and scratch vectors are preallocated; `quality.dust` controls particle counts. |
| 9. Standby and wake | `perf.dim` dims halo, rims, paper, petals and emissive ornaments; key and candlelight soften while retaining the sleeping portrait. Head droops via shared Performer; iris flames replace flowers. Wake enlarges eyes/crown and emits a petal flourish. `standby.png` uses exactly `--view=sleep --at=7`; the static tool does not exercise a subsequent return to live audio. |
| 10. Three live palettes | `setPalette` updates the character, painted textures, cloth, flowers, halo, paper, particles and stage lighting without reloading. Marigold, Neon Muerto and Noche Violeta each have a final capture. Separate captures verify their appearance numerically; live-switch continuity is checked in code. |
| 11. Performance | Merged static meshes, shared geometry and instanced effects; no new arrays, objects, geometry or materials in scene animation hot loops. Shadow flags and particle quality are respected. Every final `snapshot-stats` line meets 250 draws / 400k triangles / 3.5 ms. Numbers are below. |
| 12. Error-free rendering | Every final snapshot completed successfully with zero renderer errors, rejections or shader compilation failures. The shared ANGLE X3577 compiler warning is documented below. |

`nohalo`, `nobeams` and `nodust` debug flags are supported. The defensive bounded-time Performer fallback is retained, but did not activate during finishing captures. Shared delta and beat fixes require no additional manager changes.

## Final snapshots and performance

Captured at high quality, 1538 x 865. These are the exact final `snapshot-stats` values.

| Deliverable | Draw calls | Triangles | avgFrameMs | FPS | Textures | Geometries |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [full.png](../../../../shots/calavera/full.png) | 172 | 266,532 | 1.63 | 58.8 | 23 | 87 |
| [mouth-open.png](../../../../shots/calavera/mouth-open.png) | 168 | 257,998 | 2.32 | 58.8 | 23 | 86 |
| [mouth-closed.png](../../../../shots/calavera/mouth-closed.png) | 167 | 257,996 | 2.41 | 58.8 | 23 | 85 |
| [standby.png](../../../../shots/calavera/standby.png) | 160 | 258,680 | 1.75 | 59.4 | 23 | 89 |
| [palette-marigold.png](../../../../shots/calavera/palette-marigold.png) | 172 | 266,532 | 1.87 | 58.8 | 23 | 87 |
| [palette-neon-muerto.png](../../../../shots/calavera/palette-neon-muerto.png) | 172 | 266,532 | 2.09 | 58.8 | 23 | 87 |
| [palette-noche-violeta.png](../../../../shots/calavera/palette-noche-violeta.png) | 172 | 266,532 | 1.89 | 58.8 | 23 | 87 |

| Capture | Mean luma | Clipped | Near-black | Average RGB |
| --- | ---: | ---: | ---: | --- |
| full | 21 | 0.0% | 71.1% | 33,18,15 |
| mouth-open | 43 | 0.0% | 54.4% | 59,39,33 |
| mouth-closed | 46 | 0.0% | 51.8% | 63,42,35 |
| standby | 10 | 0.0% | 80.5% | 17,8,6 |
| palette-marigold | 21 | 0.0% | 71.3% | 33,18,15 |
| palette-neon-muerto | 21 | 0.0% | 70.1% | 24,20,24 |
| palette-noche-violeta | 23 | 0.0% | 68.9% | 28,22,20 |

All seven final captures pass the budget, with zero renderer errors and 0.0% clipping. Maximum across the final stats lines: **172 draw calls, 266,532 triangles, 2.41 ms**. The five captures refreshed for candle balance range from **1.63 to 2.09 ms**.

All final PNGs are under `shots/calavera/`; full renderer logs, brightness maps and image summaries are under `shots/calavera/work/final-*.log`. The candle-balance follow-up refreshed full, all three palettes and standby; the manager-approved mouth captures remain from the previous pass. Working checks use only `.jpg` files under `work/`, including `balance01-corner.jpg` (HUD hidden), open/closed, sleep, alternate time and both non-default palettes.

## Known limitations and verification scope

Images were deliberately not opened in this session. The manager visually approved the previous finals apart from the right candle balance. This follow-up used the supplied 18-row brightness maps, luma/clipping/RGB summaries and geometry projections to verify the visible lower-right group and clear status corner; the manager then checked the render visually and adjusted the group as described above. Cursor tracking, blink timing, live palette switching and the wake flourish are wired and code-reviewed, but were not interactively exercised by the static snapshot tool.

The shared postprocessor emits ANGLE warning X3577 (`isnan()` may be unnecessary); it is not a shader compilation failure. Two early working captures measured 3.62/3.69 ms during concurrent snapshot requests. Final captures were requested sequentially and all meet budget. Frame-time measurements can vary with other scene agents and machine load; draw/triangle counts also vary depending on whether the shared 30 Hz shadow pass occurs on the sampled frame.

No outstanding scene implementation work or shared-code request is known. See `NOTES.md` for the resolved startup/beat requests and review notes.

## Sculpted skull (update)

The skull is now sculpted from signed-distance fields (`skull.js`, using `core/sdf.js`) instead of an extruded face plate on a sphere. It has a domed cranium, temporal hollows, cheekbones with zygomatic arches, a maxilla carrying the upper teeth, and round eye sockets at the painted rings. The sugar-skull icing (`paint.js`) maps through the same planar projection, uv = ((x + 1) / 2, (y + 1) / 2.4), so the painted layout is unchanged. The mandible is a separate sculpt with a chin, mental ridge and rami up to the hinge. Its painted heart, aqua lines and gold dots are projected onto its surface. The teeth are rounder, and ambient occlusion is baked into vertex colors. Meshes are cached in IndexedDB after the first load.

Final stats (full shot): 172 draw calls, about 376k triangles (including the shadow pass), 1.6 ms per frame, zero renderer errors.

## Reference pass (courtyard)

The ofrenda was set in a candlelit courtyard toward a reference painting (`courtyard.js`):

- **Arcade:** a warm stone wall with three round arches. Each recess is darker and deeper, with candles burning along its floor (a cross on the back wall of the centre one).
- **Flowers:** cempasúchil garlands run along every arch and hang down the piers, with magenta blooms mixed in. Bougainvillea spills over the outer walls and the top.
- **Candles:** a field of about 60 candles on the flagstones on both sides, receding to the arcade. The flames are one instanced shader and flicker per candle without per-frame CPU work.
- **Lanterns:** two pierced tin lanterns (star pattern) hang at the sides with a halo and their own warm light.
- **Jars:** five talavera jars (cobalt on cream) with bouquets of marigold pompoms.
- **Floor:** warm flagstones with candlelight pools, smeared flame reflections and scattered petals.

**Beat glow:** on each kick every flame swells, rippling outward from the singer in four distance bands. The lanterns flare, the recess candles and floor brighten, the papel picado lights up, the original ofrenda candles flare, and on the singer the flower eyes, ink and sacred heart surge. Compare `--view=nobeat` with `--view=beat`.

## Mouth fix

The mouth used to be backed by a fixed black box sized for the old jaw. With the sculpted mandible, the box poked out below the chin and past both sides as a black rectangle. It is now a sealed cavity (`MouthCavity` from `core/mouth.js`): the roof lines the skull just behind the upper teeth, the floor lines the mandible's trough behind the lower teeth, and the cheek walls run inside the rami back to the throat, closing the gaps between skull and mandible that used to show the courtyard when the head turned. It is shaded as a warm interior that glows like a lantern at the back, and the tongue sits on its floor.
