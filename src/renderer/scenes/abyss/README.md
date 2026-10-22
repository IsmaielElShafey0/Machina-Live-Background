# Abyss: The Lure

A hadal anglerfish sings in the deep, lit by its own lantern. Bioluminescent photophores ripple across its warty skin, its gill slits pump with the bass, and the sonar spectrum ring answers behind it.

## Model

The fish (`angler.js`) is sculpted from signed-distance fields (`core/sdf.js`) and cached in IndexedDB after the first load.

- **Head:** most of the fish. Skull, forehead dome, muzzle, gill cheeks, eye bumps with sockets and a brow ridge. The mouth line droops at the corners, and everything below it is cut away for the jaw.
- **Jaw:** a massive underbite and the widest part of the fish, with a trough inside. Long curved needle teeth (instanced) rake back toward the throat. The lower fangs stand in front of the upper lip even when the mouth is closed.
- **Mouth interior:** a sealed `MouthCavity` (`core/mouth.js`) fitted to the sculpt: its rim runs along the upper lip, the roof lines the palate, the floor lines the jaw's trough and stops under the upper lip, cheek walls close the corners, and the gullet narrows to a throat that stays in front of the body (the body's skin used to show at the back of the mouth). Mauve lining, bioluminescent dots and a small glow deep in the throat.
- **Lure:** a tapering rod arching from the forehead, ending in a bulb (esca) that dangles between the eyes, with filaments. Its point light lights the face and swells with the voice.
- **Body:** belly and flanks behind and below the head, kept out of the mouth cavity. The existing translucent rayed pectoral fins (`fins.js`) are re-attached to the flanks.
- **Spines:** dermal spines along the brow, and dorsal fin rays behind the lure.
- **Bioluminescence:** photophores scattered onto the sculpted surface (projected with `surfacePoint`), two curved constellations across the cheeks, and a lateral line on the body. Three glowing gill slits sit on each cheek.
- **Skin:** `core/skin.js` warts relief, wet clearcoat, a bioluminescent rim term and baked ambient occlusion.

## Required features

| Feature | Implementation |
| --- | --- |
| Bust framing | Front camera; the head fills the upper-middle area, the jaw, belly and fins fill the bottom |
| Mouth | The jaw drops with `perf.mouth.open` (up to 0.5 rad); `wide`/`round` scale it. Sealed dark interior with a throat glow |
| Eyes | Beady eye shader with a reflective glowing ring; the pupil tracks `perf.look`. Lids close from `eyeOpen`; `happy` lifts the lower lid; the ring flares on beats and wake |
| Head and body | `yaw/pitch/roll + nod`; breathing; beat bob; the lure sways on a spring and dips with the nod |
| Beat flashes | Every photophore lights on beats; gill slits pulse |
| Core | The lantern bulb scales with `sub`; its halo swells with `bass`; the gills pump with `sub` |
| Spectrum + waves | `SonarStage` (`ocean.js`): bars, peak caps and beat shockwaves |
| Lighting | Key light, palette rims and the lure's lantern |
| Atmosphere | Marine snow, bubbles, jellyfish and light shafts (`ocean.js`) |
| Standby | Dims, lids close, the lantern drops to an ember; wake flares the eyes and lantern |
| Palettes | Hadal Teal, Violet Trench, Toxic Bloom |

## Final stats (snapshot, full shot)

73 draw calls, about 390k triangles (including the shadow pass), 1.3 ms per frame, zero renderer errors.

## Known limitations

- The first load meshes the model, which takes about 1–2 s; later loads use the IndexedDB cache.
- The pectoral fins are the previous scene's rayed fins, repositioned rather than re-sculpted.

## Reference pass (trench)

The world was rebuilt toward a reference painting of the angler in a deep trench (`deepsea.js`, procedural shader planes):

- **Water:** a blue gradient with god rays fanning down from the surface, a caustic shimmer near the top and ghostly far ridges.
- **Rock walls:** layered cliffs at both sides with strata, ledges lit from above and tiny bioluminescent specks. A school of fish circles slowly in the open water on the right.
- **Corners:** dark boulders crowned with six clusters of glowing anemones (tendrils that sway, with bright bulb tips). Their bases sit exactly on the shader-drawn ridge, computed once on the CPU with the JavaScript noise twins.
- **Jellyfish:** seven now, brighter, with a lit crown and tentacles.
- **Angler:** a scaled skin instead of warts, and a clean bump (analytic gradients in `core/skin.js`).

**Beat glow:** on each kick the anemone tips flare in a ripple outward from the fish, the jellyfish flash, the specks on the rocks blink, the light shafts swell, and the photophores, eyes, gills, lantern and fin rays surge. The voice swells the lantern. Compare `--view=nobeat` with `--view=beat`.

## Mouth and darkness pass

- **Mouth:** the cavity used to end in a wide flat back wall, which read as a black circle (or as a teal dome once lit). A gullet now recedes behind the mouth: six extra rows narrow into the head, and they close from the floor up so no head skin shows. The lining is dusky flesh with bioluminescent dots that flash on the kick, and a focused teal glow sits deep in the throat (`core/mouth.js`).
- **Darker sea:** the water, god rays, rock walls and boulders were darkened, and so were the key, hemisphere and environment light. The kick now flashes the key light and the under light, so beats light the fish.
- **More detail:** a mid-distance layer of rock pinnacles (one pierced by an arch) crowned with lacy sea fans; swaying kelp with bioluminescent beads in the trench and on the boulders; glowing polyps on the rocks; drifting motes in the open water; seven smaller jellyfish deeper in the trench; and a faint giant silhouette that glides across the far water every few minutes.
