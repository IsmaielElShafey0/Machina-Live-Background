# Draco: Ember Wyrm

An obsidian dragon looks down at the viewer from inside a ring of runic spectrum shards. Lava glows through the seams of its scales, a molten heart pumps with the bass, and veined wings frame the ring.

## Model

The dragon (`wyrm.js`) is sculpted from signed-distance fields (`core/sdf.js`) and meshed once at load. The meshes are cached in IndexedDB (`sdfCache`), so later loads skip the meshing.

- **Head:** cranium, crown, a tapered snout with a nasal bridge, flared nostrils, heavy brows, cheekbones and recessed eye sockets, all smooth-blended. The head is tilted down about 11°, so the wyrm looks down at the viewer and the top of the snout faces the camera.
- **Horns:** a separate bone-material mesh with a swept main pair, a rear pair, brow and cheek spikes, and a crest.
- **Jaw:** hinged at the back of the skull. It has a trough for a forked tongue, conical fangs (an overbite with two long canines) and lower teeth.
- **Mouth interior:** a sealed `MouthCavity` (`core/mouth.js`): the roof lines the palate between the upper tooth rows, the floor lines the jaw's trough between the lower rows, and the cheek walls run just inside the teeth from the snout tip back to the hinge, so no head turn shows the cavity's outside or the scene behind. A small molten light in the throat lights the forked tongue from inside.
- **Teeth:** every fang is dropped onto the sculpted bone (the palate under the snout, the rim of the jaw), moved in from the lip edge until the surface under its root is flat enough, and sunk into it; one merged mesh per row. (They used to sit on a fixed line that hung up to 3 cm below the snout and above the jaw.)
- **Body:** chest, pectorals, shoulders, upper arms, trapezius and an S-curved neck. Ridged ventral plates run up the neck and chest. A socket in the sternum holds the heart.
- **Wings:** bones (arm, thumb, four fingers) on a pivot at each wing root. Membranes are built from the bone curves, with scalloped trailing edges and billow.
- **Detail:** `core/skin.js` adds flat-plate scales, lava seams masked per vertex (concentrated around the heart, throat and jaw line) and baked ambient occlusion.

## Required features

| Feature | Implementation |
| --- | --- |
| Bust framing | Front camera; head in the upper-middle third, chest and wings filling the bottom |
| Mouth | `perf.mouth.open` drives the jaw (up to 0.62 rad). `wide`/`round` scale the jaw width. Sealed interior, throat glow, mouth light |
| Eyes | Amber slit-pupil shader; the pupil follows `perf.look` and dilates with level and wake. Scale lids close from `eyeOpen`; `happy` lifts the lower lid; standby shuts them |
| Head and body | `yaw/pitch/roll + nod`; breathing chest; beat bob; wings flex on beats and pump with `sub` |
| Beat flashes | Lava seams flare on `audio.beat`; nostrils puff smoke on kicks and ember sparks on strong ones |
| Core | The molten heart scales with `sub`; its light and halo swell with `bass` |
| Spectrum + waves | `RunicStage`: 192 shard bars with peak caps and beat shockwaves, placed in front of the wings |
| Lighting | Key light plus palette-colored rims, narrowed so they light the head and chest and miss the wing tips |
| Atmosphere | Embers, nostril smoke (`breath.js`), dust, volcanic sky (`world.js`) |
| Standby | Everything dims, the lids close, the wings droop, smoke keeps rising; wake flashes the eyes and seams |
| Palettes | Inferno, Frost Wyrm, Void Drake |

## Final stats (snapshot, full shot)

105 draw calls, about 374k triangles (including the shadow pass), 1.5 ms per frame, zero renderer errors.

## Known limitations

- The first load meshes the model, which takes about 1–2 s; later loads use the IndexedDB cache.
- The rims are narrow spotlights, so the wing membranes rely on their own vein glow and rim term to read against the dark.

## Reference pass (hellscape)

The world was rebuilt toward a reference painting of the wyrm in a volcanic underworld (`hellscape.js`, procedural shader planes from `core/backdrop.js`):

- **Sky:** domain-warped smoke, black at the top and lit orange from below, with a hot glow along the horizon.
- **Spires:** two rows of jagged basalt spires, tall at the sides and low behind the wyrm, with columnar striations, lava-lit edges, mist at their feet and lava falls pouring down some of them.
- **Ruins:** gothic arcades of block masonry at both edges, with broken tops, pointed arches, lit moldings and a rune banner hanging inside each arch (rings, diamonds, chevrons and bars on a gold spine).
- **Valley:** cracked basalt with faint glowing veins and two lava rivers winding out of the distance. Dark crust plates drift on the flow while the gaps and the centre burn.
- **Foreground:** jagged rocks in the bottom corners, rim-lit by the lava, with glowing cracks.
- **Wyrm:** tan ventral plates on the throat and sternum (they barely glow), softer scale relief, and a cleaner bump: `core/skin.js` now uses analytic gradients, which removed the glittering 2×2-pixel noise.

**Beat glow** (`KickEnvelope` from `core/glow.js`): on each kick the lava rivers, falls and cracks surge, the rune banners flare (a beat after the kick), the horizon glows, the runic ring brightens, and on the wyrm the seams, wing veins, molten heart and eyes all flare. The voice brightens the eyes. Compare `--view=nobeat` with `--view=beat`.

## Mouth fix

The old mouth shader was darkest right behind the lips, which showed as a black edge around the opening. It now uses `core/mouth.js`: wet red flesh at the lips and floor, darkening toward a lava-lit throat, with a glossier forked tongue. The separate molten throat disc is retired; the throat light is part of the shader.

## Mouth and eruptions rework (2026-10-15)

- **Mouth:** the jaw follows `perf.mouth.open` syllable by syllable (snappy open, slightly softer close; measured about one frame behind the voice at 60 fps, full range). A curve lifts small openings so quick words still read. The gape is 0.52 rad, and the head lifts slowly with the phrase (a smoothed envelope, not every syllable), so the open mouth faces the viewer instead of splitting down over the throat.
- **Nothing pours from the mouth any more.** The particles that fell from it while it sang (they looked like liquid) are gone; nostril steam and wake embers stay (`breath.js`).
- **Volcanic eruptions (`eruption.js`):** two volcanoes stand on the horizon in front of the basalt spires; they smoulder all the time (glowing craters, lava rivers, lazy smoke) and spit lava on strong kicks. A hard beat (a kick clearly harder than the recent ones, or a big hit out of a quieter stretch) blows a lava vent in the valley pool beside the wyrm: a thick geyser of molten rock with droplets streaking out of it, ash rolling up lit from below, embers raining back down, an orange light washing over the wyrm from that side, the volcano on that side erupting with fresh lava running down its flanks, and the whole valley's lava flaring. Sides alternate. In steady loud music a strong kick also sets one off once 20 s have passed; never more often than every 5 s, never while asleep. Narrow screens bring the vents in so the geysers stay in frame (`setView`). Frost erupts ice-blue, Void violet.
- Review an eruption with `--view=erupt` (it starts one second before the default capture; vary `--at`), hide the effects with `--view=noerupt`.
