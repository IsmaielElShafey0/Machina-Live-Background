// Lock screen mode (Android): what the shell shows while the app is in front of a locked phone
// (LockScreen.java), in place of the gear and the controls. Three small things over the world:
// top left a music button that opens into a pill with the phone's player (the song before, play
// or pause, the next one, and the song's name where Android tells it); top right a button for a
// strip of the worlds; at the bottom a faint lock that asks Android for its PIN pad. A quick
// sideways flick across the world also goes to the next one (shell.js, swipeOf).
// They dim after a few seconds without a touch and then hide, so their pixels rest; any touch
// brings them back.

/* global icon */

// ------------------------------------------------------------------ what needs no page (tested)

// Milliseconds without a touch: the buttons dim, then hide; an open pill or strip closes itself.
// poll: how often the player is asked what it does, while the buttons can be seen.
export const FADE = { dim: 4000, off: 10000, pill: 5000, strip: 8000, poll: 1500 };

export const fadeStage = (idleMs) => (idleMs >= FADE.off ? 'off' : idleMs >= FADE.dim ? 'dim' : 'on');

// The world on stage: the lock screen's own when it has one and the lock screen is what shows.
export const sceneShown = (settings, onLock) => (onLock && settings.lockScene) || settings.scene;

// A world picked: on the lock screen it becomes the lock screen's own, and the app's stays.
export const pickScene = (id, onLock) => (onLock ? { lockScene: id } : { scene: id });

// A quick flick to the left is the next world, to the right the one before. Anything slower,
// shorter or steeper is the finger the singer's eyes follow.
export function swipeOf(dx, dy, ms) {
  if (!(ms <= 450) || Math.abs(dx) < 72 || Math.abs(dx) < Math.abs(dy) * 2) return null;
  return dx < 0 ? 'next' : 'previous';
}

// The pill's words: the song and who sings it, else the player's name, else nothing (the three
// buttons alone, which is all there is without notification access).
export function songLine(state) {
  const text = (v) => (typeof v === 'string' ? v.trim() : '');
  const s = state || {};
  const title = text(s.title);
  const artist = text(s.artist);
  if (title) return artist ? `${title} · ${artist}` : title;
  return text(s.app);
}

// A world's picture for the strip: its portrait poster in the colors chosen (web/posters, made
// for the live wallpaper).
export const posterOf = (meta, palette) => `posters/${encodeURIComponent(meta.id)}-${encodeURIComponent(palette.id)}.jpg`;

// ------------------------------------------------------------------ icons

// Two icons the desktop's set (src/settings/icons.js) has no use for, drawn the way it draws its
// own: a 24 px grid, 1.6 px round strokes (.ico-line) and filled parts (.ico-fill).
const SVG_NS = 'http://www.w3.org/2000/svg';
const dot = (cx, cy, r) => `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 -${2 * r} 0z`;
const GLYPHS = {
  note: { p: ['M9.5 17.5V5.8l9-2.3v11.7'], f: [dot(7.1, 17.5, 2.4), dot(16.1, 15.2, 2.4)] },
  lock: { p: ['M7.5 10.5h9a2 2 0 0 1 2 2v5.5a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-5.5a2 2 0 0 1 2-2z', 'M8.5 10.5V7.8a3.5 3.5 0 0 1 7 0v2.7'], f: [dot(12, 15.2, 1.3)] },
};

export function glyph(name) {
  const def = GLYPHS[name];
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'ico');
  svg.setAttribute('aria-hidden', 'true');
  for (const [paths, cls] of [[def.p, 'ico-line'], [def.f, 'ico-fill']]) {
    for (const d of paths || []) {
      const path = document.createElementNS(SVG_NS, 'path');
      path.setAttribute('d', d);
      path.setAttribute('class', cls);
      svg.appendChild(path);
    }
  }
  return svg;
}

// ------------------------------------------------------------------ the buttons

const el = (tag, attrs = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  node.append(...children);
  return node;
};

export class LockUi {
  // app: scenes() the worlds that can run, current() the one on stage, title(meta), poster(meta)
  // and thumb(meta) its pictures, pick(id), unlock(), and media { state(), key(k) }: the phone's
  // player ({ playing, title, artist, app }; 'toggle', 'next' or 'previous').
  constructor(root, app) {
    this.root = root;
    this.app = app;
    this.on = false;
    this.stage = 'on';
    this.pillOpen = false;
    this.stripOpen = false;
    this._built = false;
    this._touched = 0;
    this._idle = 0;
    this._poll = 0;
    this._run = 0;
    this._watching = false;
    this._playing = null;
    this._line = null;
    this._shield = false;
  }

  _build() {
    const { app } = this;
    this.note = el('button', { class: 'lock-btn lock-note', type: 'button', 'aria-label': 'Music', 'aria-expanded': 'false', onclick: () => this._togglePill() }, glyph('note'));
    this.toggle = el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Play', onclick: () => this._key('toggle') }, icon('play'));
    this.song = el('span', { class: 'lock-song', hidden: true });
    this.pill = el('div', { class: 'lock-pill', hidden: true },
      el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Previous song', onclick: () => this._key('previous') }, icon('prev')),
      this.toggle,
      el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Next song', onclick: () => this._key('next') }, icon('next')),
      this.song);
    this.worlds = el('button', { class: 'lock-btn lock-worlds', type: 'button', 'aria-label': 'Worlds', 'aria-expanded': 'false', onclick: () => this._toggleStrip() }, icon('library'));
    this.open = el('button', { class: 'lock-open', type: 'button', 'aria-label': 'Unlock', onclick: () => app.unlock() }, glyph('lock'));
    this.strip = el('div', { class: 'lock-strip', hidden: true });
    this.strip.addEventListener('scroll', () => this.wake(), { passive: true });
    this.root.replaceChildren(el('div', { class: 'lock-media' }, this.note, this.pill), this.worlds, this.open, this.strip);
    this.root.addEventListener('pointerdown', () => { // a touch on any of them
      this._shield = false;
      this.wake();
    }, true);
    this.root.addEventListener('click', (e) => { // the tap that brought them back presses none
      if (!this._shield) return;
      this._shield = false;
      e.stopPropagation();
      e.preventDefault();
    }, true);
  }

  // ---------------------------------------------------------------- coming and going

  show() {
    if (!this._built) {
      this._build();
      this._built = true;
    }
    this.on = true;
    this.root.hidden = false;
    this.wake();
  }

  hide() {
    this.on = false;
    this.root.hidden = true;
    this._closePill();
    this._closeStrip();
    clearTimeout(this._idle);
    this._unwatch();
  }

  // The back gesture: an open pill or strip closes first. False when there was nothing to close.
  back() {
    if (!this.pillOpen && !this.stripOpen) return false;
    this._closePill();
    this._closeStrip();
    this.wake();
    return true;
  }

  // A touch on the world. Hidden buttons come back, and this touch presses none of them: its tap
  // would land on a button that was not there when the finger came down.
  touch() {
    this._shield = this.on && this.stage === 'off';
    this.wake();
  }

  // The buttons are back, and the count to their fading starts again.
  wake() {
    if (!this.on) return;
    this._touched = performance.now();
    this._tick();
  }

  // One timer for all of it: the pill and the strip close themselves, the buttons dim, then hide.
  _tick() {
    clearTimeout(this._idle);
    if (!this.on) return;
    const idle = performance.now() - this._touched;
    if (this.pillOpen && idle >= FADE.pill) this._closePill();
    if (this.stripOpen && idle >= FADE.strip) this._closeStrip();
    const stage = this.pillOpen || this.stripOpen ? 'on' : fadeStage(idle);
    this.stage = stage;
    this.root.classList.toggle('dim', stage === 'dim');
    this.root.classList.toggle('off', stage === 'off');
    if (stage === 'off') this._unwatch();
    else this._watch();
    const marks = [FADE.dim, FADE.off, this.pillOpen ? FADE.pill : 0, this.stripOpen ? FADE.strip : 0].filter((m) => m > idle);
    if (marks.length) this._idle = setTimeout(() => this._tick(), Math.min(...marks) - idle + 20);
  }

  // ---------------------------------------------------------------- the music pill

  _togglePill() {
    if (this.pillOpen) this._closePill();
    else this._openPill();
    this.wake();
  }

  _openPill() {
    this._closeStrip();
    this.pillOpen = true;
    this.pill.hidden = false;
    this.note.setAttribute('aria-expanded', 'true');
    this.refresh();
  }

  _closePill() {
    if (!this.pillOpen) return;
    this.pillOpen = false;
    this.pill.hidden = true;
    this.note.setAttribute('aria-expanded', 'false');
  }

  async _key(key) {
    if (key === 'toggle') this._show({ ...this._last, playing: !this._playing }); // at once; the player confirms below
    try {
      await this.app.media.key(key);
    } catch {
      // no player to tell
    }
    setTimeout(() => { if (this.on) this.refresh(); }, 400); // a player takes a moment to say what it does now
  }

  // What the player does, asked for while the buttons can be seen and never otherwise.
  _watch() {
    if (this._watching) return;
    this._watching = true;
    const run = ++this._run;
    const ask = async () => {
      if (run !== this._run) return;
      await this.refresh();
      if (run === this._run) this._poll = setTimeout(ask, FADE.poll);
    };
    ask();
  }

  _unwatch() {
    this._run++;
    this._watching = false;
    clearTimeout(this._poll);
  }

  async refresh() {
    let state = null;
    try {
      state = await this.app.media.state();
    } catch {
      state = null; // nothing known: the buttons still work
    }
    if (this.on) this._show(state);
  }

  _show(state) {
    const s = state || {};
    this._last = s;
    const playing = !!s.playing;
    if (playing !== this._playing) {
      this._playing = playing;
      this.toggle.replaceChildren(icon(playing ? 'pause' : 'play'));
      this.toggle.setAttribute('aria-label', playing ? 'Pause' : 'Play');
      this.note.classList.toggle('playing', playing);
    }
    const line = songLine(s);
    if (line !== this._line) {
      this._line = line;
      this.song.textContent = line;
      this.song.hidden = !line;
    }
  }

  // ---------------------------------------------------------------- the strip of worlds

  _toggleStrip() {
    if (this.stripOpen) this._closeStrip();
    else this._openStrip();
    this.wake();
  }

  _openStrip() {
    const { app } = this;
    this._closePill();
    const now = app.current().id;
    const cards = app.scenes().map((m) => {
      const picture = el('img', { alt: '', src: app.poster(m) });
      picture.addEventListener('error', () => {
        const thumb = app.thumb(m);
        if (thumb) picture.src = thumb;
      }, { once: true });
      return el('button', {
        class: 'lock-world',
        type: 'button',
        'aria-current': String(m.id === now),
        onclick: () => {
          this._closeStrip();
          app.pick(m.id);
        },
      }, picture, el('span', { text: app.title(m) }));
    });
    this.strip.replaceChildren(...cards);
    this.strip.hidden = false;
    this.stripOpen = true;
    this.worlds.setAttribute('aria-expanded', 'true');
    this.root.classList.add('picking'); // the lock steps aside for the pictures
    const shown = this.strip.querySelector('[aria-current="true"]');
    if (shown) shown.scrollIntoView({ inline: 'center', block: 'nearest' });
  }

  _closeStrip() {
    if (!this.stripOpen) return;
    this.stripOpen = false;
    this.strip.hidden = true;
    this.strip.replaceChildren(); // the pictures are let go
    this.worlds.setAttribute('aria-expanded', 'false');
    this.root.classList.remove('picking');
  }
}
