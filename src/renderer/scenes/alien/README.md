# Xeno: Deep Signal

VOX-9, an alien envoy, sings inside a living starship's resonance chamber. A neural net glows through the skin of its cranium and pulses with the bass, and its huge almond lenses hold a slow nebula.

## Model

The head (`envoy.js`) is sculpted from signed-distance fields (`core/sdf.js`) and cached in IndexedDB after the first load. The suit (`suit.js`) and chamber (`chamber.js`) are kept from the previous version.

- **Head:** an elongated cranium tilted back, with an occipital bulb, a narrow face tapering to a fine chin, cheekbones, temple ridges, a brow line, a low nose ridge with slit nostrils, and a neck that runs into the suit.
- **Eyes:** almond sockets tilted at the outer corners, holding glossy lenses (flattened spheres).
- **Jaw:** hinged near the ear, so the chin swings down rather than back. It has a lower lip and a small trough. The upper lip is part of the head.
- **Mouth interior:** a sealed, near-black bag pinched shut at the back, with a soft glow deep in the throat.
- **Skin:** smooth and wet, with a sheen and a palette rim term. `core/skin.js` adds a neural network of glowing seams masked to the cranium (per-vertex `aGlow`), fading out over the face.

## Required features

| Feature | Implementation |
| --- | --- |
| Bust framing | Front camera; head at 1.12× scale above the suit |
| Mouth | The jaw rotates (up to 0.19 rad) and drops with `perf.mouth.open`; `wide`/`round` scale its width. Dark interior with a throat glow |
| Eyes | Nebula iris shader; the pupil tracks `perf.look`; a happy crescent; nictitating membranes close from the corners on `eyeOpen` (blinks, sleep); a flare on beats and wake |
| Head and body | `yaw/pitch/roll + nod`; the suit breathes; beat bob |
| Beat flashes | The neural net flares on beats; the suit's capillaries and resonator pulse (`suit.js`) |
| Core | The sternum resonator pumps with bass and sub (`suit.js`) |
| Spectrum + waves | `AlienStage` (`chamber.js`): runic spectrum ring, peak caps and shockwaves |
| Lighting | Key light, palette rims, the rim term on the skin |
| Atmosphere | Spores, bursts and tendrils (`chamber.js`) |
| Standby | Dims, the membranes close, the net fades; wake flashes |
| Palettes | Bioluminescent, Ultraviolet, Acid Bloom |

## Final stats (snapshot, full shot)

79 draw calls, about 324k triangles (including the shadow pass), 1.5 ms per frame, zero renderer errors.

## Known limitations

- The first load meshes the head, which takes under a second; later loads use the IndexedDB cache.
- The neural net is a procedural cell network, not authored anatomy.

## Reference pass (cathedral)

The chamber was rebuilt toward a reference painting of the envoy in a biomechanical cathedral (`nexus.js`):

- **Ribs:** glossy black organic ribs, bundled in threes and fours, rise from the floor on both sides and sweep overhead into pointed arches, four bays deep. A thin vein runs along the bundles (primary and secondary colours by bay). The old thin ribs are hidden.
- **Far wall:** a shaft of light behind the envoy, receding arch outlines of the far nave, and floor mist.
- **Crystals:** faceted teal crystal clusters hang from the walls on both sides, raked by their own small light, with a soft halo.
- **Floor:** a black mirror with five breathing, dashed rings around the envoy, reflections of the light shaft and the crystals, and fog toward the back.

**Beat glow:** on each kick the rib veins light up bay by bay from front to back, a ring of light runs out across the floor, the crystals flare, the light shaft swells, and on the envoy the neural net, eyes, suit glyphs, nerves, trim and sternum gem all surge. The voice brightens the eyes and the gem. Compare `--view=nobeat` with `--view=beat`.

## Mouth fix

The mouth interior was a near-black bag with one magenta dot, which read as a black circle. It now uses the shared `core/mouth.js` shading: dark violet lining, light falling on the floor behind the lips, a thin wet inner-lip rim, a faint magenta glow deep in the throat, and a glossy tongue resting in the jaw's trough.

## Envoy and chamber rework (2026-10-13)

- **Head (`envoy.js`):** re-sculpted as a classic, elegant envoy: tall cranium over a low sagittal crest and swept temporal lobes, high cheekbones over soft hollows, a small muzzle and narrow chin, ear slits. The almond lenses share the sockets' exact orientation, so they fill the openings instead of sitting in heart-shaped holes; the lens shader has a nebula iris with a limbal ring and slit pupil that track the cursor, fixed studio reflections, a fresnel rim and a rising lower lid when happy. A brow gem and rows of bioluminescent dots along the brows, cheekbones and temples ripple outward on every kick.
- **Jaw:** a real mandible. Every sculpt vertex below the lip line and forward of a hinge just in front of the ear is skinned to the jaw with a smooth weight: sharp across the slit (the lips part cleanly), wide along the jaw line (the cheeks stretch), and soft at the corners (the lower lip's centre follows the jaw fully, the corners stay pinned), so the opening is an almond, not a box. The jaw rotates up to 0.27 rad and glides slightly forward like a condyle. The `MouthCavity` floor uses the same corner falloff (new optional `followUV` in `core/mouth.js`). Small pearl teeth line both lips.
- **Waves:** the floor's kick ring was a single ring that restarted on every kick. There are now ten independent rings: each kick launches its own and earlier rings keep travelling outward, so a run of beats leaves a train of concentric waves. The halo's sonar pings use a pool of ten that never recycles a ping that has just started, and they expand farther and fade slower.
- **Suit:** a translucent frill of membrane fans out behind the neck; its spines light root to tip after each kick and it opens a little with the bass.
- **Chamber (`biome.js`, `nexus.js`):** drifting void jellies (bells and tentacles that contract and flare on kicks), pod pillars whose egg pods light from the floor up on each kick, lure tendrils with glowing bulbs hanging from the vault, two scrolling holographic glyph columns, a nebula and a ringed gas giant beyond the vault, and living veins in the deck that pulse outward.

Final stats: up to 116 draw calls, about 340k triangles (including the shadow pass), 2.0–2.2 ms per frame, zero renderer errors.
