# Aiko: Neon Idol

A virtual idol sings on a glass-railed rooftop above a moonlit neon city and river. Everything is procedural: her artwork is drawn on canvases in code at load, the city, sky, floor and effects are shaders and simple meshes. Nothing is downloaded.

## The character (fixed design)

Aiko follows the owner's reference portrait and does not change with the palette: long wavy dark-brown hair with side-swept bangs parted on her right and a long lock over part of her left eye, pale blue eyes, a thin black choker, a black camisole with fine straps, an oversized navy denim jacket worn off her left shoulder (brass buttons, flap chest pockets) and over-ear headphones (band over the crown, cups over the ears, both cups equally bright). Palettes tint only the neon: city, rail, speakers, halo, the jacket's EL wire and the headphone LEDs.

Hair rules: every piece is one continuous `Sheet` painted by `paintHair` as brushed strands (hair.js, configured in art.js). Only the outer edge of a piece is inked, there are no outlined locks inside it and no flat fills; the crown stands slightly proud of the headphone band all round. The bangs are side-swept from the part as one smooth mass: the short sheet's inner edge tucks under the main sheet (no skin at the parting), and the main sheet's lower edge runs as one diagonal from the brow across the outer third of her left eye, where the same surface gathers into a broad lock that falls past the cheek. Tips along that edge are shallow and uneven, never wedges of forehead.

## Files

| file | what it holds |
| --- | --- |
| `index.js` | `createScene`: camera, the `post` look, wiring |
| `character.js` | `Aiko`: the layer stack, rig, acting, light levels |
| `art.js` | the painted layers (face, body and jacket, wire, headphones, hair configuration) and `texture()`, which also builds each layer's aux map |
| `hair.js` | `Sheet` and `paintHair` |
| `material.js` | `artMaterial` (relit painted layer), `wireMaterial` (EL wire), `ringMaterial` (cup LED ring), the shared shell and tint GLSL |
| `face.js` | `IdolFace`: analytic eyes, brows and mouth |
| `world.js` | `IdolWorld`: Stage (lights, halo, beams), petals, bursts, hearts, mist |
| `skyline.js` | sky, moon, two city layers with river and bridges, the spire |
| `rooftop.js` | wet floor, glass rail, lamps, speakers, planters |

## How she is built

- **2.5D stack.** About a dozen painted planes, parented group -> body -> head, drawn in an explicit `renderOrder`. Depth follows the anatomy: cups and skull outline on the head's own plane, the face on a shell that bulges forward, the bangs on a wider shell in front of it, the back hair behind. A head turn therefore slides the features over the face and the face over the hair; the torso leans and shifts with it.
- **Relighting.** Nothing in three's light rig reaches flat art, so `artMaterial` lights it. Each layer has a small aux map: the outward direction and nearness of its silhouette edge (from a blurred copy of its alpha) and, for hair, the position along each strand. From it the shader adds a neon rim (secondary colour on her right, primary on her left, each only on its own side), a broad wash of the same two colours across fabric and skin, an ambient tint and the standby dim. Kicks alternate which side takes the full flash; levels are capped so the neon keeps its hue.
- **Hair.** The bright sheen band is computed live from the strand map and slides as she nods; a second band sits further down the long hair. The vertex shader sways each piece from one damped spring, adds a travelling wave and sends every kick down the hair as a ripple.
- **Face.** Painted in passes: base gradient, soft cheek and socket forms, the bangs' cast shadow (soft fall plus a crisp cel edge), one cel shadow down the side away from the light, a small nose, blush with hatch strokes on its own layer, and the head's shadow on the neck.
- **Eyes** (`face.js`, shader): large irises with a depth gradient, limbal ring, fibres, the lid's shadow, catch-lights that lag the iris, a neon crescent that flares on the kick, a tapered upper lash line with a wing, lower lashes, lid crease and tapered brows. Pupils follow `perf.eye`; lids follow `perf.eyeOpen` and tighten with `perf.effort`; brows follow `perf.brow`; `perf.happy` brings the `^ ^` smile, standby a closed downward arc, `perf.wake` a star in each eye. Lashes and brows are drawn once more, faintly, over the bangs.
- **Mouth** (`face.js`, shader): one continuous shape from `perf.mouth.open / wide / round` (the opening is fed straight through, never re-widened). Soft lips, a lit cavity that deepens to the throat, an upper tooth ribbon with its shadow, lower teeth on wide vowels, a tongue with groove and highlight, a wet inner rim. The line ends in round points. Being a drawing, it can never show the background; `--view=mouthsides` paints the opening green and `camera.closeup.mouth` aims `--view=mouthcam`.
- **Jacket.** Denim with twill and slubs, a dropped armhole, yoke and panel seams with double topstitching, pocket patches and flaps, brass buttons, bound buttonholes, fold shading and the front locks' shadows. The EL wire runs just inside the edge of every panel, collar and flap: a dark casing painted on the fabric and a light core (`wireMaterial`) that shares its level with the headphone LEDs. Each kick runs down it from the collar to the hem.
- **Headphones.** Painted with form shading (band, sliders, yokes, cushions, shells). Each cup's outer plate carries a 24-segment LED ring driven by the spectrum (lows at the bottom), a hairline ring and a hub that answers her voice.

## Required features

| feature | how |
| --- | --- |
| Bust framing | fov 30, camera `[0, 1.35, 8.8]`, `minAspect` 1.62; camera life on |
| Mouth | see above |
| Eyes | see above |
| Head and body motion | `perf.yaw / pitch / roll / nod`, breathing, beat bob, torso lean, hair spring |
| Beat flashes | everything follows `perf.kick`, each light later the further it is from her: cup rings and rims (0), jacket wire (collar to hem), rail (0.10 s), lamps (0.16 s), spire (0.18 s), planters (0.22 s), every building on its own delay, then a ring of light across the city per kick (pool of six). Voice drives the cup hubs, the choker glow, the rail's left neon and the secondary windows |
| Bass core / sub pump | two speaker stacks: woofer cones pump with `audio.sub`, their rings burn with the bass |
| Spectrum and waves | Stage halo: 192 tapered bars with peak caps, eight pooled shockwave rings; rings of hearts once a bar from a pool of four (none restarted) |
| Lighting and bloom | Stage key and rims for the terrace props; the character is lit by `artMaterial` |
| Atmosphere | petals behind her, a few large soft ones in front at the frame's edges, note and star bursts on kicks, mist over the river, searchlights, beams |
| Standby | everything dims with `perf.dim`, eyes close, head droops, a cool cast, `z` glyphs; waking bursts and sparkles |
| Palettes | Sakura Neon, Midnight Aqua, Citrus Pop |
| Any screen shape | all layers span 4:1; on tall screens `setView` raises the towers, moves the spire in beside her and lifts the moon above the halo |
| Look | `post`: neutral tone curve (painted colours reach the screen), no scanlines, low edge-only fringe, far-field depth of field on high / ultra |

## Budget (1080p, high tier)

About 94 draw calls, 32k triangles, 1.7 to 2.6 ms a frame on a shared machine. Character textures are about 72 MB (were 187 MB): the mirrored back-hair halves share one texture, sparse layers were replaced by shaders, sizes follow `quality.textureScale`, and each canvas is released once uploaded. `update()` allocates nothing.

Review flags: `nohalo`, `nobeams` (Stage beams and the sky's searchlights), `nodust` (petals and bursts), `mouthsides`.
