# Adding and making Machina wallpapers

Machina plays its own scenes, and anything people add: videos, pictures, web wallpapers, singing portraits and 3D scenes made by other developers. This guide covers adding them, and making your own to share or sell.

## Adding a wallpaper

Open the settings window (click the tray icon) and use the **Add wallpaper** card at the end of the Library, or drop files and folders on the window. Double-clicking a `.machina` file adds it too, and the tray menu has **Scene → Add wallpaper…**.

| What you have | What to pick | Notes |
| --- | --- | --- |
| A video | the file: `.mp4`, `.webm`, `.mov`, `.m4v` | Plays muted and looped. H.264 and VP9 work everywhere; H.265 needs a GPU that decodes it. |
| A picture | the file: `.jpg`, `.png`, `.webp`, `.avif`, `.bmp` | |
| An animated picture | the file: `.gif`, animated `.webp`, `.png` (APNG) | |
| A Machina package | the `.machina` file | A zipped wallpaper folder (see *Packing it to share or sell* below). |
| A web wallpaper | its folder (with `index.html`) | Including **Wallpaper Engine** web wallpapers (folders with `project.json`) and **Lively** web wallpapers (folders with `LivelyInfo.json`, or their `.zip`). |
| A Wallpaper Engine or Lively video wallpaper | its folder | Machina takes the video from it. |
| Pictures of a character | **Add wallpaper → Singing portrait…** | Pick the pictures one by one, or add a folder of pictures named as below. |

Wallpaper Engine "scene" and "application" wallpapers and Lively app or game wallpapers run on those programs' own engines, so Machina can't play them; it says so when you try.

Machina copies what you add into its library (`%APPDATA%\Machina\wallpapers`, **System → Wallpaper library**), so the originals can be moved or deleted. Each added wallpaper gets a preview and a color palette taken from its own colors ("From the wallpaper"), plus Machina's palettes. Its card has a **⋯** menu (a right-click opens it too) to show its files or remove it (removed wallpapers go to the Recycle Bin).

### Options

Videos, pictures and portraits have two options under **Scene → Wallpaper**:

- **Effects**: how much of Machina's light show plays over the picture. *Off* shows the picture alone. *Subtle* (the default) adds drifting light motes, sparks and a glow pulse on every kick. *Full* adds the spectrum halo with its shockwaves, light shafts and the scanline finish.
- **Fit**: *Fill* covers the whole screen and crops what doesn't fit; *Fit* shows the whole picture with black bars. Either way the wallpaper works on every screen shape, from 32:9 ultrawide to portrait monitors.

Web wallpapers show their own settings there instead (colors, sliders, switches, lists and text, from their `project.json` or `LivelyProperties.json`).

### What added wallpapers can do

Added wallpapers run **offline**: nothing they contain can reach the internet, open windows or use your camera or microphone. Web wallpapers run in a sandbox of their own and can't touch anything else. A Machina package that contains code (a 3D scene) runs inside Machina's wallpaper page to draw itself, where it can also read Machina's own files and the other wallpapers in your library, so Machina asks before adding one: only add those from people you trust.

## Making a wallpaper

A wallpaper is a folder with a `scene.json` and its files. Every type uses the same fields:

```json
{
  "name": "Neon Rain: Rooftop",
  "description": "One sentence for the gallery card.",
  "author": "Your name",
  "type": "video",
  "palettes": [
    { "id": "night", "name": "Night", "primary": "#00eaff", "secondary": "#ff1f6d", "accent": "#ffd23f" }
  ],
  "defaultPalette": "night",
  "hud": { "title": "NEON RAIN", "tag": "// ROOFTOP", "vocal": "SINGING" }
}
```

`palettes` and `hud` are optional (Machina adds palettes, including one taken from your pictures). The palette colors light the effects: motes, sparks, the halo and a portrait's glow. A `thumb.jpg` (16:9, about 640×360) in the folder is used as the gallery preview; without one Machina makes it.

### Video and picture: `"type": "video"` or `"image"`

```json
{ "name": "Neon Rain", "type": "video", "media": "rain.mp4" }
```

`media` is the file, relative to the folder. Aim for 1920×1080 or larger, loop it seamlessly, and keep the important parts away from the edges: Fill crops them on screens shaped differently from your video. Encode H.264 (MP4) or VP9 (WebM) for the widest support.

### Singing portrait: `"type": "portrait"`

A character drawn as pictures that Machina makes sing: the mouth opens and closes with the voice, the eyes blink and close in standby, and the character breathes, bobs and hops with the music and turns a little toward the mouse, with a neon outline and a glow that flash on every kick.

```json
{
  "name": "Mika",
  "type": "portrait",
  "layers": { "idle": "idle.png", "talk": "talk.png", "half": "half.png", "blink": "blink.png", "talkBlink": "talk-blink.png", "background": "city.mp4" },
  "head": [0.5, 0.28],
  "scale": 0.9
}
```

| Layer | Picture | |
| --- | --- | --- |
| `idle` | mouth closed, eyes open | required |
| `talk` | mouth open | required |
| `half` | mouth half open | optional, smoother singing |
| `blink` | eyes closed, mouth closed | optional, blinking and sleeping |
| `talkBlink` | eyes closed, mouth open | optional |
| `background` | a picture or video behind the character | optional; without it the character stands in Machina's dark stage |

All character pictures must be the same size, PNG with a transparent background, the character cropped at the chest like Machina's own singers. `head` is where the head's centre is, as fractions of the picture from the top left (the halo and glow sit behind it). `scale` is how much of the screen height the character fills (default 0.9); the feet of the picture stay on the bottom edge.

Without a `scene.json`, a folder of pictures named like the layers (`idle.png`, `talk.png`, `half.png`, `blink.png`, `talk-blink.png`, `background.jpg`) is recognized as a portrait. `closed`/`open` and `mouth-closed`/`mouth-open` work as names too.

### Web wallpaper: `"type": "web"`

```json
{
  "name": "Spectrum City",
  "type": "web",
  "entry": "index.html",
  "properties": {
    "barColor": { "type": "color", "text": "Bar color", "value": "0 0.9 1" },
    "bars": { "type": "slider", "text": "Bars", "min": 8, "max": 128, "value": 64 }
  }
}
```

`entry` is the page. It fills the screen and runs in Chromium (the same engine as Chrome), so anything a modern web page can do works: canvas, WebGL, WebGPU, CSS animation, video, WebAssembly. Put every file it needs in the folder: **pages can't load anything from the internet** (no CDNs, web fonts or APIs).

Machina gives the page the same APIs as Wallpaper Engine and Lively, so wallpapers written for them work unchanged:

```js
// Music: 128 levels at 30 Hz, 64 for the left channel then 64 for the right, low to high, about 0–1.
window.wallpaperRegisterAudioListener((levels) => { /* draw */ });   // Wallpaper Engine style
function livelyAudioListener(levels) { /* draw */ }                   // Lively style

// Settings from "properties" (and what the user changes in Machina's settings window).
window.wallpaperPropertyListener = {
  applyUserProperties(props) { if (props.barColor) setColor(props.barColor.value); }, // Wallpaper Engine style
  setPaused(paused) { /* Machina is hidden behind a fullscreen app */ },
};
function livelyPropertyListener(name, value) { /* Lively style */ }

// The mouse: ordinary mousemove / pointermove events at the cursor's position. (Clicks go to the
// desktop icons, as with every wallpaper.)
document.addEventListener('mousemove', (e) => look(e.clientX, e.clientY));
```

Property types: `color` (`"r g b"` with 0–1 values, or `"#rrggbb"`), `slider` (`min`, `max`, `step`), `bool`, `combo` (`options: [{ "label": "…", "value": … }]`), and `text`. Wallpaper Engine `project.json` (`general.properties`) and Lively `LivelyProperties.json` files are read as they are.

### 3D scene: `"type": "scene"`

A scene written in code, exactly like Machina's built-in ones: `index.js` exports `createScene(ctx)` and draws with three.js, Machina's shared stage (lights, spectrum halo, particles), its performer (lip-sync, blinking, mouse gaze, nods) and its post-processing. [SCENE-API.md](SCENE-API.md) is the full contract and checklist, and `example-scene` next to this guide is a complete scene to start from. Your folder is served as `scenes/<id>/`, so the shared modules import the same way as in the app's source:

```js
import * as THREE from 'three';
import { Stage } from '../../core/stage.js';
export async function createScene(ctx) {
  const texture = await new THREE.TextureLoader().loadAsync(ctx.asset('textures/skin.png')); // a file in your folder
  // …
}
```

`ctx.asset(file)` turns a path in your folder into a URL for loaders and `fetch()`. Scenes run offline like everything else.

### Trying it out

**System → For creators → Work on a wallpaper** links your folder live (**Add wallpaper → Link a folder you are working on…** does the same): it appears in the Library marked *Linked*, and the wallpaper reloads every time you save a file. Linked folders stay where they are; *Unlink* in the card's menu removes the link only.

### Packing it to share or sell

A `.machina` file is a zip of your folder. Zip it (right-click the folder → **Compress to ZIP file**, or **Send to → Compressed (zipped) folder** on Windows 10) and rename the `.zip` to `.machina`: anyone with Machina adds it by double-clicking the file. **Add wallpaper** takes the `.zip` as it is, too. If Machina shows your folder under **Work on a wallpaper**, the package works. Limits: 6,000 files and 4 GB unpacked, no symbolic links. You can sell `.machina` files on your own store (Gumroad, itch.io, …); put your terms in the `description` or a `LICENSE.txt` in the folder.
