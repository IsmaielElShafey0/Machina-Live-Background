# Machina for Android and iOS

This is the phone version of Machina. It has the same seven singing worlds as the Windows app, in one app that runs on both Android and iOS. It is built with [Capacitor](https://capacitorjs.com), which wraps one web app in a native Android project and a native iOS project, so both phones run the same code.

Nothing in the worlds was rebuilt for phones. The build copies the desktop renderer and three.js byte for byte, at the same paths the desktop app uses. That covers every scene in `src/renderer`, the 3D models, the render core, the picture pipeline, the audio analysis and the HUD. `npm test` checks that every copy matches its source.

![Machina on an Android phone. MX-07 sings, Aiko sings on her rooftop, then the Worlds sheet and the Sound page with its live meter](docs/phone.jpg)

![Aiko in landscape](docs/landscape.jpg)

## Install it on an Android phone

The ready-made app is `mobile/dist/Machina-1.3.0-debug.apk`. Build it with `npm run apk` (see below).

1. Copy the APK to the phone by USB, Google Drive or a chat with yourself.
2. Open it on the phone. The first time, Android asks you to allow installs from the app you opened it with. Allow it, then tap Install.
3. With the phone on USB and developer options on, `adb install -r dist/Machina-1.3.0-debug.apk` does the same.

It needs Android 7 or newer with an up-to-date Android System WebView, for WebGL 2. Listening to what other apps play needs Android 10 or newer.

A debug key signs this APK. You can install it and share it by hand, but the Play Store won't take it. For the store, build a release as described below.

## Install it on an iPhone or iPad

Only a Mac with Xcode can build iOS apps. The Xcode project is ready in `mobile/ios`.

1. On the Mac, install Node.js 20 or newer and Xcode 16 or newer.
2. In the repository root, run `npm install --ignore-scripts --omit=dev`. This fetches three.js. The desktop app's own install scripts only run on Windows.
3. In `mobile/`, run `npm install` and then `npm run ios`. Xcode opens.
4. In Xcode, open the App target's Signing & Capabilities and choose your team. A free Apple ID is enough for your own devices. The App Store needs the paid Apple Developer Program.
5. Connect the iPhone, pick it as the run destination and press Run.

It needs iOS 16.4 or newer, because three.js uses JavaScript that older Safari can't run.

## Using it

- Drag a finger across the screen and the singer looks at it, like the cursor on the desktop.
- Tap for a ripple through the world, like a click on the desktop.
- Hold anywhere, or tap the gear in the corner, to open the controls. On Android, Back closes them.

The controls have five pages.

| Page | What it does |
| --- | --- |
| Worlds | Every world with its preview. Tap one to go there. Previous, Pause, Next and Random sit at the top of every page. On Android, Set as wallpaper sits above the worlds. |
| Colors | The color sets of the world on screen, applied as you tap. |
| Sound | What the singer listens to, the sensitivity, and a live meter of what Machina hears. |
| Look | Quality, frame rate, the readout's style, beat flash, brightness, glow, film grain, scanlines, color fringing, vignette and camera motion. Switches for eyes following your finger, ripples, falling asleep when quiet and after how long, and keeping the screen on. |
| About | The version and what's new. |

The phone keeps your settings. On the first start Machina asks what the singer should listen to.

| Source | What it is | Android | iOS |
| --- | --- | --- | --- |
| The room | The microphone hears music from your speakers, a party, a concert | yes | yes |
| My music | Songs picked from the phone, played inside Machina | yes | yes, files in the Files app |
| This phone | Whatever other apps play, such as Spotify and YouTube | Android 10+ | iOS doesn't allow it |
| Demo beat | The built-in test song | yes | yes |

"This phone" uses Android's playback capture. Android asks to share the screen. Pick Entire screen. Machina takes only the sound, never the picture, and a notification with a Stop button shows while it listens. Apps that keep their sound private, like some video and banking apps, stay silent. Android asks again each time the app starts.

## Machina as your wallpaper (Android)

On Android, Machina can be the live wallpaper behind your home screen and on your lock screen. iOS doesn't let apps make live wallpapers.

1. Open the controls and stay on Worlds. Tap Set as wallpaper, above the worlds.
2. Android shows its preview of the wallpaper. Tap Set wallpaper and pick the home screen, the lock screen or both.

The wallpaper shows the world, the colors and the look you picked in the app, and it changes when you pick another world there. Drag a finger across the home screen and the singer looks at it. Tap an empty spot for a ripple. It draws at most 30 frames a second. While an app covers it or the screen is off, it doesn't draw or listen at all. Android's wallpaper colors come from the world's palette.

What the wallpaper hears follows the source picked in the app.

| Source in the app | The wallpaper hears |
| --- | --- |
| The room | The microphone, while the wallpaper is on screen |
| This phone | What other apps play, while sharing is on. Start sharing in the app. It stays on after you close the app, until you tap Stop in its notification or the phone restarts |
| My music | The demo beat. The songs play only inside the app |
| Demo beat | The demo beat |

A wallpaper can't ask for permissions, so "The room" also falls back to the demo beat until the app has the microphone.

## Build from source

You need Node.js 20 or newer and `npm install` in the repository root, for three.js. Android also needs JDK 21 and the Android SDK with platform 36. Android Studio Narwhal or newer comes with both. iOS needs a Mac with Xcode 16 or newer.

```
cd mobile
npm install
npm run apk        # Android: dist/Machina-<version>-debug.apk
npm run android    # Android: build and run on a connected phone or emulator
npm run ios        # iOS, Mac only: build the web app, sync, open Xcode
```

Other scripts:

- `npm run build` copies the renderer and the shell into `www/`. `npm run sync` does that and updates both native projects. Run one of them after you change anything in `src/renderer`.
- `npm run serve` serves `www/` on http://localhost:5180, to try the app in a desktop browser with its phone view. Settings go to the browser's storage there, and "This phone" isn't offered.
- `npm test` builds `www/` and checks it. Every copied file must match its source, the bridge must be in place and every world must be listed. It also tests the settings rules and the decoding of Android's audio.
- `npm run icons` redraws the app icons and launch screens with the desktop logo renderer, `scripts/make-icon.js`.

`scripts/gradle.js` runs the Android build. It finds a JDK 21 and the Android SDK by itself, `JAVA_HOME` and `ANDROID_HOME` first and then the usual folders, and copies the APK to `dist/`.

### A signed Android release

Create a keystore once. Keep it and its passwords safe, because every update must be signed with the same key.

```
keytool -genkey -v -keystore machina-release.jks -keyalg RSA -keysize 2048 -validity 10000 -alias machina
```

Put it in `mobile/android/` with a `keystore.properties` next to it.

```
storeFile=machina-release.jks
storePassword=...
keyAlias=machina
keyPassword=...
```

Git ignores both files. `node scripts/gradle.js assembleRelease` then writes `dist/Machina-<version>.apk`, and `node scripts/gradle.js bundleRelease` makes the `.aab` file the Play Store wants, in `android/app/build/outputs/bundle/release/`.

### Builds on GitHub

`.github/workflows/mobile.yml` builds the Android APK and the iOS app for the simulator whenever the phone app or the renderer changes. The iOS job runs on GitHub's Macs, so it proves the Xcode project compiles without a Mac of your own. The APK is attached to each run. No keys are needed.

## How it works

On Windows, Electron's main process owns the settings, captures the sound and tells the wallpaper page `src/renderer/index.html` what the cursor does. It talks to the page through `window.machina`, defined in `src/main/preload.js`. On a phone, the app's shell page does that job, and the wallpaper page runs unchanged in a frame inside it.

The Android live wallpaper runs the same `www/` with a shell page of its own, `web/wallpaper.html`, which has no controls. A wallpaper draws into a surface, not into a view. So `MachinaWallpaperService` makes a private virtual display on that surface and shows a web view on it, which reads `www/` from the APK through `WebViewAssetLoader`. Each wallpaper (home, lock, the picker's preview) gets its own display and web view.

| Part | Where |
| --- | --- |
| Copies the renderer, three.js and the logo into `www/`, adds the bridge line to the wallpaper page, lists the worlds | `scripts/build-web.js` |
| The shell. Settings, worlds, colors, touch, the app's lifecycle, the back button, Set as wallpaper | `web/index.html`, `web/mobile/shell.js` |
| The controls and the first-start chooser, with the desktop settings window's icons | `web/mobile/ui.js`, `web/mobile/shell.css` |
| `window.machina` for the wallpaper page, the same interface the desktop preload gives it | `web/mobile/bridge.js` in the frame, `MachinaShell.connect()` in `shell.js` and `wallpaper.js`, both built on `web/mobile/page.js` |
| The live wallpaper's shell. The app's saved settings at 30 fps, touches from Android, the microphone or the phone's sound | `web/wallpaper.html`, `web/mobile/wallpaper.js` |
| The four sound sources. Each ends as the mono PCM the desktop audio engine analyses | `web/mobile/sound.js`, `web/mobile/pcm-tap.js` |
| Settings storage through Capacitor Preferences, and the rules for each value | `web/mobile/store.js` |
| Android. Full screen under the notch, keeping the screen on, playback capture in a foreground service, the live wallpaper service and its picker | `android/app/src/main/java/com/machina/wallpaper/` |
| iOS. Full screen without the status bar, keeping the screen on, the audio session | `ios/App/App/AppDelegate.swift` |
| App id, the web folder, the system bars | `capacitor.config.json` |

`www/` and the copies of it inside `android/` and `ios/` are build output. Git ignores them.

## Not done yet

- The live wallpaper is Android only. iOS doesn't let apps set live wallpapers at all.
- Nobody has built or run the iOS app yet, since this repository has only been worked on from Windows. The Android app was built and tried on the Android 17 emulator: every world, all four sources, rotation and the back button.
- The live wallpaper was tried on the same emulator: the picker's preview, the home screen, touches, the demo beat, the microphone, This phone, an app covering it and the screen turning off. The emulator has no lock screen set up, so nobody has seen it there yet, though Android lists Machina for both.
- On the home screen the singer sits where it does in the app, low on a portrait screen, so app icons and the dock cover part of it. Moving it up would take a framing option in the renderer, which the desktop app shares.
- A world takes a few seconds to build after you pick it, about 9 for Aiko on the emulator. Go home sooner and the wallpaper shows the last world's blurred frame until the new one is ready.
- Machina forgets the songs picked under "My music" when it closes.
- The heavier worlds (Oni, Calavera, Draco, Xeno, Aiko) run as smoothly as the phone's graphics chip allows. Balanced is the default quality, and Android phones with little memory start on Saver.
- Added wallpapers, meaning videos, pictures, web wallpapers, portraits and `.machina` packages, are desktop-only for now.
