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
  for (const el of document.querySelectorAll('.rows')) {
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

function buildCards() {
  const key = state.scenes.map((m) => m.id + (m.thumb ? '+' : '')).join(',');
  if (key === cardsKey) return;
  cardsKey = key;
  const box = document.getElementById('cards');
  box.textContent = '';
  for (const m of state.scenes) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'card';
    card.dataset.id = m.id;
    const p = m.palettes[0] || {};
    let thumb;
    if (m.thumb) {
      thumb = document.createElement('img');
      thumb.src = `../renderer/scenes/${encodeURIComponent(m.id)}/thumb.jpg`;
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
    body.querySelector('.desc').textContent = m.description;
    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.textContent = 'ON';
    card.append(thumb, body, badge);
    card.addEventListener('click', () => change('scene', m.id));
    box.appendChild(card);
  }
}

function updateScenes() {
  buildCards();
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
api.state().then((first) => {
  render(first);
  // Open at a section (settings window loaded with #character, …) once the gallery has its height.
  const target = location.hash && document.querySelector(location.hash);
  if (target) { main.style.scrollBehavior = 'auto'; target.scrollIntoView(); main.style.scrollBehavior = ''; main.dispatchEvent(new Event('scroll')); }
});
