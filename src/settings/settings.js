'use strict';

// Machina settings window. Every control calls the main process (src/main/main.js, settings:*),
// which applies the change to the wallpaper and the tray and sends the new state back. The page
// keeps one copy of that state and updates what is on screen in place (see `bindings`), so focus
// and scroll position survive every change. Controls live in ui.js, icons in icons.js.
const api = window.machinaSettings;
const root = document.documentElement;
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');

const VIEWS = ['library', 'colors', 'look', 'sound', 'playlist', 'performance', 'system', 'about'];
// Names from older versions, the tray and `--settings=<view>` that still open the right place.
const ALIAS = { scene: 'library', scenes: 'library', cards: 'library', wallpaperOptions: 'library', palettes: 'colors', palette: 'colors', character: 'sound', audio: 'sound', display: 'performance', general: 'system', hotkeys: 'system', hud: 'look', foot: 'about' };
const viewName = (name) => (VIEWS.includes(name) ? name : ALIAS[name] || '');

// The address is "#<view>", in a snapshot run "#<view>/<states>": states of the interface to show
// for a review picture, separated by commas (see docs in work/overhaul/shell-ipc.md).
const REVIEW = new Map();
const [hashView = '', hashUi = ''] = location.hash.slice(1).split('/');
try {
  for (const part of decodeURIComponent(hashUi).split(',')) {
    const [name, ...rest] = part.trim().split(':');
    if (name) REVIEW.set(name, rest.join(':'));
  }
} catch { /* a damaged address shows the plain window */ }

let state = null;
let lastJson = '';
const bindings = []; // functions of the state, each updating one part of the window
const lib = { query: '', filter: 'all', sort: 'default', rove: '' };

// ---------------------------------------------------------------- state

const LOOK_DEFAULT = { brightness: 1, bloom: 1, grain: 1, scanlines: 1, fringe: 1, vignette: 1 };
const ROTATE_DEFAULT = { mode: 'off', minutes: 15, order: 'shuffle', pool: 'all', palettes: 'keep' };
const SETTING_DEFAULT = { scene: 'machina', quality: 'high', fps: 60, sensitivity: 1, followMouse: true, clickRipples: true, whenCovered: 'pause', onBattery: 'keep', hudStyle: 'full', nowPlaying: true, paused: false, allowSleep: true, sleepAfter: 20, intensity: 1, cameraMotion: 1, favorites: [] };

// Whatever the app sends, the window gets every field it reads.
function normalize(st) {
  const s = { ...SETTING_DEFAULT, ...(st.settings || {}) };
  s.look = { ...LOOK_DEFAULT, ...(s.look || {}) };
  s.rotate = { ...ROTATE_DEFAULT, ...(s.rotate || {}) };
  s.hotkeys = { next: '', previous: '', pause: '', settings: '', ...(s.hotkeys || {}) };
  const scenes = (Array.isArray(st.scenes) ? st.scenes : []).map((m) => ({ name: m.id, description: '', type: 'scene', author: '', broken: '', failed: '', palette: '', thumb: '', ...m, palettes: Array.isArray(m.palettes) ? m.palettes : [], thumbs: m.thumbs || {}, frames: Array.isArray(m.frames) ? m.frames : [] }));
  return {
    importing: 0, startup: false, version: '', welcome: false, whatsNew: false, onBattery: false, rotateIn: null, maxCustomPalettes: 12, palette: '',
    ...st,
    settings: s,
    scenes,
    scene: st.scene || s.scene,
    audio: st.audio && typeof st.audio === 'object' ? st.audio : { label: String(st.audio || '') },
    pausedReason: st.pausedReason || (s.paused ? 'user' : ''),
    overrides: st.overrides || {},
    hotkeyErrors: st.hotkeyErrors || {},
    features: { nowPlaying: false, clicks: false, ...(st.features || {}) },
    displays: Array.isArray(st.displays) ? st.displays : [],
  };
}

const sceneById = (id) => state.scenes.find((m) => m.id === id) || null;
const activeScene = () => sceneById(state.scene) || state.scenes[0] || null;
const paletteOf = (m) => (m && (m.palettes.find((p) => p.id === m.palette) || m.palettes[0])) || null;
const quality = () => state.overrides.quality || state.settings.quality;

function render(next) {
  if (!next || typeof next !== 'object') return;
  const json = JSON.stringify(next);
  if (json === lastJson) return; // the answer to a change and the pushed copy of it are one render
  lastJson = json;
  state = normalize(REVIEW.size ? reviewState(next) : next);
  for (const update of bindings) {
    try { update(state); } catch (err) { console.error(err); }
  }
}

async function call(promise) {
  try {
    render(await promise);
  } catch (err) {
    console.error(err);
    toast({ kind: 'error', message: "That didn't go through. Try again in a moment." });
  }
}
const change = (key, value) => call(api.set(key, value));
const act = (name, arg) => call(api.action(name, arg));

// Sliders: the newest value of each setting goes out at most every 40 ms while dragging. The app
// applies it to the wallpaper at once and writes the settings file a little later.
const pending = new Map();
let flushTimer = 0;
const isPlain = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
function live(key, value) {
  const before = pending.get(key);
  pending.set(key, isPlain(value) && isPlain(before) ? { ...before, ...value } : value);
  if (!flushTimer) flushTimer = setTimeout(flush, 40);
}
async function flush() {
  flushTimer = 0;
  const jobs = [...pending];
  pending.clear();
  try {
    let last = null;
    for (const [key, value] of jobs) last = await api.set(key, value);
    render(last);
  } catch (err) { console.error(err); }
}

// A choice that restarts the wallpaper (quality) waits until the arrow keys have settled.
const laterTimers = new Map();
function later(key, value, ms = 450) {
  clearTimeout(laterTimers.get(key));
  laterTimers.set(key, setTimeout(() => change(key, value), ms));
}

// ---------------------------------------------------------------- the window takes the wallpaper's colours

function hexRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
}
const toHex6 = (rgb) => `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
function luminance(rgb) {
  const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]);
}
// The palette's main colour, lightened until text and rings in it read on the dark panels
// (4.5:1 or better), so a dark palette from an added wallpaper cannot hide the controls.
function readable(hex) {
  let rgb = hexRgb(hex) || [0, 234, 255];
  for (let i = 0; i < 16 && luminance(rgb) < 0.27; i++) rgb = rgb.map((v) => v + (255 - v) * 0.12);
  return rgb;
}
let tintKey = '';
function tint(pal) {
  const key = pal ? `${pal.primary}|${pal.secondary}|${pal.accent}` : '';
  if (!pal || key === tintKey) return;
  tintKey = key;
  const accent = readable(pal.primary);
  root.style.setProperty('--a', hexRgb(pal.primary) ? pal.primary : '#00eaff');
  root.style.setProperty('--b', hexRgb(pal.secondary) ? pal.secondary : '#ff1f6d');
  root.style.setProperty('--c', hexRgb(pal.accent) ? pal.accent : '#ffe600');
  root.style.setProperty('--accent', toHex6(accent));
  root.style.setProperty('--on-accent', luminance(accent) > 0.36 ? '#06070d' : '#ffffff');
}

// ---------------------------------------------------------------- views

let currentView = '';
function showView(name, { report = true, focus = false } = {}) {
  name = viewName(name) || 'library';
  if (name === currentView) return;
  currentView = name;
  closeMenu(false);
  closePopover(false);
  for (const id of VIEWS) $(id).hidden = id !== name;
  for (const a of $('nav').querySelectorAll('a')) {
    if (a.dataset.view === name) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  document.body.dataset.view = name;
  $('main').scrollTop = 0;
  if (report) Promise.resolve(api.view(name)).catch(() => {});
  if (focus) { const head = $(name).querySelector('h1'); if (head) { head.tabIndex = -1; head.focus({ preventScroll: true }); } }
  if (name === 'about' && state && state.whatsNew) act('whats-new-seen');
}

// ---------------------------------------------------------------- rows

let rowCount = 0;
// label + hint on the left, one control on the right. control(id) gets the label's id.
function Row(label, hint, control) {
  const id = `row-${++rowCount}`;
  const hintEl = h('div', { class: 'row-hint' });
  const ctl = h('div', { class: 'row-ctl' }, control(id));
  const el = h('div', { class: 'row' }, h('div', { class: 'row-text' }, h('div', { class: 'row-label', id, text: label }), hintEl), ctl);
  const row = {
    el,
    setHint(text, bad) {
      if (hintEl.textContent !== (text || '')) hintEl.textContent = text || '';
      hintEl.hidden = !text;
      hintEl.classList.toggle('bad', !!bad);
    },
    setOff(off) { el.classList.toggle('is-off', !!off); ctl.inert = !!off; },
  };
  row.setHint(typeof hint === 'string' ? hint : '');
  return row;
}

// def.off(st): why the row cannot be used right now (shown as its hint), or ''.
// def.show(st): false hides it. def.hint: text, or a function of the state.
function follow(row, def) {
  row.update = (st) => {
    if (def.show) row.el.hidden = !def.show(st);
    const why = def.off ? def.off(st) : '';
    row.setOff(!!why);
    row.setHint(why && typeof why === 'string' ? why : typeof def.hint === 'function' ? def.hint(st) : def.hint);
  };
  bindings.push(row.update);
  return row;
}
const everySecond = []; // texts that count down between two states from the app

function switchRow(def) {
  let ctl;
  const row = Row(def.label, def.hint, (id) => (ctl = Switch({ labelledby: id, onToggle: def.set })).el);
  bindings.push((st) => ctl.update(def.get(st)));
  return follow(row, def);
}
function segRow(def) {
  let ctl;
  const row = Row(def.label, def.hint, (id) => (ctl = Seg({ labelledby: id, options: def.options, onPick: def.set })).el);
  bindings.push((st) => ctl.update(def.get(st), def.blocked ? def.blocked(st) : null));
  return follow(row, def);
}
function sliderRow(def) {
  let ctl;
  const row = Row(def.label, def.hint, (id) => (ctl = Slider({ labelledby: id, min: def.min, max: def.max, step: def.step, def: def.def, format: def.format, onInput: def.set })).el);
  row.el.classList.add('has-slider');
  bindings.push((st) => ctl.update(def.get(st)));
  return follow(row, def);
}
// A row of buttons. buttons: [{ text, icon, action | run }]
function actionRow(label, hint, buttons) {
  return Row(label, hint, () => buttons.map((b) => h('button', { type: 'button', class: 'btn', 'data-action': b.action, onclick: b.run }, b.icon ? icon(b.icon) : null, h('span', { text: b.text }))));
}
function Group(title, rows, extra) {
  return h('div', { class: 'group' },
    h('div', { class: 'group-head' }, h('h2', { class: 'group-title', text: title }), extra || null),
    h('div', { class: 'rows' }, rows.map((r) => r.el || r)));
}

// A set of radio buttons that are more than a word: tiles and described choices.
function RadioSet({ label, className, items, onPick }) {
  const el = h('div', { class: className, role: 'radiogroup', 'aria-label': label });
  const btns = items.map(([value, content]) => {
    const b = h('button', { type: 'button', class: 'radio-item', role: 'radio', 'aria-checked': 'false', tabindex: '-1' }, content);
    b.radioValue = value;
    b.addEventListener('click', () => onPick(value, false));
    el.append(b);
    return b;
  });
  roving(el, '.radio-item', { onMove: (b) => onPick(b.radioValue, true) });
  return {
    el,
    update(value) {
      let stop = null;
      for (const b of btns) {
        const on = b.radioValue === value;
        b.setAttribute('aria-checked', String(on));
        b.tabIndex = -1;
        if (on) stop = b;
      }
      (stop || btns[0]).tabIndex = 0;
    },
  };
}

const S = (key) => ({ get: (st) => st.settings[key], set: (v) => change(key, v) });
const part = (key, name) => ({ get: (st) => st.settings[key][name], set: (v) => change(key, { [name]: v }) });
const pct = (v) => `${Math.round(v * 100)}%`;

// ---------------------------------------------------------------- Look

function svg(tag, attrs, ...kids) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, v);
  el.append(...kids);
  return el;
}

// A small drawing of each readout style, in the corner where the wallpaper shows it.
function hudArt(style) {
  const g = svg('svg', { viewBox: '0 0 96 54', class: 'hud-art', 'aria-hidden': 'true' },
    svg('circle', { cx: 38, cy: 24, r: 9, class: 'art-figure' }),
    svg('path', { d: 'M19 54c1-11 8.500-17 19-17s18 6 19 17z', class: 'art-figure' }));
  const heights = [0.5, 0.9, 0.65, 1, 0.75, 0.45, 0.8, 0.55, 0.35, 0.6, 0.3, 0.2];
  const bars = (x, n, tall, base) => {
    for (let i = 0; i < n; i++) g.append(svg('rect', { x: x + i * 2.45, y: base - tall * heights[i], width: 1.6, height: tall * heights[i], rx: 0.5, class: 'art-a' }));
  };
  if (style === 'full') {
    g.append(svg('rect', { x: 62, y: 26, width: 17, height: 2.4, rx: 1.2, class: 'art-text' }), svg('rect', { x: 84, y: 26, width: 7, height: 2.4, rx: 1.2, class: 'art-dim' }));
    bars(62, 12, 9.5, 41.5);
    g.append(svg('rect', { x: 62, y: 44.2, width: 29, height: 1.4, rx: 0.7, class: 'art-dim' }), svg('rect', { x: 62, y: 44.2, width: 19, height: 1.4, rx: 0.7, class: 'art-b' }),
      svg('rect', { x: 62, y: 47.4, width: 29, height: 1.4, rx: 0.7, class: 'art-dim' }), svg('rect', { x: 62, y: 47.4, width: 11, height: 1.4, rx: 0.7, class: 'art-a' }));
  } else if (style === 'minimal') {
    g.append(svg('rect', { x: 69.500, y: 39, width: 21.500, height: 2.4, rx: 1.2, class: 'art-text' }));
    bars(69.500, 9, 5.5, 48.8);
  } else if (style === 'clock') {
    const time = svg('text', { x: 91, y: 43.5, 'text-anchor': 'end', class: 'art-clock' });
    time.textContent = '21:07';
    g.append(time, svg('rect', { x: 68, y: 46.800, width: 23, height: 1.6, rx: 0.8, class: 'art-dim' }));
  }
  return g;
}

function buildLook() {
  const box = document.querySelector('[data-groups="look"]');
  const looks = [
    ['brightness', 'Brightness', 0.3, 1, 'Dims the whole wallpaper.'],
    ['bloom', 'Glow', 0, 2, 'The halo around bright lights.'],
    ['grain', 'Film grain', 0, 2, ''],
    ['scanlines', 'Scanlines', 0, 2, ''],
    ['fringe', 'Color fringing', 0, 2, 'Red and blue edges toward the corners.'],
    ['vignette', 'Vignette', 0, 2, 'Darker corners.'],
  ];
  const resetLook = h('button', { type: 'button', class: 'btn ghost small', onclick: () => change('look', { ...LOOK_DEFAULT }) }, icon('reset'), h('span', { text: 'Reset' }));
  bindings.push((st) => { resetLook.disabled = Object.keys(LOOK_DEFAULT).every((k) => st.settings.look[k] === LOOK_DEFAULT[k]); });

  const hud = RadioSet({
    label: 'Readout style',
    className: 'hud-tiles',
    items: [['full', 'Full'], ['minimal', 'Minimal'], ['clock', 'Clock'], ['off', 'Off']].map(([value, text]) => [value, [h('span', { class: 'hud-frame' }, hudArt(value)), h('span', { class: 'hud-name', text })]]),
    onPick: (v) => change('hudStyle', v),
  });
  bindings.push((st) => hud.update(st.settings.hudStyle));

  box.append(
    Group('Beat flash', [
      segRow({ label: 'How hard the lights flash', hint: 'Every glowing part flashes on beats and loud vocals. Choose Calm if flashing lights bother you.', options: [[0.5, 'Calm'], [1, 'Normal'], [1.25, 'Hype']], ...S('intensity') }),
      sliderRow({ label: 'Fine tune', min: 0.3, max: 1.3, step: 0.05, def: 1, format: pct, get: (st) => st.settings.intensity, set: (v) => live('intensity', v) }),
    ]),
    Group('Picture', looks.map(([name, label, min, max, hint]) => sliderRow({ label, hint, min, max, step: 0.05, def: 1, format: pct, get: (st) => st.settings.look[name], set: (v) => live('look', { [name]: v }) })), resetLook),
    Group('Motion', [
      sliderRow({ label: 'Camera motion', hint: 'How much the camera drifts and reacts. At 0% it stands still.', min: 0, max: 1.5, step: 0.05, def: 1, format: pct, get: (st) => st.settings.cameraMotion, set: (v) => live('cameraMotion', v) }),
      switchRow({ label: 'Follow the mouse', hint: 'The head and eyes turn toward your pointer.', ...S('followMouse') }),
      switchRow({ label: 'Ripples where you click', hint: 'A click on the desktop sends a ripple through the wallpaper.', ...S('clickRipples') }),
    ]),
    h('div', { class: 'group' },
      h('div', { class: 'group-head' }, h('h2', { class: 'group-title', text: 'Readout on the wallpaper' })),
      hud.el,
      h('p', { class: 'group-foot', text: 'Full shows a spectrum, voice and bass meters, the song and a clock. Minimal keeps the title and a small spectrum. Clock shows the time and the song.' })),
  );
}

// ---------------------------------------------------------------- Sound

function buildSound() {
  const box = document.querySelector('[data-groups="sound"]');
  box.append(
    Group('Listening', [
      segRow({ label: 'Sensitivity', hint: 'Raise it if the character barely reacts to quiet audio. Watch the meter while you change it.', options: [[0.6, 'Low'], [1, 'Normal'], [1.6, 'High'], [2.4, 'Maximum']], ...S('sensitivity') }),
    ]),
    Group('When it is quiet', [
      switchRow({ label: 'Fall asleep', hint: 'After a stretch of silence the character dims and dozes off. It wakes when sound returns.', ...S('allowSleep') }),
      segRow({ label: 'Fall asleep after', options: [[10, '10 s'], [20, '20 s'], [60, '1 min'], [300, '5 min']], ...S('sleepAfter'), off: (st) => !st.settings.allowSleep }),
    ]),
    Group('Song title', [
      switchRow({
        label: 'Name the song that is playing',
        hint: 'The readout on the wallpaper shows the title Windows reports. Machina never stores it or sends it anywhere.',
        ...S('nowPlaying'),
        off: (st) => (st.settings.hudStyle === 'off' ? 'The readout is off. Turn it on in Look to show the song.' : ''),
        show: (st) => st.features.nowPlaying,
      }),
    ]),
  );
  // The whole group goes when this PC cannot report the song.
  const songGroup = box.lastElementChild;
  bindings.push((st) => { songGroup.hidden = !st.features.nowPlaying; });
  bindings.push((st) => {
    const helper = st.audio.native;
    $('meterSource').textContent = helper ? "Listening to your PC's sound through Machina's audio helper." : "Listening to your PC's sound through the built-in capture.";
  });
}

// ---------------------------------------------------------------- Playlist

const clockText = (seconds) => {
  const s = Math.max(0, Math.round(seconds));
  const hh = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60), ss = s % 60;
  return hh ? `${hh}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}` : `${mm}:${String(ss).padStart(2, '0')}`;
};
const MINUTES = { 5: '5 minutes', 15: '15 minutes', 30: '30 minutes', 60: 'hour', 180: '3 hours' };
let rotateLeft = null;

function playlistSummary(st) {
  const r = st.settings.rotate;
  if (r.mode === 'launch') return 'A new wallpaper each time Machina starts.';
  if (r.mode !== 'interval') return 'Playlist is off. This wallpaper stays.';
  const every = `A new wallpaper every ${MINUTES[r.minutes] || `${r.minutes} minutes`}.`;
  if (rotateLeft == null) return every;
  return st.pausedReason ? `${every} The wait resumes with the wallpaper.` : `${every} Next in ${clockText(rotateLeft)}.`;
}

function buildPlaylist() {
  const box = document.querySelector('[data-groups="playlist"]');
  const favCount = (st) => st.scenes.filter((m) => m.favorite && !m.broken).length;
  const auto = segRow({ label: 'Automatically', hint: playlistSummary, options: [['off', 'Never'], ['interval', 'On a timer'], ['launch', 'At each start']], ...part('rotate', 'mode') });
  everySecond.push(() => { auto.update(state); $('insPlaylistText').textContent = playlistSummary(state); });
  box.append(
    Group('Change wallpaper', [
      auto,
      segRow({ label: 'Every', options: [[5, '5 min'], [15, '15 min'], [30, '30 min'], [60, '1 hour'], [180, '3 hours']], ...part('rotate', 'minutes'), off: (st) => st.settings.rotate.mode !== 'interval' }),
    ]),
    Group('What plays', [
      segRow({ label: 'Order', hint: 'Shuffle shows every wallpaper once before any of them repeats. Next and Previous follow the same order.', options: [['shuffle', 'Shuffle'], ['sequence', 'In order']], ...part('rotate', 'order') }),
      segRow({
        label: 'From',
        hint: (st) => (st.settings.rotate.pool === 'favorites' && !favCount(st) ? 'You have no favorites yet, so every wallpaper plays.' : 'Star wallpapers in the Library to make them favorites.'),
        options: [['all', 'All wallpapers'], ['favorites', 'Favorites']],
        ...part('rotate', 'pool'),
      }),
      segRow({ label: 'Colors', hint: 'Shuffle gives a wallpaper another of its color sets each time it comes up.', options: [['keep', 'Keep'], ['shuffle', 'Shuffle']], ...part('rotate', 'palettes') }),
    ]),
    Group('Now', [
      Row('', '', () => [
        h('button', { type: 'button', class: 'btn', 'data-action': 'previous' }, icon('prev'), h('span', { text: 'Previous' })),
        h('button', { type: 'button', class: 'btn', 'data-action': 'random' }, icon('shuffle'), h('span', { text: 'Random' })),
        h('button', { type: 'button', class: 'btn', 'data-action': 'next' }, h('span', { text: 'Next' }), icon('next')),
      ]),
    ]),
  );
  const nowRow = box.lastElementChild.querySelector('.row');
  const nowLabel = nowRow.querySelector('.row-label'), nowHint = nowRow.querySelector('.row-hint');
  bindings.push((st) => {
    const m = activeScene(), pal = paletteOf(m);
    nowLabel.textContent = m ? m.name : '';
    nowHint.textContent = pal ? pal.name : '';
    nowHint.hidden = !pal;
  });

  // Favorites: a short list to see them together, take one off, or show one.
  let favKey = '';
  bindings.push((st) => {
    const favs = st.scenes.filter((m) => m.favorite);
    $('favCount').textContent = favs.length ? String(favs.length) : '';
    const key = JSON.stringify(favs.map((m) => [m.id, m.name, m.thumb, m.id === st.scene]));
    if (key === favKey) return;
    favKey = key;
    const list = $('favList');
    list.textContent = '';
    if (!favs.length) {
      list.append(h('div', { class: 'row empty-row' }, icon('star'), h('div', { class: 'row-text' },
        h('div', { class: 'row-label', text: 'No favorites yet' }),
        h('div', { class: 'row-hint', text: 'Star a wallpaper in the Library and it shows up here.' })),
      h('div', { class: 'row-ctl' }, h('button', { type: 'button', class: 'btn', 'data-goto': 'library', text: 'Open Library' }))));
      return;
    }
    for (const m of favs) {
      const on = m.id === st.scene;
      list.append(h('div', { class: 'row fav-row' },
        m.thumb ? h('img', { class: 'fav-thumb', src: m.thumb, alt: '', draggable: 'false' }) : h('span', { class: 'fav-thumb' }),
        h('div', { class: 'row-text' }, h('div', { class: 'row-label', text: m.name }), h('div', { class: 'row-hint', text: on ? 'On your desktop now' : typeName(m) })),
        h('div', { class: 'row-ctl' },
          on ? null : h('button', { type: 'button', class: 'btn', text: 'Show', onclick: () => pickScene(m.id) }),
          h('button', { type: 'button', class: 'icon-btn star', 'aria-pressed': 'true', 'aria-label': `Remove ${m.name} from favorites`, title: 'Remove from favorites', onclick: () => act('toggle-favorite', m.id) }, icon('star')))));
    }
  });
}

// ---------------------------------------------------------------- Performance

const QUALITY = [
  ['ultra', 'Ultra', 'Full resolution, the sharpest shadows, the most particles.'],
  ['high', 'High', 'Full resolution with shadows, depth of field and light rays. The default.'],
  ['balanced', 'Balanced', '80% resolution, without shadows, depth of field or light rays.'],
  ['battery', 'Battery saver', '60% resolution, the fewest particles, at most 30 fps.'],
];
const displayHz = (st) => { const d = st.displays.find((x) => x.primary) || st.displays[0]; return d && d.hz > 0 ? d.hz : 0; };
// The most frames a second the wallpaper can draw right now, whatever is chosen.
function fpsCap(st) {
  if (quality() === 'battery') return [30, 'Battery saver holds the wallpaper at 30 fps.'];
  if (st.onBattery && st.settings.onBattery === 'saver') return [30, 'On battery, the wallpaper is held at 30 fps.'];
  return [Infinity, ''];
}

function buildPerformance() {
  const box = document.querySelector('[data-groups="performance"]');
  const tiers = RadioSet({
    label: 'Quality',
    className: 'choices rows',
    items: QUALITY.map(([value, title, text]) => [value, [h('span', { class: 'choice-dot' }), h('span', { class: 'choice-text' }, h('span', { class: 'choice-title', text: title }), h('span', { class: 'choice-desc', text }))]]),
    // Each quality change restarts the wallpaper: with the arrow keys, wait for the last one.
    onPick: (v, byKey) => { tiers.update(v); if (byKey) later('quality', v); else change('quality', v); },
  });
  const lowered = h('div', { class: 'callout', hidden: true }, icon('info'), h('span', { text: 'After repeated crashes Machina lowered the quality to Balanced for this session. Reload wallpaper in System goes back to your choice.' }));
  bindings.push((st) => {
    tiers.update(quality());
    lowered.hidden = !(st.overrides.quality && st.overrides.quality !== st.settings.quality);
  });

  box.append(
    h('div', { class: 'group' },
      h('div', { class: 'group-head' }, h('h2', { class: 'group-title', text: 'Quality' }), h('span', { class: 'group-note', text: 'Changing it restarts the wallpaper' })),
      lowered, tiers.el),
    Group('Frame rate', [
      segRow({
        label: 'Frames per second',
        options: [[30, '30'], [60, '60'], [120, '120']],
        get: (st) => Math.min(st.settings.fps, fpsCap(st)[0]),
        set: (v) => change('fps', v),
        blocked: (st) => {
          const map = new Map(), [cap, why] = fpsCap(st), hz = displayHz(st);
          for (const v of [60, 120]) {
            if (v > cap) map.set(v, why);
            else if (hz && v > hz * 1.1) map.set(v, `This display refreshes ${hz} times a second.`);
          }
          return map;
        },
        hint: (st) => {
          const [cap, why] = fpsCap(st), hz = displayHz(st);
          if (st.settings.fps > cap) return `${why} Your choice of ${st.settings.fps} fps comes back afterwards.`;
          const sleep = 'A sleeping character draws fewer frames.';
          return hz ? `Your display refreshes ${hz} times a second. ${sleep}` : sleep;
        },
      }),
    ]),
    Group('Save power', [
      segRow({ label: 'When a fullscreen app covers the desktop', hint: 'A maximized window counts too. Nobody sees the wallpaper then.', options: [['pause', 'Pause'], ['slow', 'Slow to 10 fps'], ['keep', 'Keep running']], ...S('whenCovered') }),
      segRow({
        label: 'On battery',
        hint: (st) => `Save power holds the wallpaper at 30 fps.${st.onBattery ? ' This PC is on battery now.' : ''}`,
        options: [['keep', 'Keep running'], ['saver', 'Save power'], ['pause', 'Pause']],
        ...S('onBattery'),
      }),
    ]),
  );
  bindings.push(paintPerf);
}

// ---------------------------------------------------------------- System

const HOTKEYS = [['next', 'Next wallpaper'], ['previous', 'Previous wallpaper'], ['pause', 'Pause or resume'], ['settings', 'Open settings']];
const HOTKEY_PROBLEM = {
  duplicate: 'Another shortcut here already uses these keys.',
  taken: 'Another program, or Windows, already uses these keys.',
  invalid: "These keys can't be used as a shortcut.",
};
const refusedKeys = {}; // name → the message for keys the app would not take

function hotkeyRow([name, label]) {
  let cap;
  const clear = h('button', { type: 'button', class: 'icon-btn', 'aria-label': `Clear the shortcut for ${label.toLowerCase()}`, title: 'Clear', onclick: () => setHotkey(name, '') }, icon('close'));
  const row = Row(label, '', () => {
    cap = KeyCapture({ label: `Shortcut for ${label.toLowerCase()}. Press to change`, onSet: (keys) => setHotkey(name, keys) });
    return [cap.el, clear];
  });
  bindings.push((st) => {
    const keys = st.settings.hotkeys[name] || '';
    cap.update(keys);
    clear.hidden = !keys;
    const problem = refusedKeys[name] || (keys && HOTKEY_PROBLEM[st.hotkeyErrors[name]]) || '';
    row.setHint(problem, true);
    cap.el.classList.toggle('bad', !!problem);
  });
  return row;
}

async function setHotkey(name, keys) {
  try {
    const next = await api.set('hotkeys', { [name]: keys });
    const got = String(((next.settings || {}).hotkeys || {})[name] || '');
    refusedKeys[name] = keys && got.toLowerCase() !== keys.toLowerCase()
      ? `${keys.split('+').map(keyLabel).join(' + ')} can't be a shortcut. Use Ctrl, Alt or Win with one more key. A few combinations belong to Windows.` : '';
    lastJson = ''; // show the message even when nothing else changed
    render(next);
  } catch (err) { console.error(err); }
}

function buildSystem() {
  const box = document.querySelector('[data-groups="system"]');
  box.append(
    Group('Startup', [
      switchRow({ label: 'Start with Windows', hint: 'The wallpaper starts when you sign in. This window stays closed.', get: (st) => st.startup, set: (v) => change('startup', v) }),
    ]),
    Group('Shortcuts', HOTKEYS.map(hotkeyRow), h('span', { class: 'group-note', text: 'They work anywhere in Windows' })),
    Group('Troubleshooting', [
      actionRow('Reload wallpaper', 'Starts the wallpaper again and gives the audio helper and any wallpaper that was set aside another try.', [{ text: 'Reload', icon: 'reload', action: 'reload' }]),
      actionRow('Refresh the wallpaper list', 'Looks in your library folder again, for wallpapers you copied in by hand.', [{ text: 'Refresh', action: 'rescan' }]),
      actionRow('Folders', 'Where Machina keeps the wallpapers you added, and its log file.', [{ text: 'Wallpaper library', icon: 'folder', action: 'library' }, { text: 'Log folder', icon: 'folder', action: 'logs' }]),
      actionRow('Copy diagnostics', 'A report about Machina, your display and graphics to paste into a message to support. No personal files, no audio.', [{ text: 'Copy', icon: 'copy', action: 'diagnostics' }]),
      actionRow('Save a picture', 'The frame on your desktop as a PNG in Pictures\\Machina.', [{ text: 'Save picture', icon: 'camera', action: 'save-picture' }]),
    ]),
    Group('Your settings', [
      actionRow('Back up or move', 'Save every setting to a file, or bring one back.', [{ text: 'Export…', icon: 'export', action: 'export-settings' }, { text: 'Import…', icon: 'import', action: 'import-settings' }]),
      actionRow('Start over', 'Puts every setting back to how Machina came. It asks first.', [{ text: 'Reset…', icon: 'reset', action: 'reset-settings' }]),
    ]),
    Group('For creators', [
      actionRow('Work on a wallpaper', 'Link a folder with a scene.json. Machina shows it and reloads it whenever you save a file.', [{ text: 'Choose folder…', icon: 'link', run: () => importWallpaper('live') }]),
      actionRow('Creator guide', 'Every format explained, with an example scene. Opens in your web browser.', [{ text: 'Open guide', icon: 'external', action: 'guide' }]),
    ]),
  );
}

// ---------------------------------------------------------------- About

async function buildAbout() {
  bindings.push((st) => {
    $('aboutVersion').textContent = st.version;
    $('aboutDot').hidden = !st.whatsNew;
  });
  const btn = $('licensesBtn'), pre = $('licenses');
  btn.addEventListener('click', async () => {
    const open = pre.hidden;
    if (open && !pre.textContent) pre.textContent = (await api.doc('licenses').catch(() => null)) || "The license file wasn't found next to the app.";
    pre.hidden = !open;
    btn.setAttribute('aria-expanded', String(open));
    btn.textContent = open ? 'Hide licenses' : 'Show licenses';
  });
  try {
    const log = await (await fetch('changelog.json')).json();
    const box = $('changelog');
    for (const release of (log.releases || []).slice(0, 6)) {
      box.append(h('article', { class: 'release' },
        h('header', null, h('h3', { text: release.title || `Version ${release.version}` }), h('span', { class: 'release-version', text: release.version || '' })),
        h('ul', null, (release.items || []).map((text) => h('li', { text })))));
    }
  } catch (err) {
    console.error('changelog:', err);
    $('changelog').closest('.group').hidden = true;
  }
}

// ---------------------------------------------------------------- library: cards

const TYPES = {
  scene: ['3D scene', '3D scenes', 'scene'],
  video: ['Video', 'Videos', 'video'],
  image: ['Picture', 'Pictures', 'image'],
  web: ['Web', 'Web', 'web'],
  portrait: ['Portrait', 'Portraits', 'portrait'],
  broken: ["Can't open", '', 'alert'],
};
const typeOf = (m) => TYPES[m.broken ? 'broken' : m.type] || TYPES.scene;
const typeName = (m) => (m.live && !m.broken ? `Linked ${typeOf(m)[0].toLowerCase()}` : typeOf(m)[0]);

// A parser's message is no use to someone who dropped a file in: say what it means.
function brokenReason(m) {
  const raw = String(m.broken || '');
  if (/json|unexpected|expected|token/i.test(raw)) return 'Its scene.json has a typing mistake, so Machina cannot read it.';
  if (/enoent|no such file|missing|not found/i.test(raw)) return 'A file it needs is missing.';
  return 'Machina cannot read this wallpaper.';
}
// The same, short enough for the card.
function brokenShort(m) {
  const raw = String(m.broken || '');
  if (/json|unexpected|expected|token/i.test(raw)) return 'Its scene.json has a mistake';
  if (/enoent|no such file|missing|not found/i.test(raw)) return 'A file is missing';
  return "Machina can't read it";
}

const cardEls = new Map(); // scene id → the parts of its card
let addCard = null;

function pickScene(id) {
  const m = sceneById(id);
  if (!m || m.broken || (id === state.scene && !m.failed)) return;
  change('scene', id);
}

function cardMenu(id, at, back) {
  const m = sceneById(id);
  if (!m) return;
  const items = [];
  if (m.broken) items.push({ note: `${brokenReason(m)} (${m.broken})` }, { separator: true });
  if (m.failed) items.push({ note: `Set aside for now: ${m.failed}. Choosing it tries again.` }, { separator: true });
  items.push({ label: 'Set as wallpaper', icon: 'check', disabled: !!m.broken || (id === state.scene && !m.failed), run: () => pickScene(id) });
  items.push({ label: m.favorite ? 'Remove from favorites' : 'Add to favorites', icon: 'star', disabled: !!m.broken, run: () => act('toggle-favorite', id) });
  if (m.added) {
    items.push({ label: 'Show files', icon: 'folder', run: () => call(api.reveal(id)) });
    items.push({ separator: true }, { label: m.live ? 'Unlink…' : 'Remove…', icon: 'trash', danger: true, run: () => call(api.remove(id)) });
  }
  openMenu(at, items, { back, label: `Actions for ${m.name}` });
}

function makeCard(id) {
  const img = h('img', { alt: '', draggable: 'false' });
  const fallback = h('span', { class: 'thumb-fallback', hidden: true });
  const flag = h('span', { class: 'thumb-flag', hidden: true });
  const badge = h('span', { class: 'badge' });
  const onAir = h('span', { class: 'on-air', hidden: true }, h('i'), h('i'), h('i'));
  const note = h('span', { class: 'thumb-note', hidden: true });
  const thumb = h('span', { class: 'thumb' }, img, fallback, flag, onAir, note);
  const name = h('span', { class: 'card-name' });
  const main = h('button', { type: 'button', class: 'card-main', role: 'radio', 'aria-checked': 'false', tabindex: '-1' }, thumb, name);
  const star = h('button', { type: 'button', class: 'card-btn card-star', tabindex: '-1', 'aria-pressed': 'false' }, icon('star'));
  const more = h('button', { type: 'button', class: 'card-btn card-more', tabindex: '-1', 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, icon('more'));
  const dots = h('span', { class: 'card-dots' });
  const el = h('div', { class: 'card' }, main, star, more, h('span', { class: 'card-meta' }, badge, dots));
  el.dataset.id = id;
  const c = { id, el, main, img, fallback, flag, badge, onAir, note, name, star, more, dots, src: null, badgeKey: '', dotsKey: '', loop: 0, frames: null };

  main.addEventListener('click', () => pickScene(id));
  main.addEventListener('keydown', (e) => {
    const m = sceneById(id);
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pickScene(id); } else if (e.key === 'Delete' && m && m.added) { e.preventDefault(); call(api.remove(id)); } else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) { e.preventDefault(); cardMenu(id, main, main); }
  });
  el.addEventListener('contextmenu', (e) => { e.preventDefault(); cardMenu(id, { x: e.clientX, y: e.clientY }, main); });
  star.addEventListener('click', () => act('toggle-favorite', id));
  more.addEventListener('click', () => cardMenu(id, more, more));
  img.addEventListener('error', () => { img.hidden = true; fallback.hidden = false; });
  // The preview loop plays while the pointer or the keyboard is on the card.
  el.addEventListener('pointerenter', () => startLoop(c));
  el.addEventListener('pointerleave', () => stopLoop(c));
  main.addEventListener('focus', () => startLoop(c));
  main.addEventListener('blur', () => stopLoop(c));
  return c;
}

function startLoop(c) {
  const m = sceneById(c.id);
  if (c.loop || !m || m.frames.length < 2 || reduceMotion.matches) return;
  if (!c.frames) c.frames = m.frames.map((src) => { const frame = new Image(); frame.src = src; return frame; });
  let i = 0;
  c.loop = setInterval(() => {
    const frame = c.frames[i++ % c.frames.length];
    if (frame.complete && frame.naturalWidth) c.img.src = frame.src;
  }, 125);
}
function stopLoop(c) {
  if (!c.loop) return;
  clearInterval(c.loop);
  c.loop = 0;
  if (c.src) c.img.src = c.src;
}

function setThumb(img, fallback, m, pal) {
  const src = (pal && m.thumbs[pal.id]) || m.thumb || '';
  if (src) { img.hidden = false; fallback.hidden = true; if (img.getAttribute('src') !== src) img.src = src; } else { img.hidden = true; img.removeAttribute('src'); fallback.hidden = false; }
  fallback.style.setProperty('--ca', (pal && pal.primary) || '#39406b');
  fallback.style.setProperty('--cb', (pal && pal.secondary) || '#1d2140');
  return src;
}

function updateCard(c, m) {
  const pal = paletteOf(m), active = m.id === state.scene, kind = typeOf(m);
  const src = c.loop ? c.src : setThumb(c.img, c.fallback, m, pal);
  if (src !== c.src) { c.src = src; c.frames = null; }
  c.name.textContent = m.name;
  c.main.title = m.broken ? brokenReason(m) : m.name;
  c.main.setAttribute('aria-checked', String(active));
  c.main.setAttribute('aria-label', [m.name, typeName(m), m.favorite && 'favorite', m.broken && brokenReason(m), m.failed && 'set aside for now'].filter(Boolean).join(', '));
  if (m.broken) c.main.setAttribute('aria-disabled', 'true'); else c.main.removeAttribute('aria-disabled');
  c.el.classList.toggle('is-active', active);
  c.el.classList.toggle('is-broken', !!m.broken);
  c.onAir.hidden = !active;
  const badgeKey = `${kind[2]}|${typeName(m)}`;
  if (badgeKey !== c.badgeKey) { c.badgeKey = badgeKey; c.badge.textContent = ''; c.badge.append(icon(kind[2]), h('span', { text: typeName(m) })); }
  c.note.hidden = !m.broken;
  if (m.broken && c.note.dataset.key !== m.broken) { c.note.dataset.key = m.broken; c.note.textContent = ''; c.note.append(icon('alert'), h('span', { text: brokenShort(m) })); }
  c.flag.hidden = !(m.failed && !m.broken);
  if (!c.flag.hidden && !c.flag.firstChild) c.flag.append(icon('alert'), h('span', { text: 'Set aside' }));
  c.star.setAttribute('aria-pressed', String(!!m.favorite));
  c.star.setAttribute('aria-label', m.favorite ? `Remove ${m.name} from favorites` : `Add ${m.name} to favorites`);
  c.star.title = m.favorite ? 'Remove from favorites' : 'Add to favorites';
  c.star.hidden = !!m.broken;
  c.more.setAttribute('aria-label', `More for ${m.name}`);
  // One dot per colour set; a click changes this wallpaper's colours without switching to it.
  const dotsKey = JSON.stringify([m.palettes.map((p) => [p.id, p.primary]), m.palette, m.customizable]);
  if (dotsKey !== c.dotsKey) {
    c.dotsKey = dotsKey;
    c.dots.textContent = '';
    const list = m.type === 'web' || m.broken ? [] : m.palettes;
    for (const p of list.slice(0, 5)) {
      const dot = h('button', { type: 'button', class: `dot${pal && p.id === pal.id ? ' on' : ''}`, tabindex: '-1', title: p.name, 'aria-label': `${p.name} for ${m.name}` });
      dot.style.setProperty('--c', p.primary);
      dot.addEventListener('click', () => change('palette', { scene: m.id, palette: p.id }));
      dot.addEventListener('pointerenter', () => { if (m.thumbs[p.id]) { stopLoop(c); c.img.src = m.thumbs[p.id]; } });
      dot.addEventListener('pointerleave', () => { if (c.src && !c.loop) c.img.src = c.src; });
      c.dots.append(dot);
    }
    if (list.length > 5) c.dots.append(h('span', { class: 'dots-more', text: `+${list.length - 5}` }));
  }
}

function setRove(id) {
  lib.rove = id;
  for (const c of cardEls.values()) {
    const on = c.id === id;
    c.main.tabIndex = on ? 0 : -1;
    c.star.tabIndex = on ? 0 : -1;
    c.more.tabIndex = on ? 0 : -1;
  }
  addCard.tabIndex = id === '+' ? 0 : -1;
}

function shownScenes() {
  const q = lib.query.trim().toLowerCase();
  let list = state.scenes.filter((m) => {
    if (lib.filter === 'favorites' ? !m.favorite : lib.filter !== 'all' && (m.broken ? 'broken' : m.type) !== lib.filter) return false;
    return !q || [m.name, m.description, m.author, typeName(m)].some((text) => String(text || '').toLowerCase().includes(q));
  });
  if (lib.sort === 'name') list = [...list].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  else if (lib.sort === 'favorites') list = [...list].sort((a, b) => Number(b.favorite) - Number(a.favorite));
  return list;
}

const FILTERS = [['all', 'All'], ['scene', '3D scenes'], ['video', 'Videos'], ['image', 'Pictures'], ['web', 'Web'], ['portrait', 'Portraits'], ['favorites', 'Favorites']];
const pillEls = new Map();

// Fills `el` again only when `key` changes, so a focused button inside it stays.
function keyed(el, key, build) {
  if (el.dataset.key === key) return;
  el.dataset.key = key;
  el.textContent = '';
  el.hidden = !key;
  if (key) build(el);
}

function renderLibrary() {
  // filter pills with counts
  const counts = { all: state.scenes.length, favorites: state.scenes.filter((m) => m.favorite).length };
  for (const m of state.scenes) { const t = m.broken ? 'broken' : m.type; counts[t] = (counts[t] || 0) + 1; }
  if (!pillEls.get(lib.filter) || (lib.filter !== 'all' && lib.filter !== 'favorites' && !counts[lib.filter])) lib.filter = 'all';
  for (const [value, pill] of pillEls) {
    const n = counts[value] || 0;
    pill.hidden = !n && value !== 'all' && value !== 'favorites';
    pill.lastChild.textContent = String(n);
    pill.setAttribute('aria-checked', String(value === lib.filter));
    pill.tabIndex = value === lib.filter ? 0 : -1;
  }

  // cards, in place: new ones made, gone ones removed, the rest updated and put in order
  const box = $('cards'), list = shownScenes(), focused = document.activeElement;
  const seen = new Set();
  let before = box.firstChild;
  for (const m of list) {
    let c = cardEls.get(m.id);
    if (!c) { c = makeCard(m.id); cardEls.set(m.id, c); }
    updateCard(c, m);
    if (c.el !== before) box.insertBefore(c.el, before); else before = before.nextSibling;
    seen.add(m.id);
  }
  for (const [id, c] of cardEls) {
    if (seen.has(id)) continue;
    stopLoop(c);
    c.el.remove();
    cardEls.delete(id);
  }
  const plain = lib.filter === 'all' && !lib.query.trim();
  addCard.hidden = !plain;
  if (box.lastChild !== addCard) box.append(addCard); // appending again would take its focus
  box.hidden = !list.length && !plain;
  const busy = state.importing > 0;
  addCard.classList.toggle('busy', busy);
  addCard.setAttribute('aria-disabled', String(busy));
  addCard.querySelector('.add-name').textContent = busy ? 'Adding…' : 'Add wallpaper';
  addCard.querySelector('.add-hint').textContent = busy ? 'Copying files and making a preview' : 'Video, picture, web wallpaper, portrait or package';
  if (!seen.has(lib.rove) && !(lib.rove === '+' && plain)) lib.rove = seen.has(state.scene) ? state.scene : list.length ? list[0].id : '+';
  setRove(lib.rove);
  // A card that moved lost the focus; one that left hands it to its neighbour.
  if (focused && focused !== document.activeElement && box.contains(focused)) focused.focus();
  else if (focused && focused !== document.body && !focused.isConnected && currentView === 'library') { const c = cardEls.get(lib.rove); (c ? c.main : addCard).focus(); }

  // nothing to show
  const q = lib.query.trim();
  keyed($('libEmpty'), list.length || plain ? '' : `${lib.filter}|${q}`, (el) => {
    if (q) {
      el.append(icon('search'), h('strong', { text: `Nothing matches "${q}"` }), h('p', { text: 'Check the spelling, or clear the search to see every wallpaper.' }),
        h('button', { type: 'button', class: 'btn', text: 'Clear search', onclick: () => { $('search').value = ''; lib.query = ''; renderLibrary(); $('search').focus(); } }));
    } else if (lib.filter === 'favorites') {
      el.append(icon('star'), h('strong', { text: 'No favorites yet' }), h('p', { text: 'Star a wallpaper and it shows up here. The playlist can play only your favorites.' }),
        h('button', { type: 'button', class: 'btn', text: 'Show all wallpapers', onclick: () => { lib.filter = 'all'; renderLibrary(); pillEls.get('all').focus(); } }));
    }
  });

  // one line above the cards when something needs saying
  const saved = sceneById(state.settings.scene);
  const aside = saved && saved.failed && state.scene !== saved.id ? saved : null;
  keyed($('libNotice'), busy ? 'importing' : aside ? `failed|${aside.id}|${aside.failed}` : state.whatsNew ? `new|${state.version}` : '', (el) => {
    if (busy) {
      el.className = 'notice busy';
      el.append(h('span', { class: 'spinner' }), h('span', { class: 'notice-text', text: 'Adding your wallpaper. Big videos take a moment.' }), h('span', { class: 'progress' }));
    } else if (aside) {
      el.className = 'notice warn';
      el.append(icon('alert'), h('span', { class: 'notice-text selectable', text: `"${aside.name}" was set aside (${aside.failed}), so the desktop shows ${(activeScene() || {}).name || 'Machina'}.` }),
        h('button', { type: 'button', class: 'btn small', text: 'Try it again', onclick: () => change('scene', aside.id) }));
    } else {
      el.className = 'notice';
      el.append(icon('info'), h('span', { class: 'notice-text', text: `Machina was updated to ${state.version}.` }),
        h('button', { type: 'button', class: 'btn small', 'data-goto': 'about', text: "See what's new" }),
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Dismiss', onclick: () => act('whats-new-seen') }, icon('close')));
    }
  });
}

function addMenu() {
  if (state.importing > 0) return;
  openMenu(addCard, [
    { label: 'Video, picture or package…', hint: 'MP4, WebM, GIF, PNG, JPG or .machina', icon: 'video', run: () => importWallpaper('files') },
    { label: 'Wallpaper folder…', hint: 'A web wallpaper, or one from Wallpaper Engine or Lively', icon: 'folder', run: () => importWallpaper('folder') },
    { label: 'Singing portrait…', hint: 'From pictures of your character', icon: 'portrait', run: openPortrait },
    { separator: true },
    { label: 'Link a folder you are working on…', hint: 'Reloads whenever you save a file', icon: 'link', run: () => importWallpaper('live') },
  ], { back: addCard, label: 'Add wallpaper' });
}

const importWallpaper = (mode) => call(api.importWallpaper(mode));

function buildLibrary() {
  const filters = $('filters');
  for (const [value, text] of FILTERS) {
    const pill = h('button', { type: 'button', class: 'pill', role: 'radio', 'aria-checked': 'false', tabindex: '-1' }, h('span', { text }), h('span', { class: 'pill-count' }));
    pill.addEventListener('click', () => { lib.filter = value; renderLibrary(); });
    pillEls.set(value, pill);
    filters.append(pill);
  }
  roving(filters, '.pill', { onMove: (pill) => pill.click() });

  addCard = h('button', { type: 'button', class: 'card-add', 'aria-haspopup': 'menu', 'aria-expanded': 'false', tabindex: '-1' },
    h('span', { class: 'add-plus' }, icon('plus'), h('span', { class: 'spinner' })), h('span', { class: 'add-name' }), h('span', { class: 'add-hint' }));
  addCard.addEventListener('click', addMenu);
  const cards = $('cards');
  // How many cards share the first row: Up and Down move by that many.
  const columns = (items) => { const top = items[0].getBoundingClientRect().top; return items.filter((el) => Math.abs(el.getBoundingClientRect().top - top) < 4).length; };
  roving(cards, '.card-main, .card-add', { columns, skipOff: false, onMove: (el) => setRove(el === addCard ? '+' : el.closest('.card').dataset.id) });

  let searchTimer = 0;
  $('search').addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { lib.query = $('search').value; renderLibrary(); }, 80);
  });
  $('search').addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && $('search').value) { e.preventDefault(); $('search').value = ''; lib.query = ''; renderLibrary(); }
  });
  $('sort').addEventListener('change', () => { lib.sort = $('sort').value; renderLibrary(); });
  bindings.push(renderLibrary);
}

// ---------------------------------------------------------------- library: the wallpaper on the desktop

const PAUSE_TEXT = {
  user: ['Paused', 'Paused'],
  covered: ['Paused while a window covers the desktop', 'Paused, desktop covered'],
  locked: ['Paused while the screen is locked', 'Paused, screen locked'],
  asleep: ['Paused while the PC sleeps', 'Paused, PC asleep'],
  battery: ['Paused on battery', 'Paused on battery'],
};

// Colour chips: three dots and a name. Kept by id, so choosing one never rebuilds the row.
function swatches(colors) {
  const sw = h('span', { class: 'sw' });
  for (const color of colors) { const dot = h('i'); dot.style.background = color; sw.append(dot); }
  return sw;
}

const chipEls = new Map();
function renderChips(m) {
  const box = $('insColors');
  const show = !!m && !m.broken && m.type !== 'web' && m.palettes.length > 0;
  $('insColorsWrap').hidden = !show;
  if (!show) return;
  const seen = new Set();
  let before = box.firstChild;
  for (const p of m.palettes) {
    const key = `${m.id}/${p.id}`;
    let chip = chipEls.get(key);
    if (!chip) {
      const pick = h('button', { type: 'button', class: 'chip', role: 'radio' });
      const edit = h('button', { type: 'button', class: 'chip-edit', title: 'Edit these colors' }, icon('edit'));
      chip = { el: h('span', { class: 'chip-wrap' }, pick, edit), pick, edit, key: '' };
      pick.addEventListener('click', () => change('palette', chip.id));
      pick.addEventListener('pointerenter', () => { const mm = activeScene(); if (mm && mm.thumbs[chip.id]) $('insThumb').src = mm.thumbs[chip.id]; });
      pick.addEventListener('pointerleave', () => { if (insSrc) $('insThumb').src = insSrc; });
      edit.addEventListener('click', () => { const mm = activeScene(); if (mm) openEditor(edit, mm, mm.palettes.find((x) => x.id === chip.id)); });
      chipEls.set(key, chip);
    }
    chip.id = p.id;
    const k = `${p.name}|${p.primary}|${p.secondary}|${p.accent}`;
    if (k !== chip.key) { chip.key = k; chip.pick.textContent = ''; chip.pick.append(swatches([p.primary, p.secondary, p.accent]), h('span', { text: p.name })); }
    const on = p.id === state.palette;
    chip.pick.setAttribute('aria-checked', String(on));
    chip.pick.tabIndex = on ? 0 : -1;
    chip.edit.hidden = !p.custom;
    chip.edit.setAttribute('aria-label', `Edit ${p.name}`);
    if (chip.el !== before) box.insertBefore(chip.el, before); else before = before.nextSibling;
    seen.add(key);
  }
  for (const [key, chip] of chipEls) if (!seen.has(key)) { chip.el.remove(); chipEls.delete(key); }
  if (!box.querySelector('.chip[tabindex="0"]')) { const first = box.querySelector('.chip'); if (first) first.tabIndex = 0; }
  newChip.hidden = !m.customizable;
  const full = m.palettes.filter((p) => p.custom).length >= state.maxCustomPalettes;
  newChip.disabled = full;
  newChip.title = full ? `${state.maxCustomPalettes} custom color sets is the most one wallpaper can have. Delete one to add another.` : 'Make your own colors';
  if (box.lastChild !== newChip) box.append(newChip);
}
let newChip = null;
let insSrc = '';

function buildInspector() {
  newChip = h('button', { type: 'button', class: 'chip chip-new' }, icon('plus'), h('span', { text: 'Custom' }));
  newChip.addEventListener('click', () => { const m = activeScene(); if (m) openEditor(newChip, m, null); });
  roving($('insColors'), '.chip[role="radio"]', { onMove: (el) => el.click() });
  $('insThumb').addEventListener('error', () => { $('insThumb').hidden = true; $('insFallback').hidden = false; });
  $('insStar').addEventListener('click', () => act('toggle-favorite', state.scene));
  const togglePause = () => change('paused', !state.settings.paused);
  for (const id of ['pauseBtn', 'insPause', 'insResume']) $(id).addEventListener('click', togglePause);
  let pauseKey = null;

  bindings.push((st) => {
    const m = activeScene(), pal = paletteOf(m);
    if (!m) return;
    if (!editor) tint(pal);
    insSrc = setThumb($('insThumb'), $('insFallback'), m, pal);
    if ($('welcomeThumb').getAttribute('src') !== (m.thumb || '') && m.thumb) $('welcomeThumb').src = m.thumb;
    $('insName').textContent = m.name;
    $('insMeta').textContent = m.author ? `${typeName(m)} by ${m.author}` : typeName(m);
    $('insDesc').textContent = m.description;
    $('insDesc').hidden = !m.description;
    $('insStar').setAttribute('aria-pressed', String(!!m.favorite));
    $('insStar').setAttribute('aria-label', m.favorite ? 'Remove from favorites' : 'Add to favorites');
    $('insStar').title = m.favorite ? 'Remove from favorites' : 'Add to favorites';
    renderChips(m);
    renderOptions(m);

    // paused: say why, and that changes wait
    const why = st.pausedReason, text = PAUSE_TEXT[why] || PAUSE_TEXT.user;
    $('insPaused').hidden = !why;
    $('insPausedText').textContent = why ? text[0] : '';
    $('insResume').hidden = why !== 'user';
    document.body.classList.toggle('is-paused', !!why);
    $('nowName').textContent = m.name;
    $('nowStateText').textContent = why ? text[1] : 'Live';
    $('nowState').classList.toggle('paused', !!why);
    const paused = !!st.settings.paused;
    if (paused !== pauseKey) {
      pauseKey = paused;
      for (const id of ['pauseBtn', 'insPause']) {
        const b = $(id);
        b.textContent = '';
        b.append(icon(paused ? 'play' : 'pause'));
        b.setAttribute('aria-label', paused ? 'Resume the wallpaper' : 'Pause the wallpaper');
        b.title = paused ? 'Resume' : 'Pause';
      }
    }
    $('insPlaylistText').textContent = playlistSummary(st);
  });
}

// ---------------------------------------------------------------- library: options of an added wallpaper

// "r g b" (Wallpaper Engine, 0–1) or "#rrggbb" (Lively) ⇄ the colour picker's "#rrggbb".
const propHex = (v) => {
  if (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v)) return v;
  const parts = String(v || '').trim().split(/\s+/).map(Number);
  if (parts.length < 3 || parts.some((n) => !Number.isFinite(n))) return '#ffffff';
  return toHex6(parts.slice(0, 3).map((n) => Math.max(0, Math.min(1, n)) * 255));
};
const propFromHex = (hex, like) => (typeof like === 'string' && like.startsWith('#') ? hex : [1, 3, 5].map((i) => (parseInt(hex.slice(i, i + 2), 16) / 255).toFixed(3)).join(' '));
// Wallpaper Engine packs often leave their translation keys as labels.
function propLabel(text, key) {
  let s = String(text || key || '').replace(/<[^>]*>/g, ' ').trim();
  if (/^[a-z0-9_]+$/i.test(s) && s.includes('_')) s = s.replace(/^ui_(browse_properties_)?/i, '').replace(/_+/g, ' ');
  s = s.replace(/\s+/g, ' ');
  return s ? s[0].toUpperCase() + s.slice(1) : key;
}

let optionsKey = '';
function renderOptions(m) {
  const wrap = $('insOptionsWrap');
  const show = !!(m && m.added && m.options && !m.broken && m.type !== 'scene');
  wrap.hidden = !show;
  if (!show) { optionsKey = ''; return; }
  const key = JSON.stringify([m.id, m.type, m.options, m.properties, m.hasBackground]);
  if (key === optionsKey) return;
  optionsKey = key;
  const box = $('insOptions');
  box.textContent = '';
  const opt = (label, hint, control) => {
    const id = `opt-${++rowCount}`;
    box.append(h('div', { class: 'opt' }, h('div', { class: 'opt-text' }, h('span', { class: 'opt-label', id, text: label }), hint ? h('span', { class: 'opt-hint', text: hint }) : null), control(id)));
  };
  const setOption = (k, v) => call(api.option(m.id, k, v));
  if (m.type !== 'web') {
    opt('Light show', 'How much of Machina plays over it.', (id) => { const seg = Seg({ labelledby: id, options: [['off', 'Off'], ['subtle', 'Subtle'], ['full', 'Full']], onPick: (v) => setOption('effects', v) }); seg.update(m.options.effects); return seg.el; });
    if (m.type !== 'portrait' || m.hasBackground) {
      opt('Fit', 'Fill may crop the edges.', (id) => { const seg = Seg({ labelledby: id, options: [['cover', 'Fill'], ['contain', 'Whole picture']], onPick: (v) => setOption('fit', v) }); seg.update(m.options.fit); return seg.el; });
    }
    return;
  }
  // A web wallpaper's own settings (Wallpaper Engine / Lively properties).
  const props = m.properties || {};
  const values = { ...(m.options.props || {}) };
  const entries = Object.entries(props).sort((a, b) => (a[1].order ?? 0) - (b[1].order ?? 0));
  let timer = 0;
  // The controls stay as they are while a value changes (no rebuild under a dragged slider): the
  // key is brought up to date with the options the app is about to send back.
  const save = (k, v, now) => {
    values[k] = v;
    optionsKey = JSON.stringify([m.id, m.type, { ...m.options, props: { ...values } }, m.properties, m.hasBackground]);
    clearTimeout(timer);
    timer = setTimeout(() => api.option(m.id, 'props', { ...values }).catch(console.error), now ? 0 : 250);
  };
  let made = 0;
  for (const [k, p] of entries) {
    const value = k in values ? values[k] : p.value;
    const type = String(p.type || '').toLowerCase();
    const label = propLabel(p.text, k);
    if (type === 'bool' || type === 'checkbox') {
      opt(label, '', (id) => { const sw = Switch({ labelledby: id, onToggle: (on) => { sw.update(on); save(k, on, true); } }); sw.update(!!value); return sw.el; });
    } else if (type === 'slider') {
      const min = Number(p.min ?? 0), max = Number(p.max ?? 100), step = Number(p.step ?? (p.fraction ? 0.01 : 1));
      opt(label, '', (id) => { const s = Slider({ labelledby: id, min, max, step, def: Number(p.value ?? min), format: (v) => String(Math.round(v * 100) / 100), onInput: (v) => save(k, v) }); s.update(Number(value)); return s.el; });
    } else if (type === 'color') {
      opt(label, '', (id) => { const c = h('input', { type: 'color', class: 'color-well', 'aria-labelledby': id }); c.value = propHex(value); c.addEventListener('input', () => save(k, propFromHex(c.value, p.value))); return c; });
    } else if ((type === 'combo' || type === 'dropdown') && Array.isArray(p.options)) {
      opt(label, '', (id) => {
        const sel = h('select', { 'aria-labelledby': id });
        for (const o of p.options) { const o2 = h('option', { text: propLabel(o.label, String(o.value)) }); o2.value = JSON.stringify(o.value); o2.selected = JSON.stringify(o.value) === JSON.stringify(value); sel.append(o2); }
        sel.addEventListener('change', () => save(k, JSON.parse(sel.value), true));
        return h('div', { class: 'select' }, sel, icon('chevron'));
      });
    } else if (type === 'text' || type === 'textinput' || type === 'textbox') {
      opt(label, '', (id) => { const t = h('input', { type: 'text', class: 'text-input', 'aria-labelledby': id }); t.value = value ?? ''; t.addEventListener('input', () => save(k, t.value)); return t; });
    } else continue; // file pickers and other kinds are not supported
    made++;
  }
  if (!made) box.append(h('p', { class: 'opt-none', text: 'This web wallpaper has no settings of its own.' }));
}

// ---------------------------------------------------------------- Colors view and the colour editor

const tileEls = new Map();
let newTile = null;
let colorsHero = null;

function buildColors() {
  colorsHero = h('div', { class: 'colors-hero' });
  $('colorTiles').before(colorsHero);
  newTile = h('button', { type: 'button', class: 'tile tile-new' }, h('span', { class: 'tile-band' }, icon('plus')), h('span', { class: 'tile-name', text: 'New colors' }));
  newTile.addEventListener('click', () => { const m = activeScene(); if (m) openEditor(newTile, m, null); });
  roving($('colorTiles'), '.tile[role="radio"]', { onMove: (el) => el.click() });
  let heroKey = '';

  bindings.push((st) => {
    const m = activeScene(), pal = paletteOf(m);
    const usable = !!m && !m.broken && m.type !== 'web' && m.palettes.length > 0;
    $('colorsLede').textContent = !m ? '' : usable ? `${m.name} wears ${pal.name}. Pick another set${m.customizable ? ', or make your own.' : '.'}` : '';
    $('colorTiles').hidden = !usable;
    colorsHero.hidden = !usable;
    keyed($('colorsEmpty'), usable || !m ? '' : m.id, (el) => {
      el.append(icon('colors'), h('strong', { text: m.type === 'web' ? 'Web wallpapers bring their own colors' : 'This wallpaper has no color sets' }),
        h('p', { text: m.type === 'web' ? `${m.name} draws itself, so Machina cannot recolor it. If it has color settings, they are under Options in the Library.` : 'Choose another wallpaper in the Library to change its colors.' }),
        h('button', { type: 'button', class: 'btn', 'data-goto': 'library', text: 'Open Library' }));
    });
    if (!usable) return;

    const key = `${m.id}|${m.thumb}|${pal.id}|${pal.primary}|${pal.secondary}|${pal.accent}|${pal.name}`;
    if (key !== heroKey) {
      heroKey = key;
      colorsHero.textContent = '';
      // A picture of the wallpaper only when it shows these colours (its own picture is taken in
      // its first set); otherwise the colours themselves.
      const src = m.thumbs[pal.id] || (pal.id === m.palettes[0].id ? m.thumb : '');
      const band = h('span', { class: 'tile-band' });
      for (const color of [pal.primary, pal.secondary, pal.accent]) { const blob = h('i'); blob.style.background = color; band.append(blob); }
      colorsHero.append(src ? h('img', { src, alt: '', draggable: 'false' }) : band,
        h('div', { class: 'hero-text' }, h('strong', { text: pal.name }), h('span', { text: m.name }),
          h('div', { class: 'hero-colors' }, [['Primary', pal.primary], ['Secondary', pal.secondary], ['Accent', pal.accent]].map(([label, color]) => {
            const sw = h('i'); sw.style.background = color;
            return h('span', { class: 'hero-color' }, sw, h('span', null, h('small', { text: label }), h('code', { class: 'selectable', text: String(color || '').toLowerCase() })));
          }))));
    }

    const box = $('colorTiles');
    const seen = new Set();
    let before = box.firstChild;
    for (const p of m.palettes) {
      const id = `${m.id}/${p.id}`;
      let t = tileEls.get(id);
      if (!t) {
        const band = h('span', { class: 'tile-band' });
        const name = h('span', { class: 'tile-name' });
        const tag = h('span', { class: 'tile-tag', text: 'Custom' });
        const pick = h('button', { type: 'button', class: 'tile', role: 'radio' }, band, h('span', { class: 'tile-foot' }, name, tag));
        const edit = h('button', { type: 'button', class: 'card-btn tile-edit', title: 'Edit these colors' }, icon('edit'));
        t = { el: h('div', { class: 'tile-wrap' }, pick, edit), pick, band, name, tag, edit, key: '' };
        pick.addEventListener('click', () => change('palette', t.id));
        edit.addEventListener('click', () => { const mm = activeScene(); if (mm) openEditor(edit, mm, mm.palettes.find((x) => x.id === t.id)); });
        tileEls.set(id, t);
      }
      t.id = p.id;
      const k = `${p.name}|${p.primary}|${p.secondary}|${p.accent}|${m.thumbs[p.id] || ''}`;
      if (k !== t.key) {
        t.key = k;
        t.name.textContent = p.name;
        t.band.textContent = '';
        if (m.thumbs[p.id]) t.band.append(h('img', { src: m.thumbs[p.id], alt: '', draggable: 'false' }));
        for (const color of [p.primary, p.secondary, p.accent]) { const s = h('i'); s.style.background = color; t.band.append(s); }
        t.band.classList.toggle('has-thumb', !!m.thumbs[p.id]);
      }
      const on = p.id === st.palette;
      t.pick.setAttribute('aria-checked', String(on));
      t.pick.tabIndex = on ? 0 : -1;
      t.tag.hidden = !p.custom;
      t.edit.hidden = !p.custom;
      t.edit.setAttribute('aria-label', `Edit ${p.name}`);
      if (t.el !== before) box.insertBefore(t.el, before); else before = before.nextSibling;
      seen.add(id);
    }
    for (const [id, t] of tileEls) if (!seen.has(id)) { t.el.remove(); tileEls.delete(id); }
    newTile.hidden = !m.customizable;
    const full = m.palettes.filter((p) => p.custom).length >= st.maxCustomPalettes;
    newTile.disabled = full;
    newTile.title = full ? `${st.maxCustomPalettes} custom color sets is the most one wallpaper can have. Delete one to add another.` : '';
    if (box.lastChild !== newTile) box.append(newTile);
  });
}

// The colour editor: three wells, a name, and the desktop wearing the draft while it is open.
let editor = null;

function openEditor(anchor, m, pal) {
  if (!m.customizable) return;
  const current = paletteOf(m) || {};
  const draft = pal
    ? { id: pal.id, name: pal.name, base: pal.base, primary: pal.primary, secondary: pal.secondary, accent: pal.accent }
    : { name: `My colors ${m.palettes.filter((p) => p.custom).length + 1}`, base: current.custom ? current.base : current.id, primary: current.primary, secondary: current.secondary, accent: current.accent };
  const ed = { sceneId: m.id, draft, timer: 0 };

  const preview = () => {
    tint(draft);
    clearTimeout(ed.timer);
    ed.timer = setTimeout(() => api.palettePreview(m.id, { ...draft }).catch(console.error), 60);
  };
  const name = h('input', { type: 'text', class: 'text-input', maxlength: '40', id: 'edName', autocomplete: 'off', spellcheck: 'false' });
  name.value = draft.name;
  name.addEventListener('input', () => { draft.name = name.value; });
  const wells = [['primary', 'Primary'], ['secondary', 'Secondary'], ['accent', 'Accent']].map(([key, label]) => {
    const color = h('input', { type: 'color', class: 'color-well', 'aria-label': `${label} color` });
    const hex = h('input', { type: 'text', class: 'text-input hex', maxlength: '7', spellcheck: 'false', autocomplete: 'off', 'aria-label': `${label} color as hex` });
    const put = (value) => { draft[key] = value; color.value = value; hex.value = value; hex.removeAttribute('aria-invalid'); };
    put(hexRgb(draft[key]) ? draft[key].toLowerCase() : '#ffffff');
    color.addEventListener('input', () => { put(color.value); preview(); });
    hex.addEventListener('input', () => {
      let v = hex.value.trim().toLowerCase();
      if (/^#?[0-9a-f]{3}$/.test(v)) v = v.replace('#', '').replace(/./g, '$&$&');
      const rgb = hexRgb(v);
      if (!rgb) { hex.setAttribute('aria-invalid', 'true'); return; }
      hex.removeAttribute('aria-invalid');
      draft[key] = toHex6(rgb);
      color.value = draft[key];
      preview();
    });
    hex.addEventListener('blur', () => put(draft[key]));
    return { el: h('div', { class: 'well' }, h('span', { class: 'well-label', text: label }), color, hex), put };
  });

  // New colours start as a copy of any set of this wallpaper.
  let from = null;
  if (!pal) {
    const sel = h('select', { id: 'edFrom' });
    for (const p of m.palettes) { const o = h('option', { text: p.name }); o.value = p.id; o.selected = p.id === current.id; sel.append(o); }
    sel.addEventListener('change', () => {
      const p = m.palettes.find((x) => x.id === sel.value);
      if (!p) return;
      draft.base = p.custom ? p.base : p.id;
      wells[0].put(p.primary); wells[1].put(p.secondary); wells[2].put(p.accent);
      preview();
    });
    from = h('label', { class: 'field' }, h('span', { text: 'Start from' }), h('div', { class: 'select' }, sel, icon('chevron')));
  }

  const save = h('button', { type: 'submit', class: 'btn primary', text: 'Save' });
  const form = h('form', { class: 'editor' },
    h('div', { class: 'pop-head' }, h('h2', { text: pal ? 'Edit colors' : 'New colors' }), h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close', onclick: () => closePopover(true) }, icon('close'))),
    h('label', { class: 'field' }, h('span', { text: 'Name' }), name),
    from,
    h('div', { class: 'wells' }, wells.map((w) => w.el)),
    h('p', { class: 'pop-hint', text: 'Your desktop shows these colors while you pick.' }),
    h('div', { class: 'pop-actions' },
      pal ? h('button', { type: 'button', class: 'btn quiet-danger icon-only', 'aria-label': `Delete ${pal.name}`, title: 'Delete these colors', onclick: () => { ed.kept = true; closePopover(true); call(api.paletteDelete(m.id, pal.id)); } }, icon('trash')) : null,
      pal ? h('button', { type: 'button', class: 'btn', text: 'Duplicate', title: 'Save these colors as a new set', onclick: () => saveDraft({ ...draft, id: undefined, name: `${draft.name || pal.name} copy`.slice(0, 40) }) }) : null,
      h('span', { class: 'spacer' }),
      h('button', { type: 'button', class: 'btn', text: 'Cancel', onclick: () => closePopover(true) }),
      save));

  async function saveDraft(d) {
    const send = { ...d, name: (d.name || '').trim() || 'My colors' };
    if (!send.id) delete send.id;
    ed.kept = true;
    closePopover(true);
    try {
      const next = await api.paletteSave(m.id, send);
      const saved = ((next.scenes || []).find((s) => s.id === m.id) || { palettes: [] }).palettes.some((p) => p.custom && p.primary === send.primary && p.secondary === send.secondary && p.accent === send.accent && p.name === send.name);
      if (!saved) toast({ kind: 'error', message: "Those colors couldn't be saved." });
      lastJson = '';
      render(next);
    } catch (err) { console.error(err); toast({ kind: 'error', message: "Those colors couldn't be saved." }); }
  }
  form.addEventListener('submit', (e) => { e.preventDefault(); saveDraft(draft); });

  editor = ed;
  openPopover(anchor, form, {
    label: pal ? `Edit ${pal.name}` : 'New colors',
    onClose: () => {
      clearTimeout(ed.timer);
      editor = null;
      // Closed without saving: the desktop and this window go back to the saved colours.
      if (!ed.kept) api.palettePreview(m.id, null).catch(console.error);
      tintKey = '';
      if (state) tint(paletteOf(activeScene()));
    },
  });
  name.focus();
  name.select();
  preview();
}

// ---------------------------------------------------------------- live meters

const meter = { last: 0, t: null, spectra: [], fps: [] };

function initSpectra() {
  for (const el of document.querySelectorAll('.spectrum')) {
    const n = Number(el.dataset.bars) || 24, bars = [];
    for (let i = 0; i < n; i++) { const bar = h('i'); bar.style.setProperty('--i', String(i / Math.max(1, n - 1))); el.append(bar); bars.push(bar); }
    meter.spectra.push({ el, bars });
  }
}

// What the wallpaper hears, in words. tone: ok (sound), idle (silence), wait, bad.
function hearing(t) {
  if (!t) return ['Machina hears: nothing yet. Waiting for the wallpaper.', 'wait'];
  if (t.status === 'error') return ["Machina can't hear your PC's sound.", 'bad'];
  if (t.status === 'connecting' || t.status === 'idle' || !t.status) return ["Machina hears: nothing yet. Connecting to your PC's sound.", 'wait'];
  if (t.status === 'demo') return ['Machina hears: the built-in test signal', 'ok'];
  if (t.silentFor >= 2 || (t.level < 0.01 && t.silentFor > 0.5)) {
    return [t.sleep > 0.9 ? 'Machina hears: silence. The character is asleep.' : `Machina hears: silence for ${t.silentFor >= 60 ? `${Math.floor(t.silentFor / 60)} min` : `${Math.round(t.silentFor)} s`}`, 'idle'];
  }
  return ["Machina hears: your PC's sound", 'ok'];
}

let hearsKey = '';
function paintMeter() {
  const t = meter.t, bars = (t && t.bars) || [];
  for (const sp of meter.spectra) {
    if (!sp.el.offsetParent) continue; // not on screen
    const n = sp.bars.length, per = 24 / n;
    for (let i = 0; i < n; i++) {
      let v = 0;
      for (let j = Math.floor(i * per); j < Math.floor((i + 1) * per); j++) v = Math.max(v, bars[j] || 0);
      sp.bars[i].style.transform = `scaleY(${Math.max(0.03, Math.min(1, v)).toFixed(3)})`;
    }
  }
  root.style.setProperty('--m-bass', String(t ? t.bass : 0));
  root.style.setProperty('--m-level', String(t ? t.level : 0));
  root.style.setProperty('--m-voice', String(t ? t.voice : 0));
  if (currentView === 'sound') {
    for (const row of document.querySelectorAll('.level')) {
      const v = t ? Math.max(0, Math.min(1, Number(t[row.dataset.level]) || 0)) : 0;
      row.querySelector('i').style.transform = `scaleX(${v.toFixed(3)})`;
      row.querySelector('output').textContent = String(Math.round(v * 100));
    }
  }
  const [text, tone] = hearing(t);
  if (`${text}|${tone}` !== hearsKey) {
    hearsKey = `${text}|${tone}`;
    for (const el of document.querySelectorAll('[data-hears]')) { el.dataset.tone = tone; el.querySelector('.hears-text').textContent = text; }
    $('meterRetry').hidden = tone !== 'bad';
    $('meter').dataset.tone = tone;
    document.body.dataset.hears = tone;
  }
  if (currentView === 'performance') paintPerf();
}

function paintPerf() {
  if (!state) return;
  const t = meter.t, drawing = !!t && t.fps > 0;
  $('perfFps').textContent = drawing ? String(Math.round(t.fps)) : '0';
  $('perfMs').textContent = drawing ? t.ms.toFixed(1) : '0.0';
  const [cap] = fpsCap(state), hz = displayHz(state);
  const target = Math.min(state.settings.fps, cap, hz || Infinity);
  const why = state.pausedReason;
  $('perfNote').textContent = !t ? 'Waiting for the wallpaper to report.'
    : why ? `${(PAUSE_TEXT[why] || PAUSE_TEXT.user)[0]}, so nothing is being drawn.`
      : t.sleep > 0.9 ? 'The character is asleep and draws fewer frames.'
        : `Aiming for ${target} frames per second${hz ? ` on a ${hz} Hz display` : ''}.`;
  const top = Math.max(30, target * 1.15, ...meter.fps);
  const n = meter.fps.length;
  $('perfSpark').firstElementChild.setAttribute('points', meter.fps.map((v, i) => `${(240 * (i + 60 - n)) / 59},${(46 - (v / top) * 42).toFixed(1)}`).join(' '));
}

function onTelemetry(t) {
  if (!t || typeof t !== 'object') return;
  meter.last = performance.now();
  meter.t = t;
  meter.fps.push(Number(t.fps) || 0);
  if (meter.fps.length > 60) meter.fps.shift();
  paintMeter();
}

// Fake reports, so the meters can be looked at in a review picture (--ui=meter).
function fakeTelemetry(status) {
  let n = 0;
  const tick = () => {
    const s = ++n / 10;
    const bars = Array.from({ length: 24 }, (_, i) => Math.max(0.04, Math.min(1, (0.82 - i * 0.026) * (0.55 + 0.45 * Math.sin(s * 5.1 + i * 0.83)) + (i < 3 ? 0.16 : 0))));
    onTelemetry(status === 'error' ? { status: 'error', source: '', level: 0, bass: 0, voice: 0, silentFor: 30, sleep: 0, fps: 60, ms: 2.1, bars: [] }
      : status === 'silent' ? { status: 'live', source: 'native', level: 0, bass: 0, voice: 0, silentFor: 42, sleep: 1, fps: 20, ms: 1.2, bars: [] }
        : { status: 'live', source: 'native', level: 0.62, bass: 0.78, voice: 0.46, silentFor: 0, sleep: 0, fps: 59.6 + Math.sin(s * 1.3) * 0.9 - (n % 23 === 0 ? 6 : 0), ms: 2.3 + Math.sin(s * 1.7) * 0.3, bars });
  };
  for (let i = 0; i < 60; i++) tick();
  setInterval(tick, 100);
}

// ---------------------------------------------------------------- drag and drop

function initDrop() {
  const drop = $('drop');
  let depth = 0;
  const hasFiles = (e) => [...((e.dataTransfer && e.dataTransfer.types) || [])].includes('Files');
  addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; e.preventDefault(); depth++; drop.hidden = false; });
  addEventListener('dragover', (e) => { if (hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
  addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; drop.hidden = true; } });
  addEventListener('drop', (e) => {
    e.preventDefault();
    depth = 0;
    drop.hidden = true;
    const paths = [...e.dataTransfer.files].map((f) => api.pathOf(f)).filter(Boolean);
    if (paths.length) { showView('library'); call(api.importPaths(paths)); }
  });
}

// ---------------------------------------------------------------- singing portrait

const PORTRAIT_FILES = [
  { key: 'idle', label: 'Mouth closed', hint: 'The character as it looks most of the time.', required: true },
  { key: 'talk', label: 'Mouth open', hint: 'The same picture with the mouth wide open.', required: true },
  { key: 'half', label: 'Mouth half open', hint: 'Optional. Makes singing look smoother.' },
  { key: 'blink', label: 'Eyes closed', hint: 'Optional. For blinking and sleeping.' },
  { key: 'talkBlink', label: 'Eyes closed, mouth open', hint: 'Optional.' },
  { key: 'background', label: 'Background', hint: 'Optional. A picture or video behind the character.', video: true },
];
const portrait = { files: {} };

function openPortrait() {
  portrait.files = {};
  $('portraitName').value = '';
  const box = $('portraitFiles');
  box.textContent = '';
  const ready = () => { $('portraitCreate').disabled = !(portrait.files.idle && portrait.files.talk); };
  for (const def of PORTRAIT_FILES) {
    const name = h('span', { class: 'file-name', text: def.required ? 'Needed' : '' });
    const pick = h('button', { type: 'button', class: 'btn', text: 'Choose…', 'aria-label': `Choose the picture for ${def.label.toLowerCase()}` });
    pick.addEventListener('click', async () => {
      const file = await api.pickPicture(def.video).catch(() => null);
      if (!file) return;
      portrait.files[def.key] = file;
      name.textContent = file.split(/[\\/]/).pop();
      name.title = name.textContent;
      name.classList.add('set');
      ready();
    });
    box.append(h('div', { class: 'row' }, h('div', { class: 'row-text' }, h('div', { class: 'row-label', text: def.label }), h('div', { class: 'row-hint', text: def.hint })), h('div', { class: 'row-ctl' }, name, pick)));
  }
  ready();
  $('portraitDialog').showModal();
}

function initPortrait() {
  $('portraitCancel').addEventListener('click', () => $('portraitDialog').close());
  $('portraitForm').addEventListener('submit', (e) => {
    e.preventDefault();
    $('portraitDialog').close();
    call(api.portrait($('portraitName').value.trim() || 'My singer', portrait.files));
  });
}

// ---------------------------------------------------------------- first run

const welcome = { step: 0, open: false };

function welcomeStep(step) {
  welcome.step = Math.max(0, Math.min(2, step));
  for (const el of $('welcome').querySelectorAll('[data-step]')) el.hidden = Number(el.dataset.step) !== welcome.step;
  [...$('welcomeDots').children].forEach((dot, i) => dot.classList.toggle('on', i === welcome.step));
  $('welcomeBack').hidden = welcome.step === 0;
  $('welcomeSkip').hidden = welcome.step === 2;
  $('welcomeNext').textContent = welcome.step === 2 ? 'Done' : 'Next';
  paintMeter();
}

function initWelcome() {
  const dialog = $('welcome');
  const startup = Switch({ labelledby: 'welcomeStartupLabel', onToggle: (on) => change('startup', on) });
  $('welcomeStartup').replaceWith(startup.el);
  bindings.push((st) => startup.update(st.startup));
  $('welcomeClock').textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  $('welcomeNext').addEventListener('click', () => { if (welcome.step === 2) dialog.close(); else welcomeStep(welcome.step + 1); });
  $('welcomeBack').addEventListener('click', () => welcomeStep(welcome.step - 1));
  $('welcomeSkip').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => { if (welcome.open) { welcome.open = false; act('welcome-done'); } });
}

function showWelcome(step = 0) {
  if (welcome.open) return;
  welcome.open = true;
  welcomeStep(step);
  $('welcome').showModal();
  $('welcomeNext').focus();
}

// ---------------------------------------------------------------- review pictures

// Changes the state the app sent into the one a review picture asks for (snapshot runs only).
function reviewState(st) {
  const s = structuredClone(st);
  s.settings = s.settings || {};
  s.scenes = s.scenes || [];
  s.whatsNew = REVIEW.has('whatsnew');
  if (REVIEW.has('added')) {
    const fake = (id, name, type, more) => ({ id, name, type, description: '', added: true, live: false, author: '', broken: '', failed: '', favorite: false, palette: 'auto', customizable: type !== 'web',
      palettes: type === 'web' ? [] : [{ id: 'auto', name: 'From the picture', primary: more.c[0], secondary: more.c[1], accent: more.c[2] }], thumb: '', thumbs: {}, frames: [], options: { effects: 'subtle', fit: 'cover', props: {} }, properties: null, ...more });
    s.scenes.push(
      fake('rainy-tokyo', 'Rainy Tokyo Loop', 'video', { c: ['#5fb4ff', '#b04cff', '#ffd27a'] }),
      fake('nebula', 'Nebula 4K', 'image', { c: ['#ff7ab8', '#5a4bff', '#9ff3ff'], favorite: true }),
      fake('particle-drift', 'Particle Drift', 'web', { c: [], author: 'kiri', properties: { ui_browse_properties_scheme_color: { type: 'color', value: '0.2 0.6 1', order: 1 }, speed: { type: 'slider', text: 'Speed', min: 0, max: 10, value: 4, order: 2 }, trails: { type: 'bool', text: 'Trails', value: true, order: 3 }, shape: { type: 'combo', text: 'Shape', value: 1, order: 4, options: [{ label: 'Dots', value: 1 }, { label: 'Lines', value: 2 }] } } }),
      fake('mika', 'Mika', 'portrait', { c: ['#ffb3d1', '#7ad7ff', '#fff3a8'], hasBackground: true }),
      fake('my-scene', 'Work in progress', 'scene', { c: ['#7dff9b', '#00c2ff', '#ffffff'], live: true, author: 'you' }),
    );
  }
  if (REVIEW.has('broken')) {
    s.scenes.push({ id: 'old-pack', name: 'old-pack', type: 'broken', description: '', added: true, live: false, author: '', broken: "Expected property name or '}' in JSON at position 2 (line 1 column 3)", failed: '', favorite: false, palette: '', palettes: [], customizable: false, thumb: '', thumbs: {}, frames: [], options: null, properties: null });
    const victim = s.scenes.find((m) => m.id === 'dragon') || s.scenes[1];
    if (victim) { victim.failed = 'it kept crashing'; s.settings.scene = victim.id; }
  }
  if (REVIEW.has('scene')) s.scene = REVIEW.get('scene');
  if (REVIEW.has('favorites')) s.scenes.forEach((m, i) => { if (i === 1 || i === 3 || i === 5) m.favorite = true; });
  if (REVIEW.has('custom') || REVIEW.get('palette') === 'edit') {
    const m = s.scenes.find((x) => x.id === s.scene);
    if (m && !m.palettes.some((p) => p.custom)) m.palettes.push({ id: 'custom-1', name: 'Deep sea', base: m.palettes[0] && m.palettes[0].id, primary: '#27e0c8', secondary: '#5a6bff', accent: '#ffd166', custom: true }, { id: 'custom-2', name: 'Ember', base: m.palettes[0] && m.palettes[0].id, primary: '#ff9d3c', secondary: '#ff3d6e', accent: '#fff1c2', custom: true });
    if (m && REVIEW.has('custom')) { m.palette = 'custom-1'; s.palette = 'custom-1'; }
  }
  if (REVIEW.has('paused')) { const why = REVIEW.get('paused') || 'user'; s.pausedReason = why; s.settings.paused = why === 'user'; }
  if (REVIEW.has('importing')) s.importing = 1;
  if (REVIEW.has('empty')) { s.scenes.forEach((m) => { m.favorite = false; }); lib.filter = 'favorites'; }
  if (REVIEW.has('welcome')) s.welcome = true;
  if (REVIEW.has('battery')) { s.onBattery = true; s.settings.onBattery = 'saver'; }
  if (REVIEW.has('override')) s.overrides = { quality: 'balanced' };
  if (REVIEW.has('rotate')) { s.settings.rotate = { ...ROTATE_DEFAULT, mode: 'interval' }; s.rotateIn = 760; }
  if (REVIEW.has('hotkeys')) { s.settings.hotkeys = { next: 'Ctrl+Alt+Right', previous: 'Ctrl+Alt+Left', pause: 'Ctrl+Alt+Right', settings: 'Ctrl+Alt+M' }; s.hotkeyErrors = { pause: 'duplicate', settings: 'taken' }; }
  if (REVIEW.has('nowplaying')) s.features = { ...(s.features || {}), nowPlaying: REVIEW.get('nowplaying') !== 'off' };
  return s;
}

// The parts of a review picture that are not in the state: open menus, dialogs, messages, focus.
function reviewUi() {
  // A window larger than this PC's screen, scaled down to fit the picture (zoom:0.8 in a
  // 1536 x 864 picture lays the page out as a 1920 x 1080 window).
  if (Number(REVIEW.get('zoom')) > 0) root.style.zoom = REVIEW.get('zoom');
  if (REVIEW.has('noresults')) { $('search').value = REVIEW.get('noresults') || 'lofi'; lib.query = $('search').value; renderLibrary(); }
  if (REVIEW.has('search')) { $('search').value = REVIEW.get('search'); lib.query = $('search').value; renderLibrary(); }
  if (REVIEW.has('filter')) { lib.filter = REVIEW.get('filter'); renderLibrary(); }
  if (REVIEW.has('meter')) fakeTelemetry(REVIEW.get('meter'));
  if (REVIEW.has('drop')) $('drop').hidden = false;
  if (REVIEW.has('toast')) {
    const kind = REVIEW.get('toast') || 'ok';
    if (kind === 'error' || kind === 'all') toast({ kind: 'error', message: `Couldn't add "holiday.mkv": this video format can't be played. MP4 and WebM work.` });
    if (kind === 'info' || kind === 'all') toast({ kind: 'info', message: 'The wallpaper is paused, so there is no fresh picture to save.' });
    if (kind === 'ok' || kind === 'all') toast({ kind: 'ok', message: 'Added "Rainy Tokyo Loop".' });
  }
  if (REVIEW.has('menu')) {
    if (REVIEW.get('menu') === 'add') addMenu();
    else { const c = [...cardEls.values()].find((x) => (sceneById(x.id) || {}).added) || [...cardEls.values()][1]; if (c) { c.el.classList.add('show-buttons'); cardMenu(c.id, c.more, c.more); } }
  }
  if (REVIEW.has('palette')) {
    const m = activeScene(), custom = m && m.palettes.find((p) => p.custom);
    const inColors = currentView === 'colors';
    if (m) openEditor(REVIEW.get('palette') === 'edit' && custom ? (inColors ? tileEls.get(`${m.id}/${custom.id}`).edit : chipEls.get(`${m.id}/${custom.id}`).edit) : inColors ? newTile : newChip, m, REVIEW.get('palette') === 'edit' ? custom : null);
  }
  if (REVIEW.has('portrait')) openPortrait();
  if (REVIEW.has('licenses')) $('licensesBtn').click();
  if (REVIEW.has('capture')) { const cap = document.querySelector('.keycap'); if (cap) { cap.focus(); cap.click(); } }
  if (REVIEW.has('scroll')) $('main').scrollTop = REVIEW.get('scroll') === 'bottom' || !REVIEW.get('scroll') ? 1e6 : Number(REVIEW.get('scroll')) || 0;
  if (REVIEW.has('focus')) {
    root.classList.add('review-focus');
    const target = $(REVIEW.get('focus')) || document.querySelector(REVIEW.get('focus') === 'card' ? '.card-main[tabindex="0"]' : `[data-focus="${REVIEW.get('focus')}"]`);
    if (target) target.focus();
  }
}

// ---------------------------------------------------------------- start

function init() {
  placeIcons();
  initSpectra();
  initMenu();
  initPopover();
  initDrop();
  initPortrait();
  initWelcome();
  buildLibrary();
  buildInspector();
  buildColors();
  buildLook();
  buildSound();
  buildPlaylist();
  buildPerformance();
  buildSystem();
  buildAbout();

  // The seconds until the playlist moves on are counted here between two states from the app.
  let rotateAt = 0;
  bindings.push((st) => { rotateLeft = st.rotateIn; rotateAt = performance.now(); });
  setInterval(() => {
    if (!state) return;
    if (state.rotateIn != null && !state.pausedReason) {
      rotateLeft = Math.max(0, state.rotateIn - (performance.now() - rotateAt) / 1000);
      for (const update of everySecond) update();
    }
    // No report for a while: the wallpaper is loading or gone, and the meters say so.
    if (meter.t && !REVIEW.has('meter') && performance.now() - meter.last > 1500) { meter.t = null; paintMeter(); }
  }, 1000);

  // One click handler for the plain buttons: data-action runs an action, data-goto opens a view.
  document.addEventListener('click', async (e) => {
    const go = e.target.closest('[data-goto]');
    if (go) { showView(go.dataset.goto, { focus: true }); return; }
    const b = e.target.closest('[data-action]');
    if (!b || b.getAttribute('aria-busy') === 'true') return;
    b.setAttribute('aria-busy', 'true');
    await act(b.dataset.action);
    b.removeAttribute('aria-busy');
  });
  $('nav').addEventListener('click', (e) => {
    const a = e.target.closest('a[data-view]');
    if (!a) return;
    e.preventDefault();
    showView(a.dataset.view);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { closeMenu(true); return; }
    if (!e.ctrlKey || e.altKey || e.shiftKey || e.metaKey) return;
    if (e.key.toLowerCase() === 'f') {
      e.preventDefault();
      if ($('welcome').open || $('portraitDialog').open) return;
      showView('library');
      $('search').focus();
      $('search').select();
    } else if (/^[1-8]$/.test(e.key) && !$('welcome').open && !$('portraitDialog').open) {
      e.preventDefault();
      showView(VIEWS[Number(e.key) - 1], { focus: true });
    }
  });
  $('main').addEventListener('scroll', () => { closeMenu(false); }, { passive: true });
  // As a rail of icons (a narrow window) the sidebar's links are named by tooltips.
  const rail = matchMedia('(max-width: 960px)');
  const nameLinks = () => { for (const a of $('nav').querySelectorAll('a')) { if (rail.matches) a.title = a.textContent.trim(); else a.removeAttribute('title'); } };
  rail.addEventListener('change', nameLinks);
  nameLinks();

  api.onState(render);
  api.onToast(toast);
  api.onTelemetry(onTelemetry);
  api.onView((name) => showView(name, { focus: true }));

  const first = viewName(REVIEW.get('view') || hashView) || 'library';
  showView(first, { report: false });
  paintMeter();
  api.state().then((st) => {
    render(st);
    document.body.classList.add('ready');
    if (REVIEW.size) reviewUi();
    else if (currentView === 'about' && state.whatsNew) act('whats-new-seen'); // opened straight on what's new
    if (state.welcome) showWelcome(REVIEW.has('welcome') ? (Number(REVIEW.get('welcome')) || 1) - 1 : 0);
  }).catch((err) => {
    console.error(err);
    toast({ kind: 'error', message: "Machina's settings couldn't be read. Close this window and open it again from the tray." });
  });
}

init();
