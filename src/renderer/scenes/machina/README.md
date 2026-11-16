# Machina: Cyber Mech (MX-07)

The namesake scene and the app's default (and its fallback when another scene fails to load): a combat mech bust with an LED visor face, a hinged steel jaw, a speaker chest and a reactor core, singing in its docking bay.

## Files

| file | what it holds |
| --- | --- |
| `index.js` | Stage options (lights, reflection environment, halo, beams), camera, the `post` look, the scene contract |
| `robot.js` | `Robot`: the mech (about 600 primitives merged per moving part), its materials and shaders, all acting |
| `world.js` | `World`: the docking bay, nine draw calls, shaded by its own small lighting model |
| `scene.json` | five palettes; extra keys `paint`, `metal`, `ceramic` colour the armour |

## The robot

- **Armour** is four `MeshPhysicalMaterial`s (gunmetal, light gunmetal, palette paint, light ceramic) run through `skinMaterial` with the `panels` relief: object-space plates, seams and rivets (the same plate size on every part, no UVs), darkened seams, worn edges, per-plate variation, and a two-colour fresnel rim (primary on the left of the silhouette, secondary on the right) that lifts the outline off the dark bay. An `extend` hook makes the panel seams flash as each kick passes.
- **Reflections** come from the Stage's environment with a scene-built dome (`reflections` in `index.js`): a dim studio with a horizon band in the two rim colours plus softboxes, so painted metal shows form.
- **Lighting:** key from the upper left front (casts the shadows), the two palette rims raking from behind (linear falloff, so the pauldrons do not burn out), a crown spot that carves the helmet and pauldron tops, the reactor's glow under the chin.
- **Head:** tapered helmet shell, a ceramic brow band whose peak overhangs the recessed visor, a painted stripe over the crown into the crest, cheek guards, muzzle with vent slats, recessed ear drivers with spinning gear rings and sprung antennae.
- **Body:** three overlapping plates per pauldron (cap, painted mid plate, skirt), ball joints, upper arms with hydraulic lines, exhaust stacks (the spark emitters), a unit number on one pauldron and a sensor pod on the other, pectoral plates round two woofers, trapezius and collar plates, decals from one text atlas, ribbed neck bellows with four rams.
- **Neon** is one `ShaderMaterial`. Each vertex carries `aNeon` (palette role, level, channel, kick delay), so every strip costs one draw call per moving part and the kick ripples outward from the reactor (delay 0) to the antenna tips (0.24 s).

## Required features

1. **Bust:** chest-up, centred; camera a little below the face (`fov 28`, `minAspect 1.62`).
2. **Mouth:** `jawPivot.rotation.x = perf.jaw * 0.4` (unchanged range). Two rows of bevelled teeth rooted in rails along one dental arch meet edge to edge when closed. The inside is a sealed `MouthCavity` with `mouthMaterial({ preset: 'metal' })`: a ribbed machined duct with LED studs, lit from the throat by the voice; its rim runs along the two tooth rails, its floor rides the jaw, its cheek walls stand inside the cheek guards. An additive voice display (oscilloscope line over horn ripples, no visible outline) sits at the back. Visemes: two mandible shutters in front of the mouth corners slide apart for `mouth.wide` and together for `mouth.round`; their lit inner edges follow the voice. `camera.closeup.mouth` is set, so `--view=mouthcam,open,lookleft,mouthsides` works: green inside from every angle.
3. **Eyes:** an LED dot matrix behind real glass (parallax, band-limited dots). Slab eyes with a pupil and catchlight that follow `perf.eye`, LED brow bars from `perf.brow`, a lid that wipes down to blink (`eyeOpen`, squeezed by `perf.effort`), upward arcs when `perf.happy`, closed downward lids with drifting z's asleep, a bright wipe and glitch on `perf.wake`.
4. **Motion:** head `yaw / pitch / roll + nod`; breathing; springs give the bust a dip and a left / right twist on alternate kicks, each pauldron pumps on its own beat, the antennae whip with head turns and kicks; woofer cones pump with `audio.sub`; a build spins the reactor up; each phrase (`perf.phrase`) and drop opens with a visor glitch and a flare of the crest and ear rings.
5. **Beat glow on every emissive:** all neon (trims, collar, ears, crest, fins, neck rings, jaw, shutters, antennae) through the kick ripple; chest EQ, cable dashes, hazard stripes, armour seams, visor, voice display, mouth lining, reactor and every light in the bay take `perf.kick` with their own delay. Vocals drive the mouth channel, the voice display and the throat light; snares the ear drivers, hats the antenna tips.
6. **Spectrum halo and shockwaves:** the Stage's, played on the dark resonator dish behind the head.
7. **Lighting and bloom:** see above; `post` sets a restrained bloom (`beatBloom 0.5`) so kicks do not go milky.
8. **Atmosphere:** Stage dust with bokeh, sparks from the exhaust stacks, light shafts from the truss, three haze sheets.
9. **Standby:** everything follows `perf.dim`; the visor shows closed lids and z's; the head droops.
10. **Palettes:** Neon Noir, Toxic (green / violet), Inferno (orange / red, teal accent), Glacier (cyan / blue, amber accent), Synthwave (magenta / cyan, violet paint). Ids are unchanged.
11. **Any screen shape:** the bay is built for it. Ultrawide sees the ribs, a second pair of speaker stacks, the gantry masts and outer shafts; portrait looks up past the dish at the truss ring, hanging cables, roof beams and the wall's vent fan.
12. **Look:** thin scanlines (0.016), light fringe (0.3), a little anamorphic streak, cool shadows, depth of field behind the dish on high / ultra.

## The docking bay (`world.js`)

Far: one backdrop plane painting the megastructure wall (plates, pilasters with climbing LEDs, window rows, backlit vent fans). Mid: seven portal ribs with light strips, line-array speaker stacks whose cones swell with the sub-bass, a wet deck with light lanes. Near: the resonator dish (machined grooves with a turntable sheen, a ring that runs out across it on every kick), gantry arms clamped beside the pauldrons with umbilicals, the overhead truss. Structure, strips and cones are three instanced meshes; each light's kick delay grows with its distance, so a beat runs down the bay as a wave. Counts scale with `quality.fx`.

## Performance (high tier, 1920x1080)

About 133 draw calls (plus 60 in the shadow pass), 66k triangles, 1.6–2.9 ms per frame. `update()` allocates nothing.
