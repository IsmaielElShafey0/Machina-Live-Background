# Machina scene API

How to write a 3D scene for Machina, the same way the built-in scenes are written, and share it as a `.machina` package ([WALLPAPERS.md](WALLPAPERS.md) covers packing, the other wallpaper types and testing).

A scene is one complete world: a singing character framed from the chest up, its surroundings and its effects. Machina listens to whatever the PC plays and the character sings along: the mouth follows the voice, the eyes follow the mouse cursor, and the lights react to the music.

## Start from the example

`example-scene`, next to this guide (in Machina's install folder, under `resources\docs`), is a complete minimal scene: a singing orb with the stage, lip-sync, blinking, mouse gaze, beat glow and two palettes, in about 90 lines. Copy the folder somewhere of your own, rename it, and link it under **General → For creators → Work on a wallpaper**: Machina reloads it every time you save a file.

## Files

```
my-scene/
  scene.json   manifest (required)
  index.js     exports createScene(ctx) (required)
  *.js         your other modules
  thumb.jpg    16:9 preview for the gallery (optional; Machina renders one otherwise)
```

Scenes are ES modules running in Chromium with WebGL2 and [three.js](https://threejs.org) r186. Import `three` and `three/addons/...`, Machina's shared modules from `../../core/...`, and your own files by relative path. Load other files of yours (textures, models, JSON) with `ctx.asset('path/in/your/folder')`. Scenes run offline: everything they use must be in the folder.

## scene.json

```json
{
  "name": "Display Name: Subtitle",
  "description": "One sentence for the gallery card.",
  "author": "Your name",
  "type": "scene",
  "hud": { "title": "NAME", "tag": "// CODE", "vocal": "SINGING" },
  "defaultPalette": "first",
  "palettes": [
    { "id": "first", "name": "First Look", "primary": "#rrggbb", "secondary": "#rrggbb", "accent": "#rrggbb" }
  ]
}
```

Each palette needs `id`, `primary`, `secondary` and `accent` (hex colors); any extra keys (skin, metal, hair, …) are passed to your `setPalette`. Machina adds `palette.glow`, a factor that evens out neon brightness across hues: multiply emissive colors by it.

## createScene(ctx)

```js
export async function createScene(ctx) {   // may be sync or async
  // ctx = { THREE, renderer, scene, camera, quality, debug, meta, log, asset, options }
  //   scene     THREE.Scene to fill (it starts empty: you own background, fog and environment)
  //   quality   { name, shadows, shadowSize, dust, scale, msaa }: respect shadows and dust counts
  //   meta      your parsed scene.json
  //   log(msg)  writes to Machina's log
  //   asset(f)  URL of a file in your folder
  return {
    camera: { fov, position: [x, y, z], target: [x, y, z], minAspect: 1.62 },
    // or: frame(camera, aspect) { … } for your own framing
    setPalette(palette) { … },   // live color switch, no reload
    update(dt, t, audio, perf, input) { … },   // every frame
    setView(view) { … },         // optional: screen shape { aspect, fit, camera } on every resize
    setPixelScale(heightPx) { … },   // optional: point sizes
    setRunning(running) { … },   // optional: pause your own timers or videos while hidden
  };
}
```

Machina owns the renderer, the camera object, post-processing (bloom, ACES tone mapping, lens fringing, scanlines, grain), the HUD, audio capture and the frame loop. Rendering stops while a fullscreen app covers the desktop.

### `audio` (smoothed and auto-gained, 0..1)

| field | meaning |
| --- | --- |
| `voice`, `sibilance`, `tone` | voice energy; "s/t" energy; vowel color, −1 (oo) … +1 (ee) |
| `sub`, `bass`, `lowMid`, `mid`, `high` | band energies |
| `level`, `energy` | fast overall loudness; slow mood intensity |
| `beat`, `beatCount` | jumps to 1 on each kick and decays in ~0.2 s; kick counter |
| `spectrum[96]`, `peaks[96]` | log-spaced 35 Hz–14 kHz bars with falling peak caps |
| `active`, `silentFor` | something is playing; seconds of silence |

### `perf` (the shared performer, so every character acts alike)

| field | use it for |
| --- | --- |
| `mouth.open` | how far the mouth opens (0..1, per syllable) |
| `mouth.wide`, `mouth.round` | mouth shape: wide = "ee/s", round = "oo/oh" |
| `eyeOpen`, `blink` | eyelid openness (blinks, sleepiness, wake pop); blink only |
| `look.x`, `look.y` | gaze target −1..1, following the mouse cursor or idle glances |
| `yaw`, `pitch`, `roll` | ready-made head rotation in radians |
| `nod` | beat-kicked spring (~±1); add `nod * ~0.12` rad to head pitch |
| `breathe` | −1..1 slow sine for chest and shoulders |
| `happy` | 0..1 when grooving to a steady beat |
| `sleep`, `awake`, `wake`, `dim` | standby after silence; `wake` flashes 1 on waking; `dim` multiplies glow |
| `beatHit` | true on the frame a kick lands |
| `glow.{trim,core,mouth,mid,high,blink}` | ready-made emissive multipliers (include `dim`) |

`input` = `{ cursor: { x, y } (−1..1 screen), look, active }` for raw cursor data.

## Shared modules (`../../core/…`)

- **`stage.js` → `Stage`**: lights, neon reflections, the spectrum halo with peak caps and beat shockwaves, dust, sparks and light shafts. `new Stage(renderer, scene, quality, options)` builds all of it; each option (`background`, `fog`, `lights`, `env`, `halo`, `dust`, `sparks`, `beams`) changes part of it, or turns it off with `false`: `{ halo: { offset: [0, 0, -1.7] }, beams: false }`. Pass your `setPalette`, `setView` and `setPixelScale` calls on to it, and call `stage.update(dt, t, audio, perf, { head, roll, emitters })` every frame: `head` is the head's world position (the halo follows it), `emitters` are world points that throw sparks on the beat.
- **`glow.js`**: `KickEnvelope` (a beat flash that lasts long enough to read, with per-light delays) and `glowSprite`.
- **`geometry.js`**: `profileGeometry`, `frontGeometry`, `taper`, `roundedRectShape`, `slats`, `mergeStatic`.
- **`textures.js`**: procedural panel maps, hazard stripes, decals, grilles, sprites.
- **`sdf.js`**: sculpt organic shapes from signed-distance fields and polygonize them, with a mesh cache.
- **`backdrop.js`**: crisp procedural scenery planes painted by a shader (sky, skyline, cliffs).
- **`mouth.js`**: `MouthCavity`, a sealed, lit mouth interior for a hinged jaw.
- **`skin.js`**: UV-free procedural surface detail (scales, plates, skin) and emissive seams.

## Making it feel like Machina

- The mouth opens and closes with `perf.mouth.open`, shaped by `wide` and `round`; the open mouth shows a lit interior, never a hole.
- The eyes blink, follow `perf.look`, smile when `perf.happy` is high, droop in standby and pop on `perf.wake`.
- The head uses `yaw/pitch/roll + nod`, the body breathes and bobs on beats.
- Every light source answers the kick (`audio.beat`, `perf.beatHit`): lamps, trims, eyes, signs, not just the halo. Bass drives a pulsing core.
- A spectrum halo with shockwaves behind the head (the `Stage` gives you one).
- Standby dims everything (`perf.dim`) and wakes with a flourish.
- Several palettes that switch live.
- Any screen shape: Machina widens the view on ultrawide screens and pulls back on portrait ones, so build scenery past the 16:9 edges.
- Performance: aim for under 250 draw calls, 400k triangles and 3.5 ms a frame, with no allocations in the frame loop.

## Rendering notes

- The pipeline is HDR: unlit colors above about 1.1 bloom. Use `MeshBasicMaterial({ toneMapped: false })` with color × intensity for neon, and keep large surfaces below that.
- Avoid `pow()` of negative values in GLSL; it returns NaN on Windows.
- Only the shared key light casts shadows, when `quality.shadows` is on.
