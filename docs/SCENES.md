# Machina scene authoring guide

Internal guide for building the built-in scenes in this repository. The public version for people making scene packages, which ships with the app, is [SCENE-API.md](SCENE-API.md).

Machina is a Windows live wallpaper (Electron + three.js r186, WebGL2). A **scene** is one complete "world": a singing character framed from the chest up, its venue, and its effects. The wallpaper listens to system audio, and the character sings along: its mouth moves with the voice and everything else reacts to the music.

The reference scene is **`src/renderer/scenes/machina/`** (a cyber mech). Read `index.js` and `robot.js` before you start. Your scene must match it feature for feature, and in polish.

Contents: 1 Rules · 2 Files · 3 The scene contract (ctx, quality, audio, perf, input) · 4 Required features · 5 Shared building blocks · 6 The look (`post`) · 7 Camera life · 8 The HUD · 9 Checking your work · 10 What changed in core v2

---

## 1. Rules

1. **Write only inside your folder:** `src/renderer/scenes/<your-id>/` and `shots/<your-id>/`.
   Do not edit anything else: `src/main/**`, `src/renderer/*.js`, `src/renderer/core/**`, `scripts/**`, `package.json`, `docs/**`, or other scenes. Other agents work in this repo at the same time.
   If you need a change to shared code, describe it under "Requests to manager" in your folder's `NOTES.md` and work around it locally. You can copy and adapt any shared module into your folder.
2. **No new dependencies.** Don't run npm installs or fetch from the network. Available imports: `three` and `three/addons/...` (r186; see `node_modules/three/examples/jsm`).
3. **No downloaded or copyrighted assets.** Make every visual procedurally: geometry, shaders, canvas drawing, or SVG/JSON you author yourself inside your folder. You may write a Node script in your folder that generates a texture file, as long as you also commit the script.
4. **Don't launch the app** (`npm start`, `electron .`); the user's wallpaper is running. Use only the snapshot tool (section 9).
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
  "hud": { "title": "NAME", "tag": "// CODE", "vocal": "SINGING", "font": "mono" },
  "defaultPalette": "first",
  "palettes": [
    { "id": "first", "name": "First Look", "primary": "#rrggbb", "secondary": "#rrggbb", "accent": "#rrggbb", "...": "any extra keys you need" }
  ]
}
```

You need at least **3 palettes**, and every one must look great. Each palette must have `primary`, `secondary` and `accent`. Extra keys (skin, hair, metal, …) are passed through to your `setPalette`. The app adds `palette.glow`, a factor that equalizes neon energy across hues. Multiply your emissive colors by it (the shared `Stage` already does; `emissive()` in `core/palette.js` does it for you). `hud` is described in section 8.

## 3. The scene contract (index.js)

```js
export async function createScene(ctx) {   // may be sync or async
  // ctx = { THREE, renderer, scene, camera, quality, debug, meta, log, asset, options }
  //   scene    – THREE.Scene to populate (it starts empty; you own background/fog/environment)
  //   quality  – the quality tier (table below): respect shadows, dust and fx
  //   debug    – Set of view flags (see snapshot tool); honor nohalo/nobeams/nodust if you can
  //   meta     – your parsed scene.json
  //   log(msg) – prints to the app log (visible in snapshot output)
  //   asset(file) – URL of a file in your folder, for loaders and fetch() (scenes may live outside the app)
  //   options  – the options people set for an added wallpaper ({ effects, fit, props }); built-ins can ignore it
  return {
    camera: { fov, position: [x,y,z], target: [x,y,z], minAspect: 1.62,
              closeup: { position, target, mouth },   // closeup = face shot used by --view=close;
                                                       // mouth = [x,y,z] aimed at by --view=mouthcam
              life: { parallax: 1, drift: 1, punch: 1, intro: 1 } },   // optional: camera life (section 7)
    // or: frame(camera, aspect, closeup) { … } for fully custom framing
    setPalette(palette) { … },                          // live palette switch, no reload
    setPixelScale(heightPx) { … },                      // optional: point-size scaling (render height in px)
    setView(view) { … },                                // optional: screen shape { aspect, fit, camera } on every resize
    update(dt, t, audio, perf, input) { … },            // every frame
    debug(flags) { … },                                 // optional
    setRunning(running) { … },                          // optional: pause videos/timers while hidden
    post: { … },                                        // optional: the scene's look (section 6)
  };
}
```

Scenes can also be shared outside the repo as `.machina` packages; people add them from the settings window ([WALLPAPERS.md](WALLPAPERS.md)). A packaged scene's folder is served at the same place as yours, so `../../core/…` imports work unchanged, but load your own files through `ctx.asset(file)`.

The app owns the renderer, the camera object, post-processing (bloom, tone mapping, grading, depth of field, lens fringe, scanlines, grain), the camera's small motions, the HUD, audio capture and the frame loop.

### `ctx.quality` (the tier the user picked)

| field | ultra | high | balanced | battery | use it for |
| --- | --- | --- | --- | --- | --- |
| `name` | `'ultra'` | `'high'` | `'balanced'` | `'battery'` | |
| `fx` | 3 | 2 | 1 | 0 | **how much optional detail to build**: 3 everything … 0 the bare scene. Scale particle counts, extra props and secondary effects with it |
| `shadows`, `shadowSize` | true, 2048 | true, 1024 | false, 512 | false, 512 | only the Stage's key light casts shadows |
| `dust` | 2600 | 2000 | 1400 | 700 | particle budget (the Stage's dust uses it) |
| `textureScale` | 1 | 1 | 0.75 | 0.5 | multiply the size of canvas / render-target textures you create by it |
| `scale` | 1 | 1 | 0.8 | 0.6 | internal render scale (the app also lowers it on screens over the tier's pixel budget) |
| `msaa` | 4 | 4 | 2 | 0 | |
| `dof`, `rays` | true | true | false | false | whether `post.dof` / `post.rays` run at all |
| `fxaa`, `bloom` | true | true | true | true | |
| `bloomLevels` | 7 | 6 | 4 | 4 | 6 and up selects the fine bloom filters |
| `maxFps` | | | | 30 | |

`cellSize(base, ctx.quality)` in `core/sdf.js` picks a mesh density per tier.

### `audio` (shared AudioEngine; all values are smoothed and auto-gained to 0..1)

The engine analyses the samples at a fixed 10.7 ms hop, so every signal behaves the same at 30, 60 and 144 fps.

| field | meaning |
| --- | --- |
| `jaw` | lip-sync opening from the voice band (prefer `perf.mouth.open`) |
| `voice`, `sibilance`, `tone` | voice energy; "s/t" energy; vowel color, −1 (oo) … +1 (ee) |
| `sub`, `bass`, `lowMid`, `mid`, `high` | band energies |
| `level`, `energy` | fast overall loudness; slow mood intensity |
| `beat`, `beatCount` | `beat` is exactly 1 on the frame of a kick and decays in ~0.2 s; kick counter (count kicks with `beatCount`, never by thresholding `beat`) |
| `snare`, `snareCount` | like `beat` / `beatCount` for snares and claps (gone in ~0.2 s) |
| `hat`, `hatCount` | … and for hi-hats (gone in ~0.1 s) |
| `bpm`, `tempoConfidence` | tracked tempo (0 while unknown) and how far to trust it, 0..1 |
| `beatPhase` | 0..1 sawtooth from one predicted kick to the next; meaningful while `tempoConfidence > 0.4` |
| `bar` | beat in the bar, 0..3 |
| `drop` | jumps to 1 when the beat comes back in after a break, gone in ~2 s |
| `build` | rising tension before a drop (snare rolls, risers), 0..1 |
| `vocal` | confidence that someone is singing, 0..1 |
| `loudness` | long-term level without auto-gain: 0 = −48 dBFS, 1 = full scale |
| `spectrum[96]`, `peaks[96]` | log-spaced 35 Hz–14 kHz bars with falling peak caps |
| `active`, `silentFor` | something is playing; seconds of silence |

The demo song of the snapshot tool (124 BPM) produces all of them: kick on every beat, snare on 2 and 4, hats on the eighths; every 16 bars it builds for two bars (`build` rises, the kick drops out for the second) and drops. The first build starts at 11.6 s and the first drop lands at 15.5 s (`--at=14.5` shows a build, `--at=15.6` a drop).

### `perf` (shared Performer, `src/renderer/core/performer.js`; use it so every character acts the same)

| field | use it for |
| --- | --- |
| `mouth.open` / `jaw` | **how far the mouth opens** (0..1, fast, per syllable; at most 0.85 of the voice range by design) |
| `mouth.wide`, `mouth.round` | viseme shaping: wide = "ee/s" (stretch corners), round = "oo/oh" (purse) |
| `sing` | 0..1, singing right now; holds through the gaps between syllables (rest the mouth slightly open, keep the "singing" pose) |
| `effort` | 0..1, a note held wide open or the tension of a build: squeeze the eyes, lean into it |
| `eyeOpen` | eyelid openness (blinks, sleepy droop, squint while singing, wake pop) |
| `blink` | blink only (1 open → 0 closed); a blink always shows for at least one frame |
| `look.x`, `look.y` | smoothed gaze target −1..1 (x right, y down), the **mouse cursor** or idle glances: what the **head** follows |
| `eye.x`, `eye.y` | where the **eyes** point, −1..1: they jump there in saccades ahead of `look`, with small fixation shifts and twitches. Move pupils with `eye`, heads with `yaw/pitch` |
| `yaw`, `pitch`, `roll` | ready-made head rotation in radians (look + idle + groove sway locked to the song's tempo + sleep droop) |
| `nod` | beat-kicked spring (~±1); add `nod * ~0.12` rad to head pitch |
| `breath`, `breathe` | lung fill 0..1 and the same as −1..1: slow at rest, spent while singing, snatched back between phrases |
| `brow` | −1 knitted (effort) … +1 raised (bright notes, a drop, waking up) |
| `smile` | 0..1 |
| `happy` | 0..1, grooving to a steady beat → smiling / joyful eyes |
| `sleep`, `awake`, `wake`, `dim` | standby after 20 s of silence; `wake` flashes 1 on waking; `dim` is the glow multiplier (1 → 0.4) |
| `beatHit` | true on the exact frame a kick lands (trigger bursts) |
| `bar`, `barHit`, `phrase` | beat of the bar (0..3); true on the frame of each bar's first kick; true on the frame every fourth bar starts (16 kicks) and on a drop |
| `kick` | a shared `KickEnvelope` (`core/glow.js`), already updated this frame: use it instead of making your own |
| `intensity` | the user's beat-flash setting (0.3..1.3, default 1); it already scales `kick`, `glow` and the lens |
| `glow.{trim,core,mouth,mid,high,blink}` | ready-made emissive multipliers (include `dim` and the user's intensity) |

`input` = `{ cursor: {x,y} (−1..1 screen), look, active, click: { x, y, t } }`. `click` is the latest click on the desktop in the cursor's coordinates; `t` is the scene time it happened at (−1 before the first), so `if (input.click.t !== last) { last = input.click.t; … }` reacts once.

## 4. Required features: the definition of done

Every item must be visible in snapshots and described in your README:

1. **Hero character, chest-up bust**, centered, the same framing and scale as Machina. The face sits in the upper-middle third and the shoulders and torso fill the bottom edge. The background is dark and mostly black.
2. **Mouth (most important).** It opens and closes per syllable, driven by `perf.mouth.open`, with a big visible range. It is shaped by `mouth.wide` / `mouth.round`. The inside of the mouth must look right when open (teeth, tongue, throat or glow): no holes, no see-through, no z-fighting. The closed mouth must look natural. Never re-widen the opening: every character opens a little less than the full range (`MOUTH_RANGE` in the Performer).
3. **Eyes:** blinking (`eyeOpen`), pupils or irises following `perf.eye` (the head follows `perf.look`), a happy expression when `perf.happy` is high, a sleepy look in standby, and a flash or pop on `perf.wake`.
4. **Head and body motion:** the head uses `yaw/pitch/roll + nod`, the body breathes, and the character visibly nods and bobs on beats.
5. **Beat flashes:** lights and emissive accents flash on kicks. Bass drives a pulsing "core" element (the reactor/speaker equivalent) and something pumps with `audio.sub`. **Every light source in the scene must answer the kick, not just the halo:** lanterns, lamps, windows, neon strips, signs, ears, eyes, trims, metal. Machina lights up from many parts of its body on each beat; that is the bar. Vocals should drive at least one glow too (a mic LED, a gem, a cord). Use `perf.kick` (a `KickEnvelope`), `KICK_GLSL` for shader-side ripples and `GlowField` for many lights, and check the result with `--view=beat` against `--view=nobeat`.
6. **Spectrum bars and shockwave waves behind the head:** a radial audio spectrum (96 log bins mirrored, with peak caps) plus expanding rings on strong kicks, like Machina's halo. You can restyle it to fit your world, but it must still read clearly as a live spectrum plus waves. Each kick gets its own ring from a pool, and a ring that is still visible is never restarted. The shared `Stage` gives you all of this.
7. **Neon lighting and bloom:** a key light, palette-colored rim lights that pulse with mid/bass/beat, and emissive trims driven by `perf.glow`.
8. **Atmosphere:** themed floating particles (petals, spores, embers, bubbles, …), bursts of sparks or particles on kicks, and light shafts or other volumetric touches.
9. **Standby:** everything dims (`perf.dim`), the character looks asleep, and it wakes with a flourish (`perf.wake`).
10. **3+ palettes** that switch live through `setPalette`.
11. **Any screen shape:** the wallpaper runs on 4:1 super-ultrawide screens and on portrait monitors. Size every backdrop, floor and far layer for that (the app widens the view on wide screens and, on narrow ones, pulls the camera back with the frame's bottom edge held in place, so the extra height opens above the character). Procedural layers should keep painting their world past the 16:9 edges, never stop at a hard edge, and wide screens should see a few more of your props. `setView(view)` (optional, `{ aspect, fit, camera }`) tells you the screen shape if you want to show extra props only there. The camera also moves a little (section 7), so leave a margin. Check with `--size=3840x1080` and `--size=1080x1920`, each also with `--view=camleft` and `--view=camright`.
12. **Performance:** ≤ 250 draw calls, ≤ 400k triangles, `avgFrameMs ≤ 3.5`, and no per-frame allocations in hot loops. Merge static geometry with `mergeStatic` (see `core/geometry.js`). Check the `snapshot-stats` line (its `drawCalls` are those of a steady frame; the shadow pass is listed apart as `shadowCalls`).
13. **No errors** in the snapshot log (`renderer error`, `rejection`, shader compile errors). `--view=shaderlog` names the material behind a shader warning.

## 5. Shared building blocks (import from `../../core/...`)

Every option below is optional and additive; the defaults are the look each module always had.

### `core/stage.js` → `Stage`

The light rig, neon reflection environment (PMREM), spectrum halo (bars, peak caps, rings, HUD arcs, beat shockwaves), dust, sparks/embers and light shafts. Every part is configurable or can be switched off with `false` and replaced by your own.

```js
const stage = new Stage(renderer, scene, quality, options);
stage.setPalette(p); stage.setView(view); stage.setPixelScale(heightPx);   // pass your own calls on
stage.update(dt, t, audio, perf, { head, roll, emitters });   // head: Vector3 (world), emitters: Vector3[]
stage.spawnSpark(origin, spread = 0.12, up = 1, speed = 0.9, size = 0.8, dir = null);
```

**Colours.** Wherever an option takes a colour: `'primary' | 'secondary' | 'accent'` (follows the palette, glow applied) or a fixed hex number / `'#rrggbb'` string.

**`kick`**: a `KickEnvelope` the stage's own light, halo, dust and beam flashes follow. Default `perf.kick`.

**`lights`**: each light merges with its own defaults, so `lights: { key: { intensity: 80 } }` keeps the key's position and target. Any light can be `false`. `beat` is the intensity a full kick adds.

| light | options (defaults) |
| --- | --- |
| `hemi` | `sky` (palette mix), `ground` (`0x000000`), `intensity` 0.35 |
| `key` | `position` [-3.2, 5.2, 5.6], `target` [0, 1.2, 0], `intensity` 140, `color` `0xdfe8ff`, `beat` 25, `angle` 0.42, `penumbra` 0.75, `distance` 16, `decay` 2, `castShadow` true (needs `quality.shadows`), `shadow: { focus 1, radius 1, bias -0.0004, normalBias 0.02, mapSize (quality.shadowSize) }`. It dims in standby by itself: `× (0.45 + 0.55 × perf.dim)` |
| `rims` | `left`, `right`, `target`, `intensity` 130, `color` one colour or `[left, right]` (`['primary', 'secondary']`), `beat` 120, `angle` 0.55, `penumbra` 0.6, `distance` 14, `decay` 2 |
| `under` | `position`, `intensity` 3, `color`, `beat` 0, `distance` 8, `decay` 2 |
| `core` | `position`, `intensity` 1, `color` `'secondary'`, `beat` 3, `distance` 3.5, `decay` 2 |
| `extra` | a list of `{ type: 'spot' \| 'point' \| 'dir', color, intensity 1, position [0,3,3], target [0,1.2,0], distance (14 spot / 8 point), decay 2, angle 0.5, penumbra 0.6, beat 0, dim true }`: more lights at `stage.extra[i].light`; `dim: false` keeps one lit in standby; they cast no shadows |

```js
lights: {
  hemi: { sky: 'secondary', ground: 0x402010, intensity: 0.6 },
  key: { color: '#ffe2b8', shadow: { radius: 3 } },
  rims: { color: ['accent', 0x3050ff] },
  extra: [{ type: 'spot', color: 'accent', intensity: 30, position: [0, 6, 4], target: [0, 1.3, 0], beat: 120 }],
}
```

**`env`**: `{ panels, build(envScene, palette, THREE), intensity 0.9, pulse 0 } | false`. `build` adds your own domes or meshes (MeshBasicMaterial) to the reflection capture. The capture is cached per palette and never rebuilt for a palette it has seen. `pulse` makes reflections flash with the kick.

**`halo`**: `radius` 1.5, `offset` [0, 0.5, -1.7] from the head anchor, `bars` 192, `barWidth`, `length`, `arcs`, `follow`, `waves`, plus:
`waveCount` 8 (ring pool), `waveLife` 1.1 s, `waveScale` 1.25, `waveThreshold` 0.55 (`audio.bass` a kick needs for a ring), `waveSoft` 0.6 (soft trail behind the ring; 0 = hairline), `waveDepth` 0, `gradient` [0.7, 1.35] (bar brightness base → tip), `mirror` 0 (a dimmer stub mirrored toward the centre), `taper` 0 (1 narrows a bar to a point), `minPixels` 1.25, `flash` 0.3 (how much a kick brightens the bars).
Rings fire on every counted kick with enough bass, at most one per 0.2 s, never while asleep, and never reuse a ring that is still visible. `stage.bars.material` is a ShaderMaterial with a `.color` tint; `caps`, `innerRing`, `hud`, `waves[i].mesh` are plain meshes you can restyle.

**`dust`**: `count`, `area`, `clear`, `size`, `colors`, plus `bokeh` 1 (motes in front of the focus become faint discs; 0 = all crisp), `drift` 1 (slow curl eddies), `focus` [0, 1.4, 0] (follows `anchors.head`). Dust honours `perf.dim`.

**`sparks`**: `max`, `gravity`, `rate`, `burst` (per emitter on a strong kick), `color`, plus `warm` 0.35 (share of ember orange; 0 = pure palette colour), `ember` (colour a dying spark cools to), `streak` 0.04 (seconds of travel drawn as a streak; 0 = round), `gain` 2.2. `spawnSpark(origin, spread, up, speed, size, dir)`: with `dir` (a Vector3) the spark is thrown along it, `spread` being the scatter:

```js
stage.spawnSpark(mouthPosition, 0.2, 1, 2.5, 1, forward);
```

**`beams`**: `positions`, `tilt`, `lean` 0.12, `intensity`, `colors`, `wide` (shown past 2:1), plus `style: 'club' | 'moon'`, `radius` 1.5 (at the far end), `length` 10, and per style `streaks` (0.3 / 0.8), `haze` (0.5 / 0.3), `flicker` (0.2 / 0), `fadeIn` (0 / 0.3), `soft` (3 / 6), `falloff` (2 / 1). Beams are analytic volumes: no facets or stripes at any width.

```js
beams: { style: 'moon', radius: 2.4, length: 13, positions: [[-3.4, 7.5, -4.5]], colors: ['accent'] }
```

**`setView(view)`** shows the `wide` beams past 2:1 and, on portrait screens, raises the dust volume to the top of the frame and moves the lamps inside it. Call it from your `setView`.

### `core/glow.js`

- **`KickEnvelope`**: `new KickEnvelope(decay = 4)`, `kick.update(dt, t, audio, perf)` once a frame (the Performer already does this for `perf.kick`).
  `flash` (0..1.5, jumps on each kick and decays in ~0.4 s), `at(t, delay)` (the same flash arriving `delay` seconds later, for ripples; it remembers the last six kicks, so delays may be several beats long), `vox` (smoothed mouth opening), `age` (seconds since the last kick, 99 if none), `count`, `strong` (the last kick had `bass > 0.6`), `uniform` (`{ value: Vector4(age0, amp0, age1, amp1) }` for shaders). `KickEnvelope.gain` is the user's flash intensity, applied to all of them; never set it yourself.
- **`KICK_GLSL`**: the shader twin of `at()`. Pass the uniform object itself so it stays live:

  ```js
  uniforms: { uKick: perf.kick.uniform },
  fragmentShader: `uniform vec4 uKick; ${KICK_GLSL} … float f = kickFlash(uKick, vDelay, 4.0);`   // (k, delay s, decay)
  ```
- **`Spring`**: secondary motion that never blows up, whatever the frame time. `const s = new Spring({ stiffness: 120, damping: 14, value: 0 }); s.kick(2); s.update(dt, target = 0)` returns `s.x` (velocity in `s.v`). Earrings, antennae, tassels, a bust that bounces on the beat.
- **`GlowField`**: many soft additive lights in one draw call (candle fields, string lights, windows, fireflies), each with its own colour, size, resting level and kick delay; the flash is computed on the GPU.

  ```js
  const lights = new GlowField(200, { size: 0.14, flicker: 0.3, kick: perf.kick });   // also decay, flash, swell, core, aspect, minPixels, map, renderOrder, depthTest
  lights.set(i, position, color, { size: 1, delay: i * 0.02, level: 0.6 });           // once, or when it moves
  lights.update(t, perf.dim, tint);                                                    // every frame
  lights.move(i, x, y, z); lights.follow(kick); lights.setPixelScale(heightPx);
  ```
- **`glowSprite(size, renderOrder)`**: one soft additive halo; tint its `material.color` every frame. `glowTexture()` is its texture.

### `core/palette.js`

`resolveColor(spec, palette, target)` turns `'primary' | 'secondary' | 'accent'`, a hex number, a CSS string, a Color or `[r, g, b]` into a Color; `emissive(spec, palette, level, target)` does the same scaled by `palette.glow × level` (above ~1.1 it blooms); `luminance(color)`.

### `core/geometry.js`

`profileGeometry`, `frontGeometry`, `roundedRectShape`, `slats`, and:
- `taper(geo, y0, y1, amount, crease)`: `crease` (radians) rebuilds smooth normals with hard edges after the taper.
- `creased(geo, angle = 0.7)`: smooth normals across edges flatter than `angle`, hard across sharper ones, for extrusions.
- `mergeStatic(root, movers, keep, { noShadow })`: bakes static meshes into one per (moving part, material, shadow flag) and returns the merged meshes. It now keeps vertex colours and custom attributes a whole bucket shares, leaves meshes with `userData.noMerge` alone, and puts `noShadow` meshes (a Set or a predicate) in a shadow-free bucket.
- `ribbon`, `ribbonGeometry`, `ribbonMaterial` (re-exported from `core/ribbon.js`).

### `core/ribbon.js`

Lines with a real width (GL lines are one pixel wide at every resolution): camera-facing strips with anti-aliased edges, optional flowing dashes and a kick flash that travels down the line.

```js
const wires = ribbon([[a, b, c], [d, e]], { width: 0.012, color: 0x66ddff, intensity: 2, kick: perf.kick, flash: 1.5, kickDelay: 0.3 });
wires.material.uniforms.uColor.value.copy(color);   // also uIntensity, uOpacity, uTime (dashes), uWidth, …
```

Options: `width` 0.02 (local units) | `pixels` (constant on-screen width, for a 1080-line frame) | `minPixels` 1.25, `color`, `intensity`, `opacity`, `soft` 0..1 (1 = glowing filament), `dash { period, duty, speed, soft }`, `kick`, `flash`, `kickDelay`, `decay`, `additive` true, `depthTest` true, `colors` (per polyline), `taper` ([start, end] width scale), `closed`.

### `core/textures.js`

`panelMaps`, `hazardTexture`, `decalTexture`, `dashTexture`, `grilleTexture`, `spriteTexture`, and:
- `heightToNormal(source, { strength })`: a normal map from a height map (bump maps break into blocks on fine detail).
- `hexGrilleTexture({ size, cells, wall, soft })`: a tiling honeycomb grille for alpha masks, bump and emissive lattices.
- `ringTexture({ size, radius, width, tail })`: a soft ring with a crisp leading edge, for shockwaves and lens rings on an additive quad.
- `noiseTexture({ size, cells, octaves, seed })`: a seamless RGBA noise tile (four independent fractal fields), one fetch in place of a procedural fbm.
- `rampTexture(stops, { size })`: a 1-texel-high colour ramp from `[position, colour]` stops.
- `brushedTexture({ size, seed, contrast })`: brushed-metal streaks as a height / roughness map.

### `core/sdf.js`

Sculpt organic characters from signed-distance fields. Primitives: `sphere`, `ellipsoid`, `capsule`, `roundCone`, `chain` (horns, limbs), `roundBox`, `chamferBox` (flat 45° chamfers, for armour), `torus`, `plane`; blends `smin`, `smax`; `noise3`. `polygonize(sdf, { min, max, cell, … })` builds a smooth mesh. Wrap the build in `await sdfCache.open('<id>')` / `await sdfCache.close()` so meshes are cached in IndexedDB.

- `polygonize` options: `color`, `uv`, `attributes`, `project`, `key`, and
  `ao: true | { steps, dist, strength, floor, attribute }` (with `attribute: 'aAO'` the occlusion goes to that attribute and vertex colours are left alone),
  `relax: 0..4` (evens out the vertices: removes the stair-steps on lips, lids and socket rims),
  `curvature: true | { attribute: 'aCurv', radius, gain }`, `thickness: true | { attribute: 'aThin', dist, steps }` (baked inputs for `skinMaterial`).
- `chain(points, radii, segments, k)`: `k` smooth-blends the segments; the result has `.along(x, y, z)` (0..1 along the curve) and `.curveLength`, e.g. `attributes: { aDist: (x, y, z) => horn.along(x, y, z) * horn.curveLength }`.
- `curvature(sdf, x, y, z, radius)` (−1..1), `thinness(sdf, x, y, z, nx, ny, nz, dist)` (1 = membrane), `visibility(sdf, ax, ay, az, bx, by, bz, softness)` (bake a fixed light's shadow for tiers without shadow maps).
- `cellSize(base, quality)`: the mesh density for a tier (open the cache as `` `${id}:${quality.name}` `` if you use it).
- `gradient`, `surfacePoint` (snap details onto the surface), `segmentHit` (fit rig parts to a sculpt).

### `core/skin.js`

`skinMaterial(material, options)` adds UV-free procedural detail to a MeshStandard or MeshPhysical material. The long-standing options: `relief` (`'scales'`, `'plates'`, `'warts'`, `'skin'`, `'smooth'`, `'bone'`, `'none'`), `scale`, `bump`, `cracks`, `crackle`, `rim { color, strength }`, `glowAttribute`. Animate through `material.userData.skin.glow / glowColor / time / rim / heat` (`.value`). New, all off unless given:

| option | what it does |
| --- | --- |
| `relief: 'panels'` + `panels { size, split, seam, bevel, rivets, rivetShare, inset }` | hard-surface armour: rectilinear plates, seams and rivets |
| `relief: { glsl, pars, key }` | your own analytic relief (`glsl` sets `skinH` and its gradient `skinG` from `q`) |
| `stretch: [x, y, z]` | stretch the relief's cells (long scutes, wood-like grain) |
| `reliefAttribute: 'aName'` | a per-vertex 0..1 float that fades the relief (lips, lids, bellies) |
| `cavity { depth, tint, width, roughness }` | grooves darken and get rougher (negative roughness: wetter) |
| `variation { color, roughness, scale }` | each cell / plate and broad patches differ a little |
| `edgeWear { color, strength, roughness, metalness, noise, gain }` | raised edges rub through to another colour |
| `curvatureAttribute: 'aCurv'` | baked curvature (sdf `curvature`): convex edges wear, creases count as cavities |
| `ao { attribute: 'aAO', strength, direct }` | baked occlusion as real ambient occlusion |
| `pool { strength, power, cavity }` | emission pooled where `aGlow` is high, gathered in the grooves |
| `ramp { deep, hot }` | emission runs deep → glow colour → hot (`userData.skin.heat.value` pushes it hotter, e.g. on a kick) |
| `rim { color2, power, split: [x, y, z], smooth }` | a second rim colour (outer edge, or the opposite side with `split`); `smooth` keeps the rim out of the relief's grooves |
| `translucency { color, strength, power, distortion, ambient, attribute: 'aThin', light, point }` | back light through thin parts (fins, ears, membranes) |
| `pulse { attribute: 'aDist', speed, width, strength, decay, reveal, kick }` | each kick sends its own front along the seams (pass `perf.kick`) |
| `sparkle { color, strength, scale, density, sharpness }` | glitter flakes |
| `specularAA: true \| strength` | steadies specular highlights on fine relief (no white fireflies) |
| `extend(shader, uniforms)`, `key` | your own shader edits after the skin's; an existing `onBeforeCompile` on the material is kept |

```js
skinMaterial(mat, { relief: 'plates', cavity: { depth: 0.7 }, edgeWear: { color: 0xc8b890 }, pulse: { kick: perf.kick }, specularAA: true });
```

### `core/mouth.js`

The inside of the mouth. `MouthCavity` builds the sealed cavity for a hinged jaw from two surfaces of your own anatomy: `roof(u, t, out)` (the palate, head frame) and `floor(u, t, out)` (the tongue bed, jaw frame with the jaw closed), with `u` across the mouth and `t` from the throat (0) to the lips (1). At `t = 1` they are the real upper and lower lips, so the rim fills the opening exactly; cheek walls join the two edges back to the throat, which closes. Fit the surfaces to your sculpt with `segmentHit` from `core/sdf.js`, keep the whole cavity inside the head and jaw, and keep it clear of anything else. Call `cavity.update(jawMatrix, roofMatrix)` each frame; `follow(t)` / `followUV(u, t)` set how much of the jaw's motion each point takes. Shade it with `mouthMaterial({ cavity: true })`: `uLip / uFlesh / uDeep`, a focused throat glow (`uGlow`, `uGlowPower`, `uGlowFocus`), `uPower` (include `perf.dim`), `uSpots`, `uOutside`. An open mouth must never read as a flat black hole, a black box or a lit ball, and no head turn may show the cavity's outside, the background or the body through it: check with `--view=mouthcam,open,lookleft,mouthsides`.

New, all neutral unless set:
- `mouthMaterial({ preset: 'flesh' | 'metal' | 'bone', wet: 0..1, lit: true })`: linings that are not flesh; a wet specular (`uWet`); a point light inside the mouth (`uLight`, `uLightPos`, `uLightRange`: a throat flame).
- Uniforms: `uRibs`, `uRibGain`, `uRibRound` (rib frequency, strength, rings all the way round), `uSheen`, `uFloorLight`, `uPalate` + `uPalateLight` (a lit palate), `uKey` + `uKeyDir` (key light entering between the lips), `uDots` (dot layout), `uOpen` (set it to `perf.mouth.open`) with `uCloseFade` (fade the lining as the mouth shuts) and `uGapShade` (keep the throat glow off a narrow gap's floor).
- `MouthCavity({ …, cheek: { curve, pleats, pleatDepth }, gape: { from, full }, normals })`: pouched or pleated cheek walls; an open-sided mouth (a long snout, a skull) whose cheek walls thin to a web and end at the tooth rows.
- `cavity.surface(u, t, lower, out, normal)` and `cavity.rim(u, lower, out, normal)`: a point on the moving lining (and its normal into the cavity), to seat teeth, a tongue or lips on it.

### `core/backdrop.js`

`backdrop(fragmentShader, uniforms, { size, center, z | y+ground, order, depthWrite, transparent, blending })` makes a procedural scenery plane (sky, skyline, cliffs, ruins, ground) whose shader paints in world units through `vL`. It is crisp at any resolution and costs one draw call. `NOISE` gives `h11/h21/vnoise/fbm/fbm3/cellEdge` in GLSL, and `h21/vnoise/fbm` are JavaScript twins for placing objects on shader-drawn terrain. With depth of field on, pass `depthWrite: true` for layers that should blur by their own distance (section 6).

### `core/random.js`

`random()` is `Math.random` in the app and a fixed sequence in snapshots (where time also advances in fixed 1/60 s steps), so two frames at the same `--at` match. Use it, or `Math.random` (seeded separately in snapshots), for anything random; never seed from the clock.

### `core/performer.js`

Read it to understand the acting signals.

**Rendering notes**
- The pipeline is HDR. Unlit colors above about **1.1** bloom: use `MeshBasicMaterial({ toneMapped: false })` with color × intensity for neon. Keep large surfaces below that or the frame washes out. Machina uses a global glow gain of about 0.5. Bloom keys on luminance or on the brightest channel, so saturated reds, blues and violets glow as readily as greens.
- The scene buffer is clamped at 40 and NaN/Inf are discarded, but avoid `pow(negative, x)` in GLSL; it's NaN on Windows/ANGLE.
- A tiny glossy surface next to a point light makes extreme highlights. Keep point lights away from mirror-like materials (or use `specularAA`, or `post.bloomFireflies`).
- Shadows exist only on the shared key light when `quality.shadows` is set; they update at 30 Hz.

**Ways to build a great character procedurally (pick what suits your theme):**
- **Sculpted 3D:** primitives plus Extrude/Lathe/Tube, custom `BufferGeometry` with vertex displacement, `taper`, normal or bump detail from canvas textures. Hinge the mouth as a jaw pivot (Machina) or morph the lip vertices.
- **SDF raymarching** on a camera-facing quad or bounding box, great for organic heads: smooth-union blobs, subsurface-like fresnel, procedural skin. You can composite it with regular meshes.
- **2.5D layered art (Live2D style):** author vector layers (SVG strings or canvas paths in code) as separate textures: back hair, body, face, eyes, mouth shapes, front hair. Put them on planes at small depth offsets with cursor parallax. Animate them with shader deformation (hair sway, breathing squash, head turn by shear and offset). Morph or swap mouth shapes from the visemes. Very effective for anime styles. Give such a scene `post: { tonemap: 'neutral' }` so the painted colours are not crushed (section 6).

## 6. The look: `post`

Return a `post` object from `createScene` to give your world its own picture. Every key is optional; without any, the scene gets the classic Machina finish. The app applies the look at load and again after every `setPalette`, so you may change the object inside `setPalette` to grade each palette differently. The user's sliders (brightness, bloom, grain, scanlines, fringe, vignette, flash intensity) multiply on top.

The chain: scene (linear HDR, MSAA) → bloom (+ rays, streaks) → depth of field → composite (bloom, vignette, exposure, tone map, grade, sRGB, dither) → FXAA + sharpening → lens fringe, scanlines, grain at the screen's own pixels.

A colour is `[r, g, b]` linear floats, a hex number, a `'#rrggbb'` string, a Color, or `'primary' | 'secondary' | 'accent'` (the palette's colour).

| key | default | range / meaning |
| --- | --- | --- |
| `bloom` | 1 | scale of the glow; 0 switches bloom off |
| `bloomThreshold` | 1.0 | brightness where glow starts |
| `bloomKnee` | 0.5 | softness of that start (0 = hard) |
| `bloomRadius` | 0.5 | 0..1: 0 half as wide, 1 twice as wide |
| `bloomSaturated` | 0.3 | 0..1: how much a saturated colour's brightest channel counts toward the threshold |
| `bloomFireflies` | 0 | 0..1: guard against flickering specular pixels (it also thins fine neon) |
| `bloomTint` | white | colour of the glow |
| `beatBloom` | 1 | scale of the kick's extra glow |
| `halation` | 0 | 0..1+: the widest glow turns warm, like film |
| `streak` | 0 | 0..1+: anamorphic horizontal streaks from the hottest highlights |
| `streakTint` | `'primary'` | their colour |
| `exposure` | 1.05 | exposure before the tone curve (ignored with `tonemap: 'none'`) |
| `tonemap` | `'aces'` | `'aces'` \| `'agx'` (softer, less saturated highlights) \| `'neutral'` (keeps hues and painted colours) \| `'none'` (colours go to the screen as they are, clipped at 1) |
| `sharpen` | 0.25 | 0..1 contrast-adaptive sharpening (0 when `tonemap` is `'none'`) |
| `fxaa` | true | post anti-aliasing (false when `tonemap` is `'none'`; set `true` to keep it) |
| `grade` | none | `{ lift, gamma, gain }` (a number or `[r, g, b]`; 0 / 1 / 1), `saturation` 1, `vibrance` 0 (lifts muted colours more than vivid ones), `contrast` 1 (0.5..1.5, an S-curve that keeps black and white in place), `shadowsTint`, `highlightsTint` (split-tone colours), `tintAmount` 0.35, `balance` 0 (−1..1, where shadows hand over to highlights) |
| `dof` | off | `true` or `{ focus, range, maxBlur, bokeh }`: far-field depth of field. `focus` world distance of the sharp plane (default: camera to the camera target), `range` 12 (distance behind it over which the blur grows to full), `maxBlur` 10 (px on a 1080-line frame), `bokeh` 0.5 (how much bright points open into discs). Needs `quality.dof` |
| `rays` | off | `{ source: [x, y, z], strength 1, decay 0.96 (0.5..1), radius 0.5, tint }`: light shafts from a world point; the dark character between light and viewer blocks them. `radius` is how far from the source (in screen heights) bright pixels still throw shafts. Needs `quality.rays` and bloom |
| `heat` | off | `{ amount 4, y0 0, y1 0.5, speed 1, scale 1, behind }`: heat-haze wobble of `amount` px, full at screen height `y0` and gone at `y1` (0 = bottom edge, 1 = top). `behind: true` wobbles only what lies behind the focus plane (the hero stays still); a number is that distance in world units. With `behind`, the haze needs `quality.dof` and is left out on lower tiers |
| `aberration` | 1 | scale of the lens fringe (about 1 px at rest, up to 3 on a kick, none in the middle of the frame); 0 off |
| `aberrationMax` | 3 | cap in px on a 1080-line frame |
| `beatAberration` | 1 | scale of the kick's extra fringe |
| `scan` | 0.035 | scanline depth; 0 off |
| `grain` | 0.035 | film grain; 0 off (pure black always stays black) |
| `vignette` | 1 | scale of the vignette; 0 off. Wide and tall screens get the same edge falloff as 16:9 |

**Depth of field caveats.** The blur follows the depth buffer, and only the far field blurs (the hero is the focus plane and stays pixel-sharp).
- Anything that does **not write depth** takes the blur of whatever is behind it: additive sprites and `glowSprite`s, `GlowField` lights, ribbons, dust, sparks, halo arcs and rings, beams, transparent materials. Over the hero they stay sharp; over the far background they blur with it. That is fine for glow, wrong for a crisp foreground prop: give those `depthWrite: true`.
- `backdrop()` planes default to `depthWrite: false`: a far sky is fine (it blurs fully, like the empty background behind it), but a ground plane under the bust or a mid-distance layer must pass `depthWrite: true`, or it blurs as if it were at the horizon.
- In a scene with a black void behind the hero (Machina), everything that floats there blurs fully: leave `dof` off.
- `dof`, `rays` and depth-based `heat` only exist on the ultra and high tiers: the scene must look right without them.

**Worked looks** (starting points; tune against snapshots):

```js
// Neon / cyber: scanlines, cool shadows, anamorphic streaks off the hottest lights
post: { scan: 0.035, streak: 0.35, bloomRadius: 0.55,
        grade: { contrast: 1.06, saturation: 1.05, shadowsTint: '#16304f', highlightsTint: 'secondary', tintAmount: 0.3 } }

// Candle-lit, warm: no CRT finish, warm halation round the flames, soft far field
post: { scan: 0, aberration: 0.25, grain: 0.045, halation: 0.6, bloomTint: [1, 0.86, 0.7], bloomRadius: 0.65,
        grade: { gain: [1.04, 1, 0.94], saturation: 1.04, shadowsTint: '#3a2416', highlightsTint: '#ffcf9a', tintAmount: 0.4 },
        dof: { range: 10, maxBlur: 9 } }

// Underwater: wide low-threshold glow, blue shadows, shafts from the surface, a slow refraction wobble behind the hero
post: { scan: 0, aberration: 0.6, bloomRadius: 0.85, bloomThreshold: 0.8, vignette: 1.2,
        grade: { gain: [0.92, 1, 1.06], saturation: 0.9, vibrance: 0.3, shadowsTint: '#0b2c4a', highlightsTint: '#9fe8e0', tintAmount: 0.5, balance: -0.2 },
        dof: { range: 8, maxBlur: 12 },
        rays: { source: [0, 6, -3], strength: 0.8, decay: 0.97, radius: 0.8 },
        heat: { amount: 2, y0: 0, y1: 3, speed: 0.35, scale: 3, behind: true } }

// Moonlit / lacquer: teal shadows against warm lantern highlights, light film halation, shafts from the moon
post: { scan: 0, aberration: 0.35, grain: 0.045, halation: 0.3, bloomRadius: 0.6,
        grade: { contrast: 1.08, saturation: 0.95, shadowsTint: '#12343a', highlightsTint: '#ffd9b0', tintAmount: 0.45, balance: 0.1 },
        dof: { range: 14, maxBlur: 8 },
        rays: { source: [-3.4, 7.5, -4.5], strength: 0.7 } }

// Lava / heat: hot halation, firefly guard for the specular scales, haze rising off the ground behind the hero
post: { scan: 0, halation: 0.5, bloomFireflies: 0.6, bloomTint: [1, 0.9, 0.8],
        grade: { contrast: 1.08, gain: [1.03, 1, 0.95], shadowsTint: '#2a0d06', highlightsTint: '#ffb060', tintAmount: 0.4 },
        heat: { amount: 5, y0: 0, y1: 0.55, behind: true } }

// Flat 2.5D art: the painted colours must reach the screen, not be crushed by ACES
post: { tonemap: 'neutral', exposure: 1, scan: 0, grain: 0.02, aberration: 0.3, sharpen: 0.15 }
// or tonemap: 'none' for exactly the painted values (then add fxaa: true if edges need it)
```

Try any key on any scene without editing it: `--view=lookdof`, `lookrays`, `lookgrade`, `lookstreak`, `lookhalation`, `lookagx`, `lookneutral`, `looknone`, `lookheat`, `looktight`, `lookwide` lay a sample look over the scene's own; `nodof`, `norays`, `nograde`, `nofxaa`, `nobloom`, `nofinish` switch parts off; `tierultra`, `tierbalanced`, `tierbattery` show the post chain of another tier (render scale, MSAA, no dof / rays).

## 7. Camera life

The app frames your `camera` once per resize and then moves it a little every frame, on top of that shot (also on top of a custom `frame()`):

| part | what it does |
| --- | --- |
| `parallax` | the camera trucks against the mouse cursor (±1.35% of the camera-to-subject distance sideways, 0.55% up and down: 0.12 units at the usual 9) and swings back onto the target, so the character stays put while the world behind slides |
| `drift` | a slow idle drift (two sines per axis) and a breathing dolly on `perf.breath` |
| `punch` | the lens tightens about 1% on every kick |
| `intro` | a push-in with the exposure coming up over 1.4 s when the scene appears, a small pop on waking, a slow 3% push-out in standby |

Scale each part with `camera.life = { parallax: 1, drift: 1, punch: 1, intro: 1 }` (0..2; 0 turns it off; `life: false` turns all of it off). The user's *Camera motion* setting scales the whole thing. Because the camera moves, **your world must reach past the frame edges** on every screen shape, and nothing may sit exactly at the bottom edge.

The rig is off in snapshots, so frames stay comparable. `--view=camlife` turns it on (the intro plays from t = 0: `--at=0.6` catches it); `--view=camleft` / `camright` hold the camera at its far left-and-low / right-and-high extreme: check both at `--size=3840x1080` and `--size=1080x1920`. `--view=close` and `mouthcam` stay still.

## 8. The HUD

The widget in the corner (title, live spectrum, state chip, voice / bass meters, now playing, clock) is the app's. A scene sets its labels in scene.json:

```json
"hud": { "title": "CALAVERA", "tag": "// LA VOZ", "vocal": "CANTANDO", "font": "serif" }
```

- `title`: up to 40 characters; over 12 it uses a compact size.
- `tag`: optional second label in the palette's secondary colour.
- `vocal`: the state chip's word while the character sings (default `SINGING`). The other states are the app's: `LIVE`, `LISTENING`, `STANDBY`, `NO SIGNAL`, `PAUSED`.
- `font`: `'mono'` (default; Bahnschrift / Cascadia Mono), `'sans'` (Segoe UI Variable), `'serif'` (Sitka): pick the one that suits the world.

The widget takes `primary` and `secondary` from the active palette, sits bottom-right above the taskbar (top-right on portrait screens) and has the styles *full*, *minimal*, *clock* and *off* (the user's choice). Keep your scene readable under it; don't draw your own text HUD. Review flags: `hudfull`, `hudminimal`, `hudclock`, `hudmono`, `hudsans`, `hudserif`, `hudleft`, `hudtop`, `hudbottom`, `hudplaying` (a sample now-playing line), `hudnosignal`, `hudpaused`.

## 9. Checking your work (do this a lot)

You can't launch Electron directly in the sandbox; this command renders through a snapshot service and blocks until the PNG is ready (about 5–20 s). Outside the sandbox `node scripts/snapshot.js` takes the same arguments.

```
node scripts/request-snapshot.js --scene=<id> --out=shots/<id>/full.png
node scripts/request-snapshot.js --scene=<id> --view=close,open   --out=shots/<id>/mouth-open.png
node scripts/request-snapshot.js --scene=<id> --view=close,closed --out=shots/<id>/mouth-closed.png
node scripts/request-snapshot.js --scene=<id> --view=sleep --at=7  --out=shots/<id>/standby.png
node scripts/request-snapshot.js --scene=<id> --palette=<pid>      --out=shots/<id>/palette-<pid>.png
node scripts/request-snapshot.js --scene=<id> --at=2.0             --out=shots/<id>/work/t2.0.jpg   (vary --at to see motion)
```

Other arguments: `--size=WxH` (default 1920x1080), `--crop=x,y,w,h` (fractions of the frame, kept at full resolution), `--nohud`.

Snapshots use a built-in demo song (124 BPM with a vocal line; section 3) and are repeatable: time advances in fixed 1/60 s steps and randomness is seeded, so the frame at a given `--at` is the same every run. The default `--at=3.4` lands just after a kick; 3.62 is between two kicks.

`--view` flags (combine with commas):

| group | flags |
| --- | --- |
| mouth and face | `open`, `closed`, `close` (your closeup camera), `mouthcam` (the closeup camera zoomed onto `closeup.mouth`), `mouthsides` (a `MouthCavity` turns flat green inside and magenta outside: anything else showing through the open mouth is a hole), `lookleft` / `lookright` / `lookup` / `lookdown` (pin the gaze, and so the head turn; `lookleft,lookright` together pin it straight ahead), `happy`, `wake` (a wake-up lands just before the capture) |
| music | `beat` (a strong kick lands just before the capture), `nobeat` (no kicks register at all: the calm baseline), `snare`, `drop`, `sub`, `bass` (hold those levels at 1), `sleep` (standby; use `--at=7`) |
| camera | `camlife`, `camleft`, `camright` (section 7) |
| look | `lookdof`, `lookrays`, `lookgrade`, `lookstreak`, `lookhalation`, `lookagx`, `lookneutral`, `looknone`, `lookheat`, `looktight`, `lookwide`; `nopost`, `nobloom`, `nomsaa`, `nofinish`, `nodof`, `norays`, `nofxaa`, `nograde`; `tierultra`, `tierbalanced`, `tierbattery` (section 6) |
| HUD | `hudfull`, `hudminimal`, `hudclock`, `hudmono`, `hudsans`, `hudserif`, `hudleft`, `hudtop`, `hudbottom`, `hudplaying`, `hudnosignal`, `hudpaused` |
| diagnostics | `postlog` (what the post chain consists of and its CPU / GPU time), `shaderlog` (which material each shader warning belongs to) |
| scene's own | `nohalo`, `nobeams`, `nodust` (honor them in `debug(flags)`) |

The output prints your `ctx.log` lines, any renderer errors, a `snapshot-image` line (luma, clipped, black) and a `snapshot-stats` line (draw calls, triangles, avgFrameMs, shadowCalls). **Open every PNG with your image viewer and judge it critically**, as an art director would. Iterate until it is gorgeous: clean silhouette, readable face, convincing mouth, rich but not washed-out glow.

Final deliverable snapshots, in `shots/<id>/`: `full.png`, `mouth-open.png`, `mouth-closed.png`, `standby.png`, and one `palette-<pid>.png` per palette.

Only those deliverables are saved at full size. Every other snapshot is scaled to 960 px wide, because each image you view is re-sent with all your later requests. Name working shots `.jpg` and keep them in `shots/<id>/work/` (for example `work/c03-open.jpg`) so they stay small; render the full-size deliverables when you are close to done.

### The regression matrix (`scripts/snapshot-matrix.js`)

Renders every scene in eight fixed cases (default, midbeat, beat, nobeat, sleep, close-open, wide 2560x720, tall 720x1280; gaze pinned, no HUD), records each frame's numbers and compares two runs:

```
node scripts/snapshot-matrix.js --label=<name> [--scenes=a,b] [--cases=default,beat] [--concurrency=1] [--root=<checkout>]
node scripts/snapshot-matrix.js --compare=<A>[+<A2>…],<B> [--scenes=..] [--cases=..] [--strict]
node scripts/snapshot-matrix.js --sheet=<label>
```

A run writes `shots/matrix/<label>/<scene>-<case>.png`, `logs/`, `results.json` and contact sheets (`sheets/<scene>.jpg`, `sheets/_overview.jpg`); rendering part of the matrix again under the same label replaces those cells. `--compare` prints one row per cell and flags luma drift over 3% (20% on the two kick frames), more clipped pixels, new renderer errors, missing images, and draw calls or triangles up by more than 15%. `shots/matrix/baseline*` hold the 1.2.0 frames and `shots/matrix/core-v2` the rebuilt core before the scene overhaul. Before and after a change to your scene: `--label=<id>-before --scenes=<id>`, then `--label=<id>-after --scenes=<id>` and `--compare=<id>-before,<id>-after`, and look at both sheets.

`node scripts/test-core.mjs` runs the unit tests of the pure parts of `core/` (no GPU).

## 10. What changed in core v2 (for scenes written before it)

- **Kicks.** `audio.beat` now reads exactly 1 on the kick frame (it peaked at 0.925 at 60 fps). Stage rings and kick spark bursts fire on every counted kick; before, they never fired below 90 fps. Sparks draw at their designed size. If your emitters now throw sparks where you don't want them, move them, aim them with `spawnSpark(…, dir)` or set `sparks.burst: 0`.
- **Flashes.** The Stage's lights and halo follow `perf.kick` (an exponential ~0.4 s decay), so frames between kicks are a little brighter than with the old 0.2 s ramp. Trim with `lights.rims.beat` / `lights.key.beat` if your scene runs hot.
- **Standby.** The Stage dims the key light itself. Delete any `stage.key.intensity *= …dim` of your own, or the key dims twice (Oni and Alien do this today).
- **Picture.** The post chain is new (dual-filter bloom that treats every hue alike, an aspect-aware vignette, FXAA, device-pixel scanlines); the default look matches 1.2.0 within a few percent on calm frames. Wide and tall screens are about 10% brighter than before because the vignette no longer darkens their middle.
- **Camera.** It moves now (section 7): check your edges.
- **Stats.** `snapshot-stats` counts draw calls without the shadow pass (`shadowCalls`), and frames are repeatable.
