// The phone's settings: the desktop app's (src/main/settings-store.js) where they mean the same
// thing on a phone, with the same value rules, plus what only a phone has (where the sound comes
// from, keeping the screen on, lock screen mode). Kept with @capacitor/preferences, which the system does not clear
// the way it may clear a web view's storage; localStorage in a desktop browser.

import { Preferences } from './native.js';

const KEY = 'machina.settings.v1';

export const DEFAULTS = {
  scene: 'machina',
  palettes: {}, // { [sceneId]: paletteId }
  favorites: [],
  rungs: {}, // { [sceneId]: [rung, fps, seen?] } the resolution and frame rate each world settled on here (render.js); seen: when the phone last showed that it holds no more than a capped rate (epoch ms)
  quality: 'balanced', // phones run cooler on the lighter tier; High and Ultra are one tap away
  fps: 60,
  sensitivity: 1,
  followMouse: true, // the eyes follow your finger
  clickRipples: true, // a tap sends a ripple through the world
  hudStyle: 'minimal', // 'full' | 'minimal' | 'clock' | 'off'
  nowPlaying: true,
  paused: false,
  allowSleep: true,
  sleepAfter: 20,
  look: { brightness: 1, bloom: 1, grain: 1, scanlines: 1, fringe: 1, vignette: 1 },
  intensity: 1,
  cameraMotion: 1,
  source: 'demo', // 'mic' | 'music' | 'system' | 'demo': what the singer hears
  keepAwake: true,
  sharpFirst: true, // a sharp picture comes before a frame rate above 60 (render.js, floor)
  wallpaperSharp: false, // the live wallpaper may draw more pixels (page.js, wallpaperRung)
  wallpaperHold: true, // ...and keeps its picture while the home screen moves (wallpaper.js, hold)
  lockScreen: false, // Android: the app shows over the phone's lock screen (LockScreen.java, lock.js)
  lockKeepOn: true, // and keeps the screen on there until the power button
  lockScene: null, // the lock screen's own world; null: the app's
  welcomed: false,
};

const oneOf = (...values) => (v) => values.includes(v);
const inRange = (lo, hi) => (v) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
const isBoolean = (v) => typeof v === 'boolean';
const isName = (v) => typeof v === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(v);
const isPlain = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

export const RULES = {
  scene: isName,
  quality: oneOf('ultra', 'high', 'balanced', 'battery'),
  fps: oneOf(30, 60, 120),
  sensitivity: oneOf(0.6, 1, 1.6, 2.4),
  sleepAfter: oneOf(10, 20, 60, 300),
  followMouse: isBoolean,
  clickRipples: isBoolean,
  hudStyle: oneOf('full', 'minimal', 'clock', 'off'),
  nowPlaying: isBoolean,
  paused: isBoolean,
  allowSleep: isBoolean,
  intensity: inRange(0.3, 1.3),
  cameraMotion: inRange(0, 1.5),
  source: oneOf('mic', 'music', 'system', 'demo'),
  keepAwake: isBoolean,
  sharpFirst: isBoolean,
  wallpaperSharp: isBoolean,
  wallpaperHold: isBoolean,
  lockScreen: isBoolean,
  lockKeepOn: isBoolean,
  lockScene: (v) => v === null || isName(v),
  welcomed: isBoolean,
};

const multiplier = inRange(0, 2);
const LOOK = { brightness: inRange(0.3, 1), bloom: multiplier, grain: multiplier, scanlines: multiplier, fringe: multiplier, vignette: multiplier };

// The usable part of what was stored; the default for the rest.
export function clean(raw) {
  const out = structuredClone(DEFAULTS);
  if (!isPlain(raw)) return out;
  for (const [key, rule] of Object.entries(RULES)) if (rule(raw[key])) out[key] = raw[key];
  if (isPlain(raw.palettes)) {
    for (const [scene, palette] of Object.entries(raw.palettes)) if (isName(scene) && isName(palette)) out.palettes[scene] = palette;
  }
  // (`levels`, up to 1.3.3, is not read: its rungs stood for other pixel counts.)
  if (isPlain(raw.rungs)) {
    for (const [scene, r] of Object.entries(raw.rungs)) {
      if (isName(scene) && Array.isArray(r) && Number.isInteger(r[0]) && r[0] >= 0 && r[0] <= 12 && typeof r[1] === 'number' && r[1] >= 15 && r[1] <= 240) out.rungs[scene] = Number.isFinite(r[2]) && r[2] > 0 ? [r[0], r[1], Math.round(r[2])] : [r[0], r[1]];
    }
  }
  if (Array.isArray(raw.favorites)) out.favorites = [...new Set(raw.favorites.filter(isName))].slice(0, 100);
  if (isPlain(raw.look)) {
    for (const [part, rule] of Object.entries(LOOK)) if (rule(raw.look[part])) out.look[part] = raw.look[part];
  }
  return out;
}

export function validLook(part, value) {
  return Object.hasOwn(LOOK, part) && LOOK[part](value);
}

async function read() {
  try {
    if (Preferences) {
      const { value } = await Preferences.get({ key: KEY });
      return value ? JSON.parse(value) : null;
    }
    const value = localStorage.getItem(KEY);
    return value ? JSON.parse(value) : null;
  } catch {
    return null; // unreadable: start from the defaults
  }
}

async function write(value) {
  const text = JSON.stringify(value);
  try {
    if (Preferences) await Preferences.set({ key: KEY, value: text });
    else localStorage.setItem(KEY, text);
  } catch {
    // storage full or blocked: the change lasts for this session only
  }
}

export class Store {
  // onSaved(json) after each write: the Android live wallpaper runs in a process of its own and
  // hears about new settings from it (MachinaPlugin.settingsSaved).
  constructor({ onSaved = null } = {}) {
    this.settings = structuredClone(DEFAULTS);
    this._timer = 0;
    this.onSaved = onSaved;
  }

  async _write() {
    await write(this.settings);
    if (this.onSaved) {
      try {
        await this.onSaved(JSON.stringify(this.settings));
      } catch {
        // nobody to tell (no live wallpaper, or a desktop browser)
      }
    }
  }

  async load() {
    const stored = await read();
    this.settings = clean(stored);
    // A first start on a phone with little memory (Chrome reports up to 8 GB) begins on Saver.
    const memory = typeof navigator !== 'undefined' ? Number(navigator.deviceMemory) : 0;
    if (!stored && memory > 0 && memory <= 3) this.settings.quality = 'battery';
    return this.settings;
  }

  // A run of changes (a dragged slider) is one write.
  save() {
    clearTimeout(this._timer);
    this._timer = setTimeout(() => this._write(), 250);
  }

  flush() {
    clearTimeout(this._timer);
    return this._write();
  }
}
