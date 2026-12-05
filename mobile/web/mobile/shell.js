// Machina's phone shell. On the desktop, Electron's main process owns the settings, captures the
// sound and tells the wallpaper page what the cursor does; here this page does all of that, and
// the wallpaper page itself, the desktop app's src/renderer/index.html, runs unchanged in the frame
// #stage. It reaches this page through window.MachinaShell.connect() (mobile/bridge.js), and gets
// back the same `window.machina` interface src/main/preload.js gives it on Windows (page.js, which
// the Android live wallpaper's page, wallpaper.js, shares).

import { App, Machina, native, platform, features as nativeFeatures, diagnostics, keepAwake } from './native.js';
import { Store, RULES, DEFAULTS, validLook } from './store.js';
import { Sound } from './sound.js';
import { Controls, splitName } from './ui.js';
import { Page, bridge, paletteFor, rendererSettings as pageSettings, wallpaperSettings, wallpaperQuality, wallpaperRung } from './page.js';
import { Resolution, startLevel, renderFor, goalFps, LEVELS } from './render.js';
import { LockUi, sceneShown, pickScene, swipeOf, posterOf } from './lock.js';

// The page's review flags (src/renderer/main.js DEBUG, e.g. #postlog for GPU timings) pass through.
const RENDERER = `src/renderer/index.html${location.hash}`;
const log = (msg) => console.log(`[machina] ${msg}`);
const $ = (sel) => document.querySelector(sel);

const [scenes, build, changelog] = await Promise.all([
  fetch('mobile/scenes.json').then((r) => r.json()),
  fetch('mobile/build.json').then((r) => r.json()),
  fetch('src/settings/changelog.json').then((r) => r.json()).catch(() => null),
]);
const byId = new Map(scenes.map((m) => [m.id, m]));
const store = new Store({ onSaved: (json) => (Machina ? Machina.settingsSaved({ json }) : null) });
const settings = await store.load();
const features = await nativeFeatures();
if (settings.source === 'system' && !features.systemAudio) settings.source = 'mic';

let hidden = document.hidden;
let meters = false; // the Sound and Look pages show what the page reports
// For the benchmark (scripts/bench.js): ?render={"renderBudget":600000} fixes the resolution.
const DEV_RENDER = (() => { try { return JSON.parse(new URLSearchParams(location.search).get('render') || 'null'); } catch { return null; } })();
const failed = new Set(); // worlds that could not run on this phone, this session
// Lock screen mode (Android): the app is in front of a locked phone and shows the lock screen's
// few buttons instead of its own (lock.js). lockStage: the lock screen's own world, if it has
// one, is the one on stage. It stays there after a visit that ends with the app behind what was
// open, until the app is opened again: no world is built where nobody looks.
let locked = false;
let lockStage = false;

// ------------------------------------------------------------------ worlds and colors

// The world on screen: the one chosen (on the lock screen, the one chosen there), unless it failed
// here, then Machina (as on the desktop).
function current() {
  const m = byId.get(sceneShown(settings, lockStage));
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
function measureInset() {
  const cs = getComputedStyle(probe);
  const px = (v) => Math.round(parseFloat(v) || 0);
  return { top: px(cs.paddingTop) + 14, right: px(cs.paddingRight) + 14, bottom: px(cs.paddingBottom) + 14, left: px(cs.paddingLeft) + 14 };
}
// (Measured each time: Capacitor writes the safe-area variables whenever Android's insets change,
// which is not always a resize. Broadcasts are few, see broadcast().)
let inset = measureInset();
const hudInset = () => (inset = measureInset());

// The resolution: each world starts where it settled last time on this phone, then follows the
// frame rate (render.js). The page reports its frame rate all the time (telemetry) for this.
const firstLevel = startLevel({ memory: Number(navigator.deviceMemory) || 0 });
let displayHz = 0; // the panel's refresh rate, from Android (matchDisplay); 0: unknown
// The panel: the refresh rates it offers, the one last asked for (and for which frame rate), and
// whether this phone switches when an app asks (some keep their own rate whatever is asked).
const panel = { modes: [], asked: 0, askedFor: 0, switches: false };
// What a world settled on here last time: [rung, the frame rate it held].
const learned = (id) => settings.rungs[id] || null;
// The frame rate asked for: the chosen one, at most 30 on Saver (its tier).
const aimFps = () => (settings.quality === 'battery' ? Math.min(settings.fps, 30) : settings.fps);
// "Sharp before fast" (Look): the rung a phone keeps before it gives a frame rate above 60.
const floorRung = () => (settings.sharpFirst ? 3 : LEVELS.length - 1);
const resolution = new Resolution({
  level: learned(settings.scene)?.[0] ?? firstLevel,
  floor: floorRung(),
  log,
  onChange() {
    learn();
    broadcast();
    if (targetFps() !== panel.askedFor) matchDisplay(); // a cap (or its end) may suit another rate
    ui.rateNote();
  },
});
let resolutionFor = settings.scene; // the world whose frames are measured (the next may be loading)
resolution.target = aimFps();
startRate(settings.scene);

// A world that settled on a lower frame rate last time starts there, and misses no frames at the
// full rate first. Its third value says when the phone last showed that it holds no more: the
// ladder tries an old cap under 60 again at once (render.js, capAt), since a hot phone or a busy
// moment may have left it and a world that starts at 30 for no reason feels broken.
function startRate(id) {
  const r = learned(id);
  if (!r || !(r[1] >= 29.5 && r[1] < aimFps() - 1)) return;
  const now = performance.now();
  const age = r[2] > 0 ? Date.now() - r[2] : -1; // (under 0: no stamp, or one from a clock that was set back)
  resolution.capAt(r[1], now, age >= 0 ? now - age : null);
}

// Where the world on screen settles is kept for its next start and for the live wallpaper, which
// takes its own rung from it (page.js, wallpaperRung). Written once it has stood a while: a rung
// or a rate that is tried and taken back within seconds is not worth a write.
let learnTimer = 0;
function learn() {
  clearTimeout(learnTimer);
  learnTimer = setTimeout(() => {
    const now = [resolution.level, targetFps()];
    // A capped rate goes with the time the phone last showed that it holds no more (startRate).
    if (resolution.fpsCap && resolution.capSeenAt !== null) now.push(Math.round(Date.now() - (performance.now() - resolution.capSeenAt)));
    const was = learned(resolutionFor);
    if (was && was[0] === now[0] && was[1] === now[1] && Math.abs((was[2] || 0) - (now[2] || 0)) < 60000) return;
    settings.rungs = { ...settings.rungs, [resolutionFor]: now };
    store.save();
  }, 8000);
}

// The frame rate the world aims at: the one asked for, or the lower even rate the ladder settled
// on (render.js, fpsCap).
function targetFps() {
  const fps = aimFps();
  return resolution.fpsCap ? Math.min(fps, resolution.fpsCap) : fps;
}

function rendererSettings() {
  const fps = targetFps();
  const render = DEV_RENDER || renderFor(resolution.level, window.innerWidth, window.innerHeight, window.devicePixelRatio || 1);
  const s = capturing ? { ...settings, hudStyle: 'off' } : settings;
  // standbyFps: the app is watched, so a quiet world keeps its frame rate (the desktop wallpaper
  // drops to 30 then, and looks laggy doing it on a phone held in the hand).
  return pageSettings(s, { meta: current(), fallbackMeta: byId.get('machina') || scenes[0], covered: hidden, telemetry: !hidden && (!settings.paused || meters), hudInset: hudRoom(), fps, standbyFps: fps, displayHz, render });
}

// Every report of the page: the resolution follows its frame rate; the meters show it.
let lastReport = null; // the page's latest report, for the diagnostics (report())
let lastAwake = null; // its latest report while awake and drawing, and when (performance.now())
let displayCheck = 0; // when the display's rate was last read again because the page disagreed
function onTelemetry(data) {
  const now = performance.now();
  lastReport = data;
  // Asleep the world draws less (the singer rests, the lights are low): a frame costs less than
  // it will with music, so nothing is learned from it.
  const asleep = Number(data.sleep) > 0.5;
  if (!asleep && Number(data.fps) > 0) lastAwake = { fps: data.fps, ms: data.ms, aim: data.aim, at: now };
  const goal = asleep ? 0 : goalFps(targetFps(), displayHz || 60);
  if (!DEV_RENDER) resolution.sample(Number(data.fps) || 0, goal, now, Number(data.ms) || 0, displayHz);
  // The page paces on another refresh rate than Android last said: the panel may have switched
  // (power saving, the phone's own choice). Read it again, at most twice a minute. (The page's own
  // estimate is not the goal: it slows down with a GPU that can't keep up.)
  const paced = Number(data.hz) || 0;
  if (displayHz && paced && Math.abs(paced - displayHz) > displayHz * 0.06 && now - displayCheck > 30000) {
    displayCheck = now;
    readDisplay();
  }
  if (meters) ui.telemetry(data);
}

// ------------------------------------------------------------------ the bridge

let page = null;

window.MachinaShell = {
  connect(win) {
    if (page) page.alive = false;
    const self = new Page(win, log);
    page = self;
    // A new page: a world builds, and is measured afresh (at its own resolution if it has one).
    const id = current().id;
    if (id !== resolutionFor) {
      clearTimeout(learnTimer); // (what stood for the last world is not this one's)
      resolutionFor = id;
      resolution.level = resolution.clampLevel(learned(id)?.[0] ?? resolution.level);
      resolution.forget(performance.now()); // what was too slow for the last world says nothing here
      startRate(id);
    } else {
      resolution.restart(performance.now());
    }
    learn();
    if (targetFps() !== panel.askedFor) matchDisplay();
    self.waiting.nowPlaying = sound.nowPlaying;
    win.addEventListener('pagehide', () => {
      self.alive = false;
      if (page === self) page = null;
    });
    return bridge(self, {
      demo: settings.source === 'demo',
      settings: rendererSettings,
      telemetry: onTelemetry,
      sceneFailed,
      log: (msg) => console.log(msg),
    });
  },
};

// A run of changes (a dragged slider sends one per frame) goes to the page once.
let broadcastTimer = 0;
function broadcast() {
  if (broadcastTimer) return;
  broadcastTimer = setTimeout(() => {
    broadcastTimer = 0;
    tint();
    if (page) page.emit('settings', page.clone(rendererSettings()));
  }, 16);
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

const RENDER_ON = new Set(['paused', 'allowSleep', 'source', 'lockScreen', 'lockScene', 'fps']);

function set(key, value) {
  if (!RULES[key] || !RULES[key](value) || settings[key] === value) return;
  settings[key] = value;
  store.save();
  if (key === 'keepAwake') keepAwake(value && !hidden);
  if (key === 'lockScreen' || key === 'lockKeepOn') tellLockMode();
  if (key === 'fps' || key === 'quality' || key === 'sharpFirst') {
    resolution.fpsCap = 0; // a new aim: measured afresh
    resolution.target = aimFps();
    resolution.floor = floorRung();
    resolution.restart(performance.now());
    matchDisplay();
    ui.rateNote();
  }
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
  if (id === sceneShown(settings, lockStage) && current().id === id) return;
  Object.assign(settings, pickScene(id, locked)); // on the lock screen: its own world, the app's stays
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
// world from the saved settings. Saved now, so the preview has the latest. Phones differ in which
// picker they have and how well they keep a live wallpaper: MachinaPlugin tries the pickers one
// after another (attempt), and when Machina did not stick the controls explain what to do
// (ui.js, wallpaper help), with a still picture of the world as the way that works everywhere.
const wall = { tried: false, next: -1, lost: false, warned: false };
async function setWallpaper(attempt = 0) {
  if (!Machina || !features.liveWallpaper) return;
  await store.flush();
  // The picker builds its own copy of the world: the app's is let go meanwhile, so the phone
  // doesn't hold two (memory is what Android runs out of at exactly this moment).
  stage.src = 'about:blank';
  try {
    const res = await Machina.setWallpaper({ attempt });
    Object.assign(features, { wallpaper: !!res.wallpaper, home: !!res.home, lock: res.lock ?? null });
    wall.tried = !res.wallpaper;
    wall.next = Number.isInteger(res.next) ? res.next : -1;
    if (res.wallpaper) {
      wall.lost = false;
      toast('Machina is your wallpaper now.');
    }
  } catch (err) {
    wall.tried = true;
    wall.next = -1;
    toast((err && err.message) || 'The wallpaper picker could not open.', true);
  }
  stage.src = RENDERER;
  ui.render();
}

// The live world rests after a crash (WallpaperHealth.java), a still picture in its place: try it
// again now. Moments after a crash a short rest stays, so the phone never sees a crash loop.
async function retryWallpaper() {
  if (!Machina) return;
  try {
    const r = await Machina.retryWallpaper();
    Object.assign(features, { resting: !!r.resting, restUntil: Number(r.restUntil) || 0, restWhy: r.restWhy || '' });
    toast(features.resting ? `The live world starts again ${clock(features.restUntil)}.` : 'Trying the live world again. Look at your home screen.');
  } catch {
    toast('The wallpaper could not be reached.', true);
  }
  ui.render();
}

// Android's own "let Machina always run in the background?" question: what keeps a phone's
// battery saving from stopping the wallpaper. Phones without the question open their list.
async function keepRunning() {
  if (!Machina) return;
  try {
    const r = await Machina.requestKeepRunning();
    features.batteryExempt = !!r.exempt;
    if (r.exempt) toast('Machina may keep running now.');
    else if (r.opened === 'battery') toast('Find Machina in this list and let it run without battery limits.');
  } catch {
    toast('The battery settings could not be opened.', true);
  }
  ui.render();
}

// "at 14:05", or "tomorrow at 09:30" for a time past midnight.
function clock(at) {
  const d = new Date(at);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? `at ${time}` : `tomorrow at ${time}`;
}

// A still picture of the world on screen, on the home screen, the lock screen or both: Android's
// own wallpaper, so it works on every phone. The controls, the gear and the readout step aside
// for the picture.
let capturing = false;
async function setStill(which = 'both') {
  if (!Machina || !features.stillWallpaper || capturing) return;
  capturing = true;
  ui.close();
  fab.classList.add('away');
  $('#hint').hidden = true;
  clearTimeout(toastTimer);
  $('#toast').hidden = true;
  broadcast(); // the readout off (rendererSettings)
  await new Promise((done) => setTimeout(done, 1600)); // the readout fades out in 1.2 s
  try {
    await Machina.setStillWallpaper({ which });
    toast(which === 'lock' ? 'This world is on your lock screen now.' : which === 'home' ? 'This world is on your home screen now.' : 'This world is your wallpaper now, as a still picture.');
  } catch (err) {
    toast((err && err.message) || 'The picture could not be set.', true);
  }
  capturing = false;
  broadcast();
  showFab();
}

// A frame rate the refresh rate divides evenly: 60 on 60 or 120 Hz, never on 90.
const divides = (hz, fps) => hz > 0 && fps > 0 && Math.abs(hz / Math.max(1, Math.round(hz / fps)) - fps) < 1;

// Ask Android for a refresh rate the frame rate divides evenly. First the rate itself (60 Hz for
// 60); a phone that keeps another one the frame rate doesn't divide (90 Hz) is then asked for a
// whole multiple (120 Hz). If it keeps that too, the page draws every other refresh: an even 45.
function matchDisplay(multiple = false) {
  if (!Machina || platform !== 'android') return;
  const fps = targetFps();
  const before = displayHz;
  panel.askedFor = fps;
  Machina.setFrameRate({ fps, multiple }).then((r) => {
    panel.asked = Math.round((Number(r && r.hz) || 0) * 10) / 10;
    // Android may keep another rate than the one asked for (power saving, a 60 Hz setting, the
    // phone's own choice): what the panel really runs at, once the switch has settled.
    setTimeout(async () => {
      await readDisplay();
      if (fps !== targetFps()) return; // asked for something else meanwhile
      if (panel.asked && Math.abs(panel.asked - before) > 0.5 && Math.abs(displayHz - panel.asked) < 1) panel.switches = true;
      resolution.modes = panel.switches ? panel.modes : [];
      ui.rateNote();
      if (!displayHz || divides(displayHz, fps)) return;
      if (!multiple && settings.quality !== 'battery') matchDisplay(true);
      else log(`display: the phone keeps ${displayHz} Hz, drawing ${goalFps(fps, displayHz)} fps`);
    }, 1500);
  }).catch(() => {});
}

// What the chosen frame rate comes to on this screen, for the Look page: said only when it is
// not what was picked. The page draws every n-th refresh, so a rate the screen's refresh rate
// does not divide becomes the next even one (90 Hz: 60 -> 45).
function frameRateNote() {
  if (!displayHz) return '';
  if (settings.quality === 'battery') return settings.fps > 30 ? 'Saver runs at 30.' : '';
  const round = (v) => String(Math.round(v));
  const hz = round(displayHz);
  const paced = goalFps(settings.fps, displayHz);
  const drawn = goalFps(targetFps(), displayHz);
  const parts = [];
  if (Math.abs(paced - settings.fps) >= 1.5) {
    if (paced < settings.fps) {
      const all = settings.fps >= displayHz - 1;
      parts.push(all ? `Your screen runs at ${hz} Hz in Machina: ${settings.fps} draws all ${round(paced)}.` : `Your screen runs at ${hz} Hz in Machina, so ${settings.fps} becomes an even ${round(paced)}.`);
      const faster = goalFps(120, displayHz);
      if (!all && settings.fps < 120 && faster > paced + 1) parts.push(`Pick 120 to draw ${faster >= displayHz - 1 ? 'all ' : ''}${round(faster)}.`);
      // A phone that ignored the rate Machina asked for: its own setting decides.
      const others = panel.modes.filter((m) => Math.abs(m - displayHz) > 1 && Math.abs(goalFps(settings.fps, m) - settings.fps) < 1.5).map(round);
      if (platform === 'android' && others.length) parts.push(`For a true ${settings.fps}, set the screen refresh rate in your phone's display settings to ${others.join(' or ')} Hz.`);
    } else {
      parts.push(`Your screen runs at ${hz} Hz in Machina, so ${settings.fps} draws an even ${round(paced)}.`);
    }
  }
  if (resolution.fpsCap && drawn < paced - 1) {
    parts.push(settings.sharpFirst && drawn >= 59.5
      ? `This world can't hold ${round(paced)} with a sharp picture on this phone, so it draws an even ${round(drawn)}. Turn off Sharp before fast for the higher rate with fewer pixels.`
      : `This world can't hold ${round(paced)} here right now, so it draws an even ${round(drawn)} and tries more again soon.`);
  }
  return parts.join(' ');
}

// Android's figures for the display; and whether the phone put its own wallpaper back since
// Machina was set (an OEM's power manager stopping Machina does that): said once a session (the
// plugin says it once), and the controls show how to prevent it.
function applyFeatures(f) {
  Object.assign(features, { wallpaper: f.wallpaper, home: f.home, lock: f.lock, lastExit: f.lastExit, lastExitAt: f.lastExitAt, resting: !!f.resting, restUntil: Number(f.restUntil) || 0, restWhy: f.restWhy || '', batteryExempt: !!f.batteryExempt, modeHz: f.modeHz, modes: f.modes, askedHz: f.askedHz, thermal: f.thermal, headroom: f.headroom, powerSave: f.powerSave, lockOverlay: !!f.lockOverlay, lockTitles: !!f.lockTitles });
  if (Array.isArray(f.modes)) panel.modes = f.modes.map(Number).filter((m) => m > 0);
  setDisplayHz(Number(f.refreshRate) || 0);
  if (f.wallpaperLost) {
    features.wallpaperLost = true;
    wall.lost = true;
    if (!wall.warned) {
      wall.warned = true;
      toast('Your phone put its own wallpaper back. Open the controls to keep Machina there.', true);
    }
  }
}

function setDisplayHz(rate) {
  const hz = Math.round(rate * 10) / 10;
  if (!hz || Math.abs(hz - displayHz) <= 0.5) return;
  const first = !displayHz;
  displayHz = hz;
  log(`display: ${hz} Hz`);
  // The goal changed with it: what was measured before is stale.
  if (!first) resolution.restart(performance.now());
  broadcast();
  ui.rateNote();
}

async function readDisplay() {
  applyFeatures(await nativeFeatures());
}

async function checkWallpaper() {
  if (!features.liveWallpaper) return;
  applyFeatures(await nativeFeatures());
  ui.render();
}

// The GPU's name, from a tiny WebGL context of the shell's own (the world's is left alone).
let gpuName = null;
function gpu() {
  if (gpuName !== null) return gpuName;
  gpuName = 'unknown';
  try {
    const gl = document.createElement('canvas').getContext('webgl2') || document.createElement('canvas').getContext('webgl');
    if (!gl) return (gpuName = 'no WebGL');
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    gpuName = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    const lose = gl.getExtension('WEBGL_lose_context');
    if (lose) lose.loseContext();
  } catch {
    // keep 'unknown'
  }
  return gpuName;
}

// A plain-text account of how Machina runs here (About > On this phone > Copy report): what
// someone helping with a slow world or a wallpaper that won't stay needs to know.
const ago = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 90 ? `${s} s` : s < 5400 ? `${Math.round(s / 60)} min` : s < 129600 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86400)} days`;
};
const num = (v, d = 1) => (Number.isFinite(Number(v)) ? String(Math.round(Number(v) * 10 ** d) / 10 ** d) : '?');

function report() {
  const now = performance.now();
  const t = lastReport || {};
  const chrome = (/Chrome\/([\d.]+)/.exec(navigator.userAgent) || [])[1] || 'unknown';
  const r = renderFor(resolution.level, window.innerWidth, window.innerHeight, window.devicePixelRatio || 1);
  const canvas = Math.round(window.innerWidth * r.maxPixelRatio) + 'x' + Math.round(window.innerHeight * r.maxPixelRatio);
  const aim = targetFps();
  const paced = goalFps(aim, displayHz || 60);
  const every = displayHz ? Math.round(displayHz / paced) : 0;
  const state = resolution.state(now);
  const modes = panel.modes.length ? `, modes ${panel.modes.join('/')} Hz` : '';
  const asked = panel.asked ? `, asked ${panel.asked} Hz${displayHz && Math.abs(displayHz - panel.asked) > 0.5 ? ': not granted' : ''}` : '';
  const asleep = Number(t.sleep) > 0.5;
  const silent = Number(t.silentFor) > 0 ? ` (quiet for ${ago(Number(t.silentFor) * 1000)})` : '';
  const lines = [
    `Machina ${build.version} on ${platform}${features.manufacturer ? ` (${features.manufacturer}` + (features.sdk ? `, Android SDK ${features.sdk})` : ')') : ''}`,
    `WebView ${chrome}, GPU ${gpu()}`,
    `Screen ${window.innerWidth}x${window.innerHeight} at ${window.devicePixelRatio}, display ${displayHz ? `${displayHz} Hz` : 'rate unknown'}${modes}${asked}`,
    `World ${current().id}, quality ${settings.quality}, frame rate ${settings.fps}: paced at ${num(paced)} fps${every > 1 ? ` (every ${every === 2 ? '2nd' : every === 3 ? '3rd' : `${every}th`} refresh)` : ''}${resolution.fpsCap ? `, capped at ${resolution.fpsCap} (${state.pixelsFirst ? 'room goes to pixels first' : state.early ? 'from an earlier visit, tried again once frames come evenly' : `tried again in ${state.capRetryIn} s`})` : ''}`,
    t.fps === undefined
      ? 'Now: the world has not reported yet'
      : `Now: ${hidden ? 'hidden' : settings.paused ? 'paused' : asleep ? `asleep${silent}` : 'awake'}, drawing ${num(t.fps)} fps, ${num(t.ms, 2)} ms of script a frame${t.aim ? `, page aims at ${num(t.aim)}` : ''}`,
  ];
  if (asleep || hidden || settings.paused) lines.push(lastAwake ? `Awake ${ago(now - lastAwake.at)} ago: drawing ${num(lastAwake.fps)} fps, ${num(lastAwake.ms, 2)} ms of script a frame` : 'Not seen awake yet this session');
  lines.push(`Resolution rung ${resolution.level}: canvas ${canvas}, ${Math.round(r.renderBudget / 1000)}k pixels rendered, sharp before fast ${settings.sharpFirst ? 'on' : 'off'}${state.blocked.length ? `; waiting: ${state.blocked.map(([rung, s]) => `rung ${rung} ${s} s`).join(', ')}` : ''}`);
  if (state.moves.length) lines.push(`Recent: ${state.moves.slice(-4).map((m) => `${m.ago} s ago ${m.text}`).join('; ')}`);
  if (platform === 'android') lines.push(`Phone: thermal ${features.thermal || 'unknown'}${Number(features.headroom) >= 0 ? ` (headroom ${num(features.headroom, 2)})` : ''}, battery saver ${features.powerSave ? 'on' : 'off'}`);
  lines.push(`Sound ${settings.source}: ${sound.status}${sound.message ? ` (${sound.message})` : ''}`);
  lines.push(features.liveWallpaper || features.stillWallpaper
    ? `Wallpaper: ${features.wallpaper ? 'Machina' : 'not Machina'} (home ${features.home ? 'yes' : 'no'}, lock ${features.lock == null ? 'unknown' : features.lock ? 'yes' : 'no'})${features.wallpaperLost ? ', put back by the phone' : ''}${features.lastExit ? `, last stop: ${features.lastExit}${features.lastExitAt ? ` ${ago(Date.now() - features.lastExitAt)} ago` : ''}` : ''}${features.resting ? `, live world resting ${clock(features.restUntil)}` : ''}${platform === 'android' ? `, background running ${features.batteryExempt ? 'allowed' : 'not allowed'}` : ''}`
    : 'Wallpaper: not available here');
  if (features.liveWallpaper) {
    const rung = wallpaperRung(wallpaperSettings(settings), LEVELS.map((l) => l.budget));
    lines.push(`Live wallpaper draws: rung ${rung} (${Math.round(LEVELS[rung].budget / 1000)}k pixels) at 30 fps, ${wallpaperQuality(settings)} tier, still while the home screen moves ${settings.wallpaperHold ? 'yes' : 'no'}`);
  }
  if (features.lockMode) lines.push(`Lock screen mode: ${settings.lockScreen ? `on${locked ? ' (showing now)' : ''}, screen kept on ${settings.lockKeepOn ? 'yes' : 'no'}, own world ${settings.lockScene || 'none'}, comes up by itself ${features.lockOverlay ? 'yes' : 'no'}, song titles ${features.lockNames ? (features.lockTitles ? 'yes' : 'no') : 'not in this build'}` : 'off'}`);
  return lines.join('\n');
}

// The report with what Android recorded about how Machina's processes ended (crashes, a phone
// stopping it): for Copy report, too long to show on the page. Read when the About page opens, so
// copying needs no wait (a clipboard write must follow the tap closely).
let diagnosticsText = '';
async function loadDiagnostics() {
  diagnosticsText = await diagnostics();
}
function fullReport() {
  return diagnosticsText ? `${report()}\n\n${diagnosticsText}` : report();
}

const songs = $('#songs');
function pickSongs() {
  if (locked) return; // no file picker over a locked phone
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
  setStill,
  frameRateNote,
  retryWallpaper,
  keepRunning,
  clock,
  wall,
  report,
  fullReport,
  loadDiagnostics,
  openAppSettings: () => Machina && Machina.openAppSettings().catch(() => {}),
  openBatterySettings: () => Machina && Machina.openBatterySettings().catch(() => {}),
  openOverlaySettings: () => Machina && Machina.openOverlaySettings().catch(() => {}),
  openNotificationAccess: () => Machina && Machina.openNotificationAccess().catch(() => {}),
  locked: () => locked,
  pickSongs,
  togglePause: () => set('paused', !settings.paused),
  telemetryWanted(on) {
    if (meters === on) return;
    meters = on;
    if (settings.paused) broadcast(); // a paused world reports only for the meters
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
  if (locked) return; // the lock screen offers nothing that opens another screen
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
// On the lock screen there is no gear and no hold; a quick sideways flick changes the world.
const fab = $('#fab');
const touch = $('#touch');
let fabTimer = 0;
function showFab() {
  if (locked) return; // the lock screen has its own buttons (lock.js)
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
  if (locked) lockUi.touch();
  else showFab();
  if (press) return; // one finger steers
  press = { id: e.pointerId, x: e.clientX, y: e.clientY, at: performance.now(), moved: false, held: false };
  try { touch.setPointerCapture(e.pointerId); } catch { /* a synthetic pointer */ }
  press.timer = locked ? 0 : setTimeout(() => {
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
  const ms = performance.now() - press.at;
  const tap = !press.moved && !press.held && ms < 350;
  const flick = locked && e.type === 'pointerup' ? swipeOf(e.clientX - press.x, e.clientY - press.y, ms) : null;
  press = null;
  if (flick) go(flick);
  else if (tap && e.type === 'pointerup' && settings.clickRipples && page) page.emit('click', point(e));
};
touch.addEventListener('pointerup', release);
touch.addEventListener('pointercancel', release);

// ------------------------------------------------------------------ lock screen mode (Android)

// On the lock screen the readout sits below the two round buttons.
const LOCK_BAR = 50;
function hudRoom() {
  const room = hudInset();
  return locked ? { ...room, top: room.top + LOCK_BAR } : room;
}

// The phone's music player, for the pill. "My music" plays in this page, where no key of the
// phone reaches it, so the pill drives it directly. Any other sound is another app's
// (MediaRemote.java): its song's name comes along only with notification access.
const ownMusic = () => settings.source === 'music' && sound.songs.length > 0;
const media = {
  async state() {
    if (ownMusic()) {
      const now = sound.nowPlaying;
      return { playing: !!(now && now.playing), title: (now && now.title) || '', artist: '', app: '' };
    }
    return Machina ? Machina.mediaState() : null;
  },
  async key(key) {
    if (ownMusic()) {
      if (key === 'toggle') sound.toggle();
      else if (key === 'next') sound.next();
      else sound.previous();
    } else if (Machina) {
      await Machina.mediaKey({ key });
    }
  },
};

const lockUi = new LockUi($('#lock'), {
  scenes: () => scenes.filter((m) => !failed.has(m.id)),
  current,
  title: (m) => splitName(m.name)[0],
  poster: (m) => posterOf(m, paletteOf(m)),
  thumb: thumbOf,
  pick: setScene,
  unlock: () => Machina && Machina.unlock().catch(() => {}),
  media,
});

// The native side says when the app is in front of a locked phone and when that ends
// (LockScreen.java). leaving: the unlock also sends the app behind what was open before.
function setLocked(on, leaving = false) {
  if (on === locked) return;
  locked = on;
  document.documentElement.classList.toggle('locked', on);
  if (on) {
    lockStage = true;
    ui.close();
    clearTimeout(fabTimer);
    fab.classList.add('away');
    $('#hint').hidden = true;
    if (press) clearTimeout(press.timer); // a hold begun before the lock opens nothing
    lockUi.show();
  } else {
    lockUi.hide();
    // Back in the app, its own world returns. A visit that ends behind what was open keeps the
    // lock screen's world until the app is opened (setHidden).
    if (!leaving && !hidden) lockStage = false;
    showFab();
  }
  log(`lock screen: ${on ? 'showing' : leaving ? 'over, stepping back' : 'over'}`);
  broadcast(); // the world on stage, and the readout's place
}

function applyLock(r) {
  const changed = features.lockOverlay !== !!r.overlay || features.lockTitles !== !!r.titles;
  features.lockOverlay = !!r.overlay;
  features.lockTitles = !!r.titles;
  setLocked(!!r.locked);
  if (changed) ui.render();
}

// The mode's two switches go to the native side, which needs them when the phone locks while
// this page is not running (LockMode.java). It answers with where things stand.
async function tellLockMode() {
  if (!Machina || !features.lockMode) return;
  try {
    applyLock(await Machina.setLockMode({ lockScreen: settings.lockScreen, lockKeepOn: settings.lockKeepOn }));
  } catch {
    // the mode stays as it was
  }
}

async function checkLock() {
  if (!Machina || !features.lockMode) return;
  try {
    applyLock(await Machina.lockState());
  } catch {
    // asked again the next time the app is seen
  }
}

// ------------------------------------------------------------------ the app's life

async function setHidden(h) {
  if (h === hidden) return;
  hidden = h;
  if (page) page.emit('covered', h);
  if (!h) resolution.restart(performance.now()); // what was measured before is stale
  broadcast(); // and nothing to report while hidden (telemetry)
  if (h) {
    await sound.pause();
    keepAwake(false);
    store.flush();
  } else {
    await sound.resume();
    if (settings.keepAwake) keepAwake(true);
    // The wallpaper may have been changed in the system's settings meanwhile, or put back by the
    // phone; and the phone may have dropped the refresh rate asked for while Machina was away.
    checkWallpaper();
    matchDisplay();
    // In front of a locked phone, or open? Seen on the lock screen, its buttons show for a moment.
    // Open, the app's own world returns if the lock screen's was left on stage.
    if (locked) lockUi.wake();
    checkLock().then(() => {
      if (hidden || locked || !lockStage) return;
      lockStage = false;
      broadcast();
    });
  }
}
document.addEventListener('visibilitychange', () => setHidden(document.hidden));

if (App) {
  App.addListener('appStateChange', ({ isActive }) => setHidden(!isActive));
  App.addListener('backButton', () => {
    // On the lock screen: an open pill or strip closes; else Machina steps back and the phone's
    // own lock screen is there.
    if (locked) {
      if (!lockUi.back()) App.minimizeApp();
      return;
    }
    if (ui.isOpen) ui.close();
    else if (!ui.welcoming) App.minimizeApp();
  });
}

let resizeTimer = 0;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    const next = measureInset();
    if (JSON.stringify(next) !== JSON.stringify(inset)) {
      inset = next;
      broadcast();
    }
  }, 250);
});

// ------------------------------------------------------------------ start

tint();
applyFeatures(features);
// Android tells when the panel changes its rate (power saving, the phone's own choice).
if (Machina && platform === 'android') Machina.addListener('display', (e) => setDisplayHz(Number(e && e.hz) || 0)).catch(() => {});
matchDisplay();
checkWallpaper();
// The live wallpaper reads the settings from what the app last handed it: hand them over now too,
// for an install updated from a version that didn't.
if (Machina && platform === 'android') Machina.settingsSaved({ json: JSON.stringify(settings) }).catch(() => {});
// Lock screen mode: the native side gets the switches (an app restored from a backup has them
// only here) and says whether this start is in front of a locked phone, before the first world
// loads: there it is the lock screen's.
if (Machina && features.lockMode) {
  Machina.addListener('lock', (e) => setLocked(!!(e && e.locked), !!(e && e.leaving))).catch(() => {});
  await tellLockMode();
}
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
