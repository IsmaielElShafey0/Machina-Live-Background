'use strict';

// Colours people mix themselves. A custom palette borrows everything from one of the scene's own
// palettes (its `base`) and replaces the three colours every scene understands, so a scene's extra
// keys (the anime girl's skin and hair, the mech's paint) stay as its artist chose them.
// No Electron in here.

const { isPlain, isName, entriesOf, cleanText } = require('./checks');

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;
const CUSTOM_ID = /^custom-[1-9]\d{0,5}$/;
const MAX_CUSTOM = 12; // per scene
const COLORS = ['primary', 'secondary', 'accent'];

// '#0AF' and '#00AAFF' → '#00aaff'; anything else → null.
function hex(v) {
  if (typeof v !== 'string' || !HEX.test(v)) return null;
  const s = v.slice(1).toLowerCase();
  return `#${s.length === 3 ? [...s].map((c) => c + c).join('') : s}`;
}

// One custom palette as stored: { id, name, base, primary, secondary, accent }, or undefined when
// it can't be used.
function cleanCustom(v) {
  if (!isPlain(v) || typeof v.id !== 'string' || !CUSTOM_ID.test(v.id)) return undefined;
  const colors = COLORS.map((k) => hex(v[k]));
  if (colors.some((c) => !c)) return undefined;
  return { id: v.id, name: cleanText(v.name, 40) || 'Custom', base: isName(v.base) ? v.base : '', primary: colors[0], secondary: colors[1], accent: colors[2] };
}

// settings.customPalettes as the file holds it → its usable part ({ [sceneId]: [palette, …] }).
function cleanCustomPalettes(v) {
  if (!isPlain(v)) return undefined;
  const out = {};
  for (const [sceneId, list] of entriesOf(v)) {
    if (!isName(sceneId) || !Array.isArray(list)) continue;
    const kept = [];
    for (const item of list) {
      const p = cleanCustom(item);
      if (p && kept.length < MAX_CUSTOM && !kept.some((k) => k.id === p.id)) kept.push(p);
    }
    if (kept.length) out[sceneId] = kept;
  }
  return out;
}

const defaultOf = (meta) => meta.palettes.find((p) => p.id === meta.defaultPalette) || meta.palettes[0];

// What the wallpaper page gets for a custom palette: the base palette with the three colours, the
// name and the id replaced.
function mix(meta, custom) {
  const base = meta.palettes.find((p) => p.id === custom.base) || defaultOf(meta);
  return { ...base, id: custom.id, name: custom.name, primary: custom.primary, secondary: custom.secondary, accent: custom.accent };
}

// The palette called `id` for this scene. One of the scene's own wins an id both lists use; an id
// nobody knows (a deleted custom palette, a scene that changed) gives the scene's default.
function resolve(meta, id, customs = []) {
  const own = meta.palettes.find((p) => p.id === id);
  if (own) return own;
  const custom = customs.find((p) => p.id === id);
  return custom ? mix(meta, custom) : defaultOf(meta);
}

// Web wallpapers draw themselves and ignore Machina's colours; a broken one has none.
const customizable = (meta) => !!meta && meta.type !== 'web' && meta.type !== 'broken';

// Stores a draft { id?, name, base, primary, secondary, accent }: a draft without an id is added
// under the next free 'custom-<n>', one with an id replaces that palette. → { list, id }, or null
// when it is refused (bad colours, an unknown id, the scene's list is full).
function save(meta, list, draft) {
  if (!customizable(meta) || !isPlain(draft)) return null;
  let id = draft.id;
  if (id === undefined) {
    if (list.length >= MAX_CUSTOM) return null;
    const used = new Set([...list, ...meta.palettes].map((p) => p.id));
    for (let n = 1; !id; n++) if (!used.has(`custom-${n}`)) id = `custom-${n}`;
  } else if (!list.some((p) => p.id === id)) {
    return null;
  }
  const palette = cleanCustom({ ...draft, id });
  if (!palette) return null;
  if (!meta.palettes.some((p) => p.id === palette.base)) palette.base = '';
  return { id, list: list.some((p) => p.id === id) ? list.map((p) => (p.id === id ? palette : p)) : [...list, palette] };
}

// A draft shown on the desktop while its colours are being chosen (nothing is stored), or null.
function preview(meta, draft) {
  if (!customizable(meta) || !isPlain(draft)) return null;
  const palette = cleanCustom({ ...draft, id: 'custom-1' });
  return palette ? { ...mix(meta, palette), id: 'custom-preview' } : null;
}

module.exports = { MAX_CUSTOM, hex, cleanCustom, cleanCustomPalettes, resolve, customizable, save, preview };
