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
export function rendererSettings(s, { meta, fallbackMeta, covered, telemetry = false, hudInset = null, fps = s.fps }) {
  return {
    quality: s.quality,
    fps,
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
    displayHz: 0, // measured by the page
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
  return { ...s, fps: Math.min(s.fps, WALLPAPER_FPS), source };
}
