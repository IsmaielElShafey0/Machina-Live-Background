# Machina scene authoring guide

Internal guide for building the built-in scenes in this repository. The public version for people making scene packages, which ships with the app, is [SCENE-API.md](SCENE-API.md).

Machina is a Windows live wallpaper (Electron + three.js r186, WebGL2). A **scene** is one complete "world": a singing character framed from the chest up, its venue, and its effects. The wallpaper listens to system audio, and the character sings along: its mouth moves with the voice and everything else reacts to the music.

The reference scene is **`src/renderer/scenes/machina/`** (a cyber mech). Read `index.js` and `robot.js` before you start. Your scene must match it feature for feature, and in polish.

---

## 1. Rules

1. **Write only inside your folder:** `src/renderer/scenes/<your-id>/` and `shots/<your-id>/`.
   Do not edit anything else: `src/main/**`, `src/renderer/*.js`, `src/renderer/core/**`, `scripts/**`, `package.json`, `docs/**`, or other scenes. Other agents work in this repo at the same time.
   If you need a change to shared code, describe it under "Requests to manager" in your folder's `NOTES.md` and work around it locally. You can copy and adapt any shared module into your folder.
2. **No new dependencies.** Don't run npm installs or fetch from the network. Available imports: `three` and `three/addons/...` (r186; see `node_modules/three/examples/jsm`).
3. **No downloaded or copyrighted assets.** Make every visual procedurally: geometry, shaders, canvas drawing, or SVG/JSON you author yourself inside your folder. You may write a Node script in your folder that generates a texture file, as long as you also commit the script.
4. **Don't launch the app** (`npm start`, `electron .`); the user's wallpaper is running. Use only the snapshot tool (section 6).
5. Keep it tasteful and safe for a desktop: no gore and no sexualized characters. Human-like characters are clearly adults.

## 2. Files

```
src/renderer/scenes/<id>/
  scene.json     manifest (required)
  index.js       exports createScene(ctx) (required)
  *.js           your modules (character rig, environment, shaders, …)
  README.md      short write-up: concept, techniques, how each required feature is implemented, perf stats
  NOTES.md       optional: open issues / requests to manager
```

### scene.json

```json
{
  "id": "<id, same as folder name>",
  "name": "Display Name: Subtitle",
  "description": "one sentence",
  "author": "GPT-6 Astra",
  "hud": { "title": "NAME", "tag": "// CODE", "vocal": "SINGING" },
  "defaultPalette": "first",
  "palettes": [
    { "id": "first", "name": "First Look", "primary": "#rrggbb", "secondary": "#rrggbb", "accent": "#rrggbb", "...": "any extra keys you need" }
  ]
}
```

You need at least **3 palettes**, and every one must look great. Each palette must have `primary`, `secondary` and `accent`. Extra keys (skin, hair, metal, …) are passed through to your `setPalette`. The app adds `palette.glow`, a factor that equalizes neon energy across hues. Multiply your emissive colors by it (the shared `Stage` already does).

## 3. The scene contract (index.js)

```js
export async function createScene(ctx) {   // may be sync or async
  // ctx = { THREE, renderer, scene, camera, quality, debug, meta, log }
  //   scene    – THREE.Scene to populate (it starts empty; you own background/fog/environment)
  //   quality  – { name, shadows, shadowSize, dust, scale, msaa }  (respect shadows + dust counts)
  //   debug    – Set of view flags (see snapshot tool); honor nohalo/nobeams/nodust if you can
  //   meta     – your parsed scene.json
  //   log(msg) – prints to the app log (visible in snapshot output)
  //   asset(file) – URL of a file in your folder, for loaders and fetch() (scenes may live outside the app)
  //   options  – the options people set for an added wallpaper ({ effects, fit, props }); built-ins can ignore it
  return {
    camera: { fov, position: [x,y,z], target: [x,y,z], minAspect: 1.62,
              closeup: { position, target, mouth } },  // closeup = face shot used by --view=close;
                                                        // mouth = [x,y,z] aimed at by --view=mouthcam
    // or: frame(camera, aspect, closeup) { … } for fully custom framing
    setPalette(palette) { … },                          // live palette switch, no reload
    setPixelScale(heightPx) { … },                      // optional: point-size scaling
    setView(view) { … },                                // optional: screen shape { aspect, fit, camera } on every resize
    update(dt, t, audio, perf, input) { … },            // every frame
    debug(flags) { … },                                 // optional
    setRunning(running) { … },                          // optional: pause videos/timers while hidden
    post: { bloom, aberration, scan, grain, vignette }, // optional: scale or turn down the finish
  };
}
```

Scenes can also be shared outside the repo as `.machina` packages; people add them from the settings window ([WALLPAPERS.md](WALLPAPERS.md)). A packaged scene's folder is served at the same place as yours, so `../../core/…` imports work unchanged, but load your own files through `ctx.asset(file)`.

The app owns the renderer, the camera object, post-processing (bloom, ACES tone mapping, chromatic aberration, scanlines, grain), the HUD, audio capture and the frame loop.

### `audio` (shared AudioEngine; all values are smoothed and auto-gained to 0..1)

| field | meaning |
| --- | --- |
| `jaw` | lip-sync opening from the voice band (prefer `perf.mouth.open`) |
| `voice`, `sibilance`, `tone` | voice energy; "s/t" energy; vowel color, −1 (oo) … +1 (ee) |
| `sub`, `bass`, `lowMid`, `mid`, `high` | band energies |
| `level`, `energy` | fast overall loudness; slow mood intensity |
| `beat`, `beatCount` | jumps to 1 on each kick, decays in ~0.2 s; kick counter |
| `spectrum[96]`, `peaks[96]` | log-spaced 35 Hz–14 kHz bars with falling peak caps |
| `active`, `silentFor` | something is playing; seconds of silence |

### `perf` (shared Performer, `src/renderer/core/performer.js`; use it so every character acts the same)

| field | use it for |
| --- | --- |
| `mouth.open` / `jaw` | **how far the mouth opens** (0..1, fast, per syllable) |
| `mouth.wide`, `mouth.round` | viseme shaping: wide = "ee/s" (stretch corners), round = "oo/oh" (purse) |
| `eyeOpen` | eyelid openness (blinks, sleepy droop, squint while singing, wake pop) |
| `blink` | blink only (1 open → 0 closed) |
| `look.x`, `look.y` | gaze target −1..1 (x right, y down). Follows the **mouse cursor**, otherwise idle glances |
| `yaw`, `pitch`, `roll` | ready-made head rotation in radians (look + idle + groove sway + sleep droop) |
| `nod` | beat-kicked spring (~±1); add `nod * ~0.12` rad to head pitch |
| `breathe` | −1..1 slow sine for chest/shoulder motion |
| `happy` | 0..1, grooving to a steady beat → smiling / joyful eyes |
| `sleep`, `awake`, `wake`, `dim` | standby after 20 s of silence; `wake` flashes 1 on waking; `dim` is the glow multiplier |
| `beatHit` | true on the exact frame a kick lands (trigger bursts) |
| `glow.{trim,core,mouth,mid,high,blink}` | ready-made emissive multipliers (include `dim`) |

`input` = `{ cursor: {x,y} (−1..1 screen), look, active }` in case you need raw cursor data.

## 4. Required features: the definition of done

Every item must be visible in snapshots and described in your README:

1. **Hero character, chest-up bust**, centered, the same framing and scale as Machina. The face sits in the upper-middle third and the shoulders and torso fill the bottom edge. The background is dark and mostly black.
2. **Mouth (most important).** It opens and closes per syllable, driven by `perf.mouth.open`, with a big visible range. It is shaped by `mouth.wide` / `mouth.round`. The inside of the mouth must look right when open (teeth, tongue, throat or glow): no holes, no see-through, no z-fighting. The closed mouth must look natural.
3. **Eyes:** blinking (`eyeOpen`), pupils or irises following `perf.look` (the mouse cursor), a happy expression when `perf.happy` is high, a sleepy look in standby, and a flash or pop on `perf.wake`.
4. **Head and body motion:** the head uses `yaw/pitch/roll + nod`, the body breathes, and the character visibly nods and bobs on beats.
5. **Beat flashes:** lights and emissive accents flash on `audio.beat` / `perf.beatHit`. Bass drives a pulsing "core" element (the reactor/speaker equivalent) and something pumps with `audio.sub`. **Every light source in the scene must answer the kick, not just the halo:** lanterns, lamps, windows, neon strips, signs, ears, eyes, trims, metal. Machina lights up from many parts of its body on each beat; that is the bar. Vocals should drive at least one glow too (a mic LED, a gem, a cord). Use `KickEnvelope` from `core/glow.js` and check the result with `--view=beat` against `--view=nobeat`.
6. **Spectrum bars and shockwave waves behind the head:** a radial audio spectrum (96 log bins mirrored, with peak caps) plus expanding rings on strong kicks, like Machina's halo. You can restyle it to fit your world, but it must still read clearly as a live spectrum plus waves. The shared `Stage` gives you this for free.
7. **Neon lighting and bloom:** a key light, palette-colored rim lights that pulse with mid/bass/beat, and emissive trims driven by `perf.glow`.
8. **Atmosphere:** themed floating particles (petals, spores, embers, bubbles, …), bursts of sparks or particles on kicks, and light shafts or other volumetric touches.
9. **Standby:** everything dims (`perf.dim`), the character looks asleep, and it wakes with a flourish (`perf.wake`).
10. **3+ palettes** that switch live through `setPalette`.
11. **Any screen shape:** the wallpaper runs on 4:1 super-ultrawide screens and on portrait monitors. Size every backdrop, floor and far layer for that (the app widens the view on wide screens and, on narrow ones, pulls the camera back with the frame's bottom edge held in place, so the extra height opens above the character). Procedural layers should keep painting their world past the 16:9 edges, never stop at a hard edge, and wide screens should see a few more of your props. `setView(view)` (optional, `{ aspect, fit, camera }`) tells you the screen shape if you want to show extra props only there. Check with `--size=3840x1080` and `--size=1080x1920`.
12. **Performance:** ≤ 250 draw calls, ≤ 400k triangles, `avgFrameMs ≤ 3.5`, and no per-frame allocations in hot loops. Merge static geometry with `mergeStatic` (see `core/geometry.js`). Check the `snapshot-stats` line.
13. **No errors** in the snapshot log (`renderer error`, `rejection`, shader compile errors).

## 5. Shared building blocks (import from `../../core/...`)

- **`core/stage.js` → `Stage`**: the light rig, neon reflection environment (PMREM), spectrum halo (bars, peak caps, rings, HUD arcs, beat shockwaves), dust particles, sparks/embers, light shafts. Every part is configurable or can be switched off (see the header comment), so you can replace any part with your own themed version. `stage.update(dt, t, audio, perf, { head: Vector3 world, roll, emitters: Vector3[] })`. `stage.spawnSpark(origin, spread, up, speed, size)` gives custom bursts.
- **`core/geometry.js`**: `profileGeometry`, `frontGeometry`, `taper`, `roundedRectShape`, `slats`, `mergeStatic(root, movers, keep)`.
- **`core/textures.js`**: procedural `panelMaps`, `hazardTexture`, `decalTexture`, `dashTexture`, `grilleTexture`, `spriteTexture`.
- **`core/performer.js`**: read it to understand the acting signals.
- **`core/sdf.js`**: sculpt organic characters from signed-distance fields. It has primitives (`ellipsoid`, `roundCone`, `chain` for horns and limbs, `roundBox`, `torus`) and blends (`smin`, `smax`). `polygonize(sdf, { min, max, cell, ao, color, uv, attributes })` builds a smooth mesh with baked ambient occlusion. `surfacePoint` snaps details onto the sculpted surface. Wrap the build in `await sdfCache.open('<id>')` / `await sdfCache.close()` so meshes are cached in IndexedDB. The dragon, abyss, alien, oni mask and calavera skull use it.
- **`core/backdrop.js`**: `backdrop(fragmentShader, uniforms, { size, center, z | y+ground, order, depthWrite })` makes a procedural scenery plane (sky, skyline, cliffs, ruins, ground) whose shader paints in world units through `vL`. It is crisp at any resolution and costs one draw call. `NOISE` gives `h11/h21/vnoise/fbm/fbm3/cellEdge` in GLSL, and `h21/vnoise/fbm` are JavaScript twins for placing objects on shader-drawn terrain. Aiko's city, the dragon's hellscape, the abyss trench, the alien cathedral and the calavera courtyard use it.
- **`core/mouth.js`**: the inside of the mouth. `MouthCavity` builds the sealed cavity for a hinged jaw from two surfaces of your own anatomy: `roof(u, t, out)` (the palate, head frame) and `floor(u, t, out)` (the tongue bed, jaw frame with the jaw closed), with `u` across the mouth and `t` from the throat (0) to the lips (1). At `t = 1` they are the real upper and lower lips, so the rim fills the opening exactly; cheek walls join the two edges back to the throat, which closes. Fit the surfaces to your sculpt with `segmentHit` from `core/sdf.js` (roof just under the palate, floor just above the jaw), keep the whole cavity inside the head and jaw, and keep it clear of anything else (the abyss throat stops in front of the body). Call `cavity.update(jawMatrix)` each frame with the jaw's matrix in the head frame; `follow(t)` lets the throat stay with the head. Shade it with `mouthMaterial({ cavity: true })`: dark lining with light falling on the floor near the lips, a thin wet inner-lip rim, palate ridges, folds where the cheeks meet the palate and floor, and a focused throat glow (`uGlow`, `uGlowPower`, `uGlowFocus`), plus optional bioluminescent dots (`uSpots`); `uOutside` sets how a cheek wall looks from outside, through the side of an open jaw. An open mouth must never read as a flat black hole, a black box or a lit ball, and no head turn may show the cavity's outside, the background or the body through it: check with `--view=mouthcam,open,lookleft,mouthsides`.
- **`core/glow.js`**: `KickEnvelope` gives a kick flash that lasts long enough to read (`flash`), the same flash delayed per light so it ripples outward (`at(t, delay)`), and a smoothed vocal level (`vox`). `glowSprite(size, renderOrder)` is a soft additive halo; tint its `material.color` every frame. Aiko and Oni use both.
- **`core/skin.js`**: `skinMaterial(material, { relief, scale, bump, cracks, rim, glowAttribute })` adds UV-free procedural detail to a MeshStandard or MeshPhysical material. Reliefs: `scales`, `plates`, `warts`, `skin`, `smooth`, `bone`. It can also add emissive seams (lava, bioluminescence, neural nets, with an optional per-vertex `aGlow` mask) and a fresnel rim. Animate it through `material.userData.skin.glow/time/rim`. Built-in reliefs use exact analytic gradients, so the bump stays clean (no 2×2-pixel blocks) and fades out where cells get too small to resolve.

**Rendering notes**
- The pipeline is HDR. Unlit colors above about **1.1** bloom: use `MeshBasicMaterial({ toneMapped: false })` with color × intensity for neon. Keep large surfaces below that or the frame washes out. Machina uses a global glow gain of about 0.5.
- The scene buffer is clamped at 40 and NaN/Inf are discarded, but avoid `pow(negative, x)` in GLSL; it's NaN on Windows/ANGLE.
- A tiny glossy surface next to a point light makes extreme highlights. Keep point lights away from mirror-like materials.
- Shadows exist only on the shared key light when `quality.shadows` is set; they update at 30 Hz.

**Ways to build a great character procedurally (pick what suits your theme):**
- **Sculpted 3D:** primitives plus Extrude/Lathe/Tube, custom `BufferGeometry` with vertex displacement, `taper`, normal or bump detail from canvas textures. Hinge the mouth as a jaw pivot (Machina) or morph the lip vertices.
- **SDF raymarching** on a camera-facing quad or bounding box, great for organic heads: smooth-union blobs, subsurface-like fresnel, procedural skin. You can composite it with regular meshes.
- **2.5D layered art (Live2D style):** author vector layers (SVG strings or canvas paths in code) as separate textures: back hair, body, face, eyes, mouth shapes, front hair. Put them on planes at small depth offsets with cursor parallax. Animate them with shader deformation (hair sway, breathing squash, head turn by shear and offset). Morph or swap mouth shapes from the visemes. Very effective for anime styles.

## 6. Checking your work (do this a lot)

You can't launch Electron directly in the sandbox; this command renders through a snapshot service and blocks until the PNG is ready (about 5–20 s):

```
node scripts/request-snapshot.js --scene=<id> --out=shots/<id>/full.png
node scripts/request-snapshot.js --scene=<id> --view=close,open   --out=shots/<id>/mouth-open.png
node scripts/request-snapshot.js --scene=<id> --view=close,closed --out=shots/<id>/mouth-closed.png
node scripts/request-snapshot.js --scene=<id> --view=sleep --at=7  --out=shots/<id>/standby.png
node scripts/request-snapshot.js --scene=<id> --palette=<pid>      --out=shots/<id>/palette-<pid>.png
node scripts/request-snapshot.js --scene=<id> --at=2.0             --out=shots/<id>/work/t2.0.jpg   (vary --at to see motion)
```

Snapshots use a built-in demo song (124 BPM with a vocal line). `--view` flags: `open`, `closed`, `sleep`, `close` (your closeup camera), `mouthcam` (the closeup camera zoomed onto `closeup.mouth`), `lookleft` / `lookright` / `lookup` / `lookdown` (pin the gaze, and so the head turn; combine them), `mouthsides` (a `MouthCavity` turns flat green inside and magenta outside: anything else showing through the open mouth is a hole), `beat` (a strong kick lands just before the capture), `nobeat` (no kicks register at all: the calm baseline), `nopost`, `nobloom`, `nohalo`, `nobeams`, `nodust`. The output prints your `ctx.log` lines, any renderer errors, and a `snapshot-stats` line (draw calls, triangles, avgFrameMs). **Open every PNG with your image viewer and judge it critically**, as an art director would. Iterate until it is gorgeous: clean silhouette, readable face, convincing mouth, rich but not washed-out glow.

Final deliverable snapshots, in `shots/<id>/`: `full.png`, `mouth-open.png`, `mouth-closed.png`, `standby.png`, and one `palette-<pid>.png` per palette.

Only those deliverables are saved at full size. Every other snapshot is scaled to 960 px wide, because each image you view is re-sent with all your later requests. Name working shots `.jpg` and keep them in `shots/<id>/work/` (for example `work/c03-open.jpg`) so they stay small; render the full-size deliverables when you are close to done.
