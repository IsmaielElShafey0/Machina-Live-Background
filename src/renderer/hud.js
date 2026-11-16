// The on-wallpaper widget in a corner of the desktop, above the taskbar: who is singing, a live
// spectrum, one state chip, voice / bass meters, what is playing and a clock. Labels come from the
// active scene's scene.json ("hud": { title, tag, vocal, font }), colours from its palette, the look
// from hud.css. The nodes are built once; after that only text nodes, two transforms and one small
// canvas change, and nothing at all runs while the widget is hidden.

const STYLES = ['full', 'minimal', 'clock', 'off'];
const FONTS = ['mono', 'sans', 'serif'];
const CORNERS = ['auto', 'bottom-right', 'bottom-left', 'top-right', 'top-left'];

// Review flags from the page hash (snapshot tool: --view=hudclock,hudserif,hudplaying). They win
// over whatever the app asks for, so any style can be looked at over any scene.
const FLAGS = new Set(location.hash.slice(1).split(',').filter(Boolean));
const flag = (names) => names.find((n) => FLAGS.has(`hud${n}`));
const REVIEW = {
  style: flag(['full', 'minimal', 'clock']),
  font: flag(FONTS),
  side: flag(['left']),
  edge: flag(['top', 'bottom']),
  state: flag(['nosignal', 'paused']),
  song: FLAGS.has('hudplaying') ? { title: 'Midnight Signal', artist: 'The Night Shift', playing: true } : null,
};
// Snapshots show a fixed moment, so two renders of the same frame match.
const SNAPSHOT_TIME = window.machina && window.machina.snapshot ? new Date(2026, 10, 10, 22, 9).getTime() : 0;

const BARS = 24;
const FAST = 1 / 30 - 0.002; // spectrum and meters: 30 Hz at most
const SLOW = 0.25; // state chip
const SING_HOLD = 0.9; // the vocal label stays up through the breaths between phrases
const BASE_PX = 12; // font size on a 1080 px screen; every size in hud.css is in em
const SPEC_EM = { width: 17.5, full: 2.7, minimal: 1.15 };
const CHIP = { live: 'LIVE', idle: 'LISTENING', standby: 'STANDBY', nosignal: 'NO SIGNAL', paused: 'PAUSED' };
const CAP = 'rgba(255, 255, 255, 0.9)';
// Meters move in 1% steps: the hundred transforms they can take, made once.
const SCALE = Array.from({ length: 101 }, (_, i) => `scaleX(${i / 100})`);
// Only where it comes from: it settles on whatever opacity the current state gives the element.
const ENTER = [{ opacity: 0, transform: 'translateY(0.45em)', offset: 0 }];
const ENTER_TIMING = { duration: 360, easing: 'cubic-bezier(0.2, 0.7, 0.2, 1)' };
const NOTE = 'M5 3.2 13 1.6V10.7a2.4 1.8 0 1 1-1.3-1.6V4.2L6.3 5.4v6.8a2.4 1.8 0 1 1-1.3-1.6Z';
const SVG = 'http://www.w3.org/2000/svg';

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
// The spectrum's 0..1 with its quiet half raised, so soft passages still draw a shape in 30 px.
const lift = (v) => { const c = clamp(v, 0, 1); return c * (1.6 - 0.6 * c); };
const make = (tag, cls, parent) => {
  const node = document.createElement(tag);
  node.className = cls;
  return parent.appendChild(node);
};
// A text node changes only when its words do, and an element without words leaves the layout.
const text = (parent) => {
  parent.hidden = true;
  return parent.appendChild(document.createTextNode(''));
};
const put = (node, value) => {
  if (node.data === value) return;
  node.data = value;
  node.parentNode.hidden = !value;
};
const px = (v) => `${v}px`;
const label = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

function meter(parent, name) {
  const row = make('div', 'hud-meter', parent);
  put(text(make('span', 'hud-meter-name', row)), name);
  return { fill: make('div', 'hud-meter-fill', make('div', 'hud-meter-track', row)), level: 0, step: 0 };
}

export class Hud {
  constructor(el) {
    this.el = el || Object.assign(make('div', '', document.body), { id: 'hud' });
    this.labels = { title: 'MACHINA', tag: '// MX-07', vocal: 'VOCALIZING', font: 'mono' };
    this._style = 'full'; // what the app asked for
    this._mode = 'off'; // what is on screen: the review flag or the app's style
    this._visible = true;
    this._shown = false;
    this._corner = 'auto';
    this._inset = {};
    this._clock = { show: true, hour12: undefined, locale: undefined };
    this._colors = ['#00eaff', '#ff1f6d'];
    this._state = '';
    this._hold = 0;
    this._fast = 0;
    this._slow = 0;
    this._minute = -1;
    this._levels = new Float32Array(BARS);
    this._caps = new Float32Array(BARS);
    this._bar = { step: 0, width: 0, unit: 1 };
    this._gradient = null;
    this._flat = false;
    this._timer = 0;
    this._frames = 0; // update() calls so far, and how the once-a-second watch last saw them
    this._watched = 0;
    this._stalled = 0;

    // The page links hud.css; a host page that does not still gets the widget's look.
    if (!document.querySelector('link[rel="stylesheet"][href$="hud.css"]')) {
      const link = make('link', '', document.head);
      link.rel = 'stylesheet';
      link.href = new URL('./hud.css', import.meta.url).href;
    }
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
    this._calm = calm.matches;
    calm.addEventListener('change', (e) => { this._calm = e.matches; });

    this._build();
    this._formats();
    this.setLabels({});
    this.setNowPlaying(null);
    this._setState('idle');
    this._apply();
    window.addEventListener('resize', () => { if (this._shown) this._layout(); });
  }

  // ---------------------------------------------------------------- public

  // scene.json "hud": { title, tag, vocal, font: 'mono' | 'sans' | 'serif' }. Keys left out keep
  // their value, except under a new title: its tag and vocal label are its own, not the last scene's.
  setLabels(labels) {
    const next = labels || {};
    const title = label(next.title, 40);
    const vocal = label(next.vocal, 40);
    if (title) this.labels.title = title;
    if (title || typeof next.tag === 'string') this.labels.tag = label(next.tag, 40);
    if (title || vocal) this.labels.vocal = vocal || 'SINGING';
    if (FONTS.includes(next.font)) this.labels.font = next.font;
    put(this._title, this.labels.title);
    put(this._tag, this.labels.tag);
    this.el.dataset.font = REVIEW.font || this.labels.font;
    this.el.toggleAttribute('data-long', this.labels.title.length > 12);
    if (this._state === 'sing') put(this._chip, this.labels.vocal);
  }

  // 'full' | 'minimal' | 'clock' | 'off'
  setStyle(style) {
    this._style = STYLES.includes(style) ? style : 'full';
    this._apply();
  }

  setVisible(v) {
    this._visible = !!v;
    this._apply();
  }

  setColor(primary, secondary) {
    this.el.style.setProperty('--hud-a', primary);
    this.el.style.setProperty('--hud-b', secondary);
    this._colors[0] = primary;
    this._colors[1] = secondary;
    this._gradient = null;
    this._flat = false;
  }

  // Distance from the screen edges in CSS px, e.g. { right: 44, bottom: 92 } to clear the taskbar.
  // Any of right / bottom / left / top; edges left out keep a margin that follows the screen size.
  setInset(inset) {
    this._inset = {};
    for (const edge of ['right', 'bottom', 'left', 'top']) {
      if (inset && Number.isFinite(inset[edge]) && inset[edge] >= 0) this._inset[edge] = inset[edge];
    }
    if (this._shown) this._layout();
  }

  // 'auto' (bottom right; top right on portrait screens, clear of the character) or a fixed corner.
  setCorner(corner) {
    this._corner = CORNERS.includes(corner) ? corner : 'auto';
    if (this._shown) this._layout();
  }

  // { show: the small clock of the 'full' style, hour12: true | false, locale: 'en-GB' }; keys left
  // out keep their value, hour12 / locale undefined follow the system language.
  setClock(options) {
    const next = options && typeof options === 'object' ? options : {};
    if ('show' in next) this._clock.show = next.show !== false;
    // Anything but a real boolean / language tag (a null from JSON) means "as the system does".
    if ('hour12' in next) this._clock.hour12 = typeof next.hour12 === 'boolean' ? next.hour12 : undefined;
    if ('locale' in next) this._clock.locale = typeof next.locale === 'string' && next.locale ? next.locale : undefined;
    this._formats();
    this.el.toggleAttribute('data-noclock', this._clock.show === false);
    this._minute = -1;
    if (this._shown) this._tickClock();
  }

  // { title, artist, playing } or null: the line under the widget ('full' and 'clock' styles).
  setNowPlaying(info) {
    const song = REVIEW.song || info;
    const title = label(song && song.title, 120);
    const fresh = title !== this._songTitle.data;
    put(this._songTitle, title);
    put(this._songArtist, title ? label(song.artist, 80) : '');
    this._song.hidden = !title;
    this._song.toggleAttribute('data-paused', !!title && song.playing === false);
    if (fresh && title && this._shown) this._enter(this._song);
  }

  update(dt, audio, perf) {
    if (!this._shown) return;
    this._frames++;
    this._slow = this._state === 'paused' ? SLOW : this._slow + dt; // rendering again: say so at once
    if (this._slow >= SLOW) {
      this._slow = 0;
      this._tickState(audio, perf);
    }
    if (this._mode === 'clock') return; // no spectrum, no meters, no chip
    this._fast += dt;
    if (this._fast < FAST) return;
    const step = this._fast;
    this._fast = 0;
    const singing = perf.sing > 0.5;
    this._hold = singing ? SING_HOLD : this._hold - step;
    this._drawSpectrum(audio, step);
    if (this._mode === 'full') {
      this._moveMeter(this._voice, audio.jaw, step);
      this._moveMeter(this._bass, audio.bass, step);
    }
  }

  // ---------------------------------------------------------------- build

  _build() {
    const el = this.el;
    el.textContent = '';
    el.setAttribute('aria-hidden', 'true');
    const head = make('div', 'hud-head', el);
    this._title = text(make('span', 'hud-title', head));
    this._tag = text(make('span', 'hud-tag', head));
    this._canvas = make('canvas', 'hud-spec', el);
    this._ctx = this._canvas.getContext('2d');
    const meters = make('div', 'hud-meters', el);
    this._voice = meter(meters, 'VOICE');
    this._bass = meter(meters, 'BASS');
    const time = make('div', 'hud-time', el);
    this._time = text(make('span', 'hud-clock', time));
    this._period = text(make('span', 'hud-period', time));
    this._date = text(make('div', 'hud-date', el));
    const chip = make('div', 'hud-chip', el);
    make('i', 'hud-dot', chip);
    this._chipLabel = make('span', 'hud-state', chip);
    this._chip = text(this._chipLabel);
    this._song = make('div', 'hud-song', el);
    const note = this._song.appendChild(document.createElementNS(SVG, 'svg'));
    note.setAttribute('class', 'hud-note');
    note.setAttribute('viewBox', '0 0 16 16');
    note.appendChild(document.createElementNS(SVG, 'path')).setAttribute('d', NOTE);
    const words = make('span', 'hud-song-text', this._song);
    this._songTitle = text(make('span', 'hud-song-title', words));
    this._songArtist = text(make('span', 'hud-song-artist', words));
  }

  _formats() {
    const { locale, hour12 } = this._clock;
    const pair = (lang) => [
      new Intl.DateTimeFormat(lang, { hour: 'numeric', minute: '2-digit', hour12 }),
      new Intl.DateTimeFormat(lang, { weekday: 'long', day: 'numeric', month: 'long' }),
    ];
    try {
      [this._timeFormat, this._dateFormat] = pair(locale);
    } catch {
      [this._timeFormat, this._dateFormat] = pair(undefined); // not a language tag: the system's
    }
  }

  // ---------------------------------------------------------------- placement

  _apply() {
    const style = REVIEW.style || this._style;
    const shown = this._visible && style !== 'off';
    const fresh = shown && (!this._shown || this._mode !== style);
    this._mode = style;
    this._shown = shown;
    this.el.dataset.style = style;
    this.el.style.display = shown ? '' : 'none';
    if (shown && !this._timer) {
      this._timer = setInterval(() => this._watch(), 1000);
    } else if (!shown && this._timer) {
      clearInterval(this._timer);
      this._timer = 0;
    }
    if (!fresh) return;
    // Back on screen or in another style: lay it out again and catch up on what was skipped.
    this._hold = 0;
    this._minute = -1;
    this._layout();
    this._tickClock();
    this._enter(this.el);
  }

  // Size, corner and the spectrum's pixel grid: on a resize, a style change or a new inset.
  _layout() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    // 1 at 1080p, about 1.25 at 1440p and 1.75 at 4K; the short side decides, so ultrawide and
    // portrait screens of the same panel height get the same widget. Small laptop panels have
    // pixels as large as a desktop monitor's, so it barely shrinks below 1080p.
    const scale = clamp(Math.pow(Math.min(w, h) / 1080, 0.8), 0.92, 2);
    const font = Math.round(BASE_PX * scale * 2) / 2;
    const style = this.el.style;
    style.fontSize = px(font);

    // A portrait screen frames the character in its lower half: the widget moves up, out of the way.
    const auto = this._corner === 'auto';
    const top = REVIEW.edge ? REVIEW.edge === 'top' : auto ? w / h < 0.8 : this._corner.startsWith('top');
    const left = !!REVIEW.side || this._corner.endsWith('left');
    const margin = Math.round(44 * scale);
    const inset = this._inset;
    style.top = top ? px(inset.top ?? margin) : 'auto';
    style.bottom = top ? 'auto' : px(inset.bottom ?? margin + 48); // a taskbar's height above the edge
    style.left = left ? px(inset.left ?? margin) : 'auto';
    style.right = left ? 'auto' : px(inset.right ?? margin);
    this.el.dataset.side = left ? 'left' : 'right';

    // Bars and gaps are whole device pixels, and the canvas is exactly as wide as they add up to.
    const dpr = window.devicePixelRatio || 1;
    const bar = this._bar;
    bar.step = Math.max(3, Math.round((SPEC_EM.width * font * dpr) / BARS));
    bar.width = Math.max(1, Math.round(bar.step * 0.56));
    bar.unit = Math.max(1, Math.round(dpr * scale));
    const canvas = this._canvas;
    canvas.width = bar.step * (BARS - 1) + bar.width;
    canvas.height = Math.round((this._mode === 'minimal' ? SPEC_EM.minimal : SPEC_EM.full) * font * dpr);
    canvas.style.width = px(canvas.width / dpr);
    canvas.style.height = px(canvas.height / dpr);
    style.setProperty('--hud-w', px(canvas.width / dpr));
    this._gradient = null;
    this._flat = false;
    this._drawBars(); // resizing a canvas clears it
  }

  _enter(node) {
    if (!this._calm) node.animate(ENTER, ENTER_TIMING);
  }

  // ---------------------------------------------------------------- slow parts

  // Once a second on a timer of its own, while the widget shows: the clock must not stop with the
  // render loop, and a wallpaper that stopped rendering (paused from the tray) says so and comes
  // to rest instead of freezing mid-bar.
  _watch() {
    this._tickClock();
    this._stalled = this._frames === this._watched ? this._stalled + 1 : 0;
    this._watched = this._frames;
    if (this._stalled !== 2 || !this._frames) return;
    this._setState('paused');
    this._levels.fill(0);
    this._caps.fill(0);
    this._drawBars();
    this._moveMeter(this._voice, 0, 1);
    this._moveMeter(this._bass, 0, 1);
  }

  _tickClock() {
    const now = SNAPSHOT_TIME || Date.now();
    const minute = Math.floor(now / 60000);
    if (minute === this._minute) return;
    this._minute = minute;
    let time = '';
    let period = '';
    for (const part of this._timeFormat.formatToParts(now)) {
      if (part.type === 'dayPeriod') period = part.value;
      else time += part.value;
    }
    put(this._time, time.trim());
    put(this._period, period);
    put(this._date, this._dateFormat.format(now));
  }

  _tickState(audio, perf) {
    const state = REVIEW.state || (audio.status === 'error' ? 'nosignal'
      : perf.sleep > 0.5 ? 'standby'
        : this._hold > 0 ? 'sing'
          : audio.active ? 'live' : 'idle');
    if (state !== this._state) this._setState(state);
  }

  _setState(state) {
    this._state = state;
    this.el.dataset.state = state;
    put(this._chip, state === 'sing' ? this.labels.vocal : CHIP[state]);
    if (this._shown && this._mode !== 'clock') this._enter(this._chipLabel);
  }

  // ---------------------------------------------------------------- fast parts

  _drawSpectrum(audio, step) {
    const spectrum = audio.spectrum;
    if (!spectrum) return;
    const peaks = audio.peaks;
    const levels = this._levels;
    const caps = this._caps;
    const group = Math.max(1, Math.floor(spectrum.length / BARS));
    // Reduced motion: the bars glide instead of flicking, and drop their peak caps.
    const follow = this._calm ? Math.min(1, step * 3) : 1;
    let sum = 0;
    for (let i = 0; i < BARS; i++) {
      let level = 0;
      let cap = 0;
      for (let j = i * group, end = j + group; j < end; j++) {
        if (spectrum[j] > level) level = spectrum[j];
        if (peaks && peaks[j] > cap) cap = peaks[j];
      }
      levels[i] += (lift(level) - levels[i]) * follow;
      caps[i] = this._calm ? 0 : lift(cap);
      sum += levels[i] + caps[i];
    }
    // Silence: the resting baseline is drawn once, then left alone.
    const flat = sum < 0.02;
    if (flat && this._flat) return;
    this._flat = flat;
    this._drawBars();
  }

  _drawBars() {
    const ctx = this._ctx;
    const levels = this._levels;
    const caps = this._caps;
    const { step: pitch, width, unit } = this._bar;
    const h = this._canvas.height;
    ctx.clearRect(0, 0, this._canvas.width, h);
    ctx.fillStyle = this._gradient || (this._gradient = this._paint());
    for (let i = 0; i < BARS; i++) {
      const height = Math.max(unit, Math.round(levels[i] * h));
      ctx.fillRect(i * pitch, h - height, width, height);
    }
    ctx.fillStyle = CAP;
    for (let i = 0; i < BARS; i++) {
      if (caps[i] - levels[i] > 0.05) ctx.fillRect(i * pitch, h - Math.round(caps[i] * h), width, unit);
    }
  }

  // Bass in the palette's primary through to treble in its secondary.
  _paint() {
    const gradient = this._ctx.createLinearGradient(0, 0, this._canvas.width, 0);
    try {
      gradient.addColorStop(0, this._colors[0]);
      gradient.addColorStop(1, this._colors[1]);
    } catch {
      gradient.addColorStop(0, '#00eaff'); // not a colour the canvas understands
      gradient.addColorStop(1, '#ff1f6d');
    }
    return gradient;
  }

  _moveMeter(m, value, step) {
    m.level += (clamp(value || 0, 0, 1) - m.level) * Math.min(1, step * 16);
    const next = Math.round(m.level * 100);
    if (next === m.step) return;
    m.step = next;
    m.fill.style.transform = SCALE[next];
  }
}
