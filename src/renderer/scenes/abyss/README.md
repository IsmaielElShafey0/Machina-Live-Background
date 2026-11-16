# Abyss: The Lure

A hadal anglerfish hovers in a trench and sings. The only warm light in the scene is its own lantern: the bulb on the end of its fishing rod is the key light, and it swings. Everything else is cold bioluminescence that answers the beat.

## Files

| file | what it holds |
| --- | --- |
| `index.js` | the scene: one `KickEnvelope` shared by everything, the camera, the `post` look |
| `angler.js` | the fish: sculpt, skin, mouth, teeth, eyes, lure, photophores, barbel |
| `fins.js` | the pectoral fins |
| `ocean.js` | light rig and sonar ring (`Stage`), marine snow, bubbles, jellyfish, lanternfish |
| `deepsea.js` | the trench: five procedural backdrop layers |

## The fish

Sculpted from signed-distance fields (`core/sdf.js`), meshed once and cached in IndexedDB per quality tier.

- **Pose:** a slightly turned hover (`BASE_YAW`, with the eyes turned back to the viewer), drifting slowly; each kick knocks it down on a spring.
- **Head and jaw:** humped skull, arched brow crests over small deep-set eyes, rolled lips, three carved gill slits per cheek, a scar, a dorsal sail of five webbed rays. The jaw is a scoop wider than the head all round (the underbite), with throat pleats under the chin and a branched barbel whose tips glow with the voice. A little 3D noise breaks the mirror symmetry.
- **Mouth:** one piece of anatomy shared by the sculpt, the lining and the teeth (top of `angler.js`). The lining (`MouthCavity`) is a funnel from the gullet to a rim buried inside the lips; head and jaw are hollowed along the same surfaces with a clearance (`GAP`), so skin can never poke through it. The jaw's rim closes in front of the upper lip, so nothing shows between the lips when shut. Behind each mouth corner a web of skin hangs from the lip line into a slot of the jaw: it stretches into view as the jaw drops and covers the lining's cheek walls from outside. The body keeps clear of everything the dropping jaw sweeps through. The lining is wet (`mouthMaterial({ wet, lit })`), ribbed down the gullet and lit by the lantern; a tongue rides the jaw.
- **Teeth:** two rows per jaw of lathe-turned glass fangs, irregular in length and lean. The lower outer row stands on the jaw's rim in front of the upper lip; the others come through the gums of the lining. Dark core, bright edges, stained roots.
- **Eyes:** the iris is a disc set back inside the globe and seen through the cornea's refraction (`EYE_FRAG`); the pupil dilates, the tapetum flashes; a separate cornea carries the real catchlights. Skin lids.
- **Skin:** `core/skin.js` with a custom relief (`SCALES`): each cell is a plate that rises towards the tail and drops into the next groove, so the scales overlap along the body. Baked per-vertex zones keep lips, lids, snout tip, belly and pleats smooth; albedo is mottled, the belly paler, lips dusky and wet; grooves darken; baked occlusion and thinness drive ambient shading and the light that soaks through lips, crests and webs.
- **Lure:** a slender jointed rod that bends on a spring (vertex shader, driven by the head's turning and by kicks), a hot core inside a veined membrane that swings under it, soft glow sprites, and seven filaments (`ribbon`) with beads (`GlowField`).
- **Photophores:** lens organs lying flush in the skin, in anatomical rows (both lips, orbits, brow crests, cheek arcs, lateral line, throat pleats, pouch). Each mesh bakes the glow they shed on the flesh round them.

## Required features

| feature | how |
| --- | --- |
| Mouth | The jaw swings `perf.mouth.open × 0.5` rad, linearly. `wide` spreads it a little, `round` narrows it and pushes it out; the tongue follows. |
| Eyes | Lids from `eyeOpen`, pupils from `perf.eye`, brows and squeeze from `brow` / `effort`, lower lid lifts with `happy` / `smile`, tapetum and lantern flare on `wake`. |
| Head and body | `yaw / pitch / roll + nod`, breathing, hover drift, a kick bob; rod, bulb, barbel and fins lag on `Spring`s. |
| Beat glow | Lantern, rod band, filaments, eyes, photophores (a wave leaving the lure), flesh glow, gill slits, teeth, mouth dots, barbel tips, fin rays (root to tip), sonar ring, jellyfish, lanternfish, snow, anemones, polyps, sea fans, motes, shafts. The voice drives the lantern, both lip rows and the barbel. Everything is scaled by `perf.dim`. |
| Core | The lantern core swells with `sub`; gill slits and the throat pouch pump with it. |
| Spectrum and waves | The stock `Stage` halo: 192 bars, caps, eight pooled rings (a visible ring is never restarted). |
| Lighting | Key: a shadow-casting spot on the bulb (coarse proxies cast, so the shadow pass costs about 30k triangles). A cold spot from the surface, palette rims, a fill under the chin. |
| Atmosphere | Marine snow lit by the lantern (near flakes are large and soft), bubbles from the mouth, from the gills on kicks and from the lantern on waking, light shafts, jellyfish, lanternfish. |
| Standby | Lids shut, the rod droops, the lantern sinks to an ember, everything dims; waking flares the lantern and eyes and bursts bubbles. |
| Palettes | Hadal Teal, Violet Trench, Toxic Bloom. The skin keys are dark and dull on purpose: hue comes from the lights. |
| Any screen shape | Layers reach past 4:1; twelve anemone clusters, more jellies and a second school stand beyond 16:9. On portrait screens (`setView`) walls, spires, kelp and fronds grow, the snow column rises, and jellies and lanternfish gather into the frame. |
| Look | `post`: no scanlines, little fringe, wide low-threshold bloom, cool shadows against the lantern's highlights, far-field depth of field, shafts from the lantern, a slow refraction wobble behind the fish. |

## The trench (`deepsea.js`)

Five shader planes: far water (god rays, the lantern's light hanging in the water, motes, hazy ridges, a passing giant), cliffs, pinnacles with sea fans and kelp, boulders with anemones, and soft dark fronds between the fish and the lens. The sea stays dark: rock is shaped by light (a cold wash from above, the lantern's warm pool, the anemones' own glow) and each layer fades into the water's haze with distance. Anemone bases are worked out once on the CPU (`rockTopJS` mirrors the shader's `top()`: change both together).

## Performance (snapshot, 1920×1080)

| tier | draw calls | triangles | frame |
| --- | --- | --- | --- |
| ultra | 82 | 286k (+ about 30k on shadow frames) | 1.5 ms |
| high | 82 | 249k (+ about 28k on shadow frames) | 1.5 ms |
| balanced | 73 | 173k | 1.3 ms |
| battery | 71 | 134k | 1.2 ms |

No allocations in `update()`. The first load meshes the fish (a few seconds); later loads use the cache.

## Review flags

`nohalo`, `nobeams`, `nodust`, `nowater`, `nofar`, `norocks`, `nofore`; `gazeleft`, `gazeright`, `wake` (local probes in `index.js`). Mouth checks: `mouthcam,open,lookleft,mouthsides`, and the same with `lookright,lookdown`.
