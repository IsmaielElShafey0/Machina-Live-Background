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

`hud` labels the widget Machina draws in a corner of the desktop (title, live spectrum, state, voice and bass meters, clock): `title` (up to 32 characters; long ones use a smaller size), `tag` (an optional second label in the palette's secondary color) and `vocal` (the word shown while the character sings; `SINGING` if you leave it out). The widget takes `primary` and `secondary` from the active palette, sits bottom-right above the taskbar (top-right on portrait screens), and the user picks its style (full, minimal, clock or off): keep your scene readable under it and don't draw a text HUD of your own.

## createScene(ctx)

```js
export async function createScene(ctx) {   // may be sync or async
  // ctx = { THREE, renderer, scene, camera, quality, debug, meta, log, asset, options }
  //   scene     THREE.Scene to fill (it starts empty: you own background, fog and environment)
  //   quality   the quality tier the user picked (below): respect shadows, dust and fx
  //   debug     a Set of review flags (see "Review flags")
  //   meta      your parsed scene.json
  //   log(msg)  writes to Machina's log
  //   asset(f)  URL of a file in your folder
  return {
    camera: { fov, position: [x, y, z], target: [x, y, z], minAspect: 1.62,
              life: { parallax: 1, drift: 1, punch: 1, intro: 1 } },   // life is optional (see "Camera life")
    // or: frame(camera, aspect) { … } for your own framing
    setPalette(palette) { … },   // live color switch, no reload
    update(dt, t, audio, perf, input) { … },   // every frame
    setView(view) { … },         // optional: screen shape { aspect, fit, camera } on every resize
    setPixelScale(heightPx) { … },   // optional: point sizes (render height in pixels)
    setRunning(running) { … },   // optional: pause your own timers or videos while hidden
    post: { … },                 // optional: the scene's look (see "The look")
  };
}
```

Machina owns the renderer, the camera object, post-processing (bloom, tone mapping, grading, depth of field, lens fringing, scanlines, grain), the camera's small motions, the HUD, audio capture and the frame loop. Rendering stops while a fullscreen app covers the desktop.

### `quality`

| field | ultra | high | balanced | battery | use it for |
| --- | --- | --- | --- | --- | --- |
| `name` | `'ultra'` | `'high'` | `'balanced'` | `'battery'` | |
| `fx` | 3 | 2 | 1 | 0 | how much optional detail to build: 3 everything … 0 the bare scene |
| `shadows`, `shadowSize` | true, 2048 | true, 1024 | false, 512 | false, 512 | only the stage's key light casts shadows |
| `dust` | 2600 | 2000 | 1400 | 700 | particle budget |
| `textureScale` | 1 | 1 | 0.75 | 0.5 | multiply the size of textures you draw yourself by it |
| `scale`, `msaa` | 1, 4 | 1, 4 | 0.8, 2 | 0.6, 0 | internal render scale and multisampling |
| `dof`, `rays` | true | true | false | false | whether `post.dof` and `post.rays` run at all |
| `bloomLevels` | 7 | 6 | 4 | 4 | 6 and up uses the fine bloom filters |

### `audio` (smoothed and auto-gained, 0..1)

The analysis runs at a fixed rate, so every signal behaves the same at any frame rate.

| field | meaning |
| --- | --- |
| `voice`, `sibilance`, `tone` | voice energy; "s/t" energy; vowel color, −1 (oo) … +1 (ee) |
| `sub`, `bass`, `lowMid`, `mid`, `high` | band energies |
| `level`, `energy` | fast overall loudness; slow mood intensity |
| `beat`, `beatCount` | exactly 1 on the frame of a kick, gone in ~0.2 s; kick counter (count kicks with it rather than testing `beat`) |
| `snare`, `snareCount` | the same for snares and claps |
| `hat`, `hatCount` | … and for hi-hats (gone in ~0.1 s) |
| `bpm`, `tempoConfidence` | tracked tempo (0 while unknown) and how far to trust it |
| `beatPhase`, `bar` | 0..1 sawtooth from one predicted kick to the next (use it while `tempoConfidence > 0.4`); beat in the bar, 0..3 |
| `drop`, `build` | jumps to 1 when the beat comes back after a break, gone in ~2 s; rising tension before it |
| `vocal` | confidence that someone is singing |
| `loudness` | long-term level without auto-gain (0 = −48 dBFS, 1 = full scale) |
| `spectrum[96]`, `peaks[96]` | log-spaced 35 Hz–14 kHz bars with falling peak caps |
| `active`, `silentFor` | something is playing; seconds of silence |

### `perf` (the shared performer, so every character acts alike)

| field | use it for |
| --- | --- |
| `mouth.open` | how far the mouth opens (0..1, per syllable) |
| `mouth.wide`, `mouth.round` | mouth shape: wide = "ee/s", round = "oo/oh" |
| `sing`, `effort` | singing right now (holds between syllables); a note held wide open or the tension of a build |
| `eyeOpen`, `blink` | eyelid openness (blinks, sleepiness, wake pop); blink only |
| `look.x`, `look.y` | smoothed gaze target −1..1, the mouse cursor or idle glances: what the head follows |
| `eye.x`, `eye.y` | where the eyes point, −1..1: they jump ahead of `look` in quick saccades. Move pupils with it |
| `yaw`, `pitch`, `roll` | ready-made head rotation in radians |
| `nod` | beat-kicked spring (~±1); add `nod * ~0.12` rad to head pitch |
| `breath`, `breathe` | lung fill 0..1, and the same as −1..1, for chest and shoulders |
| `brow`, `smile` | −1 knitted … +1 raised; 0..1 |
| `happy` | 0..1 when grooving to a steady beat |
| `sleep`, `awake`, `wake`, `dim` | standby after silence; `wake` flashes 1 on waking; `dim` multiplies glow |
| `beatHit` | true on the frame a kick lands |
| `bar`, `barHit`, `phrase` | beat of the bar (0..3); true on each bar's first kick; true every fourth bar and on a drop |
| `kick` | a shared `KickEnvelope` (see `glow.js` below), already updated each frame |
| `intensity` | the user's beat-flash setting (default 1); `kick` and `glow` already include it |
| `glow.{trim,core,mouth,mid,high,blink}` | ready-made emissive multipliers (include `dim`) |

`input` = `{ cursor: { x, y } (−1..1 screen), look, active, click: { x, y, t } }`. `click` is the latest click on the desktop, in the cursor's coordinates; `t` is the scene time it happened at (−1 before the first).

## Shared modules (`../../core/…`)

Every option is optional; the defaults are Machina's own look.

- **`stage.js` → `Stage`**: lights, neon reflections, the spectrum halo with peak caps and beat shockwaves, dust, sparks and light shafts. `new Stage(renderer, scene, quality, options)` builds all of it; each option (`background`, `fog`, `lights`, `env`, `halo`, `dust`, `sparks`, `beams`) changes part of it, or turns it off with `false`: `{ halo: { offset: [0, 0, -1.7] }, beams: false }`. Pass your `setPalette`, `setView` and `setPixelScale` calls on to it, and call `stage.update(dt, t, audio, perf, { head, roll, emitters })` every frame: `head` is the head's world position (the halo follows it), `emitters` are world points that throw sparks on the beat.
  - A color in any option is `'primary' | 'secondary' | 'accent'` (follows the palette) or a fixed hex number / `'#rrggbb'`.
  - `lights`: `hemi { sky, ground, intensity }`, `key { position, target, intensity, color, beat, angle, penumbra, distance, decay, castShadow, shadow { focus, radius, bias, normalBias, mapSize } }`, `rims { left, right, target, intensity, color (one or [left, right]), beat, … }`, `under`, `core`, and `extra: [{ type: 'spot' | 'point' | 'dir', color, intensity, position, target, distance, decay, angle, penumbra, beat, dim }]` for more lights. Each light merges with its own defaults (`lights: { key: { intensity: 80 } }` is enough); `beat` is what a full kick adds.
  - `env { panels, build(envScene, palette, THREE), intensity, pulse }`: reflections, captured once per palette.
  - `halo { radius, offset, bars, barWidth, length, arcs, follow, waves, waveCount, waveLife, waveScale, waveThreshold, waveSoft, waveDepth, gradient, mirror, taper, minPixels, flash }`: each kick gets its own ring from a pool of `waveCount`.
  - `dust { count, area, clear, size, colors, bokeh, drift, focus }`, `sparks { max, gravity, rate, burst, color, warm, ember, streak, gain }`, `beams { positions, tilt, lean, intensity, colors, wide, style: 'club' | 'moon', radius, length, streaks, haze, flicker, fadeIn, soft, falloff }`.
  - `stage.spawnSpark(origin, spread, up, speed, size, dir)` throws one spark; with `dir` (a Vector3) it flies along it.
- **`glow.js`**:
  - `KickEnvelope`: a beat flash that lasts long enough to read. `perf.kick` is one, ready to use; or `const kick = new KickEnvelope(decay = 4)` and `kick.update(dt, t, audio, perf)` once a frame. `kick.flash` (0..1.5), `kick.at(t, delay)` (the same flash arriving `delay` seconds later, for ripples through a row of lights), `kick.vox` (smoothed mouth opening), `kick.age`, `kick.count`, `kick.strong`, `kick.uniform` (for shaders).
  - `KICK_GLSL`: the same flash in a shader. `uniforms: { uKick: perf.kick.uniform }`, then `float f = kickFlash(uKick, delaySeconds, 4.0);`.
  - `Spring`: `const s = new Spring({ stiffness: 120, damping: 14 }); s.kick(2); s.update(dt, target)` returns `s.x`: earrings, antennae, anything that should bounce on the beat. Stable at any frame time.
  - `GlowField`: many soft lights in one draw call, flashed on the GPU. `const lights = new GlowField(200, { size: 0.14, flicker: 0.3, kick: perf.kick }); lights.set(i, position, color, { size, delay, level }); lights.update(t, perf.dim);`.
  - `glowSprite(size, renderOrder)`: one soft additive halo.
- **`palette.js`**: `resolveColor(spec, palette, target)` (palette role, hex, CSS string, Color or `[r, g, b]` → Color) and `emissive(spec, palette, level, target)` (the same, scaled by `palette.glow × level`).
- **`geometry.js`**: `profileGeometry`, `frontGeometry`, `taper(geo, y0, y1, amount, crease)`, `creased(geo, angle)` (smooth normals with hard creases), `roundedRectShape`, `slats`, `mergeStatic(root, movers, keep, { noShadow })` (bakes static meshes together; keeps shared vertex colors and attributes; skips meshes with `userData.noMerge`).
- **`ribbon.js`**: lines with a real width that hold up at any resolution. `ribbon(lines, { width, pixels, minPixels, color, intensity, soft, dash: { period, duty, speed }, kick, flash, kickDelay })`.
- **`textures.js`**: procedural panel maps, hazard stripes, decals, grilles, sprites, plus `heightToNormal(source, { strength })`, `hexGrilleTexture`, `ringTexture`, `noiseTexture` (a seamless RGBA noise tile), `rampTexture(stops)` and `brushedTexture`.
- **`sdf.js`**: sculpt organic shapes from signed-distance fields (`sphere`, `ellipsoid`, `capsule`, `roundCone`, `chain`, `roundBox`, `chamferBox`, `torus`, `smin`, `smax`) and `polygonize` them, with a mesh cache (`sdfCache`). `polygonize` can bake ambient occlusion (`ao`), `curvature` and `thickness` into vertex attributes and even out the mesh (`relax`); `cellSize(base, quality)` picks a mesh density per quality tier.
- **`skin.js`**: `skinMaterial(material, options)` adds UV-free surface detail to a standard material: reliefs (`'scales'`, `'plates'`, `'warts'`, `'skin'`, `'smooth'`, `'bone'`, `'panels'` for armour), emissive seams (`cracks`), `cavity` shading, `variation`, `edgeWear`, baked `ao`, `pool` and `ramp` for emission, a two-color `rim`, `translucency` for thin parts, a `pulse` that runs along the seams on each kick, `sparkle`, and `specularAA` against sparkling highlights.
- **`mouth.js`**: `MouthCavity`, a sealed, lit mouth interior for a hinged jaw (`cheek` and `gape` options shape its walls), shaded by `mouthMaterial({ cavity: true, preset: 'flesh' | 'metal' | 'bone', wet, lit })`.
- **`backdrop.js`**: crisp procedural scenery planes painted by a shader (sky, skyline, cliffs).
- **`random.js`**: `random()`, the core's random source.

Each module starts with a comment that lists its options and their defaults.

## The look: `post`

Return a `post` object to give your world its own picture. Every key is optional; without any, the scene gets the classic Machina finish. Machina applies the look when the scene loads and again after every `setPalette`, so you may change the object inside `setPalette`. The user's own sliders (brightness, bloom, grain, scanlines, fringe, vignette, flash intensity) multiply on top.

A color is `[r, g, b]` linear floats, a hex number, a `'#rrggbb'` string, or `'primary' | 'secondary' | 'accent'`.

| key | default | meaning |
| --- | --- | --- |
| `bloom` | 1 | scale of the glow; 0 switches it off |
| `bloomThreshold`, `bloomKnee` | 1.0, 0.5 | brightness where glow starts; how softly it starts |
| `bloomRadius` | 0.5 | 0..1: 0 half as wide, 1 twice as wide |
| `bloomSaturated` | 0.3 | 0..1: how readily saturated colors glow |
| `bloomFireflies` | 0 | 0..1: guard against flickering specular pixels |
| `bloomTint` | white | color of the glow |
| `beatBloom` | 1 | scale of the kick's extra glow |
| `halation` | 0 | 0..1+: the widest glow turns warm, like film |
| `streak`, `streakTint` | 0, `'primary'` | 0..1+: anamorphic horizontal streaks from the hottest highlights; their color |
| `exposure` | 1.05 | exposure before the tone curve |
| `tonemap` | `'aces'` | `'aces'`, `'agx'` (softer highlights), `'neutral'` (keeps painted colors), `'none'` (colors as they are, clipped at 1) |
| `sharpen` | 0.25 | 0..1 (0 with `tonemap: 'none'`) |
| `fxaa` | true | post anti-aliasing (off with `tonemap: 'none'` unless you set `true`) |
| `grade` | none | `{ lift, gamma, gain }` (a number or `[r, g, b]`), `saturation` 1, `vibrance` 0, `contrast` 1 (0.5..1.5), `shadowsTint`, `highlightsTint`, `tintAmount` 0.35, `balance` 0 (−1..1) |
| `dof` | off | `true` or `{ focus, range 12, maxBlur 10, bokeh 0.5 }`: the background behind the character blurs. `focus` is the sharp distance from the camera (default: the camera target), `range` the distance behind it over which the blur grows to full, `maxBlur` in pixels on a 1080-line screen |
| `rays` | off | `{ source: [x, y, z], strength 1, decay 0.96, radius 0.5, tint }`: light shafts from a point in the world; the character in front of it blocks them |
| `heat` | off | `{ amount 4, y0 0, y1 0.5, speed 1, scale 1, behind }`: heat haze of `amount` pixels, full at screen height `y0` and gone at `y1` (0 = bottom, 1 = top). `behind: true` keeps the character out of it |
| `aberration`, `aberrationMax`, `beatAberration` | 1, 3, 1 | lens fringe at the edges of the frame: scale (0 off), cap in pixels, scale of the kick's share |
| `scan` | 0.035 | scanline depth; 0 off |
| `grain` | 0.035 | film grain; 0 off |
| `vignette` | 1 | scale of the vignette; 0 off |

Depth of field, rays and haze with `behind` only run on the ultra and high tiers, so the scene must look right without them. The blur follows the depth buffer: anything that does not write depth (additive sprites, glow lights, transparent planes, particles) takes the blur of whatever is behind it. Give a crisp foreground prop or a ground plane `depthWrite: true` (`backdrop()` planes are `depthWrite: false` unless you ask), and leave `dof` off when the character stands in front of an empty black background.

```js
// Neon / cyber
post: { scan: 0.035, streak: 0.35, bloomRadius: 0.55,
        grade: { contrast: 1.06, saturation: 1.05, shadowsTint: '#16304f', highlightsTint: 'secondary', tintAmount: 0.3 } }

// Candle-lit, warm
post: { scan: 0, aberration: 0.25, grain: 0.045, halation: 0.6, bloomTint: [1, 0.86, 0.7], bloomRadius: 0.65,
        grade: { gain: [1.04, 1, 0.94], saturation: 1.04, shadowsTint: '#3a2416', highlightsTint: '#ffcf9a', tintAmount: 0.4 },
        dof: { range: 10, maxBlur: 9 } }

// Underwater
post: { scan: 0, aberration: 0.6, bloomRadius: 0.85, bloomThreshold: 0.8, vignette: 1.2,
        grade: { gain: [0.92, 1, 1.06], saturation: 0.9, vibrance: 0.3, shadowsTint: '#0b2c4a', highlightsTint: '#9fe8e0', tintAmount: 0.5, balance: -0.2 },
        dof: { range: 8, maxBlur: 12 },
        rays: { source: [0, 6, -3], strength: 0.8, decay: 0.97, radius: 0.8 },
        heat: { amount: 2, y0: 0, y1: 3, speed: 0.35, scale: 3, behind: true } }

// Moonlit / lacquer
post: { scan: 0, aberration: 0.35, grain: 0.045, halation: 0.3, bloomRadius: 0.6,
        grade: { contrast: 1.08, saturation: 0.95, shadowsTint: '#12343a', highlightsTint: '#ffd9b0', tintAmount: 0.45, balance: 0.1 },
        dof: { range: 14, maxBlur: 8 },
        rays: { source: [-3.4, 7.5, -4.5], strength: 0.7 } }

// Lava / heat
post: { scan: 0, halation: 0.5, bloomFireflies: 0.6, bloomTint: [1, 0.9, 0.8],
        grade: { contrast: 1.08, gain: [1.03, 1, 0.95], shadowsTint: '#2a0d06', highlightsTint: '#ffb060', tintAmount: 0.4 },
        heat: { amount: 5, y0: 0, y1: 0.55, behind: true } }

// Flat 2.5D art: painted colors must reach the screen, not be crushed by the film curve
post: { tonemap: 'neutral', exposure: 1, scan: 0, grain: 0.02, aberration: 0.3, sharpen: 0.15 }
// or tonemap: 'none' for exactly the painted values (then add fxaa: true if edges need it)
```

## Camera life

Machina frames your `camera` and then moves it a little every frame, on top of that shot (and on top of a `frame()` of your own): it trucks against the mouse cursor and swings back onto the target, so the character stays put while the world behind slides; it drifts and breathes; the lens tightens about 1% on every kick; and it pushes in as the scene appears. Scale each part with `camera.life = { parallax: 1, drift: 1, punch: 1, intro: 1 }` (0..2, 0 turns that part off; `life: false` turns all of it off). The user's *Camera motion* setting scales everything.

Because the camera moves, build your world past the frame edges on every screen shape.

## Review flags

Machina passes the flags after `--view=` on its command line to the wallpaper, comma-separated. Quit Machina from its tray icon first (only one copy runs), then start it from a command prompt, for example `Machina.exe --window --demo --view=open,lookleft`: `--window` shows the selected wallpaper in a normal window, `--demo` plays a built-in 124 BPM test song instead of listening to the PC.

| group | flags |
| --- | --- |
| mouth and face | `open`, `closed`, `lookleft`, `lookright`, `lookup`, `lookdown`, `happy`, `wake`, `mouthsides` (a `MouthCavity` turns green inside and magenta outside, to find holes) |
| music | `beat` (one strong kick a few seconds in), `nobeat`, `snare`, `drop`, `sub`, `bass`, `sleep` |
| camera | `camleft`, `camright` (hold the camera at an extreme of its motion, to check your edges) |
| look | `lookdof`, `lookrays`, `lookgrade`, `lookstreak`, `lookhalation`, `lookagx`, `lookneutral`, `looknone`, `lookheat`, `looktight`, `lookwide` (lay a sample look over yours); `nopost`, `nobloom`, `nomsaa`, `nofinish`, `nodof`, `norays`, `nofxaa`, `nograde`; `tierultra`, `tierbalanced`, `tierbattery` (the post chain of another quality tier) |
| HUD | `hudfull`, `hudminimal`, `hudclock`, `hudleft`, `hudtop`, `hudbottom`, `hudplaying`, `hudnosignal`, `hudpaused` |
| diagnostics | `postlog` (what the post chain costs), `shaderlog` (names the material behind a shader warning), both in Machina's log |

Your scene sees the same flags in `ctx.debug`.

## Making it feel like Machina

- The mouth opens and closes with `perf.mouth.open`, shaped by `wide` and `round`; the open mouth shows a lit interior, never a hole.
- The eyes blink, follow `perf.eye`, smile when `perf.happy` is high, droop in standby and pop on `perf.wake`.
- The head uses `yaw/pitch/roll + nod`, the body breathes and bobs on beats.
- Every light source answers the kick (`perf.kick`, `perf.beatHit`): lamps, trims, eyes, signs, not just the halo. Bass drives a pulsing core.
- A spectrum halo with shockwaves behind the head (the `Stage` gives you one).
- Standby dims everything (`perf.dim`) and wakes with a flourish.
- Several palettes that switch live.
- Any screen shape: Machina widens the view on ultrawide screens and pulls back on portrait ones, so build scenery past the 16:9 edges.
- Performance: aim for under 250 draw calls, 400k triangles and 3.5 ms a frame, with no allocations in the frame loop. Build less on lower tiers (`quality.fx`).

## Rendering notes

- The pipeline is HDR: unlit colors above about 1.1 bloom. Use `MeshBasicMaterial({ toneMapped: false })` with color × intensity for neon, and keep large surfaces below that.
- Avoid `pow()` of negative values in GLSL; it returns NaN on Windows.
- Only the shared key light casts shadows, when `quality.shadows` is on. The stage dims it in standby by itself.
