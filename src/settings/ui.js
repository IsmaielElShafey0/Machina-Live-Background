'use strict';

// The settings window's building blocks: one of each control, so every row behaves the same.
// Each maker returns { el, update(value) }; update() changes the control in place, so focus stays
// where it is when the state comes back from the app.

const $ = (id) => document.getElementById(id);

// h('div', { class: 'row', text: 'Hi', onclick: fn, 'aria-label': 'x' }, child, …)
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid);
  return el;
}

const isOff = (el) => el.getAttribute('aria-disabled') === 'true' || el.disabled;

// Arrow keys, Home and End move the focus along `selector` inside `container` (one tab stop for
// the whole set). columns(items) makes it a grid; onMove(el) runs after the focus moved.
function roving(container, selector, { columns, onMove, wrap = true, skipOff = true } = {}) {
  container.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const from = e.target.closest(selector);
    if (!from || e.target !== from) return; // keys inside a nested control are its own
    const items = [...container.querySelectorAll(selector)].filter((el) => el.offsetParent !== null && !(skipOff && isOff(el)));
    const at = items.indexOf(from);
    if (at < 0) return;
    const cols = columns ? Math.max(1, columns(items)) : 1;
    let to;
    if (e.key === 'ArrowRight') to = at + 1;
    else if (e.key === 'ArrowLeft') to = at - 1;
    else if (e.key === 'ArrowDown') to = at + cols;
    else if (e.key === 'ArrowUp') to = at - cols;
    else if (e.key === 'Home') to = 0;
    else if (e.key === 'End') to = items.length - 1;
    else return;
    e.preventDefault();
    if (to < 0 || to >= items.length) {
      if (columns || !wrap) return;
      to = (to + items.length) % items.length;
    }
    for (const el of items) el.tabIndex = -1;
    items[to].tabIndex = 0;
    items[to].focus();
    if (onMove) onMove(items[to]);
  });
}

// ---------------------------------------------------------------- switch

function Switch({ label, labelledby, onToggle }) {
  const el = h('button', { type: 'button', class: 'switch', role: 'switch', 'aria-checked': 'false', 'aria-label': label, 'aria-labelledby': labelledby });
  el.addEventListener('click', () => onToggle(el.getAttribute('aria-checked') !== 'true'));
  return { el, update(value) { el.setAttribute('aria-checked', String(!!value)); } };
}

// ---------------------------------------------------------------- segmented control

// options: [[value, text], …]. One highlight slides under the chosen option.
function Seg({ label, labelledby, options, onPick }) {
  const el = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': label, 'aria-labelledby': labelledby });
  const thumb = h('span', { class: 'seg-thumb', 'aria-hidden': 'true' });
  el.append(thumb);
  let current;
  const btns = options.map(([value, text]) => {
    const b = h('button', { type: 'button', class: 'seg-opt', role: 'radio', 'aria-checked': 'false', tabindex: '-1', text });
    b.segValue = value;
    b.addEventListener('click', () => { if (!isOff(b)) onPick(value); });
    el.append(b);
    return b;
  });
  roving(el, '.seg-opt', { onMove: (b) => onPick(b.segValue) });
  function place() {
    const b = btns.find((x) => x.segValue === current);
    if (!b || !b.offsetWidth) { thumb.style.opacity = '0'; return; }
    thumb.style.opacity = '1';
    thumb.style.width = `${b.offsetWidth}px`;
    thumb.style.transform = `translateX(${b.offsetLeft}px)`;
    // The first placement is not a move: the slide starts with the next one.
    if (!el.classList.contains('ready')) requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('ready')));
  }
  new ResizeObserver(place).observe(el);
  return {
    el,
    // blocked: Map(value → why it cannot be chosen)
    update(value, blocked) {
      current = value;
      let stop = null;
      for (const b of btns) {
        const on = b.segValue === value;
        b.setAttribute('aria-checked', String(on));
        const why = blocked && blocked.get(b.segValue);
        if (why) { b.setAttribute('aria-disabled', 'true'); b.title = why; } else { b.removeAttribute('aria-disabled'); b.removeAttribute('title'); }
        b.tabIndex = -1;
        if (on) stop = b;
      }
      (stop || btns.find((b) => !isOff(b)) || btns[0]).tabIndex = 0;
      place();
    },
  };
}

// ---------------------------------------------------------------- slider

// A range input with a filled track, a mark at its default and a readout. Double-click resets.
function Slider({ label, labelledby, min, max, step, def, format, onInput }) {
  const input = h('input', { type: 'range', min, max, step, 'aria-label': label, 'aria-labelledby': labelledby });
  const out = h('output', { class: 'readout' });
  const track = h('div', { class: 'slider-track' }, input);
  const el = h('div', { class: 'slider', title: 'Double-click to reset' }, track, out);
  const frac = (v) => (max > min ? (v - min) / (max - min) : 0);
  let busyUntil = 0;
  track.style.setProperty('--d', String(frac(def)));
  function paint() {
    const v = Number(input.value);
    track.style.setProperty('--f', String(frac(v)));
    const text = format ? format(v) : String(v);
    out.textContent = text;
    input.setAttribute('aria-valuetext', text);
  }
  input.addEventListener('input', () => {
    busyUntil = Date.now() + 800; // the app's answers to a drag must not move the thumb back
    paint();
    onInput(Number(input.value));
  });
  el.addEventListener('dblclick', () => {
    input.value = def;
    busyUntil = Date.now() + 800;
    paint();
    onInput(def);
  });
  return {
    el,
    input,
    update(value) {
      if (Date.now() < busyUntil || !Number.isFinite(Number(value))) return;
      if (Number(input.value) !== Number(value)) input.value = value;
      paint();
    },
  };
}

// ---------------------------------------------------------------- menu

// One menu at a time. items: { label, hint, icon, danger, disabled, run } | { separator: true }
// | { note: 'text' }. at: an element to hang it from, or { x, y }. Escape gives the focus back.
const menuState = { back: null };

function closeMenu(refocus) {
  const menu = $('menu');
  if (menu.hidden) return;
  menu.hidden = true;
  menu.textContent = '';
  const back = menuState.back;
  menuState.back = null;
  if (back && back.setAttribute && back.hasAttribute('aria-expanded')) back.setAttribute('aria-expanded', 'false');
  if (refocus && back && back.isConnected) back.focus();
}

function openMenu(at, items, { back, label } = {}) {
  closeMenu(false);
  const menu = $('menu');
  menu.setAttribute('aria-label', label || 'Menu');
  for (const item of items) {
    if (item.separator) { menu.append(h('div', { class: 'menu-sep', role: 'separator' })); continue; }
    if (item.note) { menu.append(h('div', { class: 'menu-note selectable', text: item.note })); continue; }
    const b = h('button', { type: 'button', class: `menu-item${item.danger ? ' danger' : ''}`, role: 'menuitem', tabindex: '-1', 'aria-disabled': item.disabled ? 'true' : null },
      item.icon ? icon(item.icon) : h('span', { class: 'ico' }),
      h('span', { class: 'menu-label', text: item.label }),
      item.hint ? h('span', { class: 'menu-hint', text: item.hint }) : null);
    b.addEventListener('click', () => {
      if (item.disabled) return;
      closeMenu(!item.keepFocus);
      item.run();
    });
    menu.append(b);
  }
  menu.hidden = false;
  menuState.back = back || (at instanceof Element ? at : document.activeElement);
  if (menuState.back && menuState.back.hasAttribute && menuState.back.hasAttribute('aria-haspopup')) menuState.back.setAttribute('aria-expanded', 'true');
  const mw = menu.offsetWidth, mh = menu.offsetHeight;
  let x, y;
  if (at instanceof Element) {
    const r = at.getBoundingClientRect();
    x = r.left;
    y = r.bottom + mh + 8 < innerHeight ? r.bottom + 6 : r.top - mh - 6;
  } else { x = at.x; y = at.y; }
  menu.style.left = `${Math.round(Math.max(8, Math.min(x, innerWidth - mw - 8)))}px`;
  menu.style.top = `${Math.round(Math.max(52, Math.min(y, innerHeight - mh - 8)))}px`;
  const first = menu.querySelector('.menu-item:not([aria-disabled="true"])');
  if (first) first.focus();
}

function initMenu() {
  const menu = $('menu');
  roving(menu, '.menu-item');
  menu.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMenu(true); } else if (e.key === 'Tab') { e.preventDefault(); closeMenu(true); }
  });
  document.addEventListener('pointerdown', (e) => { if (!menu.hidden && !menu.contains(e.target)) closeMenu(false); }, true);
  addEventListener('blur', () => closeMenu(false));
  addEventListener('resize', () => closeMenu(false));
}

// ---------------------------------------------------------------- popover

// A small panel next to its anchor (the colour editor). Escape and a click outside close it and
// the focus goes back to where it came from.
const popState = { back: null, onClose: null };

function closePopover(refocus = true) {
  const pop = $('popover');
  if (pop.hidden) return;
  pop.hidden = true;
  pop.textContent = '';
  const { back, onClose } = popState;
  popState.back = null;
  popState.onClose = null;
  if (onClose) onClose();
  if (refocus && back && back.isConnected) back.focus();
}

function openPopover(anchor, content, { label, onClose } = {}) {
  closePopover(false);
  const pop = $('popover');
  pop.setAttribute('aria-label', label || '');
  pop.append(content);
  pop.hidden = false;
  popState.back = anchor;
  popState.onClose = onClose || null;
  const r = anchor.getBoundingClientRect(), pw = pop.offsetWidth, ph = pop.offsetHeight;
  // Beside the anchor when there is room (so it does not cover what is being coloured), else
  // under or over it.
  let x = r.left - pw - 12;
  let y = r.top - 24;
  if (x < 12) { x = r.right + 12; }
  if (x + pw > innerWidth - 12) { x = Math.min(r.left, innerWidth - pw - 12); y = r.bottom + 8; if (y + ph > innerHeight - 12) y = r.top - ph - 8; }
  pop.style.left = `${Math.round(Math.max(12, x))}px`;
  pop.style.top = `${Math.round(Math.max(56, Math.min(y, innerHeight - ph - 12)))}px`;
  const first = pop.querySelector('[autofocus], input, button, select');
  if (first) first.focus();
}

function initPopover() {
  const pop = $('popover');
  pop.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePopover(true); return; }
    if (e.key !== 'Tab') return;
    // Tab stays inside while it is open.
    const stops = [...pop.querySelectorAll('input, button, select, [tabindex="0"]')].filter((el) => !el.disabled && el.offsetParent !== null);
    if (!stops.length) return;
    const first = stops[0], last = stops[stops.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); } else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });
  document.addEventListener('pointerdown', (e) => {
    if (pop.hidden || pop.contains(e.target) || (popState.back && popState.back.contains(e.target))) return;
    closePopover(false);
  }, true);
}

// ---------------------------------------------------------------- toasts

const TOAST_ICON = { ok: 'ok', error: 'alert', info: 'info' };

function toast({ message, kind } = {}) {
  if (!message) return;
  kind = TOAST_ICON[kind] ? kind : 'ok';
  const box = $('toasts');
  const close = h('button', { type: 'button', class: 'toast-close', 'aria-label': 'Dismiss' }, icon('close'));
  const el = h('div', { class: `toast ${kind}`, role: kind === 'error' ? 'alert' : null }, icon(TOAST_ICON[kind]), h('span', { class: 'toast-text selectable', text: String(message) }), close);
  let timer = 0;
  const gone = () => { clearTimeout(timer); el.classList.add('leaving'); setTimeout(() => el.remove(), 180); };
  const arm = () => { clearTimeout(timer); timer = setTimeout(gone, kind === 'error' ? 12000 : 5000); };
  close.addEventListener('click', gone);
  el.addEventListener('pointerenter', () => clearTimeout(timer));
  el.addEventListener('pointerleave', arm);
  box.append(el);
  while (box.children.length > 4) box.firstChild.remove();
  arm();
}

// ---------------------------------------------------------------- shortcut capture

const KEY_NAMES = {
  Space: 'Space', Tab: 'Tab', Enter: 'Enter', NumpadEnter: 'Enter', Backspace: 'Backspace', Delete: 'Delete', Insert: 'Insert', Escape: 'Escape',
  ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown',
  Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Backquote: '`',
  NumpadAdd: 'numadd', NumpadSubtract: 'numsub', NumpadMultiply: 'nummult', NumpadDivide: 'numdiv', NumpadDecimal: 'numdec',
};

function keyName(code) {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit\d$/.test(code)) return code.slice(5);
  if (/^F([1-9]|1\d|2[0-4])$/.test(code)) return code;
  if (/^Numpad\d$/.test(code)) return `num${code.slice(6)}`;
  return KEY_NAMES[code] || '';
}

const keyLabel = (part) => ({ Super: 'Win', numadd: 'Num +', numsub: 'Num -', nummult: 'Num *', numdiv: 'Num /', numdec: 'Num .' })[part] || (/^num\d$/.test(part) ? `Num ${part.slice(3)}` : part);

// A button that shows a shortcut and, once pressed, takes the next key combination.
// onSet(accelerator | '') is told what was pressed; Backspace clears, Escape leaves it.
function KeyCapture({ label, onSet }) {
  const keys = h('span', { class: 'keycap-keys' });
  const el = h('button', { type: 'button', class: 'keycap', 'aria-label': label }, keys);
  let value = '';
  let capturing = false;
  function show(parts, placeholder) {
    keys.textContent = '';
    if (!parts.length) { keys.append(h('span', { class: 'keycap-none', text: placeholder })); return; }
    parts.forEach((part, i) => {
      if (i) keys.append(h('span', { class: 'keycap-plus', text: '+' }));
      keys.append(h('kbd', { text: keyLabel(part) }));
    });
  }
  const rest = () => show(value ? value.split('+').filter(Boolean).concat(value.endsWith('+') ? ['+'] : []) : [], 'Not set');
  function stop() {
    if (!capturing) return;
    capturing = false;
    el.classList.remove('capturing');
    rest();
  }
  el.addEventListener('click', () => {
    if (capturing) { stop(); return; }
    capturing = true;
    el.classList.add('capturing');
    show([], 'Press keys…');
  });
  el.addEventListener('blur', stop);
  el.addEventListener('keydown', (e) => {
    if (!capturing) return;
    if (e.key === 'Tab') return; // leave with Tab, as from any other control
    e.preventDefault();
    e.stopPropagation();
    const mods = [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Super'].filter(Boolean);
    if (!mods.length && e.key === 'Escape') { stop(); return; }
    if (!mods.length && (e.key === 'Backspace' || e.key === 'Delete')) { stop(); onSet(''); return; }
    const key = keyName(e.code);
    if (!key) { show(mods, 'Press keys…'); return; } // only modifiers so far
    stop();
    onSet([...mods, key].join('+'));
  });
  el.addEventListener('keyup', () => { if (capturing) show([], 'Press keys…'); });
  return {
    el,
    update(next) { value = next || ''; if (!capturing) rest(); },
  };
}
