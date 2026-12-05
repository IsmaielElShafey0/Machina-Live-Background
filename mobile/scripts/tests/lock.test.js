// Lock screen mode (Android): its settings, which world shows, the flick that changes it, the
// fading of its buttons and the music pill's words. The buttons themselves need a page.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const MOBILE = path.join(__dirname, '..', '..');
const web = (file) => import(pathToFileURL(path.join(MOBILE, 'web', 'mobile', file)).href);
const java = (file) => fs.readFileSync(path.join(MOBILE, 'android', 'app', 'src', 'main', 'java', 'com', 'machina', 'wallpaper', file), 'utf8');

test('lock screen settings: off at first, the screen kept on, no world of its own', async () => {
  const { clean, DEFAULTS } = await web('store.js');
  assert.strictEqual(DEFAULTS.lockScreen, false);
  assert.strictEqual(DEFAULTS.lockKeepOn, true);
  assert.strictEqual(DEFAULTS.lockScene, null);
  const kept = clean({ lockScreen: true, lockKeepOn: false, lockScene: 'oni' });
  assert.deepStrictEqual([kept.lockScreen, kept.lockKeepOn, kept.lockScene], [true, false, 'oni']);
  const bad = clean({ lockScreen: 'yes', lockKeepOn: 0, lockScene: '../etc' });
  assert.deepStrictEqual([bad.lockScreen, bad.lockKeepOn, bad.lockScene], [false, true, null]);
  assert.strictEqual(clean({ lockScene: 'oni' }).scene, DEFAULTS.scene);
});

test('lock screen settings: its world can be given up again', async () => {
  const { RULES } = await web('store.js');
  assert.ok(RULES.lockScene(null));
  assert.ok(RULES.lockScene('abyss'));
  assert.ok(!RULES.lockScene(''));
  assert.ok(!RULES.lockScene(undefined));
  assert.ok(!RULES.lockScene(7));
});

test('the world on stage: the lock screen has its own only while it shows', async () => {
  const { sceneShown } = await web('lock.js');
  assert.strictEqual(sceneShown({ scene: 'machina', lockScene: 'oni' }, true), 'oni');
  assert.strictEqual(sceneShown({ scene: 'machina', lockScene: 'oni' }, false), 'machina');
  assert.strictEqual(sceneShown({ scene: 'machina', lockScene: null }, true), 'machina');
});

test('a world picked on the lock screen never changes the app\'s', async () => {
  const { pickScene, sceneShown } = await web('lock.js');
  const settings = { scene: 'machina', lockScene: null };
  Object.assign(settings, pickScene('dragon', true));
  assert.deepStrictEqual(settings, { scene: 'machina', lockScene: 'dragon' });
  assert.strictEqual(sceneShown(settings, true), 'dragon');
  assert.strictEqual(sceneShown(settings, false), 'machina');
  Object.assign(settings, pickScene('abyss', false));
  assert.deepStrictEqual(settings, { scene: 'abyss', lockScene: 'dragon' });
});

test('a flick changes the world; a drag, a tap and a slow swipe do not', async () => {
  const { swipeOf } = await web('lock.js');
  assert.strictEqual(swipeOf(-160, 12, 180), 'next');
  assert.strictEqual(swipeOf(140, -30, 300), 'previous');
  assert.strictEqual(swipeOf(-160, 12, 900), null, 'slow: the eyes follow the finger');
  assert.strictEqual(swipeOf(-40, 0, 100), null, 'short');
  assert.strictEqual(swipeOf(-120, 100, 200), null, 'diagonal');
  assert.strictEqual(swipeOf(0, -300, 150), null, 'up');
  assert.strictEqual(swipeOf(-160, 12, NaN), null);
});

test('the buttons dim, then hide', async () => {
  const { fadeStage, FADE } = await web('lock.js');
  assert.strictEqual(fadeStage(0), 'on');
  assert.strictEqual(fadeStage(FADE.dim - 1), 'on');
  assert.strictEqual(fadeStage(FADE.dim), 'dim');
  assert.strictEqual(fadeStage(FADE.off - 1), 'dim');
  assert.strictEqual(fadeStage(FADE.off), 'off');
  assert.ok(FADE.dim < FADE.pill && FADE.pill < FADE.off, 'an open pill closes before the buttons hide');
  assert.ok(FADE.poll >= 1000 && FADE.poll <= 2000);
});

test('the music pill: song and artist when known, else the player, else only the buttons', async () => {
  const { songLine } = await web('lock.js');
  assert.strictEqual(songLine({ title: 'Blue Monday', artist: 'New Order', app: 'YouTube Music' }), 'Blue Monday · New Order');
  assert.strictEqual(songLine({ title: ' Blue Monday ', artist: '' }), 'Blue Monday');
  assert.strictEqual(songLine({ title: '', artist: 'New Order', app: 'Spotify' }), 'Spotify');
  assert.strictEqual(songLine({ playing: true }), '');
  assert.strictEqual(songLine(null), '');
  assert.strictEqual(songLine({ title: 5 }), '');
});

test('the strip shows a world in the colors chosen for it', async () => {
  const { posterOf } = await web('lock.js');
  assert.strictEqual(posterOf({ id: 'dragon' }, { id: 'inferno' }), 'posters/dragon-inferno.jpg');
  // every world in every color set has its poster
  const scenes = path.join(MOBILE, '..', 'src', 'renderer', 'scenes');
  for (const id of fs.readdirSync(scenes)) {
    const file = path.join(scenes, id, 'scene.json');
    if (!fs.existsSync(file)) continue;
    const meta = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const palette of meta.palettes || []) {
      assert.ok(fs.existsSync(path.join(MOBILE, 'web', posterOf({ id }, palette))), `no poster for ${id} in ${palette.id}`);
    }
  }
});

// What the page calls must exist on the native side, under the same names.
test('the page and the Android side agree on the lock screen calls', async () => {
  const plugin = java('MachinaPlugin.java');
  const shell = fs.readFileSync(path.join(MOBILE, 'web', 'mobile', 'shell.js'), 'utf8');
  for (const call of ['setLockMode', 'lockState', 'unlock', 'mediaKey', 'mediaState', 'openOverlaySettings', 'openNotificationAccess']) {
    assert.match(plugin, new RegExp(`@PluginMethod\\s+public void ${call}\\(PluginCall call\\)`), `MachinaPlugin has no ${call}`);
    assert.ok(shell.includes(`Machina.${call}(`), `the shell never calls ${call}`);
  }
  assert.ok(plugin.includes('notifyListeners("lock"') && shell.includes("Machina.addListener('lock'"));
  for (const flag of ['lockMode', 'lockOverlay', 'lockNames', 'lockTitles']) {
    assert.ok(plugin.includes(`info.put("${flag}"`), `getInfo does not say ${flag}`);
  }
});

// The rules the mode must keep, where a later edit could drop one without anything else failing.
test('the Android side: never wakes the screen, starts only over a lock screen, guards the battery', () => {
  const mode = java('LockMode.java');
  const screen = java('LockScreen.java');
  const all = mode + screen + java('MainActivity.java');
  assert.ok(!/setTurnScreenOn|FLAG_TURN_SCREEN_ON|ACQUIRE_CAUSES_WAKEUP/.test(all), 'the mode must never turn the screen on');
  assert.ok(mode.includes('Settings.canDrawOverlays') && mode.includes('isKeyguardLocked()') && mode.includes('isInteractive()'));
  assert.ok(mode.includes('AudioManager.MODE_NORMAL'), 'no start during a call');
  // The word of an unlock comes from the lock screen's own app. A receiver that is not exported
  // never hears it, and a visit the lock screen started would stay in front after the unlock.
  assert.match(screen, /ACTION_USER_PRESENT[\s\S]*registerReceiver\(activity, screen, changes, ContextCompat\.RECEIVER_EXPORTED\)/);
  assert.match(screen, /if \(locked && !now && !keyguardLocked\(\)\) \{\s*unlocked\(\);/, 'an unlock nobody announced still ends the visit');
  // A start that finds the app's process gone is the lock screen's visit too (Android hands the
  // start over after it has made the screen again).
  assert.ok(screen.includes('private static boolean away = true;') && screen.includes('if (fresh || away || !inFront)'));
  assert.ok(screen.includes('LOW_BATTERY_PERCENT = 15') && screen.includes('Sensor.TYPE_PROXIMITY'));
  const manifest = fs.readFileSync(path.join(MOBILE, 'android', 'app', 'src', 'main', 'AndroidManifest.xml'), 'utf8');
  assert.ok(manifest.includes('android.permission.SYSTEM_ALERT_WINDOW'));
});

// Google Play Protect refuses to install an APK from a file when its manifest declares a
// notification listener, an accessibility service or the reading of SMS ("App blocked to protect
// your device", with no way to install anyway): 1.3.4 had a notification listener for the song's
// name, and the realme 12 Pro+ it was made for refused it. The build that is handed over as a
// file has none of them, in its manifest or in its code.
test('the normal build has nothing that Play Protect blocks an APK from a file for', () => {
  const app = path.join(MOBILE, 'android', 'app');
  const words = ['BIND_NOTIFICATION_LISTENER_SERVICE', 'NotificationListenerService', 'BIND_ACCESSIBILITY_SERVICE', 'AccessibilityService', 'RECEIVE_SMS', 'READ_SMS'];
  const said = fs.readFileSync(path.join(app, 'src', 'main', 'AndroidManifest.xml'), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  for (const word of words) assert.ok(!said.includes(word), `the main manifest declares ${word}`);
  const sources = path.join(app, 'src', 'main', 'java', 'com', 'machina', 'wallpaper');
  for (const file of fs.readdirSync(sources)) {
    const code = fs.readFileSync(path.join(sources, file), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, '');
    for (const word of words) assert.ok(!code.includes(word), `${file} uses ${word}`);
  }
  // The song's name on the music pill needs the listener. It stays out of the way, for a build
  // that asks for it, and the page offers notification access only in such a build.
  const titles = fs.readFileSync(path.join(app, 'src', 'titles', 'AndroidManifest.xml'), 'utf8');
  assert.ok(titles.includes('android.permission.BIND_NOTIFICATION_LISTENER_SERVICE') && titles.includes('"com.machina.wallpaper.MediaListener"'));
  assert.ok(fs.existsSync(path.join(app, 'src', 'titles', 'java', 'com', 'machina', 'wallpaper', 'MediaListener.java')));
  assert.ok(java('MediaRemote.java').includes('"com.machina.wallpaper.MediaListener"'));
  const gradle = fs.readFileSync(path.join(app, 'build.gradle'), 'utf8');
  assert.ok(/if \(project\.hasProperty\('songTitles'\)\) \{[^}]*src\/titles\/java[^}]*src\/titles\/AndroidManifest\.xml/.test(gradle), 'build.gradle adds src/titles only when asked');
  assert.strictEqual(gradle.split('src/titles/').length, 4, 'src/titles is named inside that switch only');
  const ui = fs.readFileSync(path.join(MOBILE, 'web', 'mobile', 'ui.js'), 'utf8');
  assert.ok(/if \(f\.lockNames\) \{[\s\S]{0,600}openNotificationAccess\(\)/.test(ui), 'the card asks for notification access only where the build can use it');
  assert.strictEqual(ui.split('openNotificationAccess').length, 2, 'notification access is asked for in one place only');
});
