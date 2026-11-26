// The phone's settings: the desktop app's (src/main/settings-store.js) where they mean the same
// thing on a phone, with the same value rules, plus what only a phone has (where the sound comes
// from, keeping the screen on). Kept with @capacitor/preferences, which the system does not clear
// the way it may clear a web view's storage; localStorage in a desktop browser.

import { Preferences } from './native.js';

const KEY = 'machina.settings.v1';

export const DEFAULTS = {
  scene: 'machina',
  palettes: {}, // { [sceneId]: paletteId }
  favorites: [],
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
  constructor() {
    this.settings = structuredClone(DEFAULTS);
    this._timer = 0;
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
    this._timer = setTimeout(() => write(this.settings), 250);
  }

  flush() {
    clearTimeout(this._timer);
    return write(this.settings);
  }
}
