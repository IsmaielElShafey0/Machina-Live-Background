# Machina

A live desktop wallpaper for Windows. A singing character sits behind your desktop icons and sings along with whatever your PC is playing (music, videos, voice calls, text-to-speech). Its mouth moves with the voice, its eyes follow your mouse, and the lights, spectrum bars and shockwaves react to the music.

Each character lives in its own **scene**, a complete world you can switch between from the tray. The original is **Machina**, MX-07, a 3D cyberpunk mech.

## Install it

Run `Machina-Setup-1.2.0.exe` (build it with `npm run dist`, see below). It installs for the current user (no admin needed, folder of your choice) and adds **Machina** and **Machina Settings** to the Start Menu plus a desktop shortcut. Uninstall it from Windows Settings → Apps; that also removes it from startup. The setup is not code-signed, so Windows SmartScreen may ask you to confirm ("More info" → "Run anyway").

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
- `node scripts/snapshot.js --scene=<id> [--palette=<id>] [--view=close,open] [--size=2560x1080] [--crop=x,y,w,h]` renders a PNG of a scene off-screen; `--settings` captures the settings window instead. It renders added wallpapers too (`--effects=off|subtle|full`, `--fit=cover|contain`), and `MACHINA_LIBRARY` points it at another library folder.
- `npm run build:thumbs` re-renders the scene previews shown in the settings window (`thumb.jpg` in each scene folder).
- `npm run build:icon` redraws the logo from `scripts/make-icon.js`: `assets/icon.png`, `assets/icon.ico` (16–256 px; tray sizes show the gear alone) and `assets/logo.svg`.

## Build the setup

```
npm run dist       # dist/Machina-Setup-<version>.exe (NSIS installer, x64)
npm run dist:dir   # dist/win-unpacked/ only, for a quick test of the packaged app
```

The configuration is the `build` block in `package.json`; `build/installer.nsh` adds the "Machina Settings" shortcut and the uninstall cleanup. electron-builder leaves out every `examples` folder of dependencies, so three.js's addons (`three/examples/jsm`) are copied in explicitly.

## Controls

Click the tray icon (the white gear near the clock) to open the **settings window**. It has every option below plus a scene gallery with previews, and it also opens when you start Machina while it is already running, from the "Machina Settings" Start Menu entry, or with `--settings`. Right-click the tray icon for the quick menu:

- **Scene**: which character and world to show (every folder in `src/renderer/scenes/`, then the wallpapers you added), and **Add wallpaper…**
- **Colors**: the color palettes of the current scene
- **Quality**: Ultra / High / Balanced / Battery saver
- **Frame rate**: 30 / 60 / 120 fps
- **Audio sensitivity**
- **Follow mouse cursor**: the head turns toward your pointer
- **Fall asleep when quiet**: turn standby off to keep the character awake through silence (the settings window also sets how long it waits: 10 s, 20 s, 1 min or 5 min)
- **HUD overlay**: the small readout in the bottom-right corner
- **Pause behind fullscreen apps**
- **Start with Windows**: at sign-in only the wallpaper starts, the settings window stays closed

Pause and resume from the menu or the settings window. Your choices are saved to `%APPDATA%\Machina\settings.json`.

## What it does

- **Lip sync**: the jaw follows the 280–3400 Hz voice band. Each opening is shaped per syllable, and the mouth closes slightly on "s"/"t" sounds. An oscilloscope trace inside the mouth shows the voice.
- **Music**: kicks drive head nods, shockwave rings, speaker-cone pumps, the chest reactor and spark bursts. When it hears a steady beat, the eyes switch to happy `^ ^`.
- **Idle**: the robot blinks, glances around and breathes. After 20 seconds of silence (adjustable, or off) it goes into standby (dimmed lights, sleepy eyes, a scanner sweep) and wakes with a glitch flash when sound returns.
- **Any screen shape**: every scene fills the screen from 4:1 super-ultrawide to tall portrait. Wider screens see more of each world (skyline, ruins, bamboo, extra props); narrow and portrait screens keep the character large, anchored at the bottom, with more sky above.
- **Efficiency**: rendering stops while a maximized or fullscreen app covers the desktop, and while the PC is locked or asleep. At 60 fps on High it uses about 3% CPU and 8% GPU on an RTX 3060 laptop.

## How it works

| Part | Where |
| --- | --- |
| Electron main process, tray, settings, cursor tracking | `src/main/main.js` |
| Settings window (scene gallery, all options) | `src/settings/`, bridge in `src/main/settings-preload.js` |
| Win32 embedding behind the icons (both the Windows 11 24H2+ layout and the older WorkerW layout) | `src/main/desktop.js` |
| System audio capture: a small native WASAPI loopback helper streaming PCM | `native/loopback.cs` → `bin/machina-loopback.exe`, `src/main/loopback.js` |
| FFT, auto-gain, beat and voice analysis | `src/renderer/audio.js` |
| Scene loader, render loop, camera framing | `src/renderer/main.js` |
| Shared acting layer: lip-sync visemes, blinking, cursor gaze, nods, standby/wake, glow buses | `src/renderer/core/performer.js` |
| Shared venue: lights, halo spectrum and shockwaves, particles, sparks, light shafts | `src/renderer/core/stage.js` |
| Scenes, one folder each (`scene.json` + `index.js`) | `src/renderer/scenes/<id>/` |
| Machina: procedural robot model and animation (no 3D assets) | `src/renderer/scenes/machina/robot.js` |
| Bloom, lens fringing, scanlines, grain | `src/renderer/post.js` |
| Wallpapers people add: library, imports (files, folders, `.machina`, Wallpaper Engine, Lively) | `src/main/library.js` |
| `machina://` serving for the windows, sandboxed `machina-web://` origin for web wallpapers | `src/main/protocol.js` |
| Players for added videos, pictures, web wallpapers and singing portraits, and their light show | `src/renderer/kinds/` |
| Previews and colors of added wallpapers | `src/probe/` |

The app captures audio with its own helper because Chromium's built-in loopback capture fails on some output devices, for example 7.1 USB headsets (`AUDCLNT_E_UNSUPPORTED_FORMAT`). The helper is compiled with the C# compiler that ships with Windows, so no extra SDK is needed.

## Adding wallpapers

The **Add wallpaper** card at the end of the scene gallery (or dropping files on the settings window, or double-clicking a `.machina` file) adds wallpapers from anywhere: videos, pictures and animated GIFs, web wallpapers (including Wallpaper Engine and Lively web wallpapers), singing portraits made from a few pictures of a character, and `.machina` packages with 3D scenes by other developers. Videos, pictures and portraits get Machina's light show over them (spectrum halo, sparks, glow on every kick), at the level picked under **Scene → Wallpaper**. Everything added runs offline in a sandbox.

[docs/WALLPAPERS.md](docs/WALLPAPERS.md) is the guide for people making wallpapers: every format, the web wallpaper audio API, live editing, and `npm run pack:wallpaper -- <folder>` to make a `.machina` file to share or sell.

## Adding a scene

Create `src/renderer/scenes/<id>/` with a `scene.json` manifest and an `index.js` that exports `createScene(ctx)`. The contract, the required features checklist and the snapshot workflow are in [docs/SCENES.md](docs/SCENES.md). New folders appear in the tray under **Scene → Rescan scenes**. A scene that fails to load falls back to Machina automatically. To share a scene without the source tree, pack its folder into a `.machina` file ([docs/WALLPAPERS.md](docs/WALLPAPERS.md)).

## Troubleshooting

- **The robot doesn't move its mouth.** Check the HUD: `AUDIO LINK` should read `RECEIVING` while something plays. If it says `NO SIGNAL`, run `npm run build:native`, then `npm start`.
- **Nothing shows on the desktop.** If a maximized window is in front, the wallpaper pauses on purpose. Minimize the window or press Win+D.
- **Multiple monitors.** The wallpaper runs on the primary display.
