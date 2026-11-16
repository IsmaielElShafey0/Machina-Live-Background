# Xeno: Deep Signal

Xeno, an alien envoy, sings in the living cathedral of a deep-space resonance chamber: bone ribs close overhead in pointed arches, haze hangs between the bays, jellies drift through the nave, and a shaft of light stands behind the singer. Light lives inside the envoy (lattice under the cranium, irises, throat, the organ in its chest) in the palette's secondary colour; the chamber around it glows in the primary.

## Files

| file | what it holds |
| --- | --- |
| `index.js` | scene contract, the `post` look, camera life, the shared kick envelope |
| `envoy.js` | head and neck (one SDF sculpt), GPU rig, eyes and lids, mouth lining and teeth, markings, barbels |
| `suit.js` | carapace (SDF sculpt), its emissive map, the resonance organ, the hood |
| `chamber.js` | `AlienStage`: light rig, spectrum halo and sonar pings, spores, vault shafts |
| `nexus.js` | cathedral: ribs and keystones, script on the gate arch, crystals, haze, far wall, deck, foreground |
| `biome.js` | jellies, pod pillars, lure tendrils |
| `organic.js` | tapered tube builder, small helpers, the five-stroke script |

## Model

- **Head and neck** are one surface, polygonized at cell 0.02 with two relax passes (about 79k triangles). Baked per vertex: occlusion (`aAO`), thinness (`aThin`), colour zones (dark petrol dome, pale muzzle and throat, saturated lips and socket rims, dark wet flesh inside the mouth), the lattice mask (`aGlow`), distance from the brow gem (`aDist`) and the jaw weight (`aJaw`).
- **Nothing is re-uploaded per frame.** The jaw, the neck (its base stays with the body while the head turns), the brow, cheek and nostril offsets, the swelling throat pouch and the throb of the lobes are all applied in the vertex shader. A coarse copy of the sculpt (cell 0.05) casts the shadow; the fine mesh is drawn once.
- **The mouth is sculpted open** (`JAW_BIND`) and closes by turning the jaw back up: a slit thinner than a mesh cell cannot be meshed cleanly, and that is what tore the old corners. The lower lip takes less of the jaw's travel toward the corners, which are pinned, so the opening is an almond.
- **Skin** (`core/skin.js`): fine pores, occlusion, a two-colour fresnel rim (primary left, secondary right), back-light transmission through thin parts (lips, nostrils, ear slits, socket rims) from the shaft's position, glowing seams under the dome with a front that runs from the brow gem to the nape on each kick, and clouds of light at two parallax depths below them. The dome is glossier than the face.
- **Carapace**: three stepped lames per shoulder, clavicle ridges, gorget, sternum cradle, costal plates and seam grooves in one SDF shell (front only, about 50k triangles). A canvas emissive map (channels, forking capillaries, photophores, short inscriptions) is projected from the front; a wave runs out from the organ on each kick.

## Required features

| Feature | Implementation |
| --- | --- |
| Bust framing | fov 30 at `[0, 1.56, 9.6]`, head at 1.12× above the carapace |
| Mouth | `perf.mouth.open` → jaw angle (`pow(open, 0.9) × 0.27` rad from closed, unchanged); `wide` / `round` scale the jaw's width. A `MouthCavity` lining fitted to the sculpt with `segmentHit`: its rim ends inside the lips and beyond the corners, its floor takes the skin's own jaw weights. Teeth are instanced and seated on the lining every frame (no visibility switch); a tongue rides the jaw |
| Eyes | obsidian `MeshPhysicalMaterial` lenses (real reflections) with an iris injected at three parallax depths; the iris follows `perf.eye`, the slit pupil widens with the level and narrows on a kick; flare is iris colour, capped. Two geometric lids per eye turn about the lens axis: blinks, a raised lower lid for `happy` and `effort`, closed lids with a lit sliver in standby; a nictitating film leads the blink |
| Head and body | `yaw / pitch / roll + nod`; the bust breathes and bounces on a spring; brow, cheeks and nostrils follow `perf.brow / smile / breath` |
| Secondary motion | hood (springs: flare per kick, wider on `perf.phrase`, held through a drop, lag behind the head), two barbels on springs, throat pouch (`perf.sing`, voice), gills (bass, snare) |
| Beat flashes | one `KickEnvelope` for the scene. Lattice front, markings, eyes, teeth, gills, organ, carapace map and seams, hood, barbels, halo, rib veins (floor to apex, bay after bay), script on the gate arch, crystals, keystone seeds, deck rings, jellies, pods, lures, haze, shafts, nebula, giant, light shaft |
| Core | the resonance organ swells with `audio.sub` and lights chin and chest (Stage core light) |
| Voice | throat light, throat pouch, brow gem, eyes, inscriptions |
| Spectrum + waves | Stage halo: 192 bars with caps; ten pooled pings that start behind the first rib bay. Deck rings: a pool of ten, a new ring takes a free slot |
| Lighting | warm key upper left (shadows), narrow rims from behind, back spot at the shaft, secondary floor bounce, organ light, weak frontal fill |
| Atmosphere | spores (bokeh in front of the focus), kick puffs from the shoulders, two vault shafts, haze cards, foreground fronds and lens spores |
| Standby | everything dims, lids close, the hood droops; waking flares the lattice and releases spores |
| Palettes | Bioluminescent, Ultraviolet, Acid Bloom, Auric Indigo (primary = chamber, secondary = the envoy's inner light); extra keys `skin`, `shell`, `shadow` |
| Any screen shape | `setView`: side aisles (instanced arches), spread jellies and a brighter nebula past 2:1; on tall screens the vault closes above the envoy, the giant moves up, jellies rise and the haze thins with the camera's pull-back |
| Look | no scanlines, fringe 0.3, wide soft bloom, streak 0.1, depth of field and rays from the shaft (high / ultra), per-palette shadow tint |
| Quality tiers | `fx` gates haze cards, foreground, jelly count; `textureScale` the emissive map; `cellSize` the sculpts |

## Stats (high tier, 1920×1080)

84 draw calls, about 256k triangles plus the shadow proxy, 1.3–1.7 ms per frame, no renderer errors or shader warnings. Battery tier: 67 draw calls, 167k triangles.

## Limits

- The first load meshes two sculpts (about two seconds); later loads use the IndexedDB cache, one entry per quality tier.
- The lattice and the capillaries in the seams are procedural cell networks, not authored anatomy.
