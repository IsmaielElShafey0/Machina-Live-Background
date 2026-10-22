'use strict';

// Machina settings window. Every control calls the main process (src/main/main.js, settings:*),
// which applies the change to the wallpaper and the tray and sends the new state back here.
const api = window.machinaSettings;

const ROWS = {
  character: [
    { key: 'followMouse', type: 'toggle', label: 'Follow mouse cursor', hint: 'The head and eyes turn toward your pointer.' },
    { key: 'allowSleep', type: 'toggle', label: 'Fall asleep when it is quiet', hint: 'After a stretch of silence the character dims and dozes off, and wakes up when sound returns. Turn it off to keep it awake.' },
    { key: 'sleepAfter', type: 'seg', label: 'Fall asleep after', hint: 'How long it waits in silence before dozing off.', options: [[10, '10 s'], [20, '20 s'], [60, '1 min'], [300, '5 min']], off: (s) => s.allowSleep === false },
    { key: 'sensitivity', type: 'seg', label: 'Audio sensitivity', hint: 'Raise it if the character barely reacts to quiet audio.', options: [[0.6, 'Low'], [1, 'Normal'], [1.6, 'High'], [2.4, 'Maximum']] },
  ],
  display: [
    { key: 'quality', type: 'seg', label: 'Quality', hint: 'Lower settings use less GPU and battery.', options: [['ultra', 'Ultra'], ['high', 'High'], ['balanced', 'Balanced'], ['battery', 'Battery saver']] },
    { key: 'fps', type: 'seg', label: 'Frame rate', options: [[30, '30 fps'], [60, '60 fps'], [120, '120 fps']] },
    { key: 'hud', type: 'toggle', label: 'HUD overlay', hint: 'The small readout in the bottom-right corner of the wallpaper.' },
    { key: 'pauseWhenCovered', type: 'toggle', label: 'Pause behind fullscreen apps', hint: 'Stops rendering while a maximized or fullscreen window covers the desktop.' },
  ],
  general: [
    { key: 'startup', type: 'toggle', label: 'Start with Windows', hint: 'Start the wallpaper when you sign in.', fromState: true },
  ],
};

let state = null;
let cardsKey = '';
const controls = [];

// ---------------------------------------------------------------- rows

function buildRows() {
  for (const el of document.querySelectorAll('.rows[data-group]')) {
    for (const def of ROWS[el.dataset.group]) {
      const row = document.createElement('div');
      row.className = 'row';
      row.innerHTML = '<div class="text"><div class="label"></div><div class="hint"></div></div>';
      row.querySelector('.label').textContent = def.label;
      const hint = row.querySelector('.hint');
      if (def.hint) hint.textContent = def.hint; else hint.remove();
      let ctl;
      if (def.type === 'toggle') {
        ctl = document.createElement('button');
        ctl.type = 'button';
        ctl.className = 'switch';
        ctl.setAttribute('role', 'switch');
        ctl.setAttribute('aria-label', def.label);
        ctl.addEventListener('click', () => change(def.key, ctl.getAttribute('aria-checked') !== 'true'));
      } else {
        ctl = document.createElement('div');
        ctl.className = 'seg';
        ctl.setAttribute('role', 'radiogroup');
        ctl.setAttribute('aria-label', def.label);
        for (const [value, text] of def.options) {
          const b = document.createElement('button');
          b.type = 'button';
          b.textContent = text;
          b.dataset.value = JSON.stringify(value);
          b.setAttribute('role', 'radio');
          b.addEventListener('click', () => change(def.key, value));
          ctl.appendChild(b);
        }
      }
      row.appendChild(ctl);
      el.appendChild(row);
      controls.push({ def, row, ctl });
    }
  }
}

function updateRows() {
  const s = state.settings;
  for (const { def, row, ctl } of controls) {
    const value = def.fromState ? state[def.key] : s[def.key] ?? (def.key === 'allowSleep' ? true : def.key === 'sleepAfter' ? 20 : undefined);
    if (def.type === 'toggle') ctl.setAttribute('aria-checked', String(!!value));
    else for (const b of ctl.children) {
      const on = JSON.parse(b.dataset.value) === value;
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', String(on));
    }
    row.classList.toggle('disabled', !!(def.off && def.off(s)));
  }
}

// ---------------------------------------------------------------- scenes and palettes

const TYPE_LABEL = { video: 'Video', image: 'Picture', web: 'Web', portrait: 'Portrait', scene: '3D scene', broken: "Can't load" };

function buildCards() {
  const key = JSON.stringify([state.scenes.map((m) => [m.id, m.name, m.thumb, m.broken, m.author]), !!state.importing]);
  if (key === cardsKey) return;
  cardsKey = key;
  const box = document.getElementById('cards');
  box.textContent = '';
  for (const m of state.scenes) {
    const card = document.createElement('div');
    card.className = 'card' + (m.broken ? ' broken' : '');
    card.dataset.id = m.id;
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    const p = m.palettes[0] || {};
    let thumb;
    if (m.thumb) {
      thumb = document.createElement('img');
      thumb.src = m.thumb;
      thumb.alt = '';
    } else {
      thumb = document.createElement('div');
      thumb.className = 'fallback';
      thumb.style.setProperty('--ca', p.primary || '#334');
      thumb.style.setProperty('--cb', p.secondary || '#223');
    }
    thumb.classList.add('thumb');
    const body = document.createElement('div');
    body.className = 'body';
    body.innerHTML = '<div class="name"></div><div class="desc"></div>';
    body.querySelector('.name').textContent = m.name;
    body.querySelector('.desc').textContent = m.broken ? `Can't load: ${m.broken}` : m.description || (m.author ? `by ${m.author}` : '');
    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.textContent = 'ON';
    card.append(thumb, body, badge);
    if (m.added) {
      const chip = document.createElement('span');
      chip.className = 'kind';
      chip.textContent = m.live ? `Live · ${TYPE_LABEL[m.type] || m.type}` : TYPE_LABEL[m.type] || m.type;
      const more = document.createElement('button');
      more.type = 'button';
      more.className = 'more';
      more.setAttribute('aria-label', `More for ${m.name}`);
      more.textContent = '⋯';
      more.addEventListener('click', (e) => {
        e.stopPropagation();
        showMenu(more, [
          { label: 'Show files', run: () => api.reveal(m.id) },
          { label: m.live ? 'Unlink' : 'Remove', danger: true, run: async () => render(await api.remove(m.id)) },
        ]);
      });
      card.append(chip, more);
    }
    const pick = () => { if (!m.broken) change('scene', m.id); };
    card.addEventListener('click', pick);
    card.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
    box.appendChild(card);
  }
  // The last card adds wallpapers.
  const add = document.createElement('button');
  add.type = 'button';
  add.className = 'card add';
  add.innerHTML = '<span class="plus">+</span><span class="add-name"></span><span class="add-hint"></span>';
  add.querySelector('.add-name').textContent = state.importing ? 'Adding…' : 'Add wallpaper';
  add.querySelector('.add-hint').textContent = 'Video, picture, web wallpaper, portrait or Machina package';
  add.addEventListener('click', (e) => {
    e.stopPropagation();
    showMenu(add, [
      { label: 'Video, picture or package…', hint: 'MP4, WebM, GIF, PNG, JPG, .machina', run: () => importWallpaper('files') },
      { label: 'Wallpaper folder…', hint: 'Web wallpaper, Wallpaper Engine or Lively folder', run: () => importWallpaper('folder') },
      { label: 'Singing portrait…', hint: 'From pictures of your character', run: openPortrait },
    ]);
  });
  box.appendChild(add);
}

async function importWallpaper(mode) {
  render(await api.importWallpaper(mode));
}

// ---------------------------------------------------------------- menus and messages

const menu = document.getElementById('menu');

function showMenu(anchor, items) {
  menu.textContent = '';
  for (const item of items) {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('role', 'menuitem');
    b.className = item.danger ? 'danger' : '';
    b.innerHTML = '<span class="m-label"></span>' + (item.hint ? '<span class="m-hint"></span>' : '');
    b.querySelector('.m-label').textContent = item.label;
    if (item.hint) b.querySelector('.m-hint').textContent = item.hint;
    b.addEventListener('click', () => { hideMenu(); item.run(); });
    menu.appendChild(b);
  }
  menu.hidden = false;
  const r = anchor.getBoundingClientRect(), mw = menu.offsetWidth, mh = menu.offsetHeight;
  menu.style.left = `${Math.max(8, Math.min(r.left, innerWidth - mw - 8))}px`;
  menu.style.top = `${r.bottom + mh + 8 < innerHeight ? r.bottom + 6 : Math.max(8, r.top - mh - 6)}px`;
  menu.querySelector('button').focus();
}

function hideMenu() { menu.hidden = true; }
document.addEventListener('click', (e) => { if (!menu.hidden && !menu.contains(e.target)) hideMenu(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideMenu(); });
document.getElementById('main').addEventListener('scroll', hideMenu);

function toast({ message, kind }) {
  const box = document.getElementById('toasts');
  const el = document.createElement('div');
  el.className = `toast ${kind === 'error' ? 'error' : 'ok'}`;
  el.textContent = message;
  el.addEventListener('click', () => el.remove());
  box.appendChild(el);
  setTimeout(() => el.remove(), kind === 'error' ? 10000 : 4500);
}

// ---------------------------------------------------------------- drag and drop

const drop = document.getElementById('drop');
let dragDepth = 0;
const hasFiles = (e) => [...(e.dataTransfer && e.dataTransfer.types) || []].includes('Files');
addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth++; drop.hidden = false; });
addEventListener('dragover', (e) => { if (hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; drop.hidden = true; } });
addEventListener('drop', async (e) => {
  e.preventDefault();
  dragDepth = 0;
  drop.hidden = true;
  const paths = [...e.dataTransfer.files].map((f) => api.pathOf(f)).filter(Boolean);
  if (paths.length) render(await api.importPaths(paths));
});

// ---------------------------------------------------------------- singing portrait

const PORTRAIT_FILES = [
  { key: 'idle', label: 'Mouth closed', hint: 'The character as it looks most of the time.', required: true },
  { key: 'talk', label: 'Mouth open', hint: 'The same picture with the mouth wide open.', required: true },
  { key: 'half', label: 'Mouth half open', hint: 'Optional: makes singing look smoother.' },
  { key: 'blink', label: 'Eyes closed', hint: 'Optional: for blinking and sleeping.' },
  { key: 'talkBlink', label: 'Eyes closed, mouth open', hint: 'Optional.' },
  { key: 'background', label: 'Background', hint: 'Optional: a picture or video behind the character.', video: true },
];
const portrait = { files: {} };
const dialog = document.getElementById('portraitDialog');

function openPortrait() {
  portrait.files = {};
  document.getElementById('portraitName').value = '';
  const box = document.getElementById('portraitFiles');
  box.textContent = '';
  for (const def of PORTRAIT_FILES) {
    const row = document.createElement('div');
    row.className = 'file-row';
    row.innerHTML = '<div class="text"><div class="label"></div><div class="hint"></div></div><span class="file-name"></span><button class="btn" type="button">Choose…</button>';
    row.querySelector('.label').textContent = def.label + (def.required ? '' : '');
    row.querySelector('.hint').textContent = def.hint;
    const name = row.querySelector('.file-name');
    name.textContent = def.required ? 'Required' : '';
    row.querySelector('button').addEventListener('click', async () => {
      const file = await api.pickPicture(def.video);
      if (!file) return;
      portrait.files[def.key] = file;
      name.textContent = file.split(/[\\/]/).pop();
      name.classList.add('set');
      updatePortrait();
    });
    box.appendChild(row);
  }
  updatePortrait();
  dialog.showModal();
}

function updatePortrait() {
  document.getElementById('portraitCreate').disabled = !(portrait.files.idle && portrait.files.talk);
}

document.getElementById('portraitCancel').addEventListener('click', () => dialog.close());
document.getElementById('portraitForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  dialog.close();
  render(await api.portrait(document.getElementById('portraitName').value.trim() || 'My singer', portrait.files));
});

// ---------------------------------------------------------------- options of an added wallpaper

let optionsKey = '';

// "r g b" (Wallpaper Engine, 0–1) or "#rrggbb" (Lively) ⇄ the color picker's "#rrggbb".
const toHex = (v) => {
  if (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v)) return v;
  const parts = String(v || '').trim().split(/\s+/).map(Number);
  if (parts.length < 3 || parts.some((n) => !Number.isFinite(n))) return '#ffffff';
  return '#' + parts.slice(0, 3).map((n) => Math.round(Math.max(0, Math.min(1, n)) * 255).toString(16).padStart(2, '0')).join('');
};
const fromHex = (hex, like) => (typeof like === 'string' && like.startsWith('#') ? hex
  : [1, 3, 5].map((i) => (parseInt(hex.slice(i, i + 2), 16) / 255).toFixed(3)).join(' '));

function updateOptions() {
  const meta = state.scenes.find((m) => m.id === state.scene);
  const wrap = document.getElementById('wallpaperOptions');
  const show = !!(meta && meta.added && meta.options && (meta.type !== 'scene'));
  wrap.hidden = !show;
  if (!show) { optionsKey = ''; return; }
  const key = JSON.stringify([meta.id, meta.type, meta.options, meta.properties]);
  if (key === optionsKey) return;
  optionsKey = key;
  const rows = document.getElementById('optionRows');
  rows.textContent = '';
  const set = async (k, v) => render(await api.option(meta.id, k, v));
  const row = (label, hint, ctl) => {
    const r = document.createElement('div');
    r.className = 'row';
    r.innerHTML = '<div class="text"><div class="label"></div><div class="hint"></div></div>';
    r.querySelector('.label').textContent = label;
    if (hint) r.querySelector('.hint').textContent = hint; else r.querySelector('.hint').remove();
    r.appendChild(ctl);
    rows.appendChild(r);
  };
  const seg = (current, options, onPick) => {
    const box = document.createElement('div');
    box.className = 'seg';
    for (const [value, text] of options) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = text;
      b.className = value === current ? 'on' : '';
      b.addEventListener('click', () => onPick(value));
      box.appendChild(b);
    }
    return box;
  };
  if (meta.type !== 'web') {
    row('Effects', "How much of Machina's light show plays over it: light motes and sparks, or the full spectrum halo too.",
      seg(meta.options.effects, [['off', 'Off'], ['subtle', 'Subtle'], ['full', 'Full']], (v) => set('effects', v)));
    if (meta.type !== 'portrait' || meta.hasBackground) {
      row('Fit', 'Fill the screen (the edges may be cropped) or show the whole picture.',
        seg(meta.options.fit, [['cover', 'Fill'], ['contain', 'Fit']], (v) => set('fit', v)));
    }
    return;
  }
  // A web wallpaper's own settings (Wallpaper Engine / Lively properties).
  const props = meta.properties || {};
  const values = { ...(meta.options.props || {}) };
  const entries = Object.entries(props).sort((a, b) => (a[1].order ?? 0) - (b[1].order ?? 0));
  if (!entries.length) {
    row('No settings', 'This web wallpaper has no settings of its own.', document.createElement('span'));
    return;
  }
  let timer = 0;
  // The rows stay as they are while a value changes (no rebuild under a dragged slider): the key is
  // updated to the options the main process is about to send back.
  const save = (k, v, now) => {
    values[k] = v;
    optionsKey = JSON.stringify([meta.id, meta.type, { ...meta.options, props: { ...values } }, meta.properties]);
    clearTimeout(timer);
    timer = setTimeout(() => api.option(meta.id, 'props', { ...values }), now ? 0 : 250);
  };
  for (const [k, p] of entries) {
    const value = k in values ? values[k] : p.value;
    const type = String(p.type || '').toLowerCase();
    let ctl;
    if (type === 'bool' || type === 'checkbox') {
      ctl = document.createElement('button');
      ctl.type = 'button';
      ctl.className = 'switch';
      ctl.setAttribute('role', 'switch');
      ctl.setAttribute('aria-checked', String(!!value));
      ctl.addEventListener('click', () => { const on = ctl.getAttribute('aria-checked') !== 'true'; ctl.setAttribute('aria-checked', String(on)); save(k, on, true); });
    } else if (type === 'slider') {
      ctl = document.createElement('input');
      ctl.type = 'range';
      ctl.min = p.min ?? 0;
      ctl.max = p.max ?? 100;
      ctl.step = p.step ?? (p.fraction ? 0.01 : 1);
      ctl.value = value;
      ctl.addEventListener('input', () => save(k, Number(ctl.value)));
    } else if (type === 'color') {
      ctl = document.createElement('input');
      ctl.type = 'color';
      ctl.value = toHex(value);
      ctl.addEventListener('input', () => save(k, fromHex(ctl.value, p.value)));
    } else if ((type === 'combo' || type === 'dropdown') && Array.isArray(p.options)) {
      ctl = document.createElement('select');
      for (const o of p.options) {
        const opt = document.createElement('option');
        opt.value = JSON.stringify(o.value);
        opt.textContent = o.label;
        opt.selected = JSON.stringify(o.value) === JSON.stringify(value);
        ctl.appendChild(opt);
      }
      ctl.addEventListener('change', () => save(k, JSON.parse(ctl.value), true));
    } else if (type === 'text' || type === 'textinput' || type === 'textbox') {
      ctl = document.createElement('input');
      ctl.type = 'text';
      ctl.value = value ?? '';
      ctl.addEventListener('input', () => save(k, ctl.value));
    } else {
      continue; // file pickers and other kinds are not supported
    }
    ctl.classList.add('prop');
    row(p.text || k, '', ctl);
  }
}

function updateScenes() {
  buildCards();
  updateOptions();
  for (const card of document.querySelectorAll('.card')) {
    const on = card.dataset.id === state.scene;
    card.classList.toggle('active', on);
    card.setAttribute('aria-pressed', String(on));
  }
  const meta = state.scenes.find((m) => m.id === state.scene);
  const box = document.getElementById('palettes');
  box.textContent = '';
  for (const p of meta ? meta.palettes : []) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip' + (p.id === state.palette ? ' active' : '');
    chip.setAttribute('aria-pressed', String(p.id === state.palette));
    const sw = document.createElement('span');
    sw.className = 'sw';
    for (const c of [p.primary, p.secondary, p.accent]) {
      const i = document.createElement('i');
      i.style.background = c;
      sw.appendChild(i);
    }
    const name = document.createElement('span');
    name.textContent = p.name;
    chip.append(sw, name);
    chip.addEventListener('click', () => change('palette', p.id));
    box.appendChild(chip);
  }
  // The window takes the colours of what is on the desktop.
  const pal = meta && (meta.palettes.find((p) => p.id === state.palette) || meta.palettes[0]);
  if (pal) {
    document.documentElement.style.setProperty('--a', pal.primary);
    document.documentElement.style.setProperty('--b', pal.secondary);
  }
  document.getElementById('nowName').textContent = meta ? meta.name : '';
  const paused = !!state.settings.paused;
  document.getElementById('nowMeta').innerHTML = `<span class="dot${paused ? ' off' : ''}"></span>${paused ? 'Paused' : 'Live'} · ${pal ? escapeHtml(pal.name) : ''}`;
  const btn = document.getElementById('pauseBtn');
  btn.textContent = paused ? 'Resume' : 'Pause';
  document.getElementById('foot').textContent = `Machina ${state.version} · audio: ${state.audio}`;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

// ---------------------------------------------------------------- state

function render(next) {
  state = next;
  updateScenes();
  updateRows();
}

async function change(key, value) {
  render(await api.set(key, value));
}

document.getElementById('pauseBtn').addEventListener('click', () => change('paused', !state.settings.paused));
for (const b of document.querySelectorAll('[data-action]')) {
  b.addEventListener('click', async () => render(await api.action(b.dataset.action)));
}

// Highlight the section in view in the side navigation.
const links = [...document.querySelectorAll('.side a')];
const main = document.getElementById('main');
main.addEventListener('scroll', () => {
  let current = links[0];
  for (const a of links) {
    const sec = document.querySelector(a.getAttribute('href'));
    if (sec.offsetTop - main.offsetTop - 80 <= main.scrollTop) current = a;
  }
  if (main.scrollTop + main.clientHeight >= main.scrollHeight - 4) current = links[links.length - 1];
  for (const a of links) a.classList.toggle('active', a === current);
});

buildRows();
api.onState(render);
api.onToast(toast);
document.getElementById('liveBtn').addEventListener('click', () => importWallpaper('live'));
api.state().then((first) => {
  render(first);
  // Open at a section (settings window loaded with #character, …) once the gallery has its height.
  const target = location.hash && document.querySelector(location.hash);
  if (target) { main.style.scrollBehavior = 'auto'; target.scrollIntoView(); main.style.scrollBehavior = ''; main.dispatchEvent(new Event('scroll')); }
});
