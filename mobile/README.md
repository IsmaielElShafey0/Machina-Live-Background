# Machina for Android and iOS

This is the phone version of Machina. It has the same seven singing worlds as the Windows app, in one app that runs on both Android and iOS. It is built with [Capacitor](https://capacitorjs.com), which wraps one web app in a native Android project and a native iOS project, so both phones run the same code.

Nothing in the worlds was rebuilt for phones. The build copies the desktop renderer and three.js byte for byte, at the same paths the desktop app uses. That covers every scene in `src/renderer`, the 3D models, the render core, the picture pipeline, the audio analysis and the HUD. `npm test` checks that every copy matches its source.

![Machina on an Android phone. MX-07 sings, Aiko sings on her rooftop, then the Worlds sheet and the Sound page with its live meter](docs/phone.jpg)

![Aiko in landscape](docs/landscape.jpg)

## Install it on an Android phone

The ready-made app is `mobile/dist/Machina-1.3.5-debug.apk`. Build it with `npm run apk` (see below).

1. Copy the APK to the phone by USB, Google Drive or a chat with yourself.
2. Open it on the phone. The first time, Android asks you to allow installs from the app you opened it with. Allow it, then tap Install.
3. With the phone on USB and developer options on, `adb install -r dist/Machina-1.3.5-debug.apk` does the same.

If the phone says "App blocked to protect your device", Google Play Protect refused the file, and it offers no way to install anyway. It does that to an app installed from a file (a download, a chat, a file manager) whose manifest declares a notification listener, an accessibility service or the reading of SMS. 1.3.4 had a notification listener, for the song's name on the lock screen's music button, and a realme 12 Pro+ refused it. From 1.3.5 the normal build declares none of them, and `scripts/gradle.js` stops a build that does. Nothing on the phone needs turning off.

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
| Worlds | Every world with its preview. Tap one to go there. Previous, Pause, Next and Random sit at the top of every page. On Android, Set as wallpaper and Lock screen sit above the worlds. |
| Colors | The color sets of the world on screen, applied as you tap. |
| Sound | What the singer listens to, the sensitivity, and a live meter of what Machina hears. |
| Look | Quality, frame rate, the readout's style, beat flash, brightness, glow, film grain, scanlines, color fringing, vignette and camera motion. Switches for eyes following your finger, ripples, falling asleep when quiet and after how long, and keeping the screen on. Sharp before fast shows when the frame rate is above 60. On Android, Sharper live wallpaper and Still while the home screen moves are the wallpaper's two switches. |
| About | The version, what's new, and On this phone: a report of how Machina runs here (display rate, the frame rate it draws, whether the world was asleep, resolution, GPU, heat, wallpaper state) with a Copy report button, to send when something is wrong. Copy report adds what Android recorded when Machina's processes stopped: crashes, a phone stopping or freezing it. |

The phone keeps your settings. On the first start Machina asks what the singer should listen to.

| Source | What it is | Android | iOS |
| --- | --- | --- | --- |
| The room | The microphone hears music from your speakers, a party, a concert | yes | yes |
| My music | Songs picked from the phone, played inside Machina | yes | yes, files in the Files app |
| This phone | Whatever other apps play, such as Spotify and YouTube | Android 10+ | iOS doesn't allow it |
| Demo beat | The built-in test song | yes | yes |

"This phone" uses Android's playback capture. Android asks to share the screen. Pick Entire screen. Machina takes only the sound, never the picture, and a notification with a Stop button shows while it listens. Apps that keep their sound private, like some video and banking apps, stay silent. Android asks again each time the app starts.

## Smooth on any phone

Phone graphics chips differ more than tenfold, and a phone slows down as it warms up, so Machina picks its resolution while it runs. It watches the frames it draws and steps down a ladder of eight resolutions when it misses its frame rate, and back up when there is room. A step up that turns out too slow is taken back within about two seconds. The worlds are the same in every case: only the number of pixels changes.

Sharpness comes before a frame rate above 60. A phone with a 90 or 120 Hz screen can often reach 120 frames a second only with a coarse picture, and up to 1.3.3 that is what Machina chose: a Realme 12 Pro+ drew 114 frames a second from 210,000 pixels, which looked like a mosaic. With Sharp before fast on (Look, on by default), Machina doesn't go below a middle rung, about 580,000 rendered pixels, for the sake of a rate above 60. It draws 90 or 60 instead and spends the room on pixels. A phone that sits below that rung at a high rate for ten seconds gets the same trade. Turn the switch off and the frame rate comes first again.

Each world remembers the rung and the frame rate it settled on, so the next start begins there. A remembered rate below 60 isn't trusted for long. If the phone last needed it more than five minutes ago, Machina tries the next rate up once the world has drawn evenly for five seconds.

Some phones are limited by their processor rather than their graphics chip: fewer pixels don't help there. Machina then draws at the next even frame rate down: 45 instead of 60 on a 90 Hz screen, 40 on a 120 Hz screen, 30 on a 60 Hz one. An even rate looks smoother than an uneven one in between.

A lower rate is not meant to last. Machina tries the next rate up a minute after it last missed frames, however many steps down that took. While it draws at 30 it has room for more pixels and takes them, so the try starts on fewer: as many as the phone can draw at the higher rate. If the rate holds there, the ladder climbs again from that rung. If it fails, rate and rung go back to what worked and the next try waits twice as long, below 60 never more than ten minutes. Up to 1.3.3 the try ran on the extra pixels and failed every time, so one hot or busy minute left a world at 30 until it was restarted.

Other things a phone's GPU is spared, all without changing what the worlds are:

- No multisampling. A phone's tiled GPU pays far more for it than a desktop one; FXAA smooths the edges instead.
- The ladder alone decides the pixels. A quality tier's own render scale is off on phones (up to 1.3.3 it capped the rung's pixels a second time), and the canvas holds about twice the pixels the scene is rendered at, where it had 1.3 times.
- The GPU doesn't reload old pixels before each pass of the picture pipeline.
- No blurred glass over the world. The controls used to blur the moving picture behind them on every frame.
- On Android, Machina asks for a display rate its frame rate divides evenly: 60 Hz for 60 frames a second, then 120 Hz if the phone keeps 90. Some phones keep 90 Hz whatever an app asks; Machina then draws an even 45. On a Realme, Settings > Display & brightness > Screen refresh rate decides it.
- The page wakes only for the screen refreshes it draws. At 45 frames a second on a 90 Hz screen, the refreshes in between used to cost the phone's busiest thread a frame of work each.
- "This phone" sends its sound to the page as raw bytes, and nothing at all while the phone is silent.

Quality in Look still picks the tier (Ultra, High, Balanced, Saver). Saver draws 30 frames a second.

Nothing was cut from the worlds for phones. A per-draw GPU profile of every world at a phone's shape (`node scripts/bench.js --hash=drawlog`) shows 82 to 87% of a frame going to the scene's own picture, mostly its full-screen backdrop and the singer's materials, and 10 to 13% to the picture pipeline. Nothing that is off screen costs pixels. So the gains come from the rules above, and the worlds stay the desktop's.

## Machina as your wallpaper (Android)

On Android, Machina can be the live wallpaper behind your home screen and on your lock screen. iOS doesn't let apps make live wallpapers.

1. Open the controls and stay on Worlds. Tap Set as wallpaper, above the worlds.
2. Android shows its preview of the wallpaper. Tap Set wallpaper and pick the home screen, the lock screen or both.

The wallpaper shows the world, the colors and the look you picked in the app, and it changes when you pick another world there. Drag a finger across the home screen and the singer looks at it. Tap an empty spot for a ripple. Touches start about eight seconds after a world appears. While an app covers it or the screen is off, it doesn't draw or listen at all. Android's wallpaper colors come from the world's palette.

It draws 30 frames a second in the Balanced tier (Saver if the app is on Saver), with about a third of the pixels the app holds for that world at its frame rate, because the home screen needs the graphics chip too. A world the app hasn't measured yet starts on a middle rung. It steps its resolution down further if it falls behind. If your phone keeps up and you want it crisper, turn on Sharper live wallpaper in Look.

While the home screen moves, the wallpaper keeps its picture and draws nothing: with a finger on the screen, while Android zooms the wallpaper for the app drawer or the notification shade, and for a moment after you come back from an app. Swipes and animations get the whole graphics chip that way. A finger that rests for more than a second lets the world move again, and a tap on an empty spot does so at once. Still while the home screen moves, in Look, turns this off.

The wallpaper asks Android for no display rate. Up to 1.3.3 it asked for 30 Hz for its own surface, and a Realme 12 Pro+ then ran its whole screen at 30 Hz whenever the wallpaper drew, which was whenever music played.

It runs in a process of its own, so closing the app, or the phone stopping the app, doesn't take the wallpaper with it. A picture of the world shows the moment it appears, while the world itself builds. The world builds only once you can see the wallpaper. After the phone restarts, it waits until the phone has been on for 45 seconds, because a phone that just started is busy.

### When the live world stops

A wallpaper that crashes twice within ten seconds makes Android put the phone's own wallpaper back. Machina doesn't let it get that far. After a crash, your home screen shows a still picture of the world and the live world rests. The first rest is two and a half minutes, then ten minutes, an hour, six hours and a day. Once the world has run in view for three minutes, Machina forgets the earlier trouble. Installing another build of Machina forgets it too, so a fixed build doesn't sit out the last build's rest. The wallpaper card in the app says why the world stopped and when it starts again. Try now starts it sooner, though never within two and a half minutes of a crash.

Some phones might show a black screen where the world should be. Six seconds after a world starts, the wallpaper reads its own surface back. If that is black twice, four seconds apart, the world rests the same way as after a crash and the still picture shows. The report from About says what the wallpaper saw.

Android also stops a wallpaper that leaves a touch unanswered for five seconds. So the wallpaper takes touches only once a world has drawn for eight seconds. If its main thread stalls for two and a half seconds while it takes touches, it takes none for the next ten minutes. If Android ever stopped it for not answering, it takes none until you update the app.

Keep it running, on the wallpaper card, asks Android to leave Machina out of battery saving. The card shows the button until you allow it.

### When the wallpaper doesn't stay

Some phones, Realme, OPPO, OnePlus, Xiaomi, vivo and Huawei among them, stop apps to save battery, and Android then puts its own wallpaper back. Machina notices when that happened and says so. The wallpaper card above the worlds then shows what to change on your phone, with buttons to its battery and app settings. On a Realme phone:

1. Settings > Battery > App battery management > Machina: allow background activity and auto launch.
2. In recent apps, lock Machina (swipe its card down) and don't use Clear all.
3. If the phone asks where to apply the wallpaper, choose Home screen only. Since Android 15, Realme, OPPO and OnePlus phones show another app's live wallpaper behind the home screen only, and their picker can refuse one when the lock screen is included. The wallpaper card says so on these phones before you set it.

If the picker didn't take, Try another way opens the next picker the phone has. Still picture sets a picture of the world on screen as your wallpaper, on the home screen and the lock screen, using Android's own wallpaper. That works on every phone, including ones whose lock screens never show live wallpapers.

What the wallpaper hears follows the source picked in the app.

| Source in the app | The wallpaper hears |
| --- | --- |
| The room | The microphone, while the wallpaper is on screen |
| This phone | What other apps play, while sharing is on. Start sharing in the app. It stays on after you close the app, until you tap Stop in its notification or the phone restarts |
| My music | The demo beat. The songs play only inside the app |
| Demo beat | The demo beat |

A wallpaper can't ask for permissions, so "The room" also falls back to the demo beat until the app has the microphone.

## Machina on your lock screen (Android)

Lock screen mode puts the app itself in front of the phone's lock screen: the same world as in the app, at the app's frame rate and sharpness, listening to the same source. It is off until you turn it on. iOS has no way for an app to show there.

1. Open the controls and stay on Worlds. Turn on Lock screen, under Set as wallpaper.
2. Tap Display over other apps and allow Machina. Android lets an app come up by itself only with this permission. Without it, the mode still works whenever Machina was the open app as the phone locked.
An app installed from a file can find that switch greyed out ("restricted setting"). Open App info (the card has a button for it), tap the three dots at the top, choose Allow restricted settings, then try again.

Some makers add a permission of their own, and the card names it on their phones. On some OPPO, realme and OnePlus phones it is Lock screen cover, under Settings > Privacy > Permission manager. On Xiaomi phones it is Show on Lock screen and Display pop-up windows while running in the background, under App info > Other permissions.

On the lock screen Machina shows three small buttons over the world:

- Top left, a music button. It opens into a pill with previous, play or pause and next. The buttons press the phone's media keys, which Android hands to the player that played last (YouTube Music, Spotify and so on). The pill doesn't name the song. Reading the name takes notification access, and Play Protect refuses to install an APK from a file that can ask for it (see Install it on an Android phone). A build for a store can have it, see Build from source.
- Top right, a worlds button. It opens a strip of the worlds. Tap one and it becomes the lock screen's own world, while the app keeps its own. A quick sideways flick across the screen goes to the next or the previous world. Use the app's world, on the Lock screen card, gives the lock screen the app's world back.
- At the bottom, a lock. Tap it for the phone's PIN pad, pattern or fingerprint prompt. After the unlock, a visit that began with the phone locking steps back behind what was open before.

The buttons dim after four seconds without a touch and hide after ten. Any touch brings them back.

Keep the screen on, the card's second switch, is on by default. The lock screen then stays lit until you press the power button. It lets go in a pocket (the proximity sensor is covered) and at 15% battery or less while not charging, and the phone's own screen timeout counts again until that clears. A lit screen with a world drawing on it uses a lot of battery, so this suits a phone on a charger or a desk.

Things to know:

- Machina covers the phone's own lock screen, so its clock and notifications aren't visible while Machina shows.
- When you press the power button the screen goes dark as always. Machina comes up behind the dark screen, about a third of a second later, so the next look at the phone shows the world.
- It comes up by itself most reliably while Machina is also your live wallpaper. Android keeps a wallpaper's process running, and tells an app that rests in the background nothing about the screen. Without the wallpaper it comes up only while Android still lets the app's own process run.
- A phone with no PIN, pattern or password may have no lock screen at all. Machina looks for one for six seconds after the screen goes off, then stops.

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
- `node scripts/make-posters.js` renders the portrait posters in `web/posters/` with the desktop snapshot tool: one frame per world and color set at a phone's shape. Run it after a world changes.
- `node scripts/bench.js [--worlds=oni,abyss] [--quality=balanced,battery] [--render=<json>]` measures GPU milliseconds per frame at a phone's screen size, through the renderer's own GPU timers (`#postlog`). `--render` fixes a resolution, for example `{"maxPixelRatio":1.4,"renderBudget":580000}`. A desktop GPU is many times faster than a phone's, so compare runs with each other, not with a phone. `--swiftshader` renders in software instead, slow the way a weak phone GPU is slow.

`scripts/gradle.js` runs the Android build. It finds a JDK 21 and the Android SDK by itself, `JAVA_HOME` and `ANDROID_HOME` first and then the usual folders, and copies the APK to `dist/`. Before it copies, it reads the APK's manifest with the SDK's `aapt2` and stops if the APK declares what Play Protect blocks a file for: a notification listener, an accessibility service or the reading of SMS.

`node scripts/gradle.js assembleDebug -PsongTitles` builds the one variant that may: `dist/Machina-<version>-titles-debug.apk`, whose music pill names the song once Machina has notification access. The flag adds the listener service and its manifest entry from `android/app/src/titles/`. That build is for a store. Sent to a phone as a file, Play Protect refuses it.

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

The Android live wallpaper runs the same `www/` with a shell page of its own, `web/wallpaper.html`, which has no controls. A wallpaper draws into a surface, not into a view. So `MachinaWallpaperService` makes a private virtual display on that surface and shows a web view on it, which reads `www/` from the APK through `WebViewAssetLoader`. Each wallpaper (home, lock, the picker's preview) gets its own display and web view. The service runs in its own process, `:wallpaper`: the app tells it about new settings with a broadcast (`MachinaPlugin.settingsSaved`), and "This phone" audio reaches it from `AudioCaptureService` through a `Messenger` (`SystemAudioLink.java`).

`WallpaperHealth.java` decides whether the wallpaper's process may build a world. When the process starts, it reads Android's record of how the last one ended and keeps its verdict in `files/wallpaper-health.json`. The app reads that file for the wallpaper card. A file written by another install of the app starts afresh (`renew()`, by the package's `lastUpdateTime`). While a world rests, `WallpaperPoster.java` draws the world's poster straight onto the wallpaper's surface. A process holds one world. The engine you can see builds it, and a covered engine gives its own up. An engine also lets its world go after ten minutes covered, or when the phone asks for memory.

Realme, OPPO and OnePlus phones print every engine before Android attaches it and again when they remove it (`OplusWallpaperServiceHelper.addEngine`). An engine that asks Android anything in its `toString()` ends the process there, each time it starts. So `MachinaEngine.toString()` reads only its own fields, and `onCreateEngine()` prints the new engine itself, which puts the emulator and every other phone through the same call.

The wallpaper's rung comes from what the app learned for the world. The rung and the frame rate the app holds there (`rungs` in the settings) give a pixel budget per second, and the wallpaper takes 35% of it at 30 frames a second, between rungs 3 and 7 (`wallpaperRung` in `web/mobile/page.js`). A world the app hasn't measured starts on rung 5, and Sharper live wallpaper gives rung 3. Its own frame rate can't set that bound, because 30 frames a second hold long after the GPU has no time left for the home screen. The wallpaper's surface never calls `Surface.setFrameRate`: a vote for 30 Hz there became a frame-rate override for the whole app, and on a Realme for the whole screen.

`MachinaWallpaperService` tells the wallpaper's page when the home screen moves: `held` with a finger down, `still` while Android zooms the wallpaper (`onZoomChanged`), `settled` for a tap on an empty spot (`COMMAND_TAP`). `web/mobile/wallpaper.js` turns those into the renderer's `hold` setting.

The phone's renderer settings are opt-in additions to the desktop renderer, which the desktop app never sends: `maxPixelRatio` and `renderBudget` in `src/renderer/main.js` (resize), `tierOverrides` for a tier's multisampling, its render scale and the picture pipeline's `invalidate` (`src/renderer/post.js`), `sparseFrames`, which wakes the page only for the refreshes it draws (`sparseFrame()` in `main.js`), `standbyFps`, the rate while nothing is heard, which keeps the app at its own rate where the desktop wallpaper drops to 30, and `hold`, which keeps the last picture on screen and draws nothing while it is set (`holding()` in `main.js`). The resolution ladder that drives them is `web/mobile/render.js`. Its goal comes from the display rate Android reports, never from the page's own frame times, which slow down with a GPU that can't keep up. The page's telemetry also reports the rate it paces on (`hz`, `aim`), which the desktop app ignores. `#drawlog` (`src/renderer/drawlog.js`) is a review tool for both apps: the GPU time of every draw call, summed by render target, object and material.

Lock screen mode is the app's own screen with `setShowWhenLocked` (`LockScreen.java`), so nothing is built twice. `LockMode.java` watches the screen go off in both processes, looks for the lock screen 300 ms later (then by alarms, for a phone that locks after its timeout) and starts `MainActivity` with a mark, which Android allows from the background only with "Display over other apps". A marked visit steps back after the unlock. The page hears `lock` events from `MachinaPlugin` and swaps its controls for `web/mobile/lock.js`. `MediaRemote.java` drives the player through media key events. In a build with song titles (`-PsongTitles`) it uses the player's media session instead once Machina has notification access (`MediaListener` in `src/titles`, a listener in its own small process that unbinds at once). Android holds broadcasts back from an app that rests in the background, so the word of an unlock (`ACTION_USER_PRESENT`) can arrive long after it was true, at the moment the lock screen's start wakes the app. `LockScreen` believes it only while the phone is open.

When the wallpaper's process ends, Android keeps a record of why (crash, native crash, stopped responding, frozen, low memory), but only the last 16 for the whole app, shared with the web view's own processes. `MachinaApp` saves each record when a process starts, with the ANR trace or the native crash's tombstone where Android has one, and saves uncaught Java exceptions itself (`CrashLog.java`, `ExitTrace.java`). `MachinaPlugin.getDiagnostics()` returns them for Copy report.

| Part | Where |
| --- | --- |
| Copies the renderer, three.js and the logo into `www/`, adds the bridge line to the wallpaper page, lists the worlds | `scripts/build-web.js` |
| The shell. Settings, worlds, colors, touch, the app's lifecycle, the back button, Set as wallpaper | `web/index.html`, `web/mobile/shell.js` |
| The controls and the first-start chooser, with the desktop settings window's icons | `web/mobile/ui.js`, `web/mobile/shell.css` |
| `window.machina` for the wallpaper page, the same interface the desktop preload gives it | `web/mobile/bridge.js` in the frame, `MachinaShell.connect()` in `shell.js` and `wallpaper.js`, both built on `web/mobile/page.js` |
| The live wallpaper's shell. The app's saved settings at 30 fps, touches from Android, the microphone or the phone's sound | `web/wallpaper.html`, `web/mobile/wallpaper.js` |
| The resolution ladder and its frame-rate caps | `web/mobile/render.js` |
| The lock screen's buttons: the music pill, the strip of worlds, the lock | `web/mobile/lock.js` |
| The four sound sources. Each ends as the mono PCM the desktop audio engine analyses | `web/mobile/sound.js`, `web/mobile/pcm-tap.js` |
| Settings storage through Capacitor Preferences, and the rules for each value | `web/mobile/store.js` |
| Android. Full screen under the notch, keeping the screen on, playback capture in a foreground service, the live wallpaper service and its picker, lock screen mode and the player's remote | `android/app/src/main/java/com/machina/wallpaper/` |
| iOS. Full screen without the status bar, keeping the screen on, the audio session | `ios/App/App/AppDelegate.swift` |
| App id, the web folder, the system bars | `capacitor.config.json` |

`www/` and the copies of it inside `android/` and `ios/` are build output. Git ignores them.

## Not done yet

- The live wallpaper is Android only. iOS doesn't let apps set live wallpapers at all.
- Nobody has built or run the iOS app yet, since this repository has only been worked on from Windows. The Android app was built and tried on the Android 17 emulator: every world, all four sources, rotation and the back button.
- The live wallpaper was tried on the same emulator: the picker's preview, the home screen, touches, the demo beat, the microphone, This phone, an app covering it, the screen turning off, a world picked in the app, the app's process being killed (the wallpaper kept drawing) and the still picture. So were a restart of the emulator, a crash of the wallpaper's process (the still picture, the rest, Try now), a black screen in place of the world (made up with a black page over it), the phone asking for memory and Keep it running. It also shows behind the emulator's own lock screen. The holds were measured there: a swipe across the home screen gives no draws for its length, a tap lets the world move again within a few milliseconds, and no frame-rate override shows in `dumpsys SurfaceFlinger`.
- One real phone has reported so far, a Realme 12 Pro+ on Android 16. On 1.3.1 the app drew 30 of 60 frames a second there. On 1.3.2 it drew 60, and its wallpaper crashed each time it started, 25 times in a row, because the phone printed the new engine before Android attached it and the engine's `toString()` called `isPreview()`. 1.3.3 fixed that, and the wallpaper shows behind that phone's home screen. On 1.3.3 the phone felt like 30 Hz whenever music played (the wallpaper's vote for 30 Hz) and the picture was coarse (114 frames a second from 210,000 pixels). 1.3.4 answers both, but never ran there: Play Protect refused to install it ("App blocked to protect your device") because it declared a notification listener. 1.3.5 is 1.3.4 without the listener. Nobody has seen 1.3.5 on that phone yet.
- The resolution ladder was checked on the emulator, where it climbs to the sharpest rung, with software rendering, where it steps down to the fewest pixels and caps at 30, and in tests that replay the Realme's numbers and simulate phones of a given GPU speed. The way back from 30 was seen on the emulator too. It had saved a cap of 30 during a busy minute. On the next start Machina tried 60 on half the pixels after twelve seconds, missed it while the emulator was still busy, tried again a minute later and kept it. Where a real phone settles under the sharpness-first rules is known once one reports. About > On this phone > Copy report shows what a phone does.
- Lock screen mode was tried on the emulator only, with a swipe lock and with a PIN: coming up by itself after the power button (also with the app frozen in the background and an old unlock still waiting for it), the music pill's play, pause, next and previous through media keys (1.3.5, against a small test player that plays from a foreground service with a media session), the song's name with notification access (1.3.4's build), the strip of worlds, the PIN pad from the lock button, and stepping back after the unlock. Not tried: a real phone, fingerprint or face unlock, YouTube Music or Spotify themselves, a call or an alarm arriving while Machina shows, and what realme UI allows an app in front of its lock screen.
- On the home screen the singer sits where it does in the app, low on a portrait screen, so app icons and the dock cover part of it. Moving it up would take a framing option in the renderer, which the desktop app shares.
- A world takes a few seconds to build after you pick it, about 9 for Aiko on the emulator. The wallpaper shows the new world's poster meanwhile.
- Machina forgets the songs picked under "My music" when it closes.
- On a slow phone the heavier worlds (Oni, Calavera, Draco, Xeno) settle on fewer pixels than the light ones, so they look softer. With Sharp before fast they give up a frame rate above 60 before they go below the middle rung. Balanced is the default quality, and phones with little memory start on Saver.
- Added wallpapers, meaning videos, pictures, web wallpapers, portraits and `.machina` packages, are desktop-only for now.
