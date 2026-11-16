# Machina

A live desktop wallpaper for Windows. A singing character sits behind your desktop icons and sings along with whatever your PC is playing (music, videos, voice calls, text-to-speech). Its mouth moves with the voice, its eyes follow your mouse, and the lights, spectrum bars and shockwaves react to the music.

![Machina, live wallpapers that sing along with your music](marketing/gumroad/cover-1-hero.png)

Each character lives in its own **scene**, a complete world you can switch between from the tray. The original is **Machina**, MX-07, a 3D cyberpunk mech.

| | | |
| --- | --- | --- |
| ![Machina](marketing/gumroad/gallery-1-machina.jpg) | ![Anime](marketing/gumroad/gallery-2-anime.jpg) | ![Oni](marketing/gumroad/gallery-3-oni.jpg) |
| ![Dragon](marketing/gumroad/gallery-4-dragon.jpg) | ![Calavera](marketing/gumroad/gallery-5-calavera.jpg) | ![Abyss](marketing/gumroad/gallery-6-abyss.jpg) |
| ![Alien](marketing/gumroad/gallery-7-alien.jpg) | ![The settings window](marketing/gumroad/gallery-8-settings.jpg) | |

## Install it

Run `Machina-Setup-1.3.0.exe` (build it with `npm run dist`, see below). It installs for the current user (no admin needed, folder of your choice) and adds **Machina** and **Machina Settings** to the Start Menu plus a desktop shortcut. Uninstall it from Windows Settings → Apps; that also removes it from startup. The setup is not code-signed, so Windows SmartScreen may ask you to confirm ("More info" → "Run anyway").

## Run it from source

```
npm install        # first time only (also builds the audio helper and icons)
npm start          # start the wallpaper
npm run stop       # remove it and restore your normal wallpaper
```

You can also double-click `Machina.lnk` / `Stop Machina.lnk` in this folder. If they're missing, recreate them with `npm run shortcuts`.

Other modes:

- `npm run preview` runs it in a normal window instead of on the desktop.
- `npm run demo` does the same with a built-in test signal, so no audio has to be playing.
- `node scripts/snapshot.js --scene=<id> [--palette=<id>] [--view=close,open] [--size=2560x1080] [--crop=x,y,w,h] [--quality=balanced]` renders a PNG of a scene off-screen. `--frames=16 --every=0.25` saves a run of frames (`name-00.png` …) for looking at motion, and `--width=640` sets the width of the saved picture. `--settings` captures the settings window instead (`--view=<view>`, `--size=1080x760`, and `--ui=<state>` for a state of the interface the page knows how to show). It renders added wallpapers too (`--effects=off|subtle|full`, `--fit=cover|contain`), and `MACHINA_LIBRARY` points it at another library folder.
- `npm run build:thumbs` re-renders the scene previews shown in the settings window: `thumb.jpg` and one `thumb-<palette>.jpg` per palette in each scene folder, and with `-- --frames` a 16-frame loop in `preview/`. `-- <scene> --out=<folder>` renders into another folder, to look before replacing.
- `npm run build:icon` redraws the logo from `scripts/make-icon.js`: `assets/icon.png`, `assets/icon.ico` (16–256 px; tray sizes show the gear alone) and `assets/logo.svg`.
- `node scripts/snapshot-matrix.js --label=<name>` renders every scene in eight review cases (calm, beat, standby, close-up with the mouth open, ultrawide, portrait…) into `shots/matrix/<name>/` with contact sheets, and `--compare=<a>,<b>` flags what changed between two runs. `node scripts/test-core.mjs` tests the render core's helpers.
- `npm test` runs the unit tests in `scripts/tests/` (settings file, playlist, custom palettes, hotkeys, tray menu, desktop clicks, the two helpers, pause rules, protocols, log, creator guide, library imports, diagnostics). `scripts/tests/window-run.js` and `scripts/tests/embedded-run.js` start the real app with a profile of its own and check what unit tests cannot; `scripts/tests/helper-stream.js` checks the audio helper's stream and `scripts/tests/bench-cover.js` times the covered-desktop check.

A running Machina takes commands from a second launch: `--quit`, `--reload`, `--settings` or `--settings=<view>` (opens the settings window on that view), `--do=<command>` (`next`, `previous`, `random`, `pause`, `resume`, `favorite`, `picture`: what the tray menu does, for shortcuts and stream decks), `--set=<key>=<value>` (any setting the settings window can change, for example `--set=scene=abyss`, `--set=paused=true` or `--set=look={"bloom":0.5}`; refused values are logged), `--diagnostics=<file>` (writes the diagnostics report), and a `.machina` file or `--import=<path>` to add a wallpaper.

Runs from the source folder also read these environment variables (an installed build ignores all but the last line):

- `MACHINA_USER_DATA=<folder>` keeps settings, added wallpapers, logs and the single-instance lock in that folder, so a test run never touches the installed Machina's profile.
- `MACHINA_HELPER=<file>` uses another program as the audio helper, to try a missing or blocked helper; `MACHINA_NOWPLAYING=<file>` does the same for the now-playing helper.
- `MACHINA_ROTATE_SECONDS=<n>` makes the playlist's timer count n seconds instead of minutes.
- `MACHINA_DEBUG=1` logs everything the wallpaper page prints; `MACHINA_NOPAUSE=1` keeps rendering behind maximized windows.

## Build the setup

```
npm run dist       # dist/Machina-Setup-<version>.exe (NSIS installer, x64)
npm run dist:dir   # dist/win-unpacked/ only, for a quick test of the packaged app
```

The configuration is the `build` block in `package.json`; `build/installer.nsh` adds the "Machina Settings" shortcut and the uninstall cleanup. electron-builder leaves out every `examples` folder of dependencies, so three.js's addons (`three/examples/jsm`) are copied in explicitly.

## Controls

Click the tray icon (the white gear near the clock) to open the **settings window**. It has every option below plus a scene gallery with previews, and it also opens when you start Machina while it is already running, from the "Machina Settings" Start Menu entry, or with `--settings`. Right-click the tray icon for the quick menu. Its first lines name the scene and say whether the wallpaper is live or why it is paused (by you, on battery, behind a fullscreen app, screen locked); the icon's tooltip says the same.

- **Pause / Resume**, **Next scene**, **Previous scene**, **Random scene**
- **Scene**: which character and world to show (every folder in `src/renderer/scenes/`, then the wallpapers you added), **Favorite** to star the one showing, and **Add wallpaper…**
- **Colors**: the color palettes of the current scene, your custom ones included
- **Options**: Quality (Ultra / High / Balanced / Battery saver), Frame rate (30 / 60 / 120 fps), Audio sensitivity, Fall asleep after (10 s, 20 s, 1 min, 5 min), and the switches:
  - **Follow mouse cursor**: the head turns toward your pointer
  - **Fall asleep when quiet**: turn standby off to keep the character awake through silence
  - **HUD overlay**: the small readout in the bottom-right corner
  - **Pause behind fullscreen apps**
  - **Start with Windows**: at sign-in only the wallpaper starts, the settings window stays closed
- **Save a picture**: the frame on the desktop as a PNG in `Pictures\Machina`
- **About**: the version, what's new, and **Copy diagnostics**

The settings hold more than the menu has room for (`src/main/settings-store.js` lists them all): the look (brightness, bloom, grain, scanlines, fringing, vignette), beat flash intensity, camera motion, the HUD style, the playlist (favourites; a new scene every few minutes or at each start, shuffled or in order), custom colors per scene, global hotkeys (none by default), what to do on battery and behind fullscreen apps, clicks on the desktop, and the track shown in the HUD. Your choices are saved to `%APPDATA%\Machina\settings.json`.

## What it does

- **Lip sync**: the jaw follows the 280–3400 Hz voice band, analysed at a fixed rate so it behaves the same at 30, 60 and 120 fps. Each opening is shaped per syllable, and the mouth closes slightly on "s"/"t" sounds.
- **Music**: kicks drive head nods, shockwave rings, spark bursts and a flash on every glowing part of the scene, rippling outward with distance. Snares, hi-hats, build-ups and drops are detected too, the tempo is followed so the sway stays in time, and a steady beat makes the character smile.
- **Idle**: the character blinks, its eyes dart and settle, it glances around and breathes between phrases. After 20 seconds of silence (adjustable, or off) it goes into standby (dimmed lights, sleepy eyes, a scanner sweep) and wakes with a glitch flash when sound returns.
- **Any screen shape**: every scene fills the screen from 4:1 super-ultrawide to tall portrait. Wider screens see more of each world (skyline, ruins, bamboo, extra props); narrow and portrait screens keep the character large, anchored at the bottom, with more sky above.
- **Picture**: each world has its own look (color grade, bloom, depth of field behind the singer, light rays), and the camera drifts, leans with the mouse and nudges in on kicks. The Look settings scale all of it.
- **Efficiency**: rendering stops while a maximized or fullscreen app covers the desktop, and while the PC is locked or asleep. At 60 fps on High on an RTX 3060 laptop it uses about 2–3% CPU, and between 11% and 30% of the GPU depending on the world (Aiko 11%, Machina 13%, Calavera 19%, Oni 23%, Xeno 24%, Draco 26%, Abyss 30%; measured behind the icons with the built-in test signal, 2026-11-12). Balanced and Battery saver cost less.

## How it works

| Part | Where |
| --- | --- |
| Electron main process: windows, tray, IPC, watchers | `src/main/main.js` |
| `settings.json`: defaults, validation, safe writes, recovery from a damaged file, export / import / reset | `src/main/settings-store.js` |
| Playlist (next / previous / random, shuffle without repeats, rotation), custom palettes, global hotkeys | `src/main/playlist.js`, `src/main/palettes.js`, `src/main/hotkeys.js` |
| Tray menu, pause reasons, the telemetry gate, desktop clicks, the settings window's place, preview files | `src/main/tray-menu.js`, `src/main/status.js`, `src/main/clicks.js`, `src/main/window-state.js`, `src/main/capture.js` |
| The track that is playing, for the HUD: a small helper reading the Windows media session | `native/nowplaying.cs` → `bin/machina-nowplaying.exe`, `src/main/nowplaying.js` |
| Log file, crash recovery of the wallpaper page, diagnostics report | `src/main/log.js`, `src/main/recovery.js`, `src/main/diagnostics.js` |
| Settings window (scene gallery, all options) | `src/settings/`, bridge in `src/main/settings-preload.js` |
| Win32 embedding behind the icons (both the Windows 11 24H2+ layout and the older WorkerW layout), and the check for a window covering the desktop | `src/main/desktop.js`, `src/main/cover.js` |
| System audio capture: a small native WASAPI loopback helper streaming PCM, restarted when it dies, with Chromium's capture as the fallback | `native/loopback.cs` → `bin/machina-loopback.exe`, `src/main/loopback.js` |
| Creator guide: the Markdown guides as web pages | `src/main/guide.js` |
| FFT, auto-gain, beat and voice analysis | `src/renderer/audio.js` |
| Scene loader, render loop, camera framing, recovery from a lost graphics context | `src/renderer/main.js` |
| Camera life (drift, mouse parallax, beat punch-in, intro) and even frame pacing on any refresh rate | `src/renderer/rig.js`, `src/renderer/pacing.js` |
| Shared acting layer: lip-sync visemes, blinking, cursor gaze, nods, standby/wake, glow buses | `src/renderer/core/performer.js` |
| Shared venue: lights, halo spectrum and shockwaves, particles, sparks, light shafts | `src/renderer/core/stage.js` |
| Scenes, one folder each (`scene.json` + `index.js`) | `src/renderer/scenes/<id>/` |
| Machina: procedural robot model and animation, and its docking bay (no 3D assets) | `src/renderer/scenes/machina/robot.js`, `world.js` |
| Picture pipeline: HDR bloom, tone mapping and per-scene color grade, depth of field, light rays, heat haze, FXAA, lens fringing, scanlines, grain | `src/renderer/post.js`, `src/renderer/post/` |
| The readout on the wallpaper (Full / Minimal / Clock / Off) | `src/renderer/hud.js`, `src/renderer/hud.css` |
| Shared building blocks for scenes: kick envelopes and springs, skin and mouth materials, SDF sculpting, geometry, textures, ribbons | `src/renderer/core/` |
| Wallpapers people add: library, imports (files, folders, `.machina`, Wallpaper Engine, Lively) | `src/main/library.js` |
| `machina://` serving for the windows, sandboxed `machina-web://` origin for web wallpapers | `src/main/protocol.js` |
| Players for added videos, pictures, web wallpapers and singing portraits, and their light show | `src/renderer/kinds/` |
| Previews and colors of added wallpapers | `src/probe/` |

The app captures audio with its own helper because Chromium's built-in loopback capture fails on some output devices, for example 7.1 USB headsets (`AUDCLNT_E_UNSUPPORTED_FORMAT`). The helper is compiled with the C# compiler that ships with Windows, so no extra SDK is needed.

## Adding wallpapers

The **Add wallpaper** card at the end of the scene gallery (or dropping files on the settings window, or double-clicking a `.machina` file) adds wallpapers from anywhere: videos, pictures and animated GIFs, web wallpapers (including Wallpaper Engine and Lively web wallpapers), singing portraits made from a few pictures of a character, and `.machina` packages with 3D scenes by other developers. Videos, pictures and portraits get Machina's light show over them (spectrum halo, sparks, glow on every kick), at the level picked under **Scene → Wallpaper**. Everything added runs offline in a sandbox.

[docs/WALLPAPERS.md](docs/WALLPAPERS.md) is the guide for people making wallpapers: every format, the web wallpaper audio API, live editing, and packing a `.machina` file to share or sell (from this folder, `npm run pack:wallpaper -- <folder>` does the packing). **Creator guide** in the settings window shows it, and the scene API, as web pages.

## Adding a scene

Create `src/renderer/scenes/<id>/` with a `scene.json` manifest and an `index.js` that exports `createScene(ctx)`. The contract, the required features checklist and the snapshot workflow are in [docs/SCENES.md](docs/SCENES.md). New folders appear in the tray under **Scene → Rescan scenes**. A scene that fails to load falls back to Machina automatically. To share a scene without the source tree, pack its folder into a `.machina` file ([docs/WALLPAPERS.md](docs/WALLPAPERS.md)).

## Troubleshooting

- **The robot doesn't move its mouth.** Check the HUD: `AUDIO LINK` should read `RECEIVING` while something plays. If it says `NO SIGNAL`, run `npm run build:native`, then `npm start`. Without the helper (missing, blocked by an antivirus, or failing to start five times in a row) Machina listens through Chromium's capture instead; **Reload** tries the helper again.
- **Nothing shows on the desktop.** If a maximized window is in front, the wallpaper pauses on purpose. Minimize the window or press Win+D.
- **Something else.** `%APPDATA%\Machina\logs\machina.log` (512 KB, with the previous one next to it) has every message of the main process and the wallpaper page. **Copy diagnostics** in the settings window collects the version, Windows build, displays, GPU, the wallpaper and audio state, the settings and the last 200 log lines, with the account name taken out. An added wallpaper that fails to load, or keeps crashing or hanging the page, is set aside for the session and the desktop shows Machina.
- **Multiple monitors.** The wallpaper runs on the primary display.
