# Oni: Midnight Kagura

A lacquered oni warrior spirit chants at a dark moonlit shrine. The red menpo,
gilded horns, crescent kabuto, layered armor and white hair form the portrait;
torii silhouettes, paper lanterns, low mist and drifting sakura frame it.
HUD: **ONI / // KAGURA / CHANTING**.

## Techniques and finishing changes

All assets are procedural. Tessellated curved mask plates, swept horns, extruded
armor, tube lacing and raised gold ornament share merged static geometry.
Lacquer uses clearcoat and a generated fine grain texture. Shader eyes sit
behind cut eye wells. The moon and lantern paper use procedural surface detail.

The mouth is a sealed `MouthCavity` (`core/mouth.js`): the roof lines the
mask's palate behind the upper teeth, the floor lines the jaw's hollow behind
the lower lip, and cheek walls close the sides of the open jaw, where the mask
has no cheeks (the old bowl read as a ball and showed past the mouth corners
when the head turned). Crimson lining with palatal folds; a flatter tongue lies
on its floor. Matte dark-red gums and tongue have no environment
reflections, specular highlights or cyan emission. Vocal light is concentrated
in the central flame and a small reflection behind it, driven by
`perf.glow.mouth`. The flame uses additive blending without depth writes.
This keeps the throat recessed and dark instead of illuminating the entire
opening as a smooth pale surface.

The previous evenly spaced hair strands became ten independent clumps. Broad
curved locks split into finer tips, with unequal lengths, asymmetric ends,
stronger taper and separate sway phases. Each clump is merged internally.

## Required features

| Requirement | Implementation and verification |
| --- | --- |
| 1. Chest-up hero, dark background | Original full camera retained: centered face in the upper-middle region, shoulder armor and cuirass filling the bottom. Full and palette brightness maps confirm the central silhouette and dark surround. |
| 2. Singing mouth | `perf.mouth.open` rotates/translates the hinged menpo; `wide` broadens both lips and `round` narrows and pushes them forward. Sealed mouth cavity, teeth, gums, tongue and vocal throat glow. Open/closed captures have different mouth silhouettes. CPU checks measure a 4.59x lip-gap range, verify exposed tongue, test nine aperture rays and 36 chin rays across 12 poses. |
| 3. Expressive eyes | Shader apertures follow `eyeOpen`, irises follow `look`, `happy` creates luminous crescents and lifts brows. Standby closes/dims the apertures; `wake` boosts ignition. Verified through the rig checks and sleep capture. |
| 4. Head/body performance | Head follows `yaw/pitch/roll` plus clamped `nod * .12`; torso and shoulders breathe and bob to kicks/sub. Hair clumps sway independently. Full and `--at=1.1` working captures sample distinct poses. |
| 5. Beat, bass and sub reactions | Inlay, lacing and lanterns flash to beats. The tomoe mon scales to bass/beat and moves forward with sub; shoulder plates pump to sub. `perf.beatHit` passes through unchanged, with one trigger per effect. |
| 6. Spectrum and waves | `LunarHalo` uses all 96 spectrum bins mirrored into 192 tapered brush strokes, with 192 falling peak caps. Five pooled expanding bell rings trigger on strong kicks and wake. The full/palette maps show the lunar halo; temporal behavior is confirmed in code. |
| 7. Neon lighting/bloom | Shared Stage supplies key, palette-colored mid/bass/beat rim lights, reflection environment and bloom compatibility. Inlays, lacing, mon and mouth use `perf.glow`; palette neon respects `palette.glow`. Large surfaces stay restrained. |
| 8. Atmosphere | Procedural sakura points drift behind the figure; pooled petals burst on each kick and wake. Animated low mist, two Stage light shafts and swaying paper lanterns frame the shrine. Counts respect `quality.dust`; `nodust`, `nobeams`, `nohalo` debug flags are supported. |
| 9. Standby/wake | `perf.dim` reduces eyes, emissions, lanterns, particles, mist, halo and lights; the key dims locally and the moon retains faint ambient light. Sleep bows the head and slows hair. Wake ignites eyes and adds a petal burst and bell wave. Required standby captured with `--view=sleep --at=7`. |
| 10. Three live palettes | `crimson` = Crimson Shrine, `ghost` = Ghost Blue, `gold` = Gold Lacquer. `setPalette` updates lacquer, metal, hair, eyes, spirit fire, lights and effects without rebuilding geometry. All three have final captures and pass the rig palette checks. |
| 11. Performance | `mergeStatic` batches fixed ornament within the moving body/head/jaw/shoulder/hair roots. Halo transforms/colors and particle buffers are reused; scene update loops create no new objects. Final measurements below are checked against 250 calls / 400k triangles / 3.5 ms. |
| 12. Renderer health | Final logs are checked for renderer errors, rejections and shader compile errors. CPU checks find no nonfinite geometry attributes. The shared shader's existing X3577 optimization warning is documented below. |

## Final snapshots and performance

Final PNGs live in `shots/oni/`; working JPGs, render logs and the CPU check report
live in `shots/oni/work/`. All captures use the snapshot service at high quality;
the service produced 1538 x 865 final PNGs on 2026-10-06. Historical captures
from the previous session are preserved under `shots/oni/work/legacy/`.
After the manager's mouth review, `full.png`, `mouth-open.png` and
`mouth-closed.png` were refreshed with the darker interior. The standby and
three palette PNGs retain their earlier captures.

| Final file | Draw calls | Triangles | avgFrameMs | FPS | Geometries | Luma | Near-black |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `full.png` | 117 | 191,868 | 1.23 | 58.8 | 90 | 28 | 60.5% |
| `mouth-open.png` | 114 | 187,838 | 1.21 | 58.8 | 86 | 45 | 39.4% |
| `mouth-closed.png` | 113 | 187,836 | 1.26 | 58.8 | 85 | 45 | 39.2% |
| `standby.png` | 113 | 190,716 | 1.01 | 59.4 | 87 | 14 | 72.6% |
| `palette-crimson.png` | 117 | 191,868 | 1.15 | 58.8 | 90 | 29 | 60.1% |
| `palette-ghost.png` | 117 | 191,868 | 1.16 | 58.8 | 90 | 37 | 53.0% |
| `palette-gold.png` | 117 | 191,868 | 1.18 | 58.8 | 90 | 35 | 53.2% |

Every final reports **22 textures, 0.0% clipped pixels and zero renderer errors,
rejections or shader compile failures**. The highest final measurements are
117 draw calls, 191,868 triangles and 1.26 ms average frame time, all within
budget. Draw counts include whichever shadow/wave passes ran on the sampled
frame; the working full capture also measured 117 calls / 191,868 triangles
at 1.55 ms. Working-capture average frame times ranged from 1.18 to 2.11 ms.

`work/final-summary.json` records all seven parsed logs and the passed budget
checks. Eight CPU rig checks pass; their report is `work/finish-rig.json`.
The open/closed brightness maps show the expanded inner-mouth region, while
the final standby has mean brightness 14. After the manager identified a pale
balloon-like interior, broad cyan spill was removed and the red lining was
darkened by roughly an order of magnitude. The corrected open-mouth working
map shows mostly `:`/`-` around a compact central `#%#` flame; the surrounding
mask is brighter. These are text observations, not visual inspection.

Reproduce the geometry and signal checks with:

```powershell
node --no-warnings src/renderer/scenes/oni/verify-rig.mjs
```

## Known limitations

- This pass was reviewed only through text brightness maps, image summary
  statistics, logs and geometry/code checks. No image was viewed; final visual
  confirmation of the corrected mouth remains with the manager. The manager
  has already confirmed the hair clumps and the rest of the full composition.
- The shader flame is a layered procedural plane inside a real closed bowl;
  it is not volumetric fire. Hair clumps sway as rooted groups rather than
  simulated individual strands. These are intentional performance choices.
- Random blink/glance timing and snapshot scheduling mean separate captures
  can differ in pose and frame cost. Still images do not prove continuous
  mouse tracking, wake or every kick; those behaviors are checked in code and
  the rig verifier where applicable.
- The renderer reports the existing shared post-process compiler warning
  `X3577: value cannot be NaN, isnan() may not be necessary`. This is an
  optimization warning, not a shader compile failure.
- Thirty collapsed hair-tip normals are zero on zero-area cap vertices; all
  other inspected normals and all position values are finite and valid.

No shared files were edited and there are no outstanding requests to manager.

## Sculpted mask (update)

The mask is now sculpted from signed-distance fields (`mask.js`, using `core/sdf.js`) instead of an extruded plate with sphere features. It has a furrowed forehead, heavy brow ridges (in their own groups, so they lift when happy), angry eye sockets deep enough to reveal the glowing irises behind them, a bulbous flared nose with nostrils, swollen cheeks, nasolabial creases and a rolled, snarling upper lip. The jaw is a separate mesh with a strong chin and rolled lower lip, so the existing teeth, tongue, throat bowl and flame rig work unchanged. Gold inlays are laid onto the sculpted surface (`inlay`), and ambient occlusion is baked into vertex colors. Meshes are cached in IndexedDB after the first load.

Final stats (full shot): 118 draw calls, about 366k triangles (including the shadow pass), 1.5 ms per frame, zero renderer errors.

## Reference pass (samurai oni)

The scene was reworked toward a reference painting of an oni samurai under a shrine moon:

- **Horns:** sculpted, thick, dark lacquer horns (deep red at the base, glossy growth ridges) rising from gilt collars on the kabuto, sweeping out around the maedate and curling inward above it.
- **Helmet:** a larger polished crescent on a gilt boss, and fukigaeshi flaps at the temples with gilt borders and chrysanthemum mon.
- **Mask:** aged urushi with fine crazing and worn tone (`core/skin.js` crackle). Fierce glowing cyan almond eyes with a lit iris and dark pupil; happiness brightens them instead of turning them into arcs. Longer gilded upper canines, larger lower tusks and a gilt ring hanging from the lower lip.
- **Hair:** long white hair from 130 tapered strands per side over broad underlocks, swaying from the roots in a vertex shader.
- **Armor:** red silk cords with agemaki knots and tassels down the chest, larger o-sode, and a gold mon disc with a black mitsudomoe (the bass glow is on its inner ring). The lacquer plates have the same aged crazing.
- **Shrine:** vermilion torii flank the samurai, with paper lanterns hung under their beams and lit by warm lights. Glowing stone toro stand in the foreground corners, red maple boughs reach in from the top corners, falling leaves are maple-shaped, and dark pagoda silhouettes stand in the distance.
- **Framing:** the camera is pulled up so the horns sit inside the frame.

Final stats: worst frame 130 draw calls and about 344k triangles (including the shadow pass), 1.4–2.2 ms per frame, zero renderer errors. The sculpted mask, horn and collar meshes skip the shadow pass to stay within budget.

## Beat glow

Every light in the shrine now answers the kick through `KickEnvelope` (`core/glow.js`):

- **Paper lanterns** flare from their own glow and a soft warm halo that sways with them. Each lantern has its own paper material, so the flash ripples outward: the lanterns under the torii first, the deeper ones about 0.1 s later.
- **Stone toro and pagoda windows** flash with a halo in front of each toro window. The lantern point lights pulse with them.
- **Shrine:** the torii lacquer glows hotter, the maple leaves brighten and the moon corona swells.
- **Samurai:** the eyes flare (and brighten with the voice), the gold (crescent, mon, fangs, lip ring, horn collars) gleams, the sode trim, cords and core glow surge, and the white hair catches a faint cyan light.

Compare `--view=nobeat` (calm baseline) with `--view=beat` (a kick lands just before the capture); `shots/beat-glow-calm-vs-kick.jpg` shows both scenes side by side.

Final stats (sequential): full shot 136 draw calls, about 344k triangles (including the shadow pass), 1.5–1.65 ms per frame, 58.8 fps, zero renderer errors in all seven deliverables.

## Mouth fix

The mouth bowl was a near-black disc wider than the opening, so its rim showed past the jaw as a black circle. It is now narrower (it sits inside the lips and fangs) and shaded as a crimson cavity with `core/mouth.js` (bowl mapping): a lit floor, a wet inner rim, dark depth and a small cyan glow behind the spirit flame. The gums and tongue are crimson and glossy instead of near-black.

## Samurai and precinct rework (2026-10-13)

- **Mouth:** the tongue is gone (at the user's request), along with the gilt lip ring and the pale chin line; the interior is the sealed crimson cavity with the spirit flame.
- **Character:** a yodare-kake throat guard of four lacquered lames laced in silk hangs from the chin and swings with the jaw; a subtle flared shikoro behind the hair; larger fukigaeshi; gilt horn tips with two engraved rings; a katana hilt (diamond-wrapped tsuka, black tsuba with a gold rim, menuki) rising over the left shoulder; fuller hair with softer highlights; the eyes are a dim almond of spirit light around a blazing iris and slit pupil instead of a flat blown-out glow. Onibi spirit fire (`aura.js`) rises behind the shoulders, breathes with the bass and surges on every kick.
- **Precinct (`precinct.js`):** two senbon-torii tunnels bend away from the great torii toward the frame edges, with a paper lantern under every gate; on each kick a wave of light runs down each tunnel gate by gate. Stone path lanterns line the tunnels, dark bamboo groves crowd the far edges, sky lanterns drift up into the night, small lanterns hang under the pagoda eaves, and hitodama spirit flames with trailing wisps drift through the shrine. All instanced: a handful of draw calls.

Final stats: up to 180 draw calls, about 385k triangles (including the shadow pass), 1.6–1.8 ms per frame, zero renderer errors. `verify-rig.mjs` passes all nine checks.
