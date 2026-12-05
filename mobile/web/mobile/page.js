// The wallpaper page's side of Electron's main process, shared by the phone app's shell
// (mobile/shell.js) and the Android live wallpaper's page (mobile/wallpaper.js). Each hosts the
// desktop app's src/renderer/index.html, unchanged, in a frame; that page reaches its host through
// window.MachinaShell.connect() (mobile/bridge.js) and gets back what bridge() below returns, the
// same `window.machina` interface src/main/preload.js gives it on Windows.

// Settings, the covered state and the song are states, not events: what arrives before the page
// listens is kept and handed over (src/main/preload.js, sticky).
const STICKY = new Set(['settings', 'covered', 'nowPlaying']);

// One wallpaper page while it lives.
export class Page {
  constructor(win, log = console.log) {
    this.win = win;
    this.log = log;
    this.alive = true;
    this.listeners = {};
    this.waiting = {};
  }

  on(channel, fn) {
    (this.listeners[channel] ||= []).push(fn);
    if (!STICKY.has(channel) || !(channel in this.waiting)) return;
    const value = this.waiting[channel];
    delete this.waiting[channel];
    Promise.resolve().then(() => { if (this.alive) fn(value); });
  }

  emit(channel, payload) {
    if (!this.alive) return;
    const list = this.listeners[channel];
    if (!list || !list.length) {
      if (STICKY.has(channel)) this.waiting[channel] = payload;
      return;
    }
    for (const fn of list) {
      try {
        fn(payload);
      } catch (err) {
        this.log(`page listener (${channel}) failed: ${err && err.message}`);
      }
    }
  }

  pcm(rate, samples) {
    const list = this.alive && this.listeners.pcm;
    if (list) for (const fn of list) fn(rate, samples);
  }

  // Plain data made in the page's own realm, so nothing it keeps belongs to this one.
  clone(value) {
    try {
      return this.win.JSON.parse(JSON.stringify(value));
    } catch {
      return JSON.parse(JSON.stringify(value));
    }
  }
}

// `window.machina` for one page. settings() makes what getSettings() answers.
export function bridge(page, { demo, settings, telemetry = () => {}, sceneFailed = () => {}, log = console.log }) {
  return {
    demo,
    snapshot: false,
    snapshotAt: 3.4,
    wallpaper: true,
    // The answer holds the settings and the covered state: what was kept is older.
    getSettings: async () => {
      delete page.waiting.settings;
      delete page.waiting.covered;
      return page.clone(settings());
    },
    onSettings: (fn) => page.on('settings', fn),
    onCursor: (fn) => page.on('cursor', fn),
    onCovered: (fn) => page.on('covered', fn),
    onPcm: (fn) => page.on('pcm', fn),
    onClick: (fn) => page.on('click', fn),
    onNowPlaying: (fn) => page.on('nowPlaying', fn),
    telemetry: (data) => telemetry(data),
    log: (msg) => log(`[renderer] ${msg}`),
    snapshotReady() {},
    sceneFailed: (id, message) => sceneFailed(String(id), String(message)),
  };
}

// The chosen color set of a world, or its default.
export function paletteFor(settings, meta) {
  const id = settings.palettes[meta.id] || meta.defaultPalette;
  return meta.palettes.find((p) => p.id === id) || meta.palettes.find((p) => p.id === meta.defaultPalette) || meta.palettes[0];
}

// What the wallpaper page gets for a scene (src/main/main.js, pageMeta): no gallery files.
export const pageMeta = (m) => m && { ...m, thumb: undefined, thumbs: undefined };

// The same shape src/main/main.js (rendererSettings) sends the desktop's wallpaper page.
// What a phone's GPU drops from a quality tier (src/renderer/main.js tierOverrides): multisampling,
// which a phone's tiled GPU resolves at a high price (FXAA smooths the edges instead), and the
// reload of old pixels before each pass of the picture pipeline (post.js invalidate). And the
// tier's own render scale: the rung (render.js) alone says how many pixels a phone renders. With
// both, Balanced rendered 64% of its rung's pixels and Saver 36% (up to 1.3.3).
export const PHONE_TIER = { msaa: 0, invalidate: true, scale: 1 };

export function rendererSettings(s, { meta, fallbackMeta, covered, telemetry = false, hudInset = null, fps = s.fps, standbyFps = 0, displayHz = 0, hold = false, render = {} }) {
  return {
    // How many pixels a frame may cost (src/renderer/main.js resize: maxPixelRatio, renderBudget,
    // renderScale), from the shell's resolution control (render.js).
    ...render,
    quality: s.quality,
    tierOverrides: PHONE_TIER,
    fps,
    // The rate while nothing is heard (src/renderer/main.js targetFps). The desktop wallpaper
    // drops to 30 then; the app, which someone is looking at, keeps its own (0: the page's 30).
    ...(standbyFps > 0 ? { standbyFps } : {}),
    sensitivity: s.sensitivity,
    followMouse: s.followMouse,
    clickRipples: s.clickRipples,
    hud: s.hudStyle !== 'off',
    hudStyle: s.hudStyle,
    nowPlaying: s.nowPlaying,
    paused: s.paused,
    allowSleep: s.allowSleep,
    sleepAfter: s.sleepAfter,
    look: s.look,
    intensity: s.intensity,
    cameraMotion: s.cameraMotion,
    onBattery: false, // a phone always is; the quality setting is the power choice here
    covered,
    nativeAudio: s.source !== 'demo',
    sceneMeta: pageMeta(meta),
    palette: paletteFor(s, meta),
    fallbackMeta: pageMeta(fallbackMeta),
    wallpaperOptions: {},
    telemetry,
    displayHz, // the panel's rate when Android told it; 0: the page measures it
    // With that rate known, the page wakes only for the refreshes it draws (main.js sparseFrame):
    // the ones in between cost a phone's busy main thread a frame each.
    sparseFrames: true,
    // The live wallpaper keeps its picture while a finger drags the home screen (main.js holding).
    hold: hold === true,
    hudInset,
    hudCorner: 'auto',
  };
}

// ------------------------------------------------------------------ the live wallpaper (Android)

export const WALLPAPER_FPS = 30;

// What the live wallpaper (mobile/wallpaper.js) makes of the app's settings: at most 30 frames a
// second, and a sound source it can use behind the home screen. Nobody taps a wallpaper, so it
// only uses the microphone if the app was already allowed to, and songs from "My music" play only
// inside the app. Both fall back to the demo beat.
export function wallpaperSettings(s, { microphone = false } = {}) {
  let source = s.source;
  if (source === 'music' || (source === 'mic' && !microphone)) source = 'demo';
  return { ...s, fps: Math.min(s.fps, WALLPAPER_FPS), appFps: s.fps, source };
}

// The wallpaper's tier: Balanced at most (no shadow maps, depth of field or light rays: they cost
// a frame more than they show behind icons), Saver where the app runs it.
export const wallpaperQuality = (s) => (s.quality === 'battery' ? 'battery' : 'balanced');

// The rung (render.js LEVELS) the wallpaper renders at. Its own frame rate can't say how much of
// the GPU it takes: 30 frames a second hold long after the home screen has none left. What the app
// learned can (store.js `rungs`: the rung and the frame rate a world settled on there): the
// wallpaper gets about a third of that at its own rate. "Sharper live wallpaper" is the user's
// call for more; a world the app has not measured starts in the middle.
const WALLPAPER_SHARE = 0.35;
export function wallpaperRung(s, budgets) {
  const last = budgets.length - 1;
  if (s.wallpaperSharp) return Math.min(3, last);
  const learned = s.rungs && s.rungs[s.scene];
  if (!Array.isArray(learned) || !Number.isInteger(learned[0]) || !(learned[1] > 0)) return Math.min(5, last);
  const [level, fps] = learned;
  const pixels = budgets[Math.min(last, Math.max(0, level))] * (fps / WALLPAPER_FPS) * WALLPAPER_SHARE;
  let rung = last;
  for (let i = last; i >= 3; i--) if (budgets[i] <= pixels * 1.05) rung = i; // (1.05: a rung a hair over still counts)
  return rung;
}
