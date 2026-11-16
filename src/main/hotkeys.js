'use strict';

// Global hotkeys: which key combinations Machina accepts, and keeping the registered ones in step
// with the settings. No Electron in here; the two calls it needs are handed in.

const ACTIONS = ['next', 'previous', 'pause', 'settings'];

const MODIFIERS = {
  ctrl: 'Ctrl', control: 'Ctrl', cmdorctrl: 'Ctrl', commandorcontrol: 'Ctrl',
  alt: 'Alt', option: 'Alt', shift: 'Shift', super: 'Super', win: 'Super', meta: 'Super', cmd: 'Super', command: 'Super',
};
const ORDER = ['Ctrl', 'Alt', 'Shift', 'Super'];
const NAMED = Object.fromEntries([
  'Space', 'Tab', 'Backspace', 'Delete', 'Insert', 'Enter', 'Up', 'Down', 'Left', 'Right', 'Home', 'End', 'PageUp', 'PageDown', 'Escape', 'Plus',
  'numadd', 'numsub', 'nummult', 'numdiv', 'numdec',
].map((k) => [k.toLowerCase(), k]));
Object.assign(NAMED, { return: 'Enter', esc: 'Escape', del: 'Delete', ins: 'Insert' });
const PUNCTUATION = "-=[]\\;',./`";

// Combinations every program relies on. Windows would hand them to Machina and nothing else would
// see them any more.
const RESERVED = new Set(['Ctrl+C', 'Ctrl+V', 'Ctrl+X', 'Ctrl+Z', 'Ctrl+Y', 'Ctrl+A', 'Ctrl+S', 'Alt+F4', 'Alt+Tab', 'Ctrl+Alt+Delete']);

function keyName(part) {
  if (part.length === 1) {
    if (/[a-z]/i.test(part)) return part.toUpperCase();
    return /\d/.test(part) || PUNCTUATION.includes(part) ? part : null;
  }
  const fn = /^f([1-9]|1\d|2[0-4])$/i.exec(part);
  if (fn) return `F${fn[1]}`;
  if (/^num\d$/i.test(part)) return part.toLowerCase();
  return NAMED[part.toLowerCase()] || null;
}

// 'ctrl+alt+right' → 'Ctrl+Alt+Right' (the form Electron registers), or null for anything Machina
// won't take: no Ctrl, Alt or Win key in it (a bare key, or Shift + key, would be taken away from
// every other program while typing), more than one key, an unknown key, a reserved combination.
function parseAccelerator(text) {
  if (typeof text !== 'string' || text.length > 40) return null;
  const mods = new Set();
  let key = null;
  for (const part of text.split('+').map((s) => s.trim())) {
    const mod = MODIFIERS[part.toLowerCase()];
    if (mod) {
      if (mods.has(mod)) return null;
      mods.add(mod);
    } else {
      const name = keyName(part);
      if (!name || key) return null;
      key = name;
    }
  }
  if (!key || !['Ctrl', 'Alt', 'Super'].some((m) => mods.has(m))) return null;
  const accelerator = [...ORDER.filter((m) => mods.has(m)), key].join('+');
  return RESERVED.has(accelerator) ? null : accelerator;
}

// settings.hotkeys as the file holds it → { next, previous, pause, settings }, each '' or a
// combination in its registered form.
function cleanHotkeys(v) {
  const out = {};
  for (const action of ACTIONS) out[action] = (v && typeof v === 'object' && parseAccelerator(v[action])) || '';
  return out;
}

class Hotkeys {
  // register(accelerator, fn) → boolean and unregister(accelerator): Electron's globalShortcut.
  constructor({ register, unregister, log = console }) {
    this.register = register;
    this.unregister = unregister;
    this.log = log;
    this.active = new Map(); // action → accelerator
    this.errors = {}; // action → 'invalid' | 'duplicate' | 'taken'
  }

  // Makes the registered hotkeys match `map` ({ action: accelerator | '' }); run[action] is what a
  // hotkey does. → what could not be registered: { action: 'invalid' | 'duplicate' | 'taken' }.
  apply(map, run) {
    this.clear();
    const errors = {};
    for (const action of ACTIONS) {
      const wanted = map && map[action];
      if (!wanted) continue;
      const accelerator = parseAccelerator(wanted);
      if (!accelerator) errors[action] = 'invalid';
      else if ([...this.active.values()].includes(accelerator)) errors[action] = 'duplicate';
      else if (this._register(accelerator, run[action])) this.active.set(action, accelerator);
      else errors[action] = 'taken'; // another program has it, or Windows keeps it for itself
    }
    this.errors = errors;
    return errors;
  }

  clear() {
    for (const accelerator of this.active.values()) {
      try { this.unregister(accelerator); } catch { /* already gone */ }
    }
    this.active.clear();
    this.errors = {};
  }

  _register(accelerator, fn) {
    try {
      return this.register(accelerator, fn) === true;
    } catch (err) {
      this.log.error(`[machina] hotkey ${accelerator}: ${err.message}`);
      return false;
    }
  }
}

module.exports = { ACTIONS, parseAccelerator, cleanHotkeys, Hotkeys };
