// Machina's live wallpaper page (Android): the phone app's shell without its controls. The
// wallpaper service (android/.../MachinaWallpaperService.java) shows this page behind the home
// screen and on the lock screen. It calls in through window.wallpaper below and answers through
// window.MachinaHost. Like the app's shell, this page plays Electron's main process for the
// desktop app's wallpaper page, src/renderer/index.html, which runs unchanged in the frame #stage
// (mobile/bridge.js connects it). The world, its colors and the look are the app's saved settings.

import { clean } from './store.js';
import { Sound, decodePcm16 } from './sound.js';
import { Page, bridge, paletteFor, rendererSettings, wallpaperSettings } from './page.js';

const RENDERER = 'src/renderer/index.html';
const host = window.MachinaHost || null;
const log = (msg) => (host ? host.log(String(msg)) : console.log(`[wallpaper] ${msg}`));

// What Android says. Calls can come as soon as state() below is asked: they are kept until the
// rest of this page is ready.
const state = { covered: false, preview: false, microphone: false, sharing: false, insets: null };
let ready = false;
let settings = null;
let source = 'demo';
let page = null;

window.wallpaper = {
  covered(c) {
    state.covered = !!c;
    if (ready) onCovered();
  },
  // A finger on the home screen: the desktop's cursor, and a tap is its click.
  cursor(x, y) {
    if (ready && page) page.emit('cursor', { x, y });
  },
  tap(x, y) {
    if (ready && page && settings.clickRipples) page.emit('click', { x, y });
  },
  insets(insets) {
    state.insets = insets;
    if (ready) broadcast();
  },
  settingsChanged() {
    if (ready) onStoredSettings();
  },
  sharing(on) {
    state.sharing = !!on;
    if (ready) log(`sharing ${state.sharing ? 'started' : 'stopped'}`);
  },
  // What the phone plays (Android's playback capture, started in the app): 16-bit PCM as base64.
  pcm(rate, data) {
    if (ready && page && source === 'system' && !state.covered) page.pcm(rate, decodePcm16(data));
  },
};
if (host) Object.assign(state, JSON.parse(host.state()));

const scenes = await fetch('mobile/scenes.json').then((r) => r.json());
const byId = new Map(scenes.map((m) => [m.id, m]));
const failed = new Set(); // worlds that could not run here, while this page lives

// The app's settings as the wallpaper uses them (page.js, wallpaperSettings).
function read() {
  let stored = null;
  try {
    stored = JSON.parse((host && host.settings()) || 'null');
  } catch {
    stored = null; // unreadable: the defaults
  }
  state.microphone = host ? host.microphone() : false;
  return wallpaperSettings(clean(stored), { microphone: state.microphone });
}

function current() {
  const m = byId.get(settings.scene);
  return m && !failed.has(m.id) ? m : byId.get('machina') || scenes[0];
}

// Room the readout leaves for the status bar, the cutout and the navigation bar.
function hudInset() {
  const i = state.insets || {};
  const px = (v) => Math.round(Number(v) || 0) + 14;
  return { top: px(i.top), right: px(i.right), bottom: px(i.bottom), left: px(i.left) };
}

const forPage = () => rendererSettings(settings, { meta: current(), fallbackMeta: byId.get('machina') || scenes[0], covered: state.covered, hudInset: hudInset() });

function broadcast() {
  const p = paletteFor(settings, current());
  if (host) host.colors(p.primary, p.secondary, p.accent); // the system's colors follow the world
  if (page) page.emit('settings', page.clone(forPage()));
}

const stage = document.getElementById('stage');
function reloadStage() {
  try {
    stage.contentWindow.location.reload();
  } catch {
    stage.src = RENDERER;
  }
}

// The app saved new settings, or the wallpaper comes back into view (the microphone may have been
// allowed meanwhile): a new world reloads the page behind its fade, as in the app.
function onStoredSettings() {
  const before = settings;
  const next = read();
  if (JSON.stringify(next) === JSON.stringify(before)) return;
  settings = next;
  source = settings.source;
  if (settings.scene !== before.scene) failed.delete(settings.scene);
  // The page picks its demo signal or a live stream as it loads.
  if ((before.source === 'demo') !== (source === 'demo')) reloadStage();
  else broadcast();
  listen();
}

function sceneFailed(id, message) {
  if (!byId.has(id) || id === 'machina' || failed.has(id)) return;
  failed.add(id);
  log(`${id} could not start (${message}); Machina sings instead`);
  broadcast();
}

window.MachinaShell = {
  connect(win) {
    if (page) page.alive = false;
    const self = new Page(win, log);
    page = self;
    win.addEventListener('pagehide', () => {
      self.alive = false;
      if (page === self) page = null;
    });
    return bridge(self, { demo: source === 'demo', settings: forPage, sceneFailed, log });
  },
};

// ------------------------------------------------------------------ sound

let lastStatus = '';
const sound = new Sound({
  player: document.createElement('audio'), // (songs play only in the app)
  log,
  onPcm: (rate, samples) => { if (page) page.pcm(rate, samples); },
  onChange: () => {
    if (sound.status === lastStatus) return;
    lastStatus = sound.status;
    log(`sound: ${sound.source} ${sound.status}${sound.message ? ` (${sound.message})` : ''}`);
  },
});

// The microphone is open only while the wallpaper can be seen: Sound.pause() lets it go and
// resume() takes it again. What the phone plays comes from Android while sharing is on. One change
// at a time, in order.
let listening = Promise.resolve();
function listen() {
  listening = listening.then(async () => {
    if (host) host.systemAudio(source === 'system');
    if (source !== 'mic') {
      if (sound.mic || sound.status === 'paused') await sound.halt();
      return;
    }
    if (state.covered) {
      if (sound.mic) await sound.pause();
    } else if (sound.source === 'mic' && sound.status === 'paused') {
      await sound.resume();
    } else if (!sound.mic) {
      await sound.use('mic');
      if (sound.ctx && sound.ctx.state !== 'running') await sound.ctx.resume().catch(() => {});
    }
  }).catch((err) => log(`listening failed: ${err && err.message}`));
}

function onCovered() {
  if (!state.covered) onStoredSettings();
  if (page) page.emit('covered', state.covered);
  listen();
}

// ------------------------------------------------------------------ start

settings = read();
source = settings.source;
stage.src = RENDERER;
ready = true;
broadcast();
listen();
log(`wallpaper ready: scene=${current().id} source=${source} preview=${state.preview} covered=${state.covered}`);
