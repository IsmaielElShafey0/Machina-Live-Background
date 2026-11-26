// Machina's phone shell. On the desktop, Electron's main process owns the settings, captures the
// sound and tells the wallpaper page what the cursor does; here this page does all of that, and
// the wallpaper page itself, the desktop app's src/renderer/index.html, runs unchanged in the frame
// #stage. It reaches this page through window.MachinaShell.connect() (mobile/bridge.js), and gets
// back the same `window.machina` interface src/main/preload.js gives it on Windows (page.js, which
// the Android live wallpaper's page, wallpaper.js, shares).

import { App, Machina, native, platform, features as nativeFeatures, keepAwake } from './native.js';
import { Store, RULES, DEFAULTS, validLook } from './store.js';
import { Sound } from './sound.js';
import { Controls, splitName } from './ui.js';
import { Page, bridge, paletteFor, rendererSettings as pageSettings } from './page.js';

const RENDERER = 'src/renderer/index.html';
const log = (msg) => console.log(`[machina] ${msg}`);
const $ = (sel) => document.querySelector(sel);

const [scenes, build, changelog] = await Promise.all([
  fetch('mobile/scenes.json').then((r) => r.json()),
  fetch('mobile/build.json').then((r) => r.json()),
  fetch('src/settings/changelog.json').then((r) => r.json()).catch(() => null),
]);
const byId = new Map(scenes.map((m) => [m.id, m]));
const store = new Store();
const settings = await store.load();
const features = await nativeFeatures();
if (settings.source === 'system' && !features.systemAudio) settings.source = 'mic';

let hidden = document.hidden;
let telemetry = false;
const failed = new Set(); // worlds that could not run on this phone, this session

// ------------------------------------------------------------------ worlds and colors

// The world on screen: the one chosen, unless it failed here, then Machina (as on the desktop).
function current() {
  const m = byId.get(settings.scene);
  return m && !failed.has(m.id) ? m : byId.get('machina') || scenes[0];
}

const paletteOf = (meta) => paletteFor(settings, meta);

const assetOf = (meta, file) => `src/renderer/scenes/${encodeURIComponent(meta.id)}/${file}`;
function thumbOf(meta) {
  const p = paletteOf(meta);
  const file = (meta.thumbs && meta.thumbs[p.id]) || meta.thumb;
  return file ? assetOf(meta, file) : null;
}

function tint() {
  const p = paletteOf(current());
  const root = document.documentElement.style;
  root.setProperty('--a', p.primary);
  root.setProperty('--b', p.secondary);
  root.setProperty('--c', p.accent);
}

// ------------------------------------------------------------------ the wallpaper page's settings

// Room the readout leaves around itself: the notch, the rounded corners and the home bar.
const probe = document.createElement('div');
probe.style.cssText = 'position:fixed;left:0;top:0;visibility:hidden;pointer-events:none;padding:var(--sat) var(--sar) var(--sab) var(--sal)';
document.body.append(probe);
function hudInset() {
  const cs = getComputedStyle(probe);
  const px = (v) => Math.round(parseFloat(v) || 0);
  return { top: px(cs.paddingTop) + 14, right: px(cs.paddingRight) + 14, bottom: px(cs.paddingBottom) + 14, left: px(cs.paddingLeft) + 14 };
}

function rendererSettings() {
  return pageSettings(settings, { meta: current(), fallbackMeta: byId.get('machina') || scenes[0], covered: hidden, telemetry, hudInset: hudInset() });
}

// ------------------------------------------------------------------ the bridge

let page = null;

window.MachinaShell = {
  connect(win) {
    if (page) page.alive = false;
    const self = new Page(win, log);
    page = self;
    self.waiting.nowPlaying = sound.nowPlaying;
    win.addEventListener('pagehide', () => {
      self.alive = false;
      if (page === self) page = null;
    });
    return bridge(self, {
      demo: settings.source === 'demo',
      settings: rendererSettings,
      telemetry: (data) => ui.telemetry(data),
      sceneFailed,
      log: (msg) => console.log(msg),
    });
  },
};

function broadcast() {
  tint();
  if (page) page.emit('settings', page.clone(rendererSettings()));
}

// A new page, the same way the desktop app reloads its wallpaper (the page's fade covers it).
const stage = $('#stage');
function reloadStage() {
  try {
    stage.contentWindow.location.reload();
  } catch {
    stage.src = RENDERER;
  }
}

function sceneFailed(id, message) {
  const meta = byId.get(id);
  if (!meta || id === 'machina' || failed.has(id)) return;
  failed.add(id);
  toast(`${splitName(meta.name)[0]} could not start on this phone (${message}). Machina is singing instead.`, true);
  broadcast();
  ui.render();
}

// ------------------------------------------------------------------ actions

const RENDER_ON = new Set(['paused', 'allowSleep', 'source']);

function set(key, value) {
  if (!RULES[key] || !RULES[key](value) || settings[key] === value) return;
  settings[key] = value;
  store.save();
  if (key === 'keepAwake') keepAwake(value && !hidden);
  broadcast();
  if (RENDER_ON.has(key)) ui.render();
}

function setLook(part, value) {
  if (!validLook(part, value)) return;
  settings.look = { ...settings.look, [part]: value };
  store.save();
  broadcast();
}

function resetLook() {
  settings.look = structuredClone(DEFAULTS.look);
  settings.intensity = DEFAULTS.intensity;
  settings.cameraMotion = DEFAULTS.cameraMotion;
  store.save();
  broadcast();
  ui.render();
}

function setScene(id) {
  if (!byId.has(id)) return;
  failed.delete(id); // picked again: it gets another go
  if (id === settings.scene && current().id === id) return;
  settings.scene = id;
  store.save();
  broadcast(); // the page sees another scene and reloads itself behind its fade
}

function setPalette(sceneId, paletteId) {
  settings.palettes = { ...settings.palettes, [sceneId]: paletteId };
  store.save();
  broadcast();
  ui.render();
}

function go(direction) {
  const list = scenes.filter((m) => !failed.has(m.id));
  const at = Math.max(0, list.findIndex((m) => m.id === current().id));
  let next;
  if (direction === 'random') {
    const others = list.filter((m) => m.id !== current().id);
    next = others[Math.floor(Math.random() * others.length)] || list[at];
  } else {
    next = list[(at + (direction === 'previous' ? -1 : 1) + list.length) % list.length];
  }
  setScene(next.id);
  ui.render();
}

async function useSource(source, again = false) {
  if (source === 'system' && !features.systemAudio) return;
  // Still inside the tap: a web view opens its file picker, and iOS starts audio, only from one.
  if (source === 'mic' || source === 'music') sound.warm();
  if (source === 'music' && !sound.songs.length) pickSongs();
  const before = settings.source;
  settings.source = source;
  settings.welcomed = true;
  store.save();
  // The wallpaper page picks its demo signal or a live stream as it loads.
  if ((before === 'demo') !== (source === 'demo')) reloadStage();
  else broadcast();
  ui.render();
  if (source !== before || again || sound.status !== 'live') await sound.use(source);
}

function stopSystem() {
  sound.halt('Not sharing. Tap Start to listen to this phone again.');
}

// Android: the system's preview of the live wallpaper (MachinaWallpaperService), which shows the
// world from the saved settings. Saved now, so the preview has the latest.
async function setWallpaper() {
  if (!Machina || !features.liveWallpaper) return;
  await store.flush();
  try {
    const { wallpaper } = await Machina.setWallpaper();
    if (wallpaper && !features.wallpaper) toast('Machina is your wallpaper now.');
    features.wallpaper = !!wallpaper;
  } catch (err) {
    toast((err && err.message) || 'The wallpaper picker could not open.', true);
  }
  ui.render();
}

const songs = $('#songs');
function pickSongs() {
  songs.value = '';
  songs.click();
}
songs.addEventListener('change', () => {
  const n = sound.addSongs(songs.files || []);
  if (!n && songs.files && songs.files.length) toast('Those files are not songs Machina can play.', true);
});

// ------------------------------------------------------------------ sound

let lastStatus = '';
const sound = new Sound({
  player: $('#player'),
  log,
  onPcm: (rate, samples) => { if (page) page.pcm(rate, samples); },
  onChange: () => {
    if (page) page.emit('nowPlaying', sound.nowPlaying);
    // A source that could not start says why, even with the controls closed.
    if (sound.status !== lastStatus && (sound.status === 'blocked' || sound.status === 'error') && sound.message) toast(sound.message, true);
    lastStatus = sound.status;
    ui.render();
  },
});

// ------------------------------------------------------------------ the controls

const ui = new Controls({
  scenes,
  build,
  changelog,
  platform,
  features,
  failed,
  sound,
  get settings() { return settings; },
  current,
  palette: paletteOf,
  thumb: thumbOf,
  assetOf,
  set,
  setLook,
  resetLook,
  setScene,
  setPalette,
  go,
  useSource,
  stopSystem,
  setWallpaper,
  pickSongs,
  togglePause: () => set('paused', !settings.paused),
  telemetryWanted(on) {
    if (telemetry === on) return;
    telemetry = on;
    broadcast();
  },
});

let toastTimer = 0;
function toast(text, bad = false) {
  const t = $('#toast');
  t.textContent = text;
  t.classList.toggle('bad', bad);
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, bad ? 6500 : 3500);
}

let hintTimer = 0;
function hint(text, action = null, ms = 4500) {
  const h = $('#hint');
  h.textContent = text;
  h.classList.toggle('action', !!action);
  h.onclick = action ? () => { h.hidden = true; action(); } : null;
  h.hidden = false;
  clearTimeout(hintTimer);
  hintTimer = setTimeout(() => { h.hidden = true; }, ms);
}

// ------------------------------------------------------------------ touch

// Drag: the eyes follow the finger (the desktop's cursor). Tap: a ripple (the desktop's click).
// Hold: the controls. All in the page's -1..1 screen coordinates, x right, y down.
const fab = $('#fab');
const touch = $('#touch');
let fabTimer = 0;
function showFab() {
  fab.classList.remove('away');
  clearTimeout(fabTimer);
  fabTimer = setTimeout(() => { if (!ui.isOpen) fab.classList.add('away'); }, 3500);
}
fab.addEventListener('click', () => { sound.unlock(); ui.open(); });

const point = (e) => ({ x: Math.round(((e.clientX / window.innerWidth) * 2 - 1) * 1000) / 1000, y: Math.round(((e.clientY / window.innerHeight) * 2 - 1) * 1000) / 1000 });
let press = null;
let lastCursor = 0;
function cursor(e, force = false) {
  const now = performance.now();
  if (!force && now - lastCursor < 15) return;
  lastCursor = now;
  if (page) page.emit('cursor', point(e));
}

touch.addEventListener('pointerdown', (e) => {
  sound.unlock();
  showFab();
  if (press) return; // one finger steers
  press = { id: e.pointerId, x: e.clientX, y: e.clientY, at: performance.now(), moved: false, held: false };
  try { touch.setPointerCapture(e.pointerId); } catch { /* a synthetic pointer */ }
  press.timer = setTimeout(() => {
    if (press && !press.moved) {
      press.held = true;
      ui.open();
    }
  }, 550);
  cursor(e, true);
});
touch.addEventListener('pointermove', (e) => {
  if (press && press.id === e.pointerId) {
    if (!press.moved && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 12) {
      press.moved = true;
      clearTimeout(press.timer);
    }
    cursor(e);
  } else if (!press && e.pointerType === 'mouse') {
    cursor(e); // a mouse in a desktop browser: the desktop's own behaviour
  }
});
const release = (e) => {
  if (!press || press.id !== e.pointerId) return;
  clearTimeout(press.timer);
  const tap = !press.moved && !press.held && performance.now() - press.at < 350;
  press = null;
  if (tap && e.type === 'pointerup' && settings.clickRipples && page) page.emit('click', point(e));
};
touch.addEventListener('pointerup', release);
touch.addEventListener('pointercancel', release);

// ------------------------------------------------------------------ the app's life

async function setHidden(h) {
  if (h === hidden) return;
  hidden = h;
  if (page) page.emit('covered', h);
  if (h) {
    await sound.pause();
    keepAwake(false);
    store.flush();
  } else {
    await sound.resume();
    if (settings.keepAwake) keepAwake(true);
    // The wallpaper may have been changed in the system's settings meanwhile.
    if (features.liveWallpaper) {
      nativeFeatures().then((f) => {
        if (f.wallpaper === features.wallpaper) return;
        features.wallpaper = f.wallpaper;
        ui.render();
      });
    }
  }
}
document.addEventListener('visibilitychange', () => setHidden(document.hidden));

if (App) {
  App.addListener('appStateChange', ({ isActive }) => setHidden(!isActive));
  App.addListener('backButton', () => {
    if (ui.isOpen) ui.close();
    else if (!ui.welcoming) App.minimizeApp();
  });
}

let insetKey = JSON.stringify(hudInset());
let resizeTimer = 0;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    const key = JSON.stringify(hudInset());
    if (key !== insetKey) {
      insetKey = key;
      broadcast();
    }
  }, 250);
});

// ------------------------------------------------------------------ start

tint();
stage.src = RENDERER;
if (settings.keepAwake && !hidden) keepAwake(true);
showFab();

if (!settings.welcomed) {
  ui.welcome(async (source) => {
    ui.endWelcome();
    sound.unlock();
    await useSource(source);
    hint('Hold anywhere, or tap the gear, for worlds, colors and settings.');
  });
} else if (settings.source === 'system' && features.sharing) {
  sound.use('system'); // still sharing, kept on for the live wallpaper while the app was closed
} else if (settings.source === 'system') {
  // Android asks again each time before sharing what the phone plays.
  sound.standBy('system', 'Tap Start to listen to what this phone plays.');
  hint('Tap here to listen to what this phone plays.', () => useSource('system', true), 9000);
} else {
  sound.use(settings.source).then(() => {
    if (settings.source === 'music') hint('Tap here to pick songs to play.', () => { ui.open('sound'); pickSongs(); }, 9000);
    else if (sound.locked) hint('Tap the screen to start listening.', null, 6000);
  });
}

log(`shell ready: ${platform}${native ? ' (native)' : ''}, ${scenes.length} worlds, scene=${current().id}, source=${settings.source}, plugin=${!!Machina}`);
