// Machina's live wallpaper page (Android): the phone app's shell without its controls. The
// wallpaper service (android/.../MachinaWallpaperService.java) shows this page behind the home
// screen and on the lock screen. It calls in through window.wallpaper below and answers through
// window.MachinaHost. Like the app's shell, this page plays Electron's main process for the
// desktop app's wallpaper page, src/renderer/index.html, which runs unchanged in the frame #stage
// (mobile/bridge.js connects it). The world, its colors and the look are the app's saved settings.

import { clean } from './store.js';
import { Sound, decodePcm16, pcm16ToFloat } from './sound.js';
import { Page, bridge, paletteFor, rendererSettings, wallpaperSettings, wallpaperQuality, wallpaperRung } from './page.js';
import { Resolution, renderFor, goalFps, LEVELS } from './render.js';

// The page's review flags (src/renderer/main.js DEBUG, e.g. #postlog for GPU timings) pass through.
const RENDERER = `src/renderer/index.html${location.hash}`;
const host = window.MachinaHost || null;
const log = (msg) => (host ? host.log(String(msg)) : console.log(`[wallpaper] ${msg}`));

// What Android says. Calls can come as soon as state() below is asked: they are kept until the
// rest of this page is ready.
// displayHz: the phone's own display (the virtual display the page draws on says 60 whatever the
// panel does, while the page's frames follow the panel).
// held: the world keeps its picture for a moment (hold below).
const state = { covered: false, preview: false, microphone: false, sharing: false, insets: null, displayHz: 0, held: false };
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
    if (!ready) return;
    fingerAt(x, y);
    if (page) page.emit('cursor', { x, y });
  },
  // A finger is on the home screen (true), or up again (false).
  held(on) {
    if (ready) fingerDown(!!on);
  },
  // The home screen animates by itself for about this long (its zoom changed).
  still(ms) {
    if (ready) keepStill(Number(ms) || 0);
  },
  // The launcher says the tap fell on its empty space: nothing of its own moves for it.
  settled() {
    if (!ready) return;
    hold.down = false;
    hold.until = 0;
    evalHold();
  },
  tap(x, y) {
    if (ready && page && settings.clickRipples) page.emit('click', { x, y });
  },
  insets(insets) {
    state.insets = insets;
    if (ready) broadcast();
  },
  // The app saved new settings. Behind the app (covered) nothing is rebuilt: the wallpaper reads
  // them when it is seen again, so a world picked in the app does not build twice at once.
  settingsChanged() {
    if (!ready) return;
    if (!state.covered) return onStoredSettings();
    // Covered, one thing can't wait: whether to keep "This phone" sharing alive for this
    // wallpaper, which the app checks when it closes.
    if (host) host.systemAudio(read().source === 'system');
  },
  sharing(on) {
    state.sharing = !!on;
    if (ready) log(`sharing ${state.sharing ? 'started' : 'stopped'}`);
  },
  // What the phone plays (Android's playback capture, started in the app): 16-bit PCM as base64,
  // where the binary channel below is missing.
  pcm(rate, data) {
    if (ready && page && source === 'system' && !state.covered) page.pcm(rate, decodePcm16(data));
  },
  // The phone's display changed its refresh rate.
  display(hz) {
    const rate = Number(hz) || 0;
    if (!rate || Math.abs(rate - state.displayHz) <= 0.5) return;
    state.displayHz = rate;
    if (!ready) return;
    resolution.restart(performance.now());
    broadcast();
  },
};

// The same samples as raw bytes (MachinaWallpaperService's MachinaPcm channel, 48 kHz): no script
// is compiled for each one, as window.wallpaper.pcm needs.
const pcmChannel = window.MachinaPcm || null;
if (pcmChannel && typeof pcmChannel.postMessage === 'function') {
  pcmChannel.onmessage = (e) => {
    if (ready && page && source === 'system' && !state.covered && e && e.data instanceof ArrayBuffer) page.pcm(48000, pcm16ToFloat(e.data));
  };
  pcmChannel.postMessage('hello');
}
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

// A wallpaper shares the GPU with the home screen, which needs it at 60-120 frames a second while
// it moves. So it draws 30 frames a second at most, in the Balanced tier at most, at the one rung
// the app's own measurements leave room for (page.js wallpaperRung), and it steps down from there
// whenever it misses its 30. It never steps up by itself: its frame rate can't tell it may.
const BUDGETS = LEVELS.map((rung) => rung.budget);
const resolution = new Resolution({ level: 5, sharpest: 5, log, onChange: () => broadcast() });

let rungNow = -1;
function applyDetail() {
  const rung = wallpaperRung(settings, BUDGETS);
  if (rung === rungNow) return;
  rungNow = rung;
  resolution.sharpest = rung;
  resolution.level = resolution.clampLevel(rung);
  resolution.forget(performance.now());
}
const fpsNow = () => (resolution.fpsCap ? Math.min(settings.fps, resolution.fpsCap) : settings.fps);

// While the home screen moves, the launcher draws 60 to 120 frames a second on the same GPU: its
// pages, its drawer, the shade, an app that opens or closes. A world frame in between makes it
// miss one of its own. So the world keeps its picture for those moments (src/renderer/main.js,
// settings.hold): while a finger is on the home screen and a moment after it lifts (the fling, or
// the app the tap opens), while the launcher zooms the wallpaper, and for the first moment after
// the wallpaper comes back into view (an app closing over it). A finger that rests, or an end
// that never comes, lets go by itself. "Still while the home screen moves" (Look) turns it off,
// for a phone with GPU to spare.
const HOLD_TAIL_MS = 300; // after the finger is up
const HOLD_REST_MS = 1200; // a finger that has not moved this long rests, or its end was missed
const HOLD_SEEN_MS = 350; // after coming back into view
const HOLD_STEP = 0.02; // of half the screen: less is a resting finger's tremble, not a move
// down: a finger is on the home screen, at x, y when it last moved (movedAt); until: held this long
// whatever the finger does.
const hold = { down: false, x: NaN, y: NaN, movedAt: 0, until: 0, timer: 0 };
function evalHold() {
  clearTimeout(hold.timer);
  hold.timer = 0;
  const now = performance.now();
  const rest = hold.down ? hold.movedAt + HOLD_REST_MS : 0;
  const end = Math.max(rest, hold.until);
  const on = settings.wallpaperHold !== false && !state.covered && now < end;
  if (on !== state.held) {
    state.held = on;
    if (!on) resolution.restart(now); // (frames around a hold say nothing about the GPU)
    broadcast();
  }
  if (on) hold.timer = setTimeout(evalHold, Math.max(20, end - now));
}
function fingerDown(on) {
  const now = performance.now();
  if (on) {
    hold.movedAt = now;
    hold.x = NaN; // (the touch's first cursor says where)
    hold.y = NaN;
  } else if (hold.down) {
    hold.until = Math.max(hold.until, now + HOLD_TAIL_MS);
  }
  hold.down = on;
  evalHold();
}
function fingerAt(x, y) {
  if (!hold.down || Math.abs(x - hold.x) + Math.abs(y - hold.y) <= HOLD_STEP) return;
  hold.x = x;
  hold.y = y;
  hold.movedAt = performance.now();
  if (!state.held) evalHold(); // it rested, and moves again
}
function keepStill(ms) {
  hold.until = Math.max(hold.until, performance.now() + Math.min(2000, Math.max(0, ms)));
  evalHold();
}

const forPage = () => rendererSettings({ ...settings, quality: wallpaperQuality(settings) }, {
  meta: current(),
  fallbackMeta: byId.get('machina') || scenes[0],
  covered: state.covered,
  telemetry: !state.covered && !settings.paused,
  hudInset: hudInset(),
  fps: fpsNow(),
  displayHz: state.displayHz,
  hold: state.held,
  render: renderFor(resolution.level, window.innerWidth, window.innerHeight, window.devicePixelRatio || 1),
});

function broadcast() {
  const p = paletteFor(settings, current());
  if (host) host.colors(p.primary, p.secondary, p.accent); // the system's colors follow the world
  if (page) page.emit('settings', page.clone(forPage()));
}

const stage = document.getElementById('stage');
function reloadStage() {
  // (Said like the page's own "reloading: ...": Android takes no touches while a world builds.)
  log('reloading: the sound source changed');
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
  const was = current().id;
  settings = next;
  source = settings.source;
  applyDetail();
  if (settings.scene !== before.scene) failed.delete(settings.scene);
  // Another world builds: its own picture shows meanwhile, not the old world blurred; and what was
  // too slow for the last one says nothing about it.
  if (current().id !== was) {
    showPoster();
    resolution.forget(performance.now());
  }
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
    resolution.restart(performance.now());
    return bridge(self, {
      demo: source === 'demo',
      settings: forPage,
      sceneFailed,
      // The goal comes from the phone's display: the page's frames follow the panel's refresh.
      // (Asleep or held, the world draws slower or not at all on purpose: nothing to learn from.)
      telemetry: (d) => resolution.sample(Number(d.fps) || 0, state.held || Number(d.sleep) > 0.5 ? 0 : goalFps(fpsNow(), state.displayHz || 60), performance.now(), Number(d.ms) || 0, state.displayHz),
      log: (msg) => {
        // The world is drawing: the poster can go.
        if (msg.includes('] started:')) hidePoster();
        log(msg);
      },
    });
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
  // Covered, nothing draws anyway, and the finger that was down is some other app's by now. Back
  // in view, whatever uncovered it (an app closing, the unlock) animates for a moment.
  hold.down = false;
  hold.until = state.covered ? 0 : performance.now() + HOLD_SEEN_MS;
  clearTimeout(hold.timer);
  hold.timer = 0;
  state.held = false;
  if (!state.covered) {
    resolution.restart(performance.now()); // what was measured before is stale
    onStoredSettings();
    state.held = settings.wallpaperHold !== false;
    if (state.held) hold.timer = setTimeout(evalHold, HOLD_SEEN_MS);
    broadcast(); // the hold and the reports reach the page before it draws again
  }
  if (page) page.emit('covered', state.covered);
  if (state.covered) broadcast(); // no reports while covered (telemetry)
  listen();
}

// ------------------------------------------------------------------ the poster

// A picture of the world shows at once, while the world builds (seconds on a phone), so the home
// screen is never black: a wallpaper that stays black reads as one that didn't apply. The portrait
// posters are frames of the same world (scripts/make-posters.js); a color set without one (a
// custom one) shows the gallery preview underneath instead.
const poster = document.getElementById('poster');
function showPoster() {
  const meta = current();
  const p = paletteFor(settings, meta);
  const file = (meta.thumbs && meta.thumbs[p.id]) || meta.thumb;
  const layers = [`url("posters/${encodeURIComponent(meta.id)}-${encodeURIComponent(p.id)}.jpg")`];
  if (file) layers.push(`url("src/renderer/scenes/${encodeURIComponent(meta.id)}/${file}")`);
  poster.style.backgroundImage = layers.join(', ');
  poster.classList.remove('gone');
}
function hidePoster() {
  setTimeout(() => poster.classList.add('gone'), 600);
}

// ------------------------------------------------------------------ start

settings = read();
source = settings.source;
applyDetail();
showPoster();
stage.src = RENDERER;
ready = true;
broadcast();
listen();
log(`wallpaper ready: scene=${current().id} source=${source} preview=${state.preview} covered=${state.covered}`);
