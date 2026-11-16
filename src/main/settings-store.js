'use strict';

// settings.json: what is in it, what counts as a valid value, and reading and writing it safely.
// No Electron in here, so scripts/tests can load it.
//
// Every setting has a default in DEFAULTS and a validator: SETTING_RULES for the plain values the
// settings window may set directly, PARTS for the ones made of named parts (set a part at a time),
// CLEANERS for the structured ones that have their own handlers. The same validators check the file
// when it is loaded, so a hand-edited or damaged value falls back to its default instead of
// reaching the wallpaper.

const fs = require('fs');
const path = require('path');
const { isPlain, isName, entriesOf, inRange, oneOf } = require('./checks');
const { cleanCustomPalettes } = require('./palettes');
const { cleanHotkeys, parseAccelerator, ACTIONS: HOTKEY_ACTIONS } = require('./hotkeys');
const { cleanWindowState } = require('./window-state');

const QUALITIES = [
  ['ultra', 'Ultra'],
  ['high', 'High'],
  ['balanced', 'Balanced'],
  ['battery', 'Battery saver'],
];

const DEFAULTS = {
  scene: 'machina',
  palettes: {}, // per scene: { [sceneId]: paletteId }
  customPalettes: {}, // per scene: [{ id: 'custom-<n>', name, base, primary, secondary, accent }] (palettes.js)
  favorites: [], // scene ids
  quality: 'high',
  fps: 60,
  sensitivity: 1,
  followMouse: true,
  clickRipples: true, // clicks on the desktop reach the wallpaper
  whenCovered: 'pause', // behind a maximized or fullscreen app: 'pause' | 'slow' | 'keep'
  pauseWhenCovered: true, // the switch 1.2.0 had; follows whenCovered
  onBattery: 'keep', // on battery power: 'keep' | 'saver' | 'pause'
  hudStyle: 'full', // 'full' | 'minimal' | 'clock' | 'off'
  hud: true, // the switch 1.2.0 had; follows hudStyle
  nowPlaying: true, // the HUD names the track the PC is playing
  paused: false,
  allowSleep: true, // the character falls asleep (standby) after a stretch of silence
  sleepAfter: 20, // seconds of silence before standby
  look: { brightness: 1, bloom: 1, grain: 1, scanlines: 1, fringe: 1, vignette: 1 }, // multipliers on the scene's own look
  intensity: 1, // how hard the lights flash on a beat
  cameraMotion: 1, // 0 is a still camera
  rotate: { mode: 'off', minutes: 15, order: 'shuffle', pool: 'all', palettes: 'keep' }, // the playlist
  rotateBag: [], // what the shuffle has not played yet in its current round
  hotkeys: { next: '', previous: '', pause: '', settings: '' }, // global key combinations, '' = none
  wallpaperOptions: {}, // per added wallpaper: { effects, fit, props }
  window: { bounds: null, maximized: false, view: '' }, // where the settings window was left
  welcomed: true, // false from the first run until the welcome has been shown
  lastSeenVersion: '', // the version whose "what's new" has been read
};

// Options of added wallpapers. `effects`: how much of Machina's light show plays over a video, picture or
// portrait. `fit`: fill the screen (crop) or show the whole picture. `props`: a web wallpaper's settings.
const WALLPAPER_OPTION_DEFAULTS = { effects: 'subtle', fit: 'cover' };
const OPTION_RULES = {
  effects: (v) => ['off', 'subtle', 'full'].includes(v),
  fit: (v) => ['cover', 'contain'].includes(v),
  props: (v) => isPlain(v) && JSON.stringify(v).length < 20000,
};

const isBoolean = (v) => typeof v === 'boolean';

// Only known settings with sane values get through from the settings window.
const SETTING_RULES = {
  quality: (v) => QUALITIES.some(([q]) => q === v),
  fps: oneOf(30, 60, 120),
  sensitivity: oneOf(0.6, 1, 1.6, 2.4),
  sleepAfter: oneOf(10, 20, 60, 300),
  followMouse: isBoolean,
  clickRipples: isBoolean,
  hud: isBoolean,
  hudStyle: oneOf('full', 'minimal', 'clock', 'off'),
  nowPlaying: isBoolean,
  pauseWhenCovered: isBoolean,
  whenCovered: oneOf('pause', 'slow', 'keep'),
  onBattery: oneOf('keep', 'saver', 'pause'),
  paused: isBoolean,
  allowSleep: isBoolean,
  intensity: inRange(0.3, 1.3),
  cameraMotion: inRange(0, 1.5),
};

// Settings made of named parts, each with its own rule. The settings window changes one part at a
// time ({ bloom: 0.4 }); the file may hold any mix of good and bad parts.
const multiplier = inRange(0, 2);
const PARTS = {
  look: { brightness: inRange(0.3, 1), bloom: multiplier, grain: multiplier, scanlines: multiplier, fringe: multiplier, vignette: multiplier },
  rotate: {
    mode: oneOf('off', 'interval', 'launch'),
    minutes: oneOf(5, 15, 30, 60, 180),
    order: oneOf('shuffle', 'sequence'),
    pool: oneOf('all', 'favorites'),
    palettes: oneOf('keep', 'shuffle'),
  },
  hotkeys: Object.fromEntries(HOTKEY_ACTIONS.map((action) => [action, (v) => v === '' || parseAccelerator(v) !== null])),
};

// The good parts of what the file holds, the default for the rest.
const cleanParts = (key) => (v) => {
  if (!isPlain(v)) return undefined;
  const out = { ...DEFAULTS[key] };
  for (const [part, rule] of Object.entries(PARTS[key])) if (rule(v[part])) out[part] = v[part];
  return out;
};

const idList = (v) => (Array.isArray(v) ? [...new Set(v.filter(isName))].slice(0, 500) : undefined);

// Structured settings: each returns the usable part of what the file holds, or undefined for "use the
// default". Whether a scene or palette still exists is decided where it is used.
const CLEANERS = {
  scene: (v) => (isName(v) ? v : undefined),
  palettes: (v) => (isPlain(v) ? Object.fromEntries(entriesOf(v).filter(([id, palette]) => isName(id) && isName(palette))) : undefined),
  customPalettes: cleanCustomPalettes,
  favorites: idList,
  rotateBag: idList,
  look: cleanParts('look'),
  rotate: cleanParts('rotate'),
  // Hotkeys come back in the form they are registered in ('Ctrl+Alt+Right').
  hotkeys: (v) => (isPlain(v) ? cleanHotkeys(v) : undefined),
  window: cleanWindowState,
  welcomed: (v) => (isBoolean(v) ? v : undefined),
  lastSeenVersion: (v) => (typeof v === 'string' && v.length <= 32 ? v : undefined),
  wallpaperOptions: (v) => {
    if (!isPlain(v)) return undefined;
    const out = {};
    for (const [id, options] of entriesOf(v)) {
      if (!isName(id) || !isPlain(options)) continue;
      const kept = Object.fromEntries(entriesOf(options).filter(([k, value]) => Object.hasOwn(OPTION_RULES, k) && OPTION_RULES[k](value)));
      if (Object.keys(kept).length) out[id] = kept;
    }
    return out;
  },
};

// One change to a setting made of parts, as the settings window sends it: every part it names must
// be known and valid, or the whole change is refused. → the new value, or undefined.
function patchParts(key, current, patch) {
  if (!Object.hasOwn(PARTS, key) || !isPlain(patch) || !Object.keys(patch).length) return undefined;
  for (const [part, value] of Object.entries(patch)) {
    if (!Object.hasOwn(PARTS[key], part) || !PARTS[key][part](value)) return undefined;
  }
  return CLEANERS[key]({ ...current, ...patch });
}

// Two switches of 1.2.0 became choices. The switches stay in the file, in step with the choices,
// so an older Machina reading the file still finds them; `choice` is what flipping a switch means.
const LEGACY = {
  hud: { key: 'hudStyle', choice: (on, now) => (on ? (now === 'off' ? 'full' : now) : 'off'), on: (style) => style !== 'off' },
  pauseWhenCovered: { key: 'whenCovered', choice: (on, now) => (on ? (now === 'keep' ? 'pause' : now) : 'keep'), on: (rule) => rule !== 'keep' },
};

function syncLegacy(settings) {
  for (const [old, { key, on }] of Object.entries(LEGACY)) settings[old] = on(settings[key]);
  return settings;
}

// What a settings file holds → settings Machina can run with. Keys this version doesn't know are
// kept as they are (an older or newer version wrote them). `dropped` names the values that were
// replaced by their default.
function sanitizeSettings(raw, { defaults = DEFAULTS, rules = SETTING_RULES, cleaners = CLEANERS } = {}) {
  const settings = structuredClone(defaults);
  const dropped = [];
  if (!isPlain(raw)) return { settings, dropped: ['(the whole file)'] };
  const taken = new Set();
  for (const [key, value] of entriesOf(raw)) {
    if (Object.hasOwn(cleaners, key)) {
      const cleaned = cleaners[key](value);
      if (cleaned === undefined) dropped.push(key);
      else settings[key] = cleaned;
    } else if (Object.hasOwn(rules, key)) {
      if (rules[key](value)) settings[key] = value;
      else dropped.push(key);
    } else {
      settings[key] = value;
    }
    if (!dropped.includes(key)) taken.add(key);
  }
  // v1 stored the Machina color theme as "theme".
  if (isName(settings.theme) && !settings.palettes.machina) settings.palettes.machina = settings.theme;
  delete settings.theme;
  // A switch that disagrees with its choice was flipped by 1.2.0 (which wrote the file last, or
  // is the only version that ever did): the switch is the newer word.
  for (const [old, { key, choice, on }] of Object.entries(LEGACY)) {
    if (taken.has(old) && on(settings[key]) !== settings[old]) settings[key] = choice(settings[old], settings[key]);
  }
  return { settings: syncLegacy(settings), dropped };
}

// What belongs to this PC and this installation, not to "my settings": left out of an export and
// untouched by an import or a reset.
const LOCAL_KEYS = ['window', 'welcomed', 'lastSeenVersion', 'rotateBag'];

// The settings as a file to keep or to carry to another PC.
function exportSettings(settings) {
  return Object.fromEntries(Object.entries(settings).filter(([key]) => Object.hasOwn(DEFAULTS, key) && !LOCAL_KEYS.includes(key)));
}

// A file someone chose to import, checked like the settings file. Only the settings this version
// knows are taken: the file is not Machina's own to carry unknown keys along. → { settings, dropped },
// or null when it holds no setting at all.
function importSettings(raw, current) {
  if (!isPlain(raw)) return null;
  const known = Object.fromEntries(entriesOf(raw).filter(([key]) => Object.hasOwn(DEFAULTS, key) && !LOCAL_KEYS.includes(key)));
  if (!Object.keys(known).length) return null;
  const result = sanitizeSettings(known);
  for (const key of LOCAL_KEYS) result.settings[key] = current[key];
  return result;
}

// Everything back to how Machina is installed.
function resetSettings(current) {
  const settings = structuredClone(DEFAULTS);
  for (const key of LOCAL_KEYS) settings[key] = current[key];
  return settings;
}

// Windows refuses to replace a file for a moment while an antivirus or the indexer has it open.
const BUSY = new Set(['EPERM', 'EBUSY', 'EACCES']);
function renameOver(from, to, tries = 5) {
  for (let i = 0; ; i++) {
    try {
      return fs.renameSync(from, to);
    } catch (err) {
      if (!BUSY.has(err.code) || i >= tries - 1) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * (i + 1));
    }
  }
}

// Replaces `file` in one step: a crash or power cut in the middle leaves the old file, never half of
// the new one.
function writeFileAtomic(file, text) {
  const tmp = `${file}.tmp`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, text);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try {
    renameOver(tmp, file);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

class SettingsStore {
  // delay: how long a change waits for more changes before the file is written (a dragged slider
  // changes its value many times a second).
  constructor({ file, delay = 250, log = console, readOnly = false } = {}) {
    this.file = file;
    this.backup = file.replace(/\.json$/, '') + '.backup.json';
    this.delay = delay;
    this.log = log;
    this.readOnly = readOnly;
    this.pending = null;
    this.timer = null;
    this.backedUp = false;
  }

  // → { settings, firstRun, dropped, recovered }. Never throws.
  //   firstRun   there was no settings file
  //   recovered  the file could not be read: 'backup' (last session's settings) or 'defaults'
  load() {
    if (!fs.existsSync(this.file)) return { ...sanitizeSettings({}), firstRun: true, recovered: null };
    try {
      const result = sanitizeSettings(JSON.parse(fs.readFileSync(this.file, 'utf8').replace(/^\u{FEFF}/u, '')));
      if (result.dropped.length) this.log.error(`[machina] settings.json: using the default for ${result.dropped.join(', ')}`);
      return { ...result, firstRun: false, recovered: null };
    } catch (err) {
      this.log.error(`[machina] settings.json could not be read (${err.message})`);
    }
    // Keep the unreadable file for the person to look at; the next save would overwrite it.
    this.backedUp = true;
    try {
      if (!this.readOnly) fs.renameSync(this.file, this.file.replace(/\.json$/, '') + `.corrupt-${Date.now()}.json`);
    } catch { /* leave it where it is */ }
    try {
      const result = sanitizeSettings(JSON.parse(fs.readFileSync(this.backup, 'utf8')));
      this.log.error('[machina] settings restored from settings.backup.json');
      return { ...result, firstRun: false, recovered: 'backup' };
    } catch {
      this.log.error('[machina] starting with default settings');
      return { ...sanitizeSettings({}), firstRun: false, recovered: 'defaults' };
    }
  }

  // Writes `settings` soon, or right away with now = true. The object is read when the file is
  // written, so later changes to it are included.
  save(settings, now = false) {
    if (this.readOnly) return;
    this.pending = settings;
    if (now) this.flush();
    else if (!this.timer) this.timer = setTimeout(() => this.flush(), this.delay);
  }

  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    if (!this.pending) return;
    const text = JSON.stringify(this.pending, null, 2);
    this.pending = null;
    try {
      // Once per session, before the first change: the settings as they were, in case the file is
      // later damaged from outside (a typo while editing it by hand).
      if (!this.backedUp) {
        this.backedUp = true;
        if (fs.existsSync(this.file)) fs.copyFileSync(this.file, this.backup);
      }
      writeFileAtomic(this.file, text);
    } catch (err) {
      this.log.error('[machina] could not save settings:', err.message);
    }
  }
}

module.exports = {
  DEFAULTS, QUALITIES, SETTING_RULES, PARTS, CLEANERS, LEGACY, LOCAL_KEYS, OPTION_RULES, WALLPAPER_OPTION_DEFAULTS,
  sanitizeSettings, patchParts, syncLegacy, exportSettings, importSettings, resetSettings, writeFileAtomic, SettingsStore,
};
