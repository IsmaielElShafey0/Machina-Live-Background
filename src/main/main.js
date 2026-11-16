'use strict';

const { app, BrowserWindow, Tray, Menu, screen, session, desktopCapturer, ipcMain, nativeImage, powerMonitor, dialog, clipboard, globalShortcut, shell: electronShell } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { registerSchemes, handleProtocols } = require('./protocol');
const { Library, ImportError, describeError, reasonOf, VIDEO, IMAGE, ARCHIVE } = require('./library');
const { Log, hookConsole } = require('./log');
const {
  DEFAULTS, SETTING_RULES, PARTS, LEGACY, LOCAL_KEYS, OPTION_RULES, WALLPAPER_OPTION_DEFAULTS, SettingsStore,
  patchParts, syncLegacy, exportSettings, importSettings, resetSettings, writeFileAtomic,
} = require('./settings-store');
const { CrashGuard } = require('./recovery');
const { buildReport } = require('./diagnostics');
const { buildGuide } = require('./guide');
const { isPlain } = require('./checks');
const palettes = require('./palettes');
const { Hotkeys } = require('./hotkeys');
const { Playlist, RotationClock } = require('./playlist');
const { PAUSE_LABELS, runState, stateLabel, trayTooltip, hudInset, cleanTelemetry } = require('./status');
const { ClickWatcher } = require('./clicks');
const { isView, fitBounds } = require('./window-state');
const { pictureName, frameFile, previewFiles } = require('./capture');
const { trayTemplate } = require('./tray-menu');

// Everything the windows load comes through machina:// (see protocol.js); must be set up before ready.
registerSchemes();

const args = process.argv.slice(1);
const flag = (name) => args.some((a) => a === `--${name}` || a.startsWith(`--${name}=`));
const flagValue = (name) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
};

const SNAPSHOT = flagValue('snapshot');
const SNAPSHOT_AT = Number(flagValue('at')) || 3.4;
// --frames=N --every=<seconds>: N pictures (name-00.png, name-01.png, …), each `every` seconds of
// scene time after the one before, for hover previews and for looking at motion.
const SNAPSHOT_FRAMES = Math.max(1, Math.min(99, Math.round(Number(flagValue('frames'))) || 1));
const SNAPSHOT_EVERY = Number(flagValue('every')) > 0 ? Number(flagValue('every')) : 0.25;
// --width=<pixels>: how wide the saved picture is (thumbnails), instead of the working size.
const SNAPSHOT_WIDTH = Math.max(0, Math.round(Number(flagValue('width'))) || 0);
const SCENE_FLAG = flagValue('scene');
const PALETTE_FLAG = flagValue('palette');
// Snapshot canvas size (--size=2560x1080) to check how scenes fill other screen shapes; for
// --settings, the size of the settings window.
const sizeFlag = (fallback) => (flagValue('size') || fallback).split('x').map((v) => Math.max(64, Math.round(Number(v)) || 0));
const SNAPSHOT_SIZE = sizeFlag('1920x1080');
const WINDOWED = flag('window') || !!SNAPSHOT || process.platform !== 'win32';
const DEMO = flag('demo') || !!SNAPSHOT;
// Windows starts Machina at sign-in with --autostart (see loginItemOptions): the wallpaper only, no windows.
const AUTOSTART = flag('autostart');

// A run from the source folder can keep a profile of its own (settings, added wallpapers, logs and
// the single-instance lock all live in it), so trying a change never touches the installed
// Machina's. Installed builds ignore the variable.
if (!app.isPackaged && process.env.MACHINA_USER_DATA) app.setPath('userData', path.resolve(process.env.MACHINA_USER_DATA));

// Wallpapers people add live in the real profile; snapshot runs read them from there too.
// MACHINA_LIBRARY points somewhere else (tests).
const LIBRARY_DIR = process.env.MACHINA_LIBRARY || path.join(app.getPath('userData'), 'wallpapers');

// Snapshot runs are throwaway and may run several at once next to the live wallpaper: give each its
// own profile (no cache lock fights, default settings).
const SNAPSHOT_PROFILE = SNAPSHOT ? path.join(os.tmpdir(), 'machina-snapshots', String(process.pid)) : null;
if (SNAPSHOT_PROFILE) {
  app.setPath('userData', SNAPSHOT_PROFILE);
  app.commandLine.appendSwitch('disable-gpu-shader-disk-cache'); // scripts/snapshot.js deletes the profile
}

// A wallpaper is never focused and sits under the icon layer; keep Chromium from throttling it.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

// Installed builds share the installer's identity (shortcuts, taskbar, the "Start with Windows" entry).
if (app.isPackaged && process.platform === 'win32') app.setAppUserModelId('com.machina.wallpaper');

// One wallpaper at a time. A second launch forwards its argv (--quit / --reload) to the first one.
const GOT_LOCK = !!SNAPSHOT || app.requestSingleInstanceLock();
const LEAVING = !GOT_LOCK || flag('quit');
if (LEAVING) app.exit(0);

// Everything console.log / console.error says also goes to <userData>/logs/machina.log: an installed
// build has no console, so this file is all there is to look at when something goes wrong. Snapshot
// runs keep to the console (their profile is thrown away and the snapshot tool reads their output).
const LOG_DIR = path.join(app.getPath('userData'), 'logs');
const log = new Log({ dir: SNAPSHOT || LEAVING ? null : LOG_DIR });
hookConsole(log);
// Electron answers an uncaught error in this process with a raw error dialog; write it down and keep
// the wallpaper running instead. An error inside a timer comes back many times a second, so the
// log takes a limited number of them.
const unexpected = (what) => (err) => {
  if (log.allow('unexpected errors', 20, 60000)) console.error(`[machina] ${what}:`, (err && err.stack) || err);
};
process.on('uncaughtException', unexpected('uncaught error'));
process.on('unhandledRejection', unexpected('unhandled rejection'));
// Without a console (an installed build), writing to it must not become an error of its own.
for (const stream of [process.stdout, process.stderr]) stream.on('error', () => {});

const desktop = process.platform === 'win32' ? require('./desktop') : null;
const { Loopback, helperPath } = require('./loopback');
const { NowPlaying, helperPath: nowPlayingPath } = require('./nowplaying');
const ROOT = path.join(__dirname, '..', '..');
// The .ico carries every size from 16 px up (tray sizes show the gear alone), so Windows picks a sharp
// one for each display scale instead of shrinking the 256 px PNG.
const APP_ICON = path.join(ROOT, 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png');
const appUrl = (rel) => `machina://app/${rel}`;

// ---------------------------------------------------------------- settings

// Defaults and validation live in settings-store.js. Session-only changes go in `overrides`: what
// Machina switched to by itself (a lighter quality after repeated crashes) is never saved.
const optionsFor = (id) => ({ ...WALLPAPER_OPTION_DEFAULTS, ...((settings.wallpaperOptions || {})[id] || {}) });

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
const store = new SettingsStore({ file: settingsFile(), readOnly: !!SNAPSHOT });
let settings = structuredClone(DEFAULTS);
const overrides = {};

function loadSettings() {
  const loaded = store.load();
  settings = loaded.settings;
  if (loaded.firstRun) {
    // A new installation: the welcome is still to come, and there is no "what's new" to read.
    settings.welcomed = false;
    settings.lastSeenVersion = app.getVersion();
  }
  playlist = new Playlist({ left: settings.rotateBag });
  if (loaded.recovered) {
    toast(loaded.recovered === 'backup'
      ? "Machina couldn't read its settings file and went back to the settings of your last session."
      : "Machina couldn't read its settings file and started with the default settings.", 'error', { quiet: true });
  }
}

// ---------------------------------------------------------------- scenes

const SCENES_DIR = path.join(ROOT, 'src', 'renderer', 'scenes');
let scenes = new Map();
let builtinIds = new Set();
const library = new Library({ dir: LIBRARY_DIR, reserved: () => builtinIds, log: (msg) => console.log(msg) });

// Every folder in src/renderer/scenes with a valid scene.json is a selectable scene, followed by the
// wallpapers people added (src/main/library.js).
function scanScenes() {
  const found = new Map();
  builtinIds = new Set();
  for (const dir of fs.readdirSync(SCENES_DIR, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    builtinIds.add(dir.name);
    const file = path.join(SCENES_DIR, dir.name, 'scene.json');
    try {
      const meta = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!meta.id || meta.id !== dir.name || !Array.isArray(meta.palettes) || !meta.palettes.length) throw new Error('needs id (= folder name) and palettes');
      if (!fs.existsSync(path.join(SCENES_DIR, dir.name, 'index.js'))) throw new Error('missing index.js');
      if (meta.hidden && !SCENE_FLAG) continue;
      found.set(meta.id, { ...meta, type: 'scene', ...scenePreviews(meta) });
    } catch (err) {
      if (fs.existsSync(file) || process.env.MACHINA_DEBUG) console.error(`[machina] skipping scene "${dir.name}": ${err.message}`);
    }
  }
  const ordered = [...found.values()].sort((a, b) => (a.id === 'machina' ? -1 : b.id === 'machina' ? 1 : a.name.localeCompare(b.name)));
  const added = library.scan().filter((m) => !found.has(m.id)).sort((a, b) => a.name.localeCompare(b.name));
  scenes = new Map([...ordered, ...added].map((m) => [m.id, m]));
  watchLiveFolders();
}

// The previews a built-in scene ships beside thumb.jpg (see capture.js), as addresses for the
// settings window. Looked up once per scan, not for every state.
function scenePreviews(meta) {
  const url = (name) => appUrl(`src/renderer/scenes/${encodeURIComponent(meta.id)}/${name}`);
  const { thumbs, frames } = previewFiles(path.join(SCENES_DIR, meta.id), meta.palettes.map((p) => p.id));
  return { thumbs: Object.fromEntries(Object.entries(thumbs).map(([id, name]) => [id, url(name)])), frames: frames.map(url) };
}

// Wallpapers that failed to play in this session (id → why). They stay selectable, but the desktop
// shows Machina instead of trying them again and again; picking one again gives it another go.
const failedScenes = new Map();

const usable = (m) => m && m.type !== 'broken';
const playable = (m) => usable(m) && !failedScenes.has(m.id);
// Machina is the fallback of last resort, even after a failure of its own.
const currentScene = () => [SCENE_FLAG, settings.scene, 'machina'].map((id) => scenes.get(id)).find(playable)
  || scenes.get('machina') || [...scenes.values()].find(usable);

// Custom palettes (palettes.js) follow a scene's own in every list; a web wallpaper has none.
const customsOf = (meta) => (palettes.customizable(meta) && settings.customPalettes[meta.id]) || [];
const paletteList = (meta) => [...meta.palettes, ...customsOf(meta)];

// The palette chosen for a scene.
function currentPalette(meta = currentScene()) {
  const id = (meta.id === currentScene().id && PALETTE_FLAG) || settings.palettes[meta.id] || meta.defaultPalette;
  return palettes.resolve(meta, id, customsOf(meta));
}

// Colours being tried in the settings window's editor: on the desktop, not in the settings.
let previewPalette = null; // { sceneId, palette }
const shownPalette = (meta) => (previewPalette && previewPalette.sceneId === meta.id ? previewPalette.palette : currentPalette(meta));

// What the wallpaper page gets (an added scene's code runs there): no folder paths.
const pageMeta = (m) => m && { ...m, dir: undefined, thumbs: undefined, frames: undefined };

// Settings that are the app's own business; the page has no use for them.
const NOT_FOR_PAGES = ['hotkeys', 'favorites', 'rotate', 'customPalettes', ...LOCAL_KEYS];
// The frame rate behind a fullscreen app when the rule for it is "slow down".
const SLOW_FPS = 10;

function rendererSettings(meta = currentScene()) {
  const display = wallpaperDisplay();
  const out = {
    ...settings,
    ...overrides,
    fps: slowed() ? Math.min(SLOW_FPS, settings.fps) : settings.fps,
    // The page reads the battery rule itself and takes any word but its own for "save power".
    onBattery: settings.onBattery === 'keep' ? false : settings.onBattery,
    covered: stopped(),
    nativeAudio: nativeAudio(),
    sceneMeta: pageMeta(meta),
    palette: shownPalette(meta),
    fallbackMeta: pageMeta(scenes.get('machina')),
    wallpaperOptions: optionsFor(meta.id),
    telemetry,
    displayHz: Math.round(display.displayFrequency) || 60,
    // A wallpaper in a window (a preview) has no taskbar on it.
    hudInset: WINDOWED ? { left: 0, top: 0, right: 0, bottom: 0 } : hudInset(display.bounds, display.workArea),
  };
  for (const key of NOT_FOR_PAGES) delete out[key];
  return out;
}

// Written a moment later, so a run of changes (a dragged slider) is one write; `now` for the changes
// that must not be lost to a crash in that moment.
function saveSettings(now = false) {
  store.save(settings, now);
}

function setSetting(key, value) {
  settings[key] = value;
  syncLegacy(settings);
  delete overrides[key]; // the user's own choice ends what Machina had switched to by itself
  saveSettings();
  settingsChanged();
}

// Everything that follows the settings is brought in step with them.
function settingsChanged() {
  syncNowPlaying();
  syncState();
  broadcast('settings', rendererSettings());
  refreshUi();
}

function setPalette(sceneId, paletteId) {
  previewPalette = null;
  setSetting('palettes', { ...settings.palettes, [sceneId]: paletteId });
}

// ---------------------------------------------------------------- playlist

// Next / Previous / Random and the rotation (playlist.js). The rotation counts the seconds a
// wallpaper has been watched, on the once-a-second tick of the watchers.
let playlist = new Playlist();
const rotation = new RotationClock();
// For trying the rotation without waiting five minutes (runs from the source folder only).
const ROTATE_SECONDS = (!app.isPackaged && Number(process.env.MACHINA_ROTATE_SECONDS)) || 0;
const rotateSeconds = () => ROTATE_SECONDS || settings.rotate.minutes * 60;

// The user's pick of a wallpaper: one that failed earlier in this session gets another try, and
// the rotation starts its wait over. back: a step backwards, which "Previous" does not return to.
function chooseScene(id, { back = false } = {}) {
  playlist.moved(currentScene().id, id, back);
  settings.rotateBag = playlist.left;
  failedScenes.delete(id);
  crashes.reset();
  rotation.reset();
  previewPalette = null;
  setSetting('scene', id);
}

// dir: +1 next, -1 previous, 'random'. False when there is no other wallpaper to go to.
function nextScene(dir) {
  const ready = [...scenes.values()].filter(playable).map((m) => m.id);
  const favorites = ready.filter((id) => settings.favorites.includes(id));
  // A favourites list with nothing in it is no reason to stand still.
  const pool = settings.rotate.pool === 'favorites' && favorites.length ? favorites : ready;
  const pick = playlist.pick(dir, { pool, playable: ready, current: currentScene().id, order: settings.rotate.order });
  if (!pick) return false;
  if (!pick.back && settings.rotate.palettes === 'shuffle') shufflePalette(scenes.get(pick.id));
  chooseScene(pick.id, { back: pick.back });
  return true;
}

// Another palette for a scene about to be shown (saved with the scene change that follows).
function shufflePalette(meta) {
  const others = paletteList(meta).filter((p) => p.id !== currentPalette(meta).id);
  if (others.length) settings.palettes = { ...settings.palettes, [meta.id]: others[Math.floor(Math.random() * others.length)].id };
}

function rotate() {
  if (settings.rotate.mode !== 'interval') return;
  // Only time the wallpaper could be seen counts, and never the time a page spends loading.
  const watching = !hidden() && !covered && !!win && !win.isDestroyed() && !win.webContents.isLoading();
  if (rotation.tick(rotateSeconds(), watching)) nextScene(1);
}

function toggleFavorite(id = currentScene().id) {
  if (!scenes.has(id)) return false;
  setSetting('favorites', settings.favorites.includes(id) ? settings.favorites.filter((f) => f !== id) : [...settings.favorites, id]);
  return true;
}

// ---------------------------------------------------------------- changing settings

// One setting by name, as the settings window and `--set=key=value` send it: only known settings
// with sane values get through. True when it was applied.
function applySetting(key, value) {
  if (key === 'scene') {
    if (!usable(scenes.get(value))) return false;
    chooseScene(value);
  } else if (key === 'palette') {
    // A palette id for the scene that is showing, or { scene, palette } for any scene.
    const meta = isPlain(value) ? scenes.get(value.scene) : currentScene();
    const id = isPlain(value) ? value.palette : value;
    if (!usable(meta) || !paletteList(meta).some((p) => p.id === id)) return false;
    setPalette(meta.id, id);
  } else if (key === 'startup') {
    setStartup(value);
  } else if (Object.hasOwn(LEGACY, key)) {
    // One of 1.2.0's switches (the tray, an old shortcut): flip the choice that replaced it.
    if (typeof value !== 'boolean') return false;
    const { key: choiceKey, choice } = LEGACY[key];
    setSetting(choiceKey, choice(value, settings[choiceKey]));
  } else if (Object.hasOwn(PARTS, key)) {
    const next = patchParts(key, settings[key], value);
    if (!next) return false;
    setSetting(key, next);
    if (key === 'hotkeys') applyHotkeys();
    if (key === 'rotate') rotation.reset();
  } else if (Object.hasOwn(SETTING_RULES, key) && SETTING_RULES[key](value)) {
    setSetting(key, value);
  } else {
    return false;
  }
  return true;
}

// The settings replaced as a whole (an import, a reset): saved at once and applied everywhere.
function replaceSettings(next) {
  settings = next;
  playlist = new Playlist({ left: settings.rotateBag });
  rotation.reset();
  previewPalette = null;
  for (const key of Object.keys(overrides)) delete overrides[key];
  saveSettings(true);
  applyHotkeys();
  settingsChanged();
}

// `--set=key=value` on the command line (also of a second launch, which hands it to the running
// Machina): a setting changed from a script or a shortcut. Values are JSON; a bare word is a string.
function applySettingFlags(argv) {
  let seen = false;
  for (const a of argv) {
    const m = /^--set=([\w-]+)=(.*)$/.exec(a);
    if (!m) continue;
    seen = true;
    let value = m[2];
    try { value = JSON.parse(m[2]); } catch { /* a bare word */ }
    console.log(`[machina] --set ${m[1]}=${JSON.stringify(value)}: ${applySetting(m[1], value) ? 'applied' : 'refused (unknown setting or value)'}`);
  }
  return seen;
}

// `--do=<command>` on a second launch: what the tray's items do, for desktop shortcuts, stream
// decks and scripts.
const COMMANDS = {
  next: () => nextScene(1),
  previous: () => nextScene(-1),
  random: () => nextScene('random'),
  pause: () => applySetting('paused', true),
  resume: () => applySetting('paused', false),
  favorite: () => toggleFavorite(),
  picture: () => { savePicture(); },
};

function runCommands(argv) {
  let seen = false;
  for (const a of argv) {
    const m = /^--do=([\w-]+)$/.exec(a);
    if (!m) continue;
    seen = true;
    const known = Object.hasOwn(COMMANDS, m[1]);
    console.log(`[machina] --do ${m[1]}: ${!known ? 'unknown command' : COMMANDS[m[1]]() === false ? 'nothing to do' : 'done'}`);
  }
  return seen;
}

// ---------------------------------------------------------------- windows

let win = null;
let shell = null;
let tray = null;
let quitting = false;
let covered = false; // a maximized/fullscreen app hides the desktop
// Nobody can see the desktop: the session is locked, or the PC is asleep. Two flags, because Windows
// reports "resume" while the lock screen is still up.
let sessionLocked = false;
let suspended = false;
const away = () => sessionLocked || suspended;
let onBattery = false; // the PC runs on its battery (powerMonitor)
// What all of that means for the wallpaper under the user's rules (see runState in status.js).
const run = () => runState({
  covered, whenCovered: settings.whenCovered, locked: sessionLocked, asleep: suspended, onBattery, batteryRule: settings.onBattery, paused: settings.paused,
});
const stopped = () => run().stopped;
const slowed = () => run().slowed;
const hidden = () => run().hidden;
const pausedReason = () => run().reason;
let watchdog = null;

// Tells the page (and the log, the tray and the settings window) when what the wallpaper is doing
// changed: stopped or not, slowed or not, and why. Called after anything that can change it.
const told = { stopped: false, slowed: false, reason: '' };
function syncState() {
  if (stopped() !== told.stopped) {
    told.stopped = stopped();
    broadcast('covered', told.stopped);
  }
  if (slowed() !== told.slowed) {
    told.slowed = slowed();
    broadcast('settings', rendererSettings()); // the frame rate in them changed
  }
  if (pausedReason() !== told.reason) {
    told.reason = pausedReason();
    if (!SNAPSHOT) console.log(`[machina] wallpaper: ${stateLabel(told.reason)}`);
    refreshUi();
  }
}

// A page that is still loading has no listeners yet, so messages for it are dropped. The state it
// must not miss (settings changed, desktop covered) is sent again when the load ends: see
// 'did-stop-loading' in createWindow().
let missedState = false;
const broadcast = (channel, payload) => {
  if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
  if (win.webContents.isLoading()) {
    if (channel === 'settings' || channel === 'covered') missedState = true;
    return;
  }
  try {
    win.webContents.send(channel, payload);
  } catch {
    // renderer is reloading or tearing down
  }
};

const targetDisplay = () => screen.getPrimaryDisplay();
const physicalBounds = (display) => screen.dipToScreenRect(null, display.bounds);
// The display the wallpaper is on: a wallpaper in a window (a preview) may sit on any of them.
const wallpaperDisplay = () => (WINDOWED && !SNAPSHOT && win && !win.isDestroyed() ? screen.getDisplayMatching(win.getBounds()) : targetDisplay());

// The wallpaper page's own main frame, not a frame inside it (a web wallpaper) or another window.
function wallpaperFrame(frame) {
  const main = win && !win.isDestroyed() && win.webContents.mainFrame;
  return !!(frame && main && frame.processId === main.processId && frame.routingId === main.routingId);
}
const fromWallpaper = (e) => !!win && !win.isDestroyed() && e.sender === win.webContents && wallpaperFrame(e.senderFrame);

function reloadWallpaper(why) {
  if (!win || win.isDestroyed()) return;
  if (why) console.log(`[machina] loading the wallpaper again: ${why}`);
  win.reload();
}

// "Reload" from the tray, the settings window or --reload: a fresh start for everything that had
// been given up on in this session.
function userReload() {
  crashes.reset();
  failedScenes.clear();
  delete overrides.quality;
  if (loopback) loopback.retry();
  reloadWallpaper('asked for');
  refreshUi();
}

// A page whose process keeps dying is not reloaded forever (see recovery.js).
const crashes = new CrashGuard();
let pageRestarts = 0;

function pageGone(details) {
  console.error(`[machina] wallpaper page gone: ${details.reason} (exit code ${details.exitCode})`);
  if (quitting || details.reason === 'clean-exit') return;
  pageRestarts++;
  const { action, delay } = crashes.crashed();
  if (action === 'stop') {
    console.error('[machina] the wallpaper page keeps crashing; leaving it until a reload is asked for');
    toast('The wallpaper keeps crashing, so Machina stopped it. Updating the graphics driver usually helps. Choose "Reload wallpaper" to try again.', 'error', { quiet: true });
    return;
  }
  if (action === 'safe') useSaferSetup();
  setTimeout(() => !quitting && reloadWallpaper('after a crash'), delay);
}

// The page died several times in a row: first drop the wallpaper it was showing (unless that is
// Machina itself), then the quality tier. Both for this session only.
function useSaferSetup() {
  const meta = currentScene();
  if (meta.id !== 'machina') {
    failScene(meta.id, 'it kept crashing');
  } else if (!['balanced', 'battery'].includes(overrides.quality || settings.quality)) {
    overrides.quality = 'balanced';
    console.error('[machina] lowering the quality to Balanced for this session');
    toast('The wallpaper kept crashing, so Machina lowered the quality to Balanced for now. Updating the graphics driver usually helps.', 'error', { quiet: true });
    refreshUi();
  }
}

// A wallpaper that can't play (a codec the PC lacks, a broken page, code that throws) is set aside
// for this session and the desktop shows Machina; say why.
function failScene(id, why) {
  const m = scenes.get(id);
  if (!m || id === 'machina' || failedScenes.has(id)) return false;
  failedScenes.set(id, String(why).slice(0, 300));
  console.error(`[machina] "${id}" failed (${failedScenes.get(id)}); showing Machina instead`);
  toast(`Couldn't play "${m.name}": ${failedScenes.get(id)}. The desktop shows Machina until you pick another wallpaper.`, 'error', { quiet: true });
  refreshUi();
  return true;
}

// A page stuck in a loop never answers. Chromium only notices a hung page when input is waiting for
// it, and a wallpaper gets no input, so ask the page for a sign of life now and then. The question
// is answered once the page has loaded: a first load gets more time (a cold disk at sign-in) than
// a loaded page or one that has just been restarted.
const PING_MS = 10000;
const PING_MISSES = 3;
const LOAD_MISSES = 9;
const ping = { id: 0, waiting: false, missed: 0 };
let hangTimer = null;

function resetPing() {
  ping.id++;
  ping.waiting = false;
  ping.missed = 0;
}

function checkPage() {
  const wc = win && !win.isDestroyed() && win.webContents;
  // A page that is already gone is not hung; nor is anything on a PC that is asleep.
  if (!wc || quitting || suspended || wc.isCrashed()) {
    resetPing();
  } else if (ping.waiting) {
    const patience = wc.isLoadingMainFrame() && !crashes.streak ? LOAD_MISSES : PING_MISSES;
    if (++ping.missed >= patience) killHungPage(`no answer for ${(PING_MS * ping.missed) / 1000} s`);
  } else {
    const id = ++ping.id;
    ping.waiting = true;
    const answered = () => { if (id === ping.id) resetPing(); };
    wc.executeJavaScript('0').then(answered, answered);
  }
}

function killHungPage(why) {
  clearTimeout(hangTimer);
  resetPing();
  // A page stopped in the debugger is not hung.
  if (!win || win.isDestroyed() || win.webContents.isDevToolsOpened()) return;
  console.error(`[machina] the wallpaper page hangs (${why}); restarting it`);
  try {
    win.webContents.forcefullyCrashRenderer(); // comes back through 'render-process-gone'
  } catch (err) {
    console.error('[machina] could not stop the hung page:', err.message);
  }
}

// at: the moment a snapshot run captures (a run of several frames makes a window for each).
function createWindow(at = SNAPSHOT_AT) {
  const display = targetDisplay();
  const windowed = WINDOWED;
  const created = new BrowserWindow({
    x: windowed ? undefined : display.bounds.x,
    y: windowed ? undefined : display.bounds.y,
    width: SNAPSHOT ? SNAPSHOT_SIZE[0] : windowed ? 1600 : display.bounds.width,
    height: SNAPSHOT ? SNAPSHOT_SIZE[1] : windowed ? 900 : display.bounds.height,
    useContentSize: true,
    show: false,
    frame: windowed && !SNAPSHOT,
    thickFrame: windowed, // a frameless window keeps an invisible 8px resize border otherwise
    resizable: windowed,
    skipTaskbar: !windowed,
    focusable: windowed,
    backgroundColor: '#000000',
    title: 'Machina',
    icon: APP_ICON,
    autoHideMenuBar: true,
    paintWhenInitiallyHidden: true,
    enableLargerThanScreen: !!SNAPSHOT,
    webPreferences: {
      offscreen: !!SNAPSHOT, // snapshots render without ever showing a window
      preload: path.join(__dirname, 'preload.js'),
      backgroundThrottling: false,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      additionalArguments: [
        `--machina-demo=${DEMO ? 1 : 0}`,
        `--machina-snapshot=${SNAPSHOT ? 1 : 0}`,
        `--machina-at=${at}`,
        `--machina-wallpaper=${windowed ? 0 : 1}`,
      ],
    },
  });
  win = created;
  win.setMenu(null);
  // A wallpaper is silent. An added video, page or scene that plays sound would be heard, and then
  // heard again by the loopback capture as if it were the user's music.
  win.webContents.setAudioMuted(true);
  if (SNAPSHOT) {
    win.webContents.setFrameRate(60);
    // Windows clamps new windows to the screen; an offscreen snapshot may be any size (--size).
    win.setContentSize(SNAPSHOT_SIZE[0], SNAPSHOT_SIZE[1]);
  }
  toldNative = null;
  resetPing();
  win.loadURL(appUrl(`src/renderer/index.html#${flagValue('view') || ''}`));

  win.webContents.on('console-message', (event) => {
    if (!(event.level === 'error' || event.level === 'warning' || process.env.MACHINA_DEBUG)) return;
    // The shader compiler's remarks about every program (dozens per scene) would bury the lines
    // that matter in the log file.
    if (event.level === 'warning' && /Program Info Log/.test(event.message) && !process.env.MACHINA_DEBUG) return;
    if (log.allow('the wallpaper page console')) console.log(`[renderer:${event.level}] ${event.message}`);
  });
  win.webContents.on('render-process-gone', (_e, details) => pageGone(details));
  // How long a page lasts is counted from the start of its load (see recovery.js).
  win.webContents.on('did-start-navigation', (details) => {
    if (!details.isMainFrame || details.isSameDocument) return;
    crashes.loaded();
    pageLoadedAt = 0;
    sceneReadyAt = 0;
  });
  win.webContents.on('did-stop-loading', () => {
    pageLoadedAt ||= Date.now();
    // A new page knows nothing of what was sent to the one before it.
    broadcast('power', { onBattery });
    broadcast('now-playing', nowPlaying ? nowPlaying.track : null);
    if (!missedState) return;
    missedState = false;
    broadcast('settings', rendererSettings());
    broadcast('covered', stopped());
  });
  win.on('unresponsive', () => {
    console.error('[machina] the wallpaper page stopped responding');
    clearTimeout(hangTimer);
    hangTimer = setTimeout(() => killHungPage('unresponsive for 10 s'), 10000);
  });
  win.on('responsive', () => clearTimeout(hangTimer));

  win.once('ready-to-show', () => {
    if (windowed) {
      if (!SNAPSHOT) win.show();
      return;
    }
    embed();
  });

  created.on('closed', () => {
    // A snapshot run of several frames has already made the window for its next frame.
    if (win !== created) return;
    win = null;
    shell = null;
    clearTimeout(embedTimer);
    clearTimeout(hangTimer);
    // Explorer restarting destroys its children (us). Come back once it is up again.
    if (!quitting && !WINDOWED) setTimeout(createWindow, 2500);
  });
}

let embedTimer = null;
let embedTries = 0;

function embed() {
  clearTimeout(embedTimer);
  if (!win || win.isDestroyed()) return;
  shell = desktop.attach(win);
  if (!shell) {
    // Explorer is not up yet (sign-in) or is restarting. Said once, tried until it works.
    if (!embedTries++) console.error('[machina] could not find the desktop layer, retrying');
    embedTimer = setTimeout(embed, 2000);
    return;
  }
  embedTries = 0;
  embeddedAt = Date.now();
  misplaced = '';
  // Electron still believes the (never shown) window is hidden, which stops requestAnimationFrame.
  // Now that it lives inside the desktop, showing it cannot pop anything onto the screen.
  win.showInactive();
  place();
  console.log('[machina] attached:', shell.mode, JSON.stringify(desktop.describe(win)));
}

function place() {
  if (!win || win.isDestroyed()) return;
  const display = targetDisplay();
  if (WINDOWED) return;
  if (!shell) return;
  desktop.place(win, shell, physicalBounds(display));
  desktop.restack(win, shell);
}

// Windows reports a display change before Explorer has moved its desktop windows, and place() reads
// their position. So: place after a short settle, then again later; the watchdog keeps checking.
let placeTimers = [];
function displaysChanged() {
  placeTimers.forEach(clearTimeout);
  placeTimers = [300, 1500, 4000].map((ms) => setTimeout(place, ms));
}

let repairs = 0; // how often the watchdog had to step in (the log names the first few)
let embeddedAt = 0;
let misplaced = ''; // the position a repair could not change
function watchDesktop() {
  if (!win || win.isDestroyed() || WINDOWED) return;
  const now = settings.whenCovered !== 'keep' && !process.env.MACHINA_NOPAUSE && desktop.isMonitorCovered(physicalBounds(targetDisplay()));
  if (now !== covered) {
    covered = now;
    console.log(`[machina] desktop ${covered ? `covered by a maximized/fullscreen app, ${settings.whenCovered === 'slow' ? 'slowing down' : 'pausing'}` : 'visible, resuming'}`);
    syncState();
  }
  // Still where it belongs? Explorer restarting, the desktop being rebuilt after sign-in and display
  // changes it applies late all leave the wallpaper detached, misplaced or above the icons.
  if (!shell) return;
  const phys = physicalBounds(targetDisplay());
  const state = desktop.check(win, shell, phys);
  if (state === 'attach') {
    // Not more than once in a few seconds: re-parenting a window every second would flicker.
    if (Date.now() - embeddedAt < 5000) return;
    if (repairs++ < 10) console.log('[machina] the desktop layer changed, attaching again');
    shell = null;
    embed();
  } else if (state === 'place') {
    // Where it is now; if putting it back did not help last time, Windows (or another wallpaper
    // program) wants it there, and insisting every second would only make the two fight.
    const found = JSON.stringify([phys, desktop.describe(win).rect]);
    if (found === misplaced) return;
    if (repairs++ < 10) console.log('[machina] the wallpaper was out of place, moving it back');
    place();
    misplaced = desktop.check(win, shell, phys) === 'place' ? JSON.stringify([phys, desktop.describe(win).rect]) : '';
  }
}

// Clicks on the desktop (clicks.js). Only an embedded wallpaper has a desktop in front of it.
const clicks = desktop && !WINDOWED ? new ClickWatcher({
  button: desktop.mouseButton, cursor: desktop.cursor, hit: desktop.windowAt, rect: () => physicalBounds(targetDisplay()),
}) : null;

function setOnBattery(value) {
  if (value === onBattery) return;
  onBattery = value;
  console.log(`[machina] power: ${value ? 'on battery' : 'plugged in'}`);
  broadcast('power', { onBattery });
  syncState();
  refreshUi();
}

function startWatchers() {
  // Cursor → head tracking, and clicks on the desktop. The wallpaper never receives mouse input,
  // so poll.
  let last = '';
  setInterval(() => {
    if (!win || win.isDestroyed()) return;
    // The button is looked at on every poll, also while paused: a press made then must not be
    // taken for a new one when the wallpaper is back.
    const click = clicks && settings.clickRipples ? clicks.poll() : null;
    if (hidden()) return;
    if (click) broadcast('click', click);
    if (!settings.followMouse) return;
    const p = screen.getCursorScreenPoint();
    const b = WINDOWED ? win.getContentBounds() : targetDisplay().bounds;
    const nx = ((p.x - b.x) / b.width) * 2 - 1;
    const ny = ((p.y - b.y) / b.height) * 2 - 1;
    const key = `${nx.toFixed(3)},${ny.toFixed(3)}`;
    if (key !== last) {
      last = key;
      broadcast('cursor', { x: nx, y: ny });
    }
  }, 33);

  // Once a second: stop rendering while a maximized / fullscreen app hides the desktop, re-attach
  // if Explorer reset, and move the playlist on when its time has come.
  watchdog = setInterval(() => {
    watchDesktop();
    rotate();
  }, 1000);
  setInterval(checkPage, PING_MS);

  // The taskbar moving or a new refresh rate changes what the page was told about its display.
  const displaysMoved = () => {
    displaysChanged();
    broadcast('settings', rendererSettings());
    refreshUi();
  };
  screen.on('display-metrics-changed', displaysMoved);
  screen.on('display-added', displaysMoved);
  screen.on('display-removed', displaysMoved);
  const setAway = (which, value) => {
    if (which === 'locked') sessionLocked = value;
    else suspended = value;
    syncState();
  };
  setOnBattery(powerMonitor.isOnBatteryPower());
  syncState(); // a wallpaper that starts paused says so in the log
  powerMonitor.on('on-battery', () => setOnBattery(true));
  powerMonitor.on('on-ac', () => setOnBattery(false));
  powerMonitor.on('lock-screen', () => setAway('locked', true));
  powerMonitor.on('unlock-screen', () => setAway('locked', false));
  powerMonitor.on('suspend', () => setAway('suspended', true));
  powerMonitor.on('resume', () => {
    setAway('suspended', false);
    resetPing();
    // Waking up often brings back what was missing before (an audio device, a scanner letting go).
    if (loopback) loopback.retry();
  });
}

// ---------------------------------------------------------------- system audio

let loopback = null;
// What the wallpaper page was last told to listen to (it chooses once, when it loads).
let toldNative = null;

// True while the page should take its audio from the helper (see loopback.js); false sends it to
// Chromium's own capture.
const nativeAudio = () => !!(loopback && loopback.usable);

function startNativeLoopback() {
  if (process.platform !== 'win32' || DEMO) return;
  // MACHINA_HELPER (runs from the source folder only) swaps the helper, to try what happens when
  // it is missing or blocked.
  const exe = (!app.isPackaged && process.env.MACHINA_HELPER) || helperPath(ROOT, app.isPackaged);
  loopback = new Loopback(exe, (rate, samples) => {
    // A wallpaper nobody sees needs no audio, unless the settings window is showing its meters.
    if (hidden() && !telemetry) return;
    broadcast('pcm', { rate, samples });
  }, { onUsable: audioSourceChanged });
  loopback.start();
}

// The track the PC is playing, for the HUD (nowplaying.js). The helper runs only while there is a
// HUD to show it on and the setting for it is on.
let nowPlaying = null;

function startNowPlaying() {
  if (process.platform !== 'win32') return;
  // MACHINA_NOWPLAYING (runs from the source folder only) swaps the helper, like MACHINA_HELPER.
  const exe = (!app.isPackaged && process.env.MACHINA_NOWPLAYING) || nowPlayingPath(ROOT, app.isPackaged);
  nowPlaying = new NowPlaying(exe, (track) => broadcast('now-playing', track));
  syncNowPlaying();
}

function syncNowPlaying() {
  if (nowPlaying) nowPlaying.set(settings.nowPlaying && settings.hudStyle !== 'off');
}

function audioSourceChanged(usable) {
  console.log(`[machina] audio: ${usable ? 'listening through the helper' : 'listening through Chromium'}`);
  // The page picks its source when it loads, so load it again if it was told otherwise.
  if (toldNative !== null && toldNative !== usable) reloadWallpaper('the audio source changed');
  refreshUi();
}

const fromApp = (url) => String(url || '').startsWith('machina://app');

// The one thing a page may ask for: the wallpaper's own main frame capturing what the speakers play
// (getDisplayMedia with no camera or microphone).
const isDisplayCapture = (permission, mediaTypes) => (permission === 'media' || permission === 'display-capture') && !(mediaTypes || []).length;

function enableLoopbackCapture() {
  // getDisplayMedia() in the renderer resolves to the primary screen plus WASAPI loopback audio,
  // i.e. everything the speakers play. No picker, no prompt. Only Machina's own pages get it, never a
  // web wallpaper's frame, and only while the helper is not doing the listening.
  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    if (!fromApp(request.securityOrigin) || !wallpaperFrame(request.frame) || nativeAudio()) return callback({});
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
      callback({ video: sources[0], audio: 'loopback' });
    } catch (err) {
      console.error('[machina] display media failed:', err.message);
      callback({});
    }
  });
  // getDisplayMedia asks for "media" with no device types; the camera and microphone ask for
  // "video"/"audio" and are always refused (Machina never uses them).
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb, details) =>
    cb(isDisplayCapture(permission, details.mediaTypes)
      && fromApp(details.requestingUrl) && !!win && wc === win.webContents && details.isMainFrame !== false));
}

// Wallpapers people add run offline: no request leaves the machine, no window opens, no page navigates
// away, and only machina-web:// frames (sandboxed web wallpapers) may load inside a page.
function lockDown() {
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*', 'ftp://*/*'] }, (_d, cb) => cb({ cancel: true }));
  // Everything else that could open a socket (WebRTC relays over TCP, host lookups) goes to a proxy
  // that isn't there. machina:// pages are served in-process and don't use it.
  session.defaultSession.setProxy({ proxyRules: 'socks5://127.0.0.1:9', proxyBypassRules: '<-loopback>' }).catch((err) => console.error('[machina] proxy:', err.message));
  // Chromium also asks "may this page…?" without a prompt (device lists, clipboard, sensors, fonts,
  // screen details…). Nothing in Machina needs any of it, so the answer is no for every page; the
  // only yes is the wallpaper's display capture, and devices (USB, HID, serial) are never handed out.
  const refused = new Set();
  session.defaultSession.setPermissionCheckHandler((wc, permission, origin, details) => {
    const ok = isDisplayCapture(permission, details.mediaType && details.mediaType !== 'unknown' ? [details.mediaType] : [])
      && fromApp(origin) && !!win && wc === win.webContents && details.isMainFrame !== false;
    const what = `${permission}${details.mediaType ? ` (${details.mediaType})` : ''}`;
    if (!ok && process.env.MACHINA_DEBUG && !refused.has(what)) {
      refused.add(what);
      console.log(`[machina] permission "${what}" refused for ${origin}`);
    }
    return ok;
  });
  session.defaultSession.setDevicePermissionHandler(() => false);
  app.on('web-contents-created', (_e, contents) => {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-attach-webview', (e) => e.preventDefault());
    contents.on('will-frame-navigate', (e) => {
      // A window stays on its own pages: the settings window can't turn into a wallpaper page (which
      // runs added code) and keep the settings bridge.
      const home = settingsWin && !settingsWin.isDestroyed() && contents === settingsWin.webContents ? appUrl('src/settings/') : appUrl('src/');
      const ok = e.isMainFrame ? e.url.startsWith(home) || e.url.startsWith('devtools://') : /^(machina-web:|about:(blank|srcdoc))/.test(e.url);
      if (!ok) e.preventDefault();
    });
    contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
  });
}

// ---------------------------------------------------------------- tray

// The menu itself is described in tray-menu.js; this hands it the state and what its items do.
function rebuildTray() {
  if (!tray) return;
  const meta = currentScene();
  const reason = pausedReason();
  tray.setToolTip(trayTooltip(meta.name, reason));
  tray.setContextMenu(Menu.buildFromTemplate(trayTemplate({
    sceneName: meta.name,
    sceneId: meta.id,
    version: app.getVersion(),
    reason,
    startup: startupOn(),
    scenes: [...scenes.values()].filter(usable).map((m) => ({ id: m.id, name: m.name, favorite: settings.favorites.includes(m.id) })),
    favorite: settings.favorites.includes(meta.id),
    palettes: palettes.customizable(meta) ? paletteList(meta).map((p) => ({ id: p.id, name: p.name || p.id })) : null,
    paletteId: currentPalette(meta).id,
    settings,
    hotkeys: Object.fromEntries(hotkeys.active),
  }, {
    openSettings: (view) => openSettings({ view }),
    set: applySetting,
    step: nextScene,
    scene: chooseScene,
    palette: (id) => setPalette(meta.id, id),
    favorite: () => toggleFavorite(),
    addWallpaper: () => pickAndImport('files'),
    rescan: () => { scanScenes(); refreshUi(); },
    startup: setStartup,
    picture: savePicture,
    diagnostics: copyDiagnostics,
    reload: userReload,
    quit: () => app.quit(),
  })));
}

// ---------------------------------------------------------------- hotkeys

// Global key combinations for Next, Previous, Pause and Settings (hotkeys.js). None by default: a
// combination that works everywhere is also taken away from every other program.
const hotkeys = new Hotkeys({
  register: (accelerator, fn) => globalShortcut.register(accelerator, fn),
  unregister: (accelerator) => globalShortcut.unregister(accelerator),
});

function applyHotkeys() {
  if (SNAPSHOT || !app.isReady()) return;
  const errors = hotkeys.apply(settings.hotkeys, {
    next: () => nextScene(1),
    previous: () => nextScene(-1),
    pause: () => applySetting('paused', !settings.paused),
    settings: () => openSettings(),
  });
  if (hotkeys.active.size) console.log(`[machina] hotkeys: ${[...hotkeys.active].map(([action, keys]) => `${action}=${keys}`).join(', ')}`);
  for (const [action, why] of Object.entries(errors)) console.error(`[machina] hotkey for "${action}" (${settings.hotkeys[action]}) is not in use: ${why}`);
  refreshUi();
}

// ---------------------------------------------------------------- a picture of the wallpaper

// A short word about something asked for from the tray, a hotkey or a shortcut: in the settings
// window when it is open, else as a Windows notification. Never a dialog in the way.
function notify(message, kind = 'ok') {
  if (settingsWin && !settingsWin.isDestroyed()) return toast(message, kind);
  console.log(`[machina] ${message}`);
  if (!tray || tray.isDestroyed()) return undefined;
  try {
    tray.displayBalloon({ title: 'Machina', content: message, icon: APP_ICON, iconType: 'custom', noSound: true, respectQuietTime: true });
  } catch (err) {
    console.error('[machina] notification:', err.message);
  }
  return undefined;
}

// When the page finished loading and when its scene said it had started (0: not yet).
let pageLoadedAt = 0;
let sceneReadyAt = 0;
const FADE_IN_MS = 2500;

// "Save a picture": the frame on the desktop right now, as a PNG in Pictures\Machina, shown in
// Explorer.
async function savePicture() {
  const reason = pausedReason();
  // The page says "started:" when its scene is built; one that never says so is taken to be ready
  // a while after it loaded.
  const readyAt = sceneReadyAt || (pageLoadedAt && pageLoadedAt + 10000);
  if (!win || win.isDestroyed() || !readyAt || readyAt > Date.now() || reason) {
    notify(reason ? `The wallpaper is paused (${PAUSE_LABELS[reason]}), so there is no fresh picture to save. Try again when it is moving.`
      : 'The wallpaper is still loading. Try again in a moment.', 'info');
    return false;
  }
  try {
    // A scene fades in from black when it starts; a picture taken right then would be dark.
    const fading = readyAt + FADE_IN_MS - Date.now();
    if (fading > 0) await new Promise((resolve) => setTimeout(resolve, fading));
    if (!win || win.isDestroyed()) throw new Error('the wallpaper went away');
    const image = await win.webContents.capturePage();
    if (image.isEmpty()) throw new Error('the picture came back empty');
    const dir = path.join(app.getPath('pictures'), 'Machina');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, pictureName(currentScene().id));
    fs.writeFileSync(file, image.toPNG());
    console.log(`[machina] picture saved: ${JSON.stringify(image.getSize())}`);
    notify(`Saved ${path.basename(file)} to your Pictures folder (Machina).`, 'ok');
    electronShell.showItemInFolder(file);
    return true;
  } catch (err) {
    console.error('[machina] save a picture:', err);
    notify(`Couldn't save the picture: ${reasonOf(err)}.`, 'error');
    return false;
  }
}

// The tray menu and the settings window follow every change. A run of changes (a dragged slider)
// is answered once: rebuilding the native menu reads the registry and is not free.
let uiTimer = null;
function refreshUi() {
  if (uiTimer) return;
  uiTimer = setTimeout(() => {
    uiTimer = null;
    rebuildTray();
    notifySettingsWindow();
  }, 80);
}

// The sign-in entry passes --autostart, so Windows starting Machina never opens the settings window.
// Unpackaged runs go through electron.exe and need the app folder as an argument; both paths can
// contain spaces, so they are quoted.
function loginItemOptions() {
  return app.isPackaged ? { args: ['--autostart'] } : { path: `"${process.execPath}"`, args: [`"${ROOT}"`, '--autostart'] };
}

// On when Windows will start Machina at sign-in: the entry exists and Startup apps has it switched on.
function startupOn() {
  const login = app.getLoginItemSettings(loginItemOptions());
  return login.openAtLogin && login.executableWillLaunchAtLogin;
}

// Entries written before --autostart existed start plain Machina.exe. Rewrite them in place and keep
// whether Windows has the entry switched on (Settings → Apps → Startup, Task Manager).
function upgradeLoginItem() {
  if (!app.isPackaged || process.platform !== 'win32') return;
  const old = app.getLoginItemSettings();
  if (!old.openAtLogin) return;
  app.setLoginItemSettings({ ...loginItemOptions(), openAtLogin: true, enabled: old.executableWillLaunchAtLogin });
}

function createTray() {
  const icon = nativeImage.createFromPath(APP_ICON);
  tray = new Tray(process.platform === 'win32' ? icon : icon.resize({ width: 16, height: 16 }));
  tray.on('click', () => openSettings());
  rebuildTray();
}

// ---------------------------------------------------------------- settings window

// A regular window with every option of the tray menu (and a few more), for people who prefer a
// GUI. It talks to this process over the settings:* channels and follows changes made elsewhere.
let settingsWin = null;
const SETTINGS_SIZE = { width: 1080, height: 760, minWidth: 780, minHeight: 560 };

// True while the settings window is open and on screen: the wallpaper page then reports what it
// hears about ten times a second ('telemetry'), which goes on to the window's meters.
let telemetry = false;
function syncTelemetry() {
  const on = !!settingsWin && !settingsWin.isDestroyed() && !SNAPSHOT && settingsWin.isVisible() && !settingsWin.isMinimized();
  if (on === telemetry) return;
  telemetry = on;
  broadcast('settings', rendererSettings());
}

// Colours tried in the editor go back to the saved ones when the editor is gone.
function endPreview() {
  if (!previewPalette) return;
  previewPalette = null;
  broadcast('settings', rendererSettings());
}

// Where the window is and how big, so it opens there the next time: as a normal window (a
// maximized or minimized one keeps the place it had before). The rectangle of its content is the
// one that reads back as it was set; the window's own comes back a pixel or two larger on scaled
// displays and would grow with every visit.
function rememberWindow() {
  if (!settingsWin || settingsWin.isDestroyed() || SNAPSHOT) return;
  const maximized = settingsWin.isMaximized();
  const normal = !maximized && !settingsWin.isMinimized() && !settingsWin.isFullScreen();
  const next = { ...settings.window, bounds: normal ? settingsWin.getContentBounds() : settings.window.bounds, maximized };
  if (JSON.stringify(next) === JSON.stringify(settings.window)) return;
  settings.window = next;
  saveSettings();
}

// view: the part of the window to open on ("--settings=about", a tray item); without one the
// window opens where it was left. snapshot: capture it for scripts/snapshot.js instead of showing
// it. Both are checked, because tray and menu handlers pass event objects as their first argument.
function openSettings({ view = '', snapshot = false } = {}) {
  snapshot = snapshot === true;
  view = isView(view) ? view : '';
  if (settingsWin && !settingsWin.isDestroyed()) {
    if (settingsWin.isMinimized()) settingsWin.restore();
    settingsWin.show();
    settingsWin.focus();
    if (view && !settingsWin.webContents.isLoading()) settingsWin.webContents.send('settings:view', view);
    return;
  }
  // The place it was left in, if a display still shows it; a snapshot gets the size it asks for.
  const [width, height] = snapshot ? sizeFlag(`${SETTINGS_SIZE.width}x${SETTINGS_SIZE.height}`) : [SETTINGS_SIZE.width, SETTINGS_SIZE.height];
  const placed = snapshot ? null : fitBounds(settings.window.bounds, screen.getAllDisplays().map((d) => d.workArea), SETTINGS_SIZE);
  settingsWin = new BrowserWindow({
    width,
    height,
    ...placed,
    minWidth: snapshot ? undefined : SETTINGS_SIZE.minWidth,
    minHeight: snapshot ? undefined : SETTINGS_SIZE.minHeight,
    useContentSize: true,
    enableLargerThanScreen: snapshot,
    show: false,
    title: 'Machina Settings',
    backgroundColor: '#07080f',
    icon: APP_ICON,
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#07080f', symbolColor: '#c9d1f5', height: 44 },
    webPreferences: {
      preload: path.join(__dirname, 'settings-preload.js'),
      offscreen: snapshot, // --snapshot=… --settings captures this window instead of the wallpaper
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  settingsWin.setMenu(null);
  if (placed) settingsWin.setContentBounds(placed); // exactly where it was (see rememberWindow)
  settingsWin.webContents.on('console-message', (event) => {
    if (event.level === 'error' || process.env.MACHINA_DEBUG) console.log(`[settings:${event.level}] ${event.message}`);
  });
  settingsWin.webContents.on('render-process-gone', (_e, details) => {
    console.error(`[machina] settings window gone: ${details.reason}`);
    if (settingsWin && !settingsWin.isDestroyed()) settingsWin.destroy();
  });
  // The page reads its first view from the address: "#<view>", and in a snapshot run
  // "#<view>/<state>", where --ui=<state> names a state of the interface to show (an open menu, a
  // dialog) that the page knows how to put itself in.
  const ui = snapshot && flagValue('ui') ? `/${encodeURIComponent(flagValue('ui'))}` : '';
  settingsWin.loadURL(appUrl(`src/settings/index.html#${snapshot ? flagValue('view') || '' : view || settings.window.view}${ui}`));
  if (snapshot) {
    settingsWin.webContents.once('did-finish-load', () => setTimeout(async () => {
      const shot = await settingsWin.webContents.capturePage();
      // On a scaled display the window comes out a pixel larger than asked for; the picture has
      // the size that was asked for.
      const got = shot.getSize();
      const image = got.width > width || got.height > height ? shot.crop({ x: 0, y: 0, width: Math.min(got.width, width), height: Math.min(got.height, height) }) : shot;
      fs.writeFileSync(path.resolve(SNAPSHOT), /\.jpe?g$/i.test(SNAPSHOT) ? image.toJPEG(88) : image.toPNG());
      console.log(`[machina] settings snapshot saved: ${path.resolve(SNAPSHOT)} ${JSON.stringify(image.getSize())}`);
      quitting = true;
      app.quit();
    }, 1500));
    return;
  }
  settingsWin.once('ready-to-show', () => {
    if (!settingsWin) return;
    if (settings.window.maximized) settingsWin.maximize();
    settingsWin.show();
  });
  settingsWin.webContents.on('did-finish-load', () => {
    for (const t of pendingToasts.splice(0)) settingsWin.webContents.send('settings:toast', t);
  });
  for (const event of ['show', 'hide', 'minimize', 'restore']) settingsWin.on(event, syncTelemetry);
  for (const event of ['resized', 'moved', 'maximize', 'unmaximize', 'close']) settingsWin.on(event, rememberWindow);
  settingsWin.on('hide', endPreview);
  settingsWin.on('closed', () => {
    settingsWin = null;
    syncTelemetry();
    endPreview();
  });
}

// The first-run welcome is shown once, in the session that first opens the settings window, until
// the page says it is done ('welcome-done').
let welcome = false;

function settingsState() {
  const meta = currentScene();
  const primary = screen.getPrimaryDisplay().id;
  return {
    settings,
    scene: meta.id,
    palette: currentPalette(meta).id,
    scenes: [...scenes.values()].map((m) => ({
      id: m.id,
      name: m.name,
      description: m.description || '',
      type: m.type,
      added: !!m.library,
      live: !!m.live,
      author: m.author || '',
      broken: m.broken || '',
      failed: failedScenes.get(m.id) || '',
      favorite: settings.favorites.includes(m.id),
      // The palette chosen for this scene, and all it can wear: its own, then the custom ones.
      palette: usable(m) ? currentPalette(m).id : '',
      palettes: [
        ...m.palettes.map((p) => ({ id: p.id, name: p.name || p.id, primary: p.primary, secondary: p.secondary, accent: p.accent })),
        ...customsOf(m).map((p) => ({ ...p, custom: true })),
      ],
      customizable: palettes.customizable(m),
      // Previews of added wallpapers can change; the stamp makes the window fetch the new one.
      thumb: (m.library ? m.thumb : fs.existsSync(path.join(SCENES_DIR, m.id, 'thumb.jpg')))
        ? appUrl(`src/renderer/scenes/${encodeURIComponent(m.id)}/thumb.jpg${m.library ? `?v=${thumbStamp(m)}` : ''}`) : '',
      // Built-in scenes may ship a picture per palette and a short loop (see scenePreviews).
      thumbs: m.thumbs || {},
      frames: m.frames || [],
      options: m.library ? optionsFor(m.id) : null,
      properties: m.type === 'web' ? m.properties || null : null,
      hasBackground: m.type === 'portrait' ? !!(m.layers && m.layers.background) : undefined,
    })),
    importing,
    startup: startupOn(),
    audio: { native: nativeAudio(), status: loopback ? loopback.state : 'off', label: nativeAudio() ? 'system audio' : 'browser capture' },
    audioHelper: audioHelperState(),
    // What Machina changed by itself for this session (a lighter quality after crashes).
    overrides,
    version: app.getVersion(),
    welcome,
    whatsNew: !welcome && settings.lastSeenVersion !== app.getVersion(),
    // '' while the wallpaper is live, else why it stands still (a key of status.js PAUSE_LABELS).
    pausedReason: pausedReason(),
    onBattery,
    // Hotkeys that could not be registered: { action: 'invalid' | 'duplicate' | 'taken' }.
    hotkeyErrors: hotkeys.errors,
    // Seconds until the rotation moves on, or null when it is not running on a timer.
    rotateIn: settings.rotate.mode === 'interval' ? rotation.remaining(rotateSeconds()) : null,
    maxCustomPalettes: palettes.MAX_CUSTOM,
    // What this PC can do; a setting whose feature is missing is best left out of the window.
    features: { nowPlaying: !!nowPlaying && nowPlaying.available && nowPlaying.state !== 'failed', clicks: !!clicks },
    displays: screen.getAllDisplays().map((d, i) => ({
      id: d.id, label: d.label || `Display ${i + 1}`, bounds: physicalBounds(d), scale: d.scaleFactor, hz: Math.round(d.displayFrequency), primary: d.id === primary,
    })),
  };
}

// The audio helper for the settings window and the diagnostics: no paths.
function audioHelperState() {
  if (!loopback) return { state: 'off', usable: false, format: '', problem: '' };
  return { state: loopback.state, usable: loopback.usable, format: loopback.format, problem: loopback.state === 'running' ? '' : loopback.lastError };
}

function thumbStamp(meta) {
  try {
    return Math.round(fs.statSync(path.join(meta.dir, 'thumb.jpg')).mtimeMs);
  } catch {
    return 0;
  }
}

function notifySettingsWindow() {
  if (!settingsWin || settingsWin.isDestroyed() || settingsWin.webContents.isLoading()) return;
  settingsWin.webContents.send('settings:state', settingsState());
}

function setStartup(on) {
  app.setLoginItemSettings({ ...loginItemOptions(), openAtLogin: !!on });
  rebuildTray();
  notifySettingsWindow();
}

// shell.openPath answers with an error text instead of failing; nothing may fail silently behind a
// button.
async function openPath(target, what) {
  const problem = await electronShell.openPath(target);
  if (!problem) return true;
  console.error(`[machina] could not open ${target}: ${problem}`);
  toast(`Couldn't open ${what}: ${problem}`, 'error');
  return false;
}

// The creator guide as web pages in the user's browser (see guide.js); the Markdown files it is
// made from have no program to open them on a stock PC.
async function openGuide() {
  try {
    const page = buildGuide({
      docsDir: path.join(app.isPackaged ? process.resourcesPath : ROOT, 'docs'),
      outDir: path.join(app.getPath('userData'), 'guide'),
      logo: fs.readFileSync(path.join(ROOT, 'assets', 'logo.svg'), 'utf8'),
      version: app.getVersion(),
    });
    await openPath(page, 'the creator guide');
  } catch (err) {
    console.error('[machina] creator guide:', err);
    toast(`Couldn't open the creator guide: ${reasonOf(err)}.`, 'error');
  }
}

// ---------------------------------------------------------------- diagnostics

// What the diagnostics report is made from (see diagnostics.js): this PC, the wallpaper, the audio,
// the settings and the end of the log. Nothing here names files of the user.
async function collectFacts() {
  // CPU use is measured between two readings; this is the first, the second follows the GPU report.
  app.getAppMetrics();
  const measured = new Promise((resolve) => setTimeout(resolve, 1000));
  let gpu = null;
  try {
    // The full report names the renderer (the GPU and driver in use) but can take a moment.
    gpu = await Promise.race([app.getGPUInfo('complete'), new Promise((resolve) => setTimeout(resolve, 4000, null))]);
    if (!gpu) gpu = await app.getGPUInfo('basic');
  } catch (err) {
    console.error('[machina] GPU info:', err.message);
  }
  await measured;
  const hex = (n) => `0x${Number(n || 0).toString(16).padStart(4, '0')}`;
  const meta = currentScene();
  const primary = screen.getPrimaryDisplay().id;
  return {
    app: {
      version: app.getVersion(), packaged: app.isPackaged, electron: process.versions.electron, chrome: process.versions.chrome,
      node: process.versions.node, uptime: process.uptime(), autostart: AUTOSTART, startup: startupOn(),
    },
    system: {
      version: os.version(), release: os.release(), arch: os.arch(),
      memoryGb: Math.round(os.totalmem() / 1024 ** 3), cpu: `${(os.cpus()[0] || {}).model || 'unknown CPU'} (${os.cpus().length} threads)`,
    },
    displays: screen.getAllDisplays().map((d) => ({
      primary: d.id === primary, bounds: screen.dipToScreenRect(null, d.bounds), workArea: screen.dipToScreenRect(null, d.workArea),
      scale: d.scaleFactor, hz: Math.round(d.displayFrequency), rotation: d.rotation, internal: d.internal,
    })),
    gpu: {
      devices: ((gpu && gpu.gpuDevice) || []).map((d) => ({
        active: !!d.active,
        name: `${[d.vendorString, d.deviceString].filter(Boolean).join(' ') || `vendor ${hex(d.vendorId)} device ${hex(d.deviceId)}`}${d.driverVersion ? `, driver ${d.driverVersion}` : ''}`,
      })),
      renderer: gpu && gpu.auxAttributes && gpu.auxAttributes.glRenderer,
      features: app.getGPUFeatureStatus(),
    },
    wallpaper: {
      scene: meta.id, type: meta.type, palette: currentPalette(meta).id,
      window: WINDOWED ? 'a normal window' : shell && win && !win.isDestroyed()
        ? `behind the icons (${shell.mode} layout), ${JSON.stringify(desktop.describe(win).rect)}` : 'not attached to the desktop',
      state: [settings.paused && 'paused', covered && `covered by a fullscreen app (rule: ${settings.whenCovered})`, sessionLocked && 'session locked', suspended && 'PC asleep',
        onBattery && `on battery (rule: ${settings.onBattery})`].filter(Boolean).join(', ') || 'showing',
      failed: [...failedScenes].map(([id, why]) => `${id}: ${why}`),
      crashes: pageRestarts,
      status: pageStatus,
    },
    audio: {
      source: DEMO ? 'demo signal' : nativeAudio() ? 'system audio helper' : 'Chromium capture',
      helper: loopback ? loopback.state : 'not used', format: loopback && loopback.format, lastError: loopback && loopback.lastError,
    },
    scenes: {
      builtin: [...scenes.values()].filter((m) => !m.library).map((m) => m.id),
      added: [...scenes.values()].filter((m) => m.library).map((m) => `${m.id} (${m.live ? 'live ' : ''}${m.type})`),
    },
    processes: app.getAppMetrics().map((p) => ({
      type: p.type === 'Tab' ? 'page' : p.type.toLowerCase(), cpu: p.cpu.percentCPUUsage.toFixed(1), memoryMb: Math.round(p.memory.workingSetSize / 1024),
    })),
    settings: { ...settings, ...overrides },
    log: log.tail(200),
  };
}

// "Copy diagnostics": the report on the clipboard, ready to paste into a message to support.
async function copyDiagnostics() {
  try {
    clipboard.writeText(buildReport(await collectFacts()));
    toast('Diagnostics copied. Paste them into your message to support.', 'ok');
  } catch (err) {
    console.error('[machina] diagnostics:', err);
    toast(`Couldn't collect the diagnostics: ${reasonOf(err)}.`, 'error');
  }
}

// ---------------------------------------------------------------- settings window channels

// Only the settings window's own page may use the settings:* channels. The wallpaper page shares
// the app's origin and runs code from added scenes, so the channel names alone are no protection.
function fromSettings(e) {
  if (!settingsWin || settingsWin.isDestroyed() || e.sender !== settingsWin.webContents) return false;
  const frame = e.senderFrame;
  const main = e.sender.mainFrame;
  return !!frame && frame.processId === main.processId && frame.routingId === main.routingId && String(frame.url).startsWith(appUrl('src/settings/'));
}

function handleSettings(channel, fn) {
  ipcMain.handle(channel, (e, ...rest) => {
    if (!fromSettings(e)) {
      console.error(`[machina] ${channel} refused: not sent by the settings window`);
      throw new Error('not allowed');
    }
    return fn(e, ...rest);
  });
}

handleSettings('settings:state', () => settingsState());
handleSettings('settings:set', (_e, key, value) => {
  applySetting(key, value);
  return settingsState();
});
// What the settings window's buttons do. Each returns when it is done; `arg` is used by
// 'toggle-favorite' (a scene id; the showing scene without one).
const ACTIONS = {
  reload: () => userReload(),
  rescan: () => { scanScenes(); rebuildTray(); },
  folder: () => openPath(path.dirname(settingsFile()), 'the settings folder'),
  library: () => { fs.mkdirSync(LIBRARY_DIR, { recursive: true }); return openPath(LIBRARY_DIR, 'the wallpaper library'); },
  logs: () => { log.flush(); fs.mkdirSync(LOG_DIR, { recursive: true }); return openPath(LOG_DIR, 'the log folder'); },
  diagnostics: () => copyDiagnostics(),
  guide: () => openGuide(),
  next: () => nextScene(1),
  previous: () => nextScene(-1),
  random: () => nextScene('random'),
  'toggle-favorite': (id) => toggleFavorite(typeof id === 'string' ? id : undefined),
  'save-picture': () => savePicture(),
  'reset-settings': () => resetAllSettings(),
  'export-settings': () => exportSettingsFile(),
  'import-settings': () => importSettingsFile(),
  'welcome-done': () => { welcome = false; },
  'whats-new-seen': () => { settings.lastSeenVersion = app.getVersion(); saveSettings(); },
  quit: () => confirmQuit(),
};

handleSettings('settings:action', async (_e, name, arg) => {
  if (Object.hasOwn(ACTIONS, name)) await ACTIONS[name](arg);
  return settingsState();
});

// The view the window is on, so it opens there the next time.
handleSettings('settings:view', (_e, view) => {
  if (isView(view) && view !== settings.window.view) {
    settings.window = { ...settings.window, view };
    saveSettings();
  }
});

// Texts the window can show, by name: a fixed list, never a path from the page.
const DOCS = {
  licenses: () => (app.isPackaged ? path.join(path.dirname(process.execPath), 'THIRD-PARTY-NOTICES.txt') : path.join(ROOT, 'build', 'THIRD-PARTY-NOTICES.txt')),
};
handleSettings('settings:doc', (_e, name) => {
  if (!Object.hasOwn(DOCS, name)) return null;
  try {
    return fs.readFileSync(DOCS[name](), 'utf8').slice(0, 2e6);
  } catch (err) {
    console.error(`[machina] could not read "${name}": ${err.message}`);
    return null;
  }
});

// Custom palettes (palettes.js): save one (new without an id, else replacing it) and wear it,
// delete one, or show colours on the desktop while they are being chosen without saving anything.
handleSettings('settings:palette-save', (_e, sceneId, draft) => {
  const meta = scenes.get(sceneId);
  const saved = usable(meta) ? palettes.save(meta, customsOf(meta), draft) : null;
  if (saved) {
    settings.customPalettes = { ...settings.customPalettes, [meta.id]: saved.list };
    setPalette(meta.id, saved.id);
  }
  return settingsState();
});
handleSettings('settings:palette-delete', (_e, sceneId, id) => {
  const meta = scenes.get(sceneId);
  const list = meta ? customsOf(meta) : [];
  if (list.some((p) => p.id === id)) {
    const { [meta.id]: _all, ...others } = settings.customPalettes;
    const kept = list.filter((p) => p.id !== id);
    previewPalette = null;
    // A scene wearing the deleted palette goes back to its default (see palettes.resolve).
    setSetting('customPalettes', kept.length ? { ...others, [meta.id]: kept } : others);
  }
  return settingsState();
});
handleSettings('settings:palette-preview', (_e, sceneId, draft) => {
  const meta = scenes.get(sceneId);
  const palette = usable(meta) && draft ? palettes.preview(meta, draft) : null;
  previewPalette = palette ? { sceneId: meta.id, palette } : null;
  if (meta && meta.id === currentScene().id) broadcast('settings', rendererSettings());
  return !!palette;
});

// "Reset all settings", asked twice because the custom colours go with them. The settings as they
// were stay in the folder as settings.before-reset.json.
async function resetAllSettings() {
  const r = await ask(dialog.showMessageBox, {
    type: 'warning', buttons: ['Reset', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true, title: 'Machina',
    message: 'Reset all settings?',
    detail: 'The scene, colors (your custom colors too), look, playlist and hotkeys go back to how Machina was installed. Wallpapers you added stay.',
  });
  if (r.response !== 0) return;
  try {
    writeFileAtomic(path.join(path.dirname(settingsFile()), 'settings.before-reset.json'), JSON.stringify(settings, null, 2));
  } catch (err) {
    console.error('[machina] could not keep the old settings:', err.message);
  }
  replaceSettings(resetSettings(settings));
  console.log('[machina] settings reset');
  toast('All settings are back to their defaults.', 'ok');
}

const SETTINGS_FILTER = [{ name: 'Machina settings', extensions: ['json'] }];

async function exportSettingsFile() {
  const r = await ask(dialog.showSaveDialog, {
    title: 'Export settings', defaultPath: path.join(app.getPath('documents'), 'machina-settings.json'), filters: SETTINGS_FILTER,
  });
  if (r.canceled || !r.filePath) return;
  try {
    writeFileAtomic(r.filePath, JSON.stringify(exportSettings(settings), null, 2));
    console.log('[machina] settings exported');
    toast(`Settings saved as ${path.basename(r.filePath)}.`, 'ok');
  } catch (err) {
    toast(`Couldn't save the settings: ${reasonOf(err)}.`, 'error');
  }
}

async function importSettingsFile() {
  const r = await ask(dialog.showOpenDialog, { title: 'Import settings', properties: ['openFile'], filters: SETTINGS_FILTER });
  if (r.canceled || !r.filePaths[0]) return;
  let result = null;
  try {
    // A settings file is a few kilobytes; anything huge is not one.
    if (fs.statSync(r.filePaths[0]).size > 2e6) throw new Error('too big');
    result = importSettings(JSON.parse(fs.readFileSync(r.filePaths[0], 'utf8').replace(/^\u{FEFF}/u, '')), settings);
  } catch (err) {
    console.error('[machina] import settings:', err.message);
  }
  if (!result) {
    toast("That file doesn't hold Machina settings.", 'error');
    return;
  }
  replaceSettings(result.settings);
  console.log(`[machina] settings imported${result.dropped.length ? ` (defaults for ${result.dropped.join(', ')})` : ''}`);
  toast(result.dropped.length ? `Settings imported. ${result.dropped.length} of them could not be used and kept their default.` : 'Settings imported.', 'ok');
}

// Quit from the settings window is one click away from many others, so it asks.
async function confirmQuit() {
  const r = await ask(dialog.showMessageBox, {
    type: 'question', buttons: ['Quit', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true, title: 'Machina',
    message: 'Quit Machina?',
    detail: 'Your normal wallpaper comes back. Start Machina again from the Start menu.',
  });
  if (r.response === 0) app.quit();
}

// Added wallpapers: pick files or a folder, drop them on the window, build a portrait, link a folder
// live, remove one, and change its options.
handleSettings('settings:import', async (_e, mode) => {
  if (mode === 'live') await pickLiveFolder();
  else await pickAndImport(mode === 'folder' ? 'folder' : 'files');
  return settingsState();
});
handleSettings('settings:import-paths', async (_e, paths) => {
  if (Array.isArray(paths)) await importPaths(paths.filter((p) => typeof p === 'string'));
  return settingsState();
});
handleSettings('settings:pick-picture', async (_e, video) => {
  const r = await dialog.showOpenDialog(settingsWin, {
    title: 'Choose a picture',
    properties: ['openFile'],
    filters: [{ name: video ? 'Pictures and videos' : 'Pictures', extensions: [...IMAGE, ...(video ? VIDEO : [])].map((e) => e.slice(1)) }],
  });
  return r.canceled ? null : r.filePaths[0];
});
handleSettings('settings:portrait', async (_e, name, files) => {
  await runImport(() => library.createPortrait(String(name || ''), files || {}));
  return settingsState();
});
handleSettings('settings:remove', async (_e, id) => {
  const m = scenes.get(id);
  if (!m || !m.library) return settingsState();
  const ok = await dialog.showMessageBox(settingsWin, {
    type: 'question', buttons: [m.live ? 'Unlink' : 'Remove', 'Cancel'], defaultId: 0, cancelId: 1, noLink: true,
    message: m.live ? `Unlink "${m.name}"?` : `Remove "${m.name}"?`,
    detail: m.live ? 'Its folder stays where it is.' : 'Its files go to the Recycle Bin.',
  });
  if (ok.response !== 0) return settingsState();
  try {
    await library.remove(id, (dir) => electronShell.trashItem(dir));
  } catch (err) {
    toast(`Couldn't remove "${m.name}": ${reasonOf(err)}.`, 'error');
  }
  // What was kept for it goes with it: its options, its custom colours, its star.
  for (const key of ['wallpaperOptions', 'customPalettes', 'palettes']) {
    const { [id]: _gone, ...rest } = settings[key] || {};
    settings[key] = rest;
  }
  settings.favorites = settings.favorites.filter((f) => f !== id);
  failedScenes.delete(id);
  scanScenes();
  if (settings.scene === id) setSetting('scene', 'machina');
  else { saveSettings(); rebuildTray(); notifySettingsWindow(); }
  return settingsState();
});
handleSettings('settings:reveal', async (_e, id) => {
  const m = scenes.get(id);
  if (m && m.library) await openPath(m.dir, `the files of "${m.name}"`);
  return settingsState();
});
handleSettings('settings:option', (_e, id, key, value) => {
  const m = scenes.get(id);
  if (m && m.library && Object.hasOwn(OPTION_RULES, key) && OPTION_RULES[key](value)) {
    const all = settings.wallpaperOptions || {};
    setSetting('wallpaperOptions', { ...all, [id]: { ...(all[id] || {}), [key]: value } });
  }
  return settingsState();
});

// ---------------------------------------------------------------- added wallpapers

let importing = 0; // imports in progress (the settings window shows it)
let pendingToasts = [];

const IMPORT_FILTERS = [
  { name: 'Wallpapers', extensions: [...ARCHIVE, ...VIDEO, ...IMAGE].map((e) => e.slice(1)) },
  { name: 'Machina packages', extensions: [...ARCHIVE].map((e) => e.slice(1)) },
  { name: 'Videos', extensions: [...VIDEO].map((e) => e.slice(1)) },
  { name: 'Pictures', extensions: [...IMAGE].map((e) => e.slice(1)) },
];

const dialogParent = () => (settingsWin && !settingsWin.isDestroyed() ? settingsWin : null);
// Dialogs sit on the settings window when it is open (the tray can ask without it).
const ask = (fn, options) => (dialogParent() ? fn(dialogParent(), options) : fn(options));

// A message in the settings window: "Added …" ('ok'), why something couldn't be done ('error'), or
// why it can't be done right now ('info'). Without the window (the tray asked), an error is a
// dialog, under `heading` when the message needs one to make sense.
// quiet: never a dialog (the message waits for the settings window).
function toast(message, kind = 'ok', { quiet = false, heading = '' } = {}) {
  if (SNAPSHOT) return console.log(`[machina] ${kind}: ${message}`);
  if (settingsWin && !settingsWin.isDestroyed() && !settingsWin.webContents.isLoading()) settingsWin.webContents.send('settings:toast', { message, kind });
  else if (!settingsWin && kind === 'error' && !quiet) dialog.showMessageBox({ type: 'error', title: 'Machina', message: heading || message, detail: heading ? message : undefined });
  else pendingToasts.push({ message, kind });
}

async function pickAndImport(mode) {
  const r = await ask(dialog.showOpenDialog, mode === 'folder'
    ? { title: 'Add a wallpaper folder', properties: ['openDirectory'] }
    : { title: 'Add wallpapers', properties: ['openFile', 'multiSelections'], filters: IMPORT_FILTERS });
  if (!r.canceled) await importPaths(r.filePaths);
}

async function pickLiveFolder() {
  const r = await ask(dialog.showOpenDialog, { title: 'Choose the wallpaper folder you are working on', properties: ['openDirectory'] });
  if (!r.canceled) await runImport(async () => library.link(r.filePaths[0]));
}

async function importPaths(paths) {
  for (const p of paths) await runImport(() => library.add(p, { confirm: confirmCode }));
}

// Code runs inside Machina, so a scene package asks before it is added.
async function confirmCode(draft) {
  const r = await ask(dialog.showMessageBox, {
    type: 'warning', buttons: ['Add it', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true, title: 'Machina',
    message: `"${draft.name}" contains code`,
    detail: `It was made by ${draft.author || 'an unknown author'} and runs inside Machina to draw the wallpaper. `
      + "Machina keeps it offline and away from your camera and microphone, but only add wallpapers from people you trust.",
  });
  return r.response === 0;
}

// Runs one import and reports it: a message in the settings window, the new wallpaper on the desktop
// right away, then its preview and colors made in the background.
async function runImport(job) {
  importing++;
  notifySettingsWindow();
  let result = null;
  try {
    result = await job();
  } catch (err) {
    if (!(err instanceof ImportError)) console.error('[machina] import failed:', err);
    // An ImportError without a message: the person said no to the "contains code" question.
    if (err.message) toast(describeError(err), 'error', { heading: "Couldn't add the wallpaper" });
  } finally {
    importing--;
  }
  scanScenes();
  if (result) {
    if (!settingsWin) openSettings();
    toast(`Added "${result.name}".`, 'ok');
    chooseScene(result.id);
    if (!result.live) makePreview(result).then(() => { scanScenes(); broadcast('settings', rendererSettings()); rebuildTray(); notifySettingsWindow(); });
  } else {
    rebuildTray();
    notifySettingsWindow();
  }
  return result;
}

// thumb.jpg and the "From the wallpaper" colors of a newly added wallpaper.
// Pictures from added wallpapers are only ever decoded in the sandboxed probe page, never in this
// process: it hands back a finished 640×360 JPEG, which is saved as it is.
async function makePreview({ id, preview }) {
  const meta = scenes.get(id);
  if (!usable(meta)) return;
  const thumb = path.join(meta.dir, 'thumb.jpg');
  const save = (dataUrl) => {
    const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl || '');
    if (m && !fs.existsSync(thumb)) fs.writeFileSync(thumb, Buffer.from(m[1], 'base64'));
  };
  try {
    const media = ['video', 'image', 'portrait'].includes(meta.type);
    if (!media && preview) save((await probe({ ...meta, type: 'image', media: preview })).thumb);
    if (media) {
      const r = await probe(meta);
      if (r.error) console.error(`[machina] preview of ${id}: ${r.error}`);
      save(r.thumb);
      if (r.colors) {
        library.update(id, {
          palettes: [{ id: 'auto', name: 'From the wallpaper', ...r.colors }, ...meta.palettes.filter((p) => p.id !== 'auto')],
          defaultPalette: 'auto',
          size: r.width && r.height ? [r.width, r.height] : undefined,
        });
      }
    } else if (!fs.existsSync(thumb)) {
      await renderThumb(meta);
    }
  } catch (err) {
    console.error(`[machina] preview of ${id} failed:`, err);
  }
}

// Opens a video, picture or portrait in a hidden page (src/probe) for its first frame and colors.
function probe(meta) {
  return new Promise((resolve) => {
    const w = new BrowserWindow({
      show: false, width: 640, height: 360,
      webPreferences: { offscreen: true, preload: path.join(__dirname, 'probe-preload.js'), sandbox: true, contextIsolation: true },
    });
    w.webContents.setAudioMuted(true); // a video is opened for its picture, never heard
    const job = { type: meta.type, media: meta.media, layers: meta.layers, base: appUrl(`src/renderer/scenes/${encodeURIComponent(meta.id)}/`) };
    const done = (result) => {
      clearTimeout(timer);
      ipcMain.removeListener('probe:done', onDone);
      if (!w.isDestroyed()) w.destroy();
      resolve(result || {});
    };
    const onDone = (e, result) => { if (e.sender === w.webContents) done(result); };
    const timer = setTimeout(() => done({ error: 'timed out' }), 20000);
    ipcMain.on('probe:done', onDone);
    w.loadURL(appUrl(`src/probe/probe.html#${encodeURIComponent(JSON.stringify(job))}`));
  });
}

// Renders a scene or web wallpaper off-screen with the demo song, like scripts/snapshot.js, and keeps
// a frame as its thumb.jpg.
const thumbJobs = new Map(); // webContents id → { meta, window, finish }
function renderThumb(meta) {
  return new Promise((resolve) => {
    const w = new BrowserWindow({
      show: false, width: 1280, height: 720, useContentSize: true,
      webPreferences: {
        offscreen: true, preload: path.join(__dirname, 'preload.js'), sandbox: true, contextIsolation: true, backgroundThrottling: false,
        additionalArguments: ['--machina-demo=1', '--machina-snapshot=1', '--machina-at=3.4', '--machina-wallpaper=0'],
      },
    });
    w.webContents.setAudioMuted(true);
    w.webContents.setFrameRate(60);
    const id = w.webContents.id;
    const finish = () => {
      clearTimeout(timer);
      thumbJobs.delete(id);
      if (!w.isDestroyed()) w.destroy();
      resolve();
    };
    const timer = setTimeout(finish, 30000);
    thumbJobs.set(id, { meta, window: w, finish });
    w.loadURL(appUrl('src/renderer/index.html#'));
  });
}

// Live folders reload the wallpaper whenever one of their files changes.
const liveWatchers = new Map(); // id → fs.FSWatcher
function watchLiveFolders() {
  if (SNAPSHOT) return;
  const live = new Map([...scenes.values()].filter((m) => m.live).map((m) => [m.id, m.dir]));
  for (const [id, w] of liveWatchers) if (live.get(id) !== w.dir) { w.close(); liveWatchers.delete(id); }
  for (const [id, dir] of live) {
    if (liveWatchers.has(id)) continue;
    let timer = null;
    try {
      const watcher = fs.watch(dir, { recursive: true }, () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          // A saved file may be the fix for what failed before: try the wallpaper again.
          failedScenes.delete(id);
          scanScenes();
          if (currentScene().id === id) reloadWallpaper();
          rebuildTray();
          notifySettingsWindow();
        }, 300);
      });
      watcher.on('error', (err) => {
        console.error(`[machina] stopped watching ${dir}:`, err.message);
        watcher.close();
        liveWatchers.delete(id);
        scanScenes();
        rebuildTray();
        notifySettingsWindow();
      });
      watcher.dir = dir;
      liveWatchers.set(id, watcher);
    } catch (err) {
      console.error(`[machina] can't watch ${dir}:`, err.message);
    }
  }
}

// Wallpapers Machina was asked to open: `--import=<path>`, or a .machina package double-clicked in
// Explorer (the installer registers the file type).
function importArgs(argv) {
  const out = [];
  for (const a of argv) {
    if (a.startsWith('--import=')) out.push(a.slice('--import='.length));
    else if (!a.startsWith('-') && ARCHIVE.has(path.extname(a).toLowerCase()) && fs.existsSync(a)) out.push(a);
  }
  return out;
}

// ---------------------------------------------------------------- lifecycle

// Thumbnail renders ask for the scene they draw; the wallpaper asks for the current one. Nobody
// else is answered: the settings describe the PC's wallpapers.
ipcMain.handle('get-settings', (e) => {
  const job = thumbJobs.get(e.sender.id);
  // A preview shows the wallpaper as it is made, not as this PC's owner has tuned it.
  if (job) {
    return {
      ...rendererSettings(job.meta), hud: false, hudStyle: 'off', followMouse: false, paused: false, covered: false, telemetry: false,
      look: DEFAULTS.look, intensity: 1, cameraMotion: 1, displayHz: 60,
    };
  }
  if (!fromWallpaper(e)) throw new Error('not allowed');
  const s = rendererSettings();
  toldNative = s.nativeAudio;
  return s;
});
// The page's own log lines (its start-up line, errors, a status line every few seconds) belong in
// the log file too, within limits: a page that reports an error on every frame is cut short, and
// the status line ("fps=… audio=…") is written when what the page hears changes and otherwise
// every few minutes instead of every few seconds, or a day of them would push everything else out
// of the file. The latest one is kept for the diagnostics. Snapshot and debug runs print everything.
const STATUS_EVERY_MS = 5 * 60000;
let pageStatus = '';
let statusLogged = { at: 0, audio: '' };
ipcMain.on('log', (e, msg) => {
  if (!fromWallpaper(e) && !thumbJobs.has(e.sender.id)) return;
  const text = String(msg).slice(0, 4000);
  const everything = !!SNAPSHOT || !!process.env.MACHINA_DEBUG;
  if (text.startsWith('started:') && fromWallpaper(e)) sceneReadyAt = Date.now();
  if (text.startsWith('fps=')) {
    pageStatus = text;
    const audio = (/ audio=(\S+)/.exec(text) || [])[1] || '';
    if (!everything && audio === statusLogged.audio && Date.now() - statusLogged.at < STATUS_EVERY_MS) return;
    statusLogged = { at: Date.now(), audio };
  }
  if (everything || log.allow('the wallpaper page')) console.log(`[renderer] ${text}`);
});
// What the page hears and how fast it draws, for the settings window's meters: passed on while that
// window is on screen, field by field (status.js), since the page runs code from added wallpapers.
ipcMain.on('telemetry', (e, data) => {
  if (!telemetry || !fromWallpaper(e) || !settingsWin || settingsWin.isDestroyed() || settingsWin.webContents.isLoading()) return;
  const report = cleanTelemetry(data);
  if (report) settingsWin.webContents.send('settings:telemetry', report);
});
ipcMain.on('scene-failed', (e, id, message) => {
  if (!fromWallpaper(e) || SNAPSHOT) return;
  // The page reloads into Machina when the settings below name another scene than it asked for.
  if (failScene(String(id), String(message).replace(/[.\s]+$/, ''))) broadcast('settings', rendererSettings());
  else if (!failedScenes.has(String(id))) console.error(`[machina] "${String(id).slice(0, 64)}" failed with nothing to fall back to: ${String(message).slice(0, 300)}`);
});
let snapshotFrame = 0; // which frame of a --frames run is being made
ipcMain.on('ready-for-snapshot', async (e) => {
  const job = thumbJobs.get(e.sender.id);
  if (job) {
    try {
      const shot = await job.window.webContents.capturePage();
      fs.writeFileSync(path.join(job.meta.dir, 'thumb.jpg'), shot.resize({ width: 640, quality: 'best' }).toJPEG(86));
    } catch (err) {
      console.error(`[machina] thumbnail of ${job.meta.id} failed:`, err.message);
    }
    job.finish();
    return;
  }
  if (!SNAPSHOT || !win || !fromWallpaper(e)) return;
  const file = path.resolve(SNAPSHOT_FRAMES > 1 ? frameFile(SNAPSHOT, snapshotFrame) : SNAPSHOT);
  // --crop=x,y,w,h (fractions of the frame) keeps one region at full resolution, e.g. the hair.
  const crop = (flagValue('crop') || '').split(',').map(Number);
  let shot = await win.webContents.capturePage();
  if (crop.length === 4 && crop.every((v) => v >= 0 && v <= 1)) {
    const { width, height } = shot.getSize();
    shot = shot.crop({ x: Math.round(crop[0] * width), y: Math.round(crop[1] * height), width: Math.round(crop[2] * width), height: Math.round(crop[3] * height) });
  }
  const { image, data } = encodeSnapshot(shot, file);
  fs.writeFileSync(file, data);
  console.log(`[machina] snapshot saved: ${file} ${JSON.stringify(image.getSize())} ${Math.round(data.length / 1024)} KB`);
  // The brightness map of every frame of a run would bury the log; its first line says enough.
  console.log(SNAPSHOT_FRAMES > 1 ? describeSnapshot(image).split('\n')[0] : describeSnapshot(image));
  if (++snapshotFrame < SNAPSHOT_FRAMES) {
    // A page holds the frame it reported, so a later moment gets a page of its own: the same scene
    // loaded again and run to that moment (snapshot runs are seeded, the frames belong together).
    const done = win;
    createWindow(SNAPSHOT_AT + snapshotFrame * SNAPSHOT_EVERY);
    done.destroy();
    return;
  }
  quitting = true;
  app.quit();
});

// Agents view their working snapshots, and every image they view is re-uploaded with each later
// model request, so only the deliverables (docs/SCENES.md section 6: files directly in
// shots/<id>/) keep full size. Working shots are scaled down, and saved as JPEG when named .jpg.
const DELIVERABLE = /^(full|mouth-open|mouth-closed|standby|palette-[a-z0-9_-]+)\.png$/;
const WORKING_WIDTH = 960;

function encodeSnapshot(image, file) {
  const deliverable = !SNAPSHOT_WIDTH && DELIVERABLE.test(path.basename(file)) && path.basename(path.dirname(path.dirname(file))) === 'shots';
  if (deliverable) return { image, data: image.toPNG() };
  const width = SNAPSHOT_WIDTH || WORKING_WIDTH;
  const small = image.getSize().width > width ? image.resize({ width, quality: 'best' }) : image;
  return { image: small, data: /\.jpe?g$/i.test(file) ? small.toJPEG(82) : small.toPNG() };
}

// Text summary of a snapshot for agents that work without viewing images: overall brightness,
// clipped (blown-out) and near-black share, average color, and a coarse brightness map whose
// characters run from darkest to brightest.
function describeSnapshot(image) {
  const COLS = 48, ROWS = 18, RAMP = ' .:-=+*#%@';
  const small = image.resize({ width: COLS * 8, quality: 'good' });
  const { width, height } = small.getSize();
  const px = small.toBitmap(); // BGRA
  const cells = new Float64Array(COLS * ROWS), counts = new Uint32Array(COLS * ROWS);
  let sum = 0, clipped = 0, black = 0, r = 0, g = 0, b = 0;
  for (let y = 0; y < height; y++) {
    const rowBase = Math.min(ROWS - 1, Math.floor((y * ROWS) / height)) * COLS;
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const l = 0.0722 * px[i] + 0.7152 * px[i + 1] + 0.2126 * px[i + 2];
      b += px[i]; g += px[i + 1]; r += px[i + 2]; sum += l;
      if (l > 245) clipped++;
      if (l < 12) black++;
      const c = rowBase + Math.min(COLS - 1, Math.floor((x * COLS) / width));
      cells[c] += l; counts[c]++;
    }
  }
  const n = width * height, pct = (v) => `${((100 * v) / n).toFixed(1)}%`;
  const lines = [`snapshot-image luma=${Math.round(sum / n)} clipped=${pct(clipped)} black=${pct(black)} avgRGB=${[r, g, b].map((v) => Math.round(v / n)).join(',')}`];
  for (let row = 0; row < ROWS; row++) {
    let s = '';
    for (let col = 0; col < COLS; col++) {
      const k = row * COLS + col;
      s += RAMP[Math.min(9, Math.round(Math.sqrt(cells[k] / counts[k] / 255) * 9))];
    }
    lines.push(`|${s}|`);
  }
  return lines.join('\n');
}

app.on('second-instance', (_event, argv, workingDirectory) => {
  if (argv.includes('--quit')) {
    app.quit();
    return;
  }
  if (argv.includes('--reload')) {
    userReload();
    return;
  }
  // Another copy started by Windows at sign-in (say an installed and a dev build both set to start)
  // stays quiet: the wallpaper is already running.
  if (argv.includes('--autostart')) return;
  // `--diagnostics=<file>` writes the diagnostics report to a file: for when the settings window
  // (and its "Copy diagnostics" button) is the thing that does not work.
  const report = argv.find((a) => a.startsWith('--diagnostics='));
  if (report) {
    const file = path.resolve(workingDirectory || '.', report.slice('--diagnostics='.length));
    collectFacts().then((facts) => fs.writeFileSync(file, buildReport(facts)))
      .then(() => console.log('[machina] diagnostics written'), (err) => console.error('[machina] diagnostics:', err.message));
    return;
  }
  // A setting changed or something asked for from the command line is a command, not a visit.
  const commands = [applySettingFlags(argv.slice(1)), runCommands(argv.slice(1))];
  if (commands.includes(true)) return;
  // Launching Machina again (or the "Machina Settings" shortcut, --settings) opens the settings window,
  // on the view named by --settings=<view>; opening a .machina package adds it.
  openSettings({ view: (argv.find((a) => a.startsWith('--settings=')) || '').slice('--settings='.length) });
  const add = importArgs(argv.slice(1));
  if (add.length) importPaths(add);
});

// The GPU process and helpers come back by themselves; their going is worth a line in the log.
app.on('child-process-gone', (_e, details) => console.error(`[machina] ${details.type} process gone: ${details.reason} (exit code ${details.exitCode})`));

// One part of starting up failing (the tray, the audio helper, the sign-in entry) must not take the
// wallpaper with it.
function step(what, fn) {
  try {
    return fn();
  } catch (err) {
    console.error(`[machina] ${what} failed:`, err);
    return undefined;
  }
}

function start() {
  if (LEAVING) return;
  handleProtocols({ root: ROOT, wallpaperDir: (id) => (builtinIds.has(id) ? null : library.dirOf(id)), bridge: path.join(ROOT, 'src', 'renderer', 'kinds', 'web-bridge.js') });
  lockDown();
  loadSettings();
  scanScenes();
  if (!currentScene()) {
    // Not one scene on disk: the installation is damaged, and there is nothing to show.
    console.error(`[machina] no scenes found in ${SCENES_DIR}`);
    log.flush();
    dialog.showErrorBox('Machina', "Machina's own files are missing or damaged. Install Machina again to repair it.");
    app.exit(1);
    return;
  }
  if (SNAPSHOT) settings = syncLegacy({ ...settings, ...snapshotOverrides() });
  if (SNAPSHOT && flag('settings')) {
    openSettings({ snapshot: true });
    return;
  }
  if (!SNAPSHOT) console.log(`[machina] ${app.getVersion()} starting${AUTOSTART ? ' at sign-in' : ''}: scene=${currentScene().id} quality=${settings.quality} windowed=${WINDOWED} demo=${DEMO}`);
  applySettingFlags(args);
  // "A new wallpaper every time Machina starts" (unless this start names its scene).
  if (!SNAPSHOT && !SCENE_FLAG && settings.rotate.mode === 'launch') step('the playlist', () => nextScene(1));
  step('audio capture setup', enableLoopbackCapture);
  step('the audio helper', startNativeLoopback);
  createWindow();
  if (!SNAPSHOT) {
    step('the sign-in entry', upgradeLoginItem);
    step('the tray icon', createTray);
    step('the watchers', startWatchers);
    step('the hotkeys', applyHotkeys);
    step('the now-playing helper', startNowPlaying);
    // The settings window opens on request (--settings, --settings=<view>) and for the welcome of a
    // new installation, never when Windows starts Machina at sign-in: the welcome then waits for
    // the first start by hand. Saving at once marks it as shown, even if no option ever changes.
    welcome = !settings.welcomed && !AUTOSTART;
    if (welcome) {
      settings.welcomed = true;
      saveSettings(true);
    }
    const add = importArgs(args);
    if (flag('settings') || welcome || add.length) openSettings({ view: flagValue('settings') });
    if (add.length) importPaths(add);
  }
}

app.whenReady().then(start).catch((err) => {
  // Without a wallpaper window there is nothing to keep running for.
  console.error('[machina] could not start:', err);
  log.flush();
  dialog.showErrorBox('Machina', `Machina couldn't start.\n\n${(err && err.message) || err}`);
  app.exit(1);
});

function snapshotOverrides() {
  const out = {};
  out.hudStyle = flag('nohud') ? 'off' : 'full';
  out.followMouse = false;
  // --quality=ultra|high|balanced|battery renders this run at another quality tier.
  if (SETTING_RULES.quality(flagValue('quality'))) out.quality = flagValue('quality');
  // --effects=off|subtle|full and --fit=cover|contain try an added wallpaper's options.
  const opts = {};
  if (OPTION_RULES.effects(flagValue('effects'))) opts.effects = flagValue('effects');
  if (OPTION_RULES.fit(flagValue('fit'))) opts.fit = flagValue('fit');
  if (SCENE_FLAG && Object.keys(opts).length) out.wallpaperOptions = { ...settings.wallpaperOptions, [SCENE_FLAG]: opts };
  return out;
}

// Quit is asked for more than once on the way out (closing the last window asks again).
let cleanedUp = false;
app.on('before-quit', () => {
  quitting = true;
  if (cleanedUp) return;
  cleanedUp = true;
  clearInterval(watchdog);
  clearTimeout(embedTimer);
  placeTimers.forEach(clearTimeout);
  hotkeys.clear();
  rememberWindow();
  if (loopback) loopback.stop();
  if (nowPlaying) nowPlaying.set(false);
  // Destroying the window runs its 'closed' handler at once, which forgets the shell: note the
  // layout first. Legacy shells keep showing the last frame until the wallpaper is applied again.
  const legacy = !!(desktop && shell && shell.mode === 'legacy');
  if (win && !win.isDestroyed()) win.destroy();
  if (legacy) desktop.refreshWallpaper();
  store.flush();
  if (!SNAPSHOT) console.log('[machina] quit');
  log.flush();
});

app.on('window-all-closed', () => {
  if (quitting || WINDOWED) app.quit();
});
