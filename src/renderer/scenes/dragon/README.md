# Draco: Ember Wyrm

An obsidian dragon leans over a ledge of black rock and sings through a furnace throat. Its wings
are spread in front of a runic corona (the spectrum), and behind it a valley of lava runs out to
two volcanoes that erupt on hard beats. Three palettes: Inferno, Frost Wyrm, Void Drake.

## Files

| file | what it holds |
| --- | --- |
| `index.js` | builds the parts, the camera, the `post` look (graded per palette), the update order |
| `wyrm.js` | the dragon: SDF sculpt, scute skin, wings, frill, jaw, teeth, mouth, eyes, heart, acting |
| `stage.js` | `RunicStage`: the shared `Stage` with this scene's light rig, reflections, corona spectrum, embers |
| `world.js` | the corona disc and rays behind the head, the rune ring |
| `hellscape.js` | sky, spires, ground, ruined arcades, mist and rocks (shader planes) |
| `eruption.js` | volcanoes, lava bombs and ash, the valley vents, the lava's bounce lights |
| `breath.js` | nostril steam and embers (nothing pours from the mouth) |

## The character

- **Sculpt.** Head, jaw, horns, body and hands are signed-distance fields meshed with
  `core/sdf.js` (cached per quality tier as `dragon:<tier>`). The head is a long wedge with heavy
  brows over small deep-set eyes, cheekbones, a scalloped lip ridge, a nasal horn and a crest;
  horns carry sculpted growth rings. Thin parts (wing bones, frill spines, claws, shoulder spikes)
  are tapered tubes. The body ends behind the ledge, which is a profile swept along x.
- **Skin.** `scuteMaterial` in `wyrm.js` gives `core/skin.js` a custom relief: one cell grid in
  staggered rows, each cell tilted up toward its free edge so neighbours overlap like shingles
  (free edges point down the torso and back from the snout). `aScute` grades the size per vertex
  (fine on the muzzle and round the eyes, broad on the shoulders); `aRelief` smooths the ventral
  plates, which are sculpted. Grooves darken, raised edges wear paler, each scute varies a little.
- **Fire.** Lava shows in the scutes' own seams (the skin's separate crack grid is switched off).
  `aGlow` says how hot a region is; each kick sends a front out from the heart along `aDist`;
  `aFurnace` marks the three vents under the sternum plates. The colour runs up a deep → fire → hot
  ramp, so a kick gets hotter instead of whiter. Asleep, the seams cool to a slow ember breath.
- **Wings and frill.** Membranes are lofted between bone polylines and shaded by
  `membraneMaterial`: light from the lava shows through, darker along the veins and at the bones;
  the trailing edge is ragged (alpha to coverage) and the sheet flutters and billows in the vertex
  shader. Portrait screens raise the wings beside the horns (`setView`).

## Required features

1. **Bust.** Head in the upper middle, wings to the frame edges, hands and ledge along the bottom.
2. **Mouth.** `perf.mouth.open` drives the jaw (damped 45 open / 30 close) linearly up to `GAPE`
   = 0.36 rad (it was 0.52: the jaw is now much longer, so the smaller angle gives about the same
   gap at the lips, 0.70 against 0.65 units; never raise it). `wide` / `round` scale the jaw. The inside is a `MouthCavity` fitted to
   the sculpt with `segmentHit` (palate above, tongue bed below, cheek walls between the tooth
   rows) and drawn from the inside only, so the jaws look open along the teeth and every view
   through them lands on lit lining: `--view=mouthcam,open,lookleft,mouthsides` and `lookright`
   are all green. A throat light and ribbed gullet make the furnace; teeth are three fang
   profiles seated on the bone with a gum ridge per row; the tongue curls and sways in its
   material. A shut mouth fades the lining (`uCloseFade`).
3. **Eyes.** A shader eyeball: fibrous iris behind a cornea (parallax), a slit pupil that follows
   `perf.eye`, tightens on a kick and widens on waking, catchlights reflected from the key and the
   lava. Two lid caps per eye take `eyeOpen`, `brow`, `effort` and `happy`. Asleep the lids are
   shut and nothing on them glows.
4. **Motion.** Springs carry the head (`yaw / pitch / roll + nod`); the neck takes half of every
   turn (`aNeck` bends the body mesh in the vertex shader). The chest breathes, kicks bob the body
   and pump the wings, phrases and drops toss the head and flare the frill, waking snaps the wings
   open. Standby tucks the head aside and folds the wings forward.
5. **Beat flashes.** Everything that emits follows `perf.kick`: seams, vents, heart halo and
   light, eyes, throat, membranes, ledge fissures, horn rims, spectrum shards and caps, rune
   bands and runes (delayed), corona, lava rivers, falls, braziers, rock crests, smoke, craters,
   vents and the bounce lights. Bass drives the seams and the heart; the sub pumps the heart halo;
   the voice lights the frill and the throat.
6. **Spectrum.** The shared halo as a corona: 192 tapered shards with peak caps round an eclipsed
   disc, eight pooled shockwave rings (a visible ring is never restarted).
7. **Lighting.** A warm key focused on the face (shadows), a lava-coloured rim against a cool one
   from the sky, a sky / lava hemisphere, reflections of the lava field below and the sky above,
   and two lava bounce lights (the vent lights in `eruption.js`) that flare with eruptions.
8. **Atmosphere.** Rising ash and embers with bokeh, embers off the lava beside the ledge,
   nostril steam, eruptions, ground mist, lightning inside the smoke, rays from the corona.
9. **Standby.** Everything dims with `perf.dim`; the wyrm sleeps; `perf.wake` flares it awake.
10. **Palettes.** Extra keys per palette: `armor`, `horn`, `membrane`, `back` (light through the
    wings), `seam` (the wyrm's own fire), `eye`, `flesh`, `rim`, `sky`, `key`, `lava`, `lavaDeep`,
    `lavaGain`, `fireGain`, `shadows`, `highlights`, `warmth`.
11. **Any screen.** Backdrops and the ledge run past 4:1; portrait raises the wings and the
    spires. Checked at 2560x720 and 720x1280.
12. **Look.** No scanlines, a light fringe, warm halation (none on Frost), a firefly guard,
    split-tone grade per palette, far-field depth of field, heat haze behind the wyrm, corona rays.

## Performance (1920x1080)

| tier | draw calls | triangles | avgFrameMs |
| --- | --- | --- | --- |
| high | 87 (+6 shadow) | 169k, about 293k with the shadow pass | 1.5 |
| balanced | 80 | 119k | 1.5 |
| battery | 79 | 93k | 1.5 |

Only the head, jaw, horns, body and hands cast shadows. `update()` allocates nothing.
