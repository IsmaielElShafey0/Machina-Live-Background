# Oni: Midnight Kagura

A lacquered samurai-oni spirit chants in front of a giant moon at a night shrine: a hannya / menpo
mask in red urushi, a ribbed kabuto with a crescent maedate and keratin horns, laced armour and long
white hair, framed by lantern-lit torii, maple boughs and falling maple leaves.
HUD: **ONI / // KAGURA / CHANTING** (serif).

Everything is procedural: signed-distance sculpts, generated data textures, shaders. Nothing is downloaded.

## Files

| file | what it holds |
| --- | --- |
| `index.js` | Stage (lights, reflection environment, moon beams, embers), the `post` look, camera, `setView` |
| `character.js` | `Oni`: materials, eyes (ball, iris shader, lids), mouth (teeth, sealed cavity, flame), acting |
| `mask.js` | the sculpt: face, upper lip, jaw, gilt inlays, eyelids |
| `armor.js` | laced lames, kabuto, peak, crescent, horns, shikoro, o-sode, mon, hair cards and their shader |
| `maps.js` | generated maps: the laced lame (silk mask / shade / gold dust + normal) and the hair sheet |
| `world.js`, `sanctuary.js`, `precinct.js` | moon, torii, lanterns, maples, leaves; sky, paving, fog cards; torii tunnels, bamboo, sky lanterns, wisps |
| `halo.js`, `aura.js` | the spectrum ring on the moon's limb with its shockwaves; onibi fire behind the shoulders |
| `signals.js` | a NaN-safe copy of the performer's signals |
| `verify-rig.mjs` | CPU rig checks: `node --no-warnings src/renderer/scenes/oni/verify-rig.mjs` |

## How it is built

- **Light.** A warm lantern key from high on the left (shadow-casting, soft), a cool moon rim and a
  rim in the palette's second colour from behind, a low spirit-coloured light from below, one warm
  lamp a side at the torii, and a point light at the throat flame. The helmet, peak, crescent,
  horns, mask and hair cast shadows; everything else only receives them (`userData.noCast`), so the
  peak shades the brow and the eyes glow out of it. Reflections come from a warm / cool environment
  (lantern panels in front, a moon panel above and behind).
- **Mask** (`mask.js`). One SDF surface: brows fused into a knotted frown, hooded slanted sockets,
  cheekbone facets, snarl cheeks, a muzzle the lip grows out of, broad cheek guards and a blade at
  each mouth corner. Folds, frown lines, crow's feet and lid rims are laid onto the finished base
  surface. Baked `aAO`, `aCurv`, `aGlow`, `aBrow` feed the urushi material (`core/skin.js`): clear
  coat, fine crazing, grime in the creases, undercoat rubbed through on edges, gold dust, the eyes'
  light pooling in the sockets, and brows that lift by a vertex weight. A cloth hood closes the head.
- **Eyes.** Glossy black balls in the sockets. The iris is drawn through the refracted view ray, so
  it sits behind the cornea; slit pupil (`pupil`), limbal ring, catchlights of the key and the moon.
  Pupils follow `perf.eye` minus what the head has already turned. Upper and lower lids are sphere
  caps that blink (`eyeOpen`), squint (`happy`, `effort`, `smile`) and leave a slit in standby.
- **Mouth.** The jaw swings 0.61 rad on a hinge near the ear, between the cheek guards (no slide
  forward). Sealed `MouthCavity` with the core's `mouthMaterial({ wet, lit })`: flesh lit from the
  lips, palate ribs, a dark gullet, and the flame's own light. Eight + eight ivory crowns with a
  stained gum line, gilt-capped fangs, molars; a three-plane flame rooted on the floor of the mouth.
  `--view=mouthcam,open,lookleft,mouthsides` is green edge to edge. No tongue (owner's request).
- **Hair.** About 40 strand cards a side with a generated alpha sheet that breaks into tapering
  strands, two Kajiya-Kay lobes (key and moon), a back-lit rim, sway, a gust on each kick and lag
  against head turns. Its emissive is its own colour, so white hair stays white.
- **Armour.** The lacing is a material: one tiling data map (silk mask, shade, gold dust) plus a
  normal map on bowed lames; palette colours are mixed in the shader and the beat only raises the
  silk's emission. Cuirass, o-sode, shikoro and the throat guard all use it.
- **World.** A 4.8-unit moon centred behind the spectrum ring, a starred sky with a lit cloud bank
  and two fogged ridges, three fog cards, wet paving with lantern and moon reflections, pagodas in
  the haze, torii tunnels that climb away from the viewer, fog tinted per palette.

## Required features

| # | how |
| --- | --- |
| 1 Bust | chest-up, face in the upper-middle third, sode and cuirass fill the bottom edge |
| 2 Mouth | `perf.mouth.open` → jaw hinge; `wide` / `round` scale and push both lips; snarl with the voice; sealed lit cavity |
| 3 Eyes | lids from `eyeOpen`, irises from `perf.eye`, squint when happy, slits in standby, flare on `wake` |
| 4 Motion | head `yaw/pitch/roll + nod`; body breathes, dips on kicks (spring) and turns with the head; shoulders alternate on kicks |
| 5 Beat | every emitter follows `perf.kick`: eyes, flame, lining, gilt, silk lacing, cords, trim, mon ring, hair sheen, lanterns (rippling outward), toro, torii, leaves, pagodas, eaves, tunnel gates (55 ms a gate), sky lanterns, wisps, onibi, moon and corona, halo. Bass scales the mon, `sub` pushes it and lifts the shoulders |
| 6 Spectrum | 96 bins mirrored to 192 ink strokes + 192 caps on the moon's limb; five pooled rings, never restarted while visible |
| 7 Light | key, two rims, bloom; emissive trim from `perf.glow` × `palette.glow` |
| 8 Atmosphere | falling maple leaves in three depths, a spiral gust on kicks, moon beams, fog cards, motes, embers spat from the mouth on loud syllables |
| 9 Standby | everything dims, head bows, shoulders sink, eyes close to pulsing slits; wake flares the eyes and throws leaves and a ring |
| 10 Palettes | Crimson Shrine, Ghost Blue, Gold Lacquer, Blood Moon: each changes mask, wear, lacing, metal, torii, lanterns, leaves, moon, fog, sky and the grade |
| 11 Screens | sky, paving and fog reach past 4:1; outer torii and lanterns fill wide screens; in portrait the boughs come in and a lantern garland hangs across the top (`setView`) |
| 12 Budget | 135–157 draw calls; 265–273k triangles, about 388k on shadow frames; 1.9–2.4 ms per frame on `high` on a quiet machine |
| 13 Errors | none in the snapshot log |

`post`: no scanlines, fringe 0.3 (max 1.5 px), bloom threshold 1.12 with a firefly guard, light halation,
teal shadows against warm highlights (tints per palette), far-field depth of field, shafts from the moon.

## Notes

- `--view=lookleft` / `lookright` at the default `--at=3.4` land in the blink that a big gaze shift
  triggers; use `--at=4.3` to judge the eyes in a turned head.
- Quality tiers: the sculpt's cell size follows `cellSize()`, hair cards and leaves scale with `quality.fx`,
  the lame map with `textureScale`; depth of field and moon shafts exist on ultra / high only.
