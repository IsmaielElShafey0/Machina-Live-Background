// The phone's controls: a sheet over the world (a side panel in landscape) with the worlds, their
// colors, the sound, the look and an About page, and the first-start chooser of what the singer
// listens to. Icons are the desktop settings window's (src/settings/icons.js: icon(), placeIcons()).

/* global icon, placeIcons */

const $ = (sel, root = document) => root.querySelector(sel);
const el = (tag, attrs = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'style') node.style.cssText = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) node.append(typeof c === 'string' ? document.createTextNode(c) : c);
  return node;
};

const SOURCES = [
  { id: 'mic', icon: 'sound', name: 'The room', help: 'The microphone hears music from your speakers, a party, a concert.' },
  { id: 'music', icon: 'playlist', name: 'My music', help: 'Play songs stored on this phone. The singer hears them exactly.' },
  { id: 'system', icon: 'system', name: 'This phone', help: 'Whatever other apps play: Spotify, YouTube and the rest.' },
  { id: 'demo', icon: 'play', name: 'Demo beat', help: 'A built-in test song. Nothing to allow, nothing to play.' },
];

const QUALITY = [['ultra', 'Ultra'], ['high', 'High'], ['balanced', 'Balanced'], ['battery', 'Saver']];
const FPS = [[30, '30'], [60, '60'], [120, '120']];
const HUD = [['full', 'Full'], ['minimal', 'Minimal'], ['clock', 'Clock'], ['off', 'Off']];
const SENSITIVITY = [[0.6, 'Low'], [1, 'Normal'], [1.6, 'High'], [2.4, 'Max']];
const SLEEP = [[10, '10 s'], [20, '20 s'], [60, '1 min'], [300, '5 min']];
const LOOK = [
  ['brightness', 'Brightness', 0.3, 1, 0.05],
  ['bloom', 'Glow', 0, 2, 0.05],
  ['grain', 'Film grain', 0, 2, 0.05],
  ['scanlines', 'Scanlines', 0, 2, 0.05],
  ['fringe', 'Color fringing', 0, 2, 0.05],
  ['vignette', 'Vignette', 0, 2, 0.05],
];
// What the live wallpaper hears, by the app's source (mobile/page.js, wallpaperSettings).
const WALL_HEARS = {
  mic: 'It listens to the room while you can see it.',
  system: 'It hears what this phone plays while sharing is on.',
  music: 'My music plays only in the app, so there it sings to the demo beat.',
  demo: 'It sings to the demo beat.',
};

const STATUS = {
  live: ['Listening', 'live'],
  starting: ['Starting…', ''],
  blocked: ['Not allowed', 'warn'],
  error: ['Stopped', 'warn'],
  empty: ['No songs yet', 'warn'],
  paused: ['Paused', ''],
  off: ['Not sharing', 'warn'],
  demo: ['Demo beat', 'live'],
};

// "Machina: Cyber Mech" → ["Machina", "Cyber Mech"]
export const splitName = (name) => {
  const i = String(name).indexOf(':');
  return i < 0 ? [String(name), ''] : [name.slice(0, i).trim(), name.slice(i + 1).trim()];
};

export class Controls {
  constructor(app) {
    this.app = app;
    this.sheet = $('#sheet');
    this.scrim = $('#scrim');
    this.tab = 'worlds';
    this.isOpen = false;
    this._meter = null;
    placeIcons(this.sheet);

    for (const b of this.sheet.querySelectorAll('.tabs button')) b.addEventListener('click', () => this.show(b.dataset.tab));
    this.sheet.addEventListener('click', (e) => {
      const b = e.target.closest('[data-act]');
      if (!b) return;
      const act = b.dataset.act;
      if (act === 'close') this.close();
      else if (act === 'pause') app.togglePause();
      else app.go(act);
    });
    this.scrim.addEventListener('click', () => this.close());
    this._grip();
    this.sheet.classList.add('closed');
  }

  // ---------------------------------------------------------------- opening and closing

  open(tab) {
    if (tab) this.tab = tab;
    this.isOpen = true;
    this.sheet.hidden = false;
    this.scrim.hidden = false;
    this.render();
    requestAnimationFrame(() => this.sheet.classList.remove('closed'));
    this.app.telemetryWanted(true);
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.sheet.classList.add('closed');
    this.scrim.hidden = true;
    this.app.telemetryWanted(false);
    setTimeout(() => { if (!this.isOpen) this.sheet.hidden = true; }, 340);
  }

  show(tab) {
    this.tab = tab;
    this.render();
  }

  // Drag the grip down to close.
  _grip() {
    const grip = $('#grip');
    let start = null;
    grip.addEventListener('pointerdown', (e) => { start = e.clientY; grip.setPointerCapture(e.pointerId); this.sheet.style.transition = 'none'; });
    grip.addEventListener('pointermove', (e) => {
      if (start === null) return;
      this.sheet.style.transform = `translateY(${Math.max(0, e.clientY - start)}px)`;
    });
    const end = (e) => {
      if (start === null) return;
      const moved = e.clientY - start;
      start = null;
      this.sheet.style.transition = '';
      this.sheet.style.transform = '';
      if (moved > 80) this.close();
    };
    grip.addEventListener('pointerup', end);
    grip.addEventListener('pointercancel', end);
  }

  // ---------------------------------------------------------------- drawing

  render() {
    if (!this.isOpen) return;
    const { app } = this;
    const meta = app.current();
    const palette = app.palette(meta);
    const [title, tag] = splitName(meta.name);
    $('#nowName').textContent = title;
    const sub = $('#nowSub');
    const [word, cls] = STATUS[app.sound.status] || ['', ''];
    const source = SOURCES.find((s) => s.id === app.settings.source);
    sub.replaceChildren(`${tag ? `${tag} · ` : ''}${palette.name} · `, el('span', { class: cls, text: app.settings.paused ? 'Paused' : `${source ? source.name : ''}${word && app.settings.source !== 'demo' ? `: ${word.toLowerCase()}` : ''}` }));
    const pause = $('#pauseBtn');
    pause.replaceChildren(icon(app.settings.paused ? 'play' : 'pause'));
    pause.setAttribute('aria-label', app.settings.paused ? 'Resume' : 'Pause');

    for (const b of this.sheet.querySelectorAll('.tabs button')) b.setAttribute('aria-selected', String(b.dataset.tab === this.tab));
    for (const p of this.sheet.querySelectorAll('.page')) p.classList.toggle('on', p.dataset.page === this.tab);
    if (this.tab === 'worlds') this._worlds();
    else if (this.tab === 'colors') this._colors();
    else if (this.tab === 'sound') this._sound();
    else if (this.tab === 'look') this._look();
    else if (this.tab === 'about') this._about();
  }

  _worlds() {
    const { app } = this;
    const current = app.current().id;
    const cards = app.scenes.map((m) => {
      const [title, tag] = splitName(m.name);
      const thumb = app.thumb(m);
      const failed = app.failed.has(m.id);
      return el('button', {
        class: 'world',
        type: 'button',
        'aria-current': String(m.id === current),
        style: thumb ? `background-image:url("${thumb}")` : '',
        onclick: () => {
          app.setScene(m.id);
          this.close();
        },
      },
      m.id === current ? el('span', { class: 'badge', text: 'ON SCREEN' }) : failed ? el('span', { class: 'badge bad', text: 'FAILED' }) : null,
      el('span', { class: 'world-text' }, el('span', { class: 'world-name', text: title }), el('span', { class: 'world-tag', text: tag || m.description || '' })));
    });
    $('#worlds').replaceChildren(...cards);
    this._wall();
  }

  // Android: "Set as wallpaper" opens the system's picker on Machina's live wallpaper.
  _wall() {
    const { app } = this;
    const box = $('#wall');
    box.hidden = !app.features.liveWallpaper;
    if (box.hidden) return;
    const on = app.features.wallpaper;
    box.replaceChildren(el('div', { class: 'panel wall' },
      el('span', { class: 'ico-wrap' }, icon('image')),
      el('span', { class: 'wall-text' },
        el('b', { text: on ? 'Machina is your wallpaper' : 'Your wallpaper' }),
        el('span', { text: `${on ? 'This world sings' : 'Make this world sing'} on your home and lock screen. ${WALL_HEARS[app.settings.source] || ''}` })),
      el('button', { class: on ? 'btn' : 'btn primary', type: 'button', onclick: () => app.setWallpaper() }, on ? 'Change' : 'Set as wallpaper')));
  }

  _colors() {
    const { app } = this;
    const meta = app.current();
    const chosen = app.palette(meta).id;
    const cards = meta.palettes.map((p) => el('button', {
      class: 'palette',
      type: 'button',
      'aria-pressed': String(p.id === chosen),
      style: meta.thumbs && meta.thumbs[p.id] ? `background-image:url("${app.assetOf(meta, meta.thumbs[p.id])}")` : `background:linear-gradient(135deg, ${p.secondary}, ${p.primary})`,
      onclick: () => {
        app.setPalette(meta.id, p.id);
        this.render();
      },
    }, el('span', { class: 'palette-text' },
      el('span', { class: 'palette-name', text: p.name }),
      el('span', { class: 'dots' }, ...[p.primary, p.secondary, p.accent].map((c) => el('i', { style: `background:${c}` }))))));
    $('#colorsPage').replaceChildren(el('h3', { text: `Colors of ${splitName(meta.name)[0]}` }), el('div', { class: 'palettes' }, ...cards));
  }

  sourceList(onPick) {
    const { app } = this;
    return el('div', { class: 'sources', role: 'radiogroup' }, ...SOURCES.map((s) => {
      const unavailable = s.id === 'system' && !app.features.systemAudio;
      return el('button', {
        class: 'source',
        type: 'button',
        role: 'radio',
        'aria-checked': String(app.settings.welcomed && app.settings.source === s.id),
        disabled: unavailable,
        onclick: () => onPick(s.id),
      },
      el('span', { class: 'ico-wrap' }, icon(s.icon)),
      el('span', {}, el('b', { text: s.name }), el('span', { text: unavailable ? app.features.systemAudioWhy : s.help })),
      el('span', { class: 'radio' }));
    }));
  }

  _sound() {
    const { app } = this;
    const sound = app.sound;
    const page = $('#soundPage');
    const parts = [el('h3', { text: 'The singer listens to' }), this.sourceList((id) => app.useSource(id))];

    const panel = el('div', { class: 'panel' });
    const source = app.settings.source;
    const msg = sound.message ? el('p', { class: `note ${sound.status === 'blocked' || sound.status === 'error' ? 'bad' : ''}`, text: sound.message }) : null;
    if (source === 'mic') {
      panel.append(el('p', { class: 'note', text: sound.status === 'live' ? 'Listening through the microphone. Turn the music up, or hold the phone near the speaker.' : 'Machina asks for the microphone the first time.' }));
      if (msg) panel.append(msg);
      if (sound.status !== 'live' && sound.status !== 'starting') panel.append(el('div', { class: 'row', style: 'margin-top:10px' }, el('button', { class: 'btn primary', type: 'button', text: 'Try again', onclick: () => app.useSource('mic', true) })));
    } else if (source === 'music') {
      const playing = sound.nowPlaying;
      panel.append(el('div', { class: 'row' },
        el('button', { class: 'btn primary', type: 'button', onclick: () => app.pickSongs() }, icon('plus'), 'Add songs'),
        sound.songs.length ? el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Previous song', onclick: () => sound.previous() }, icon('prev')) : null,
        sound.songs.length ? el('button', { class: 'icon-btn', type: 'button', 'aria-label': playing && playing.playing ? 'Pause' : 'Play', onclick: () => sound.toggle() }, icon(playing && playing.playing ? 'pause' : 'play')) : null,
        sound.songs.length ? el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Next song', onclick: () => sound.next() }, icon('next')) : null,
        sound.songs.length ? el('button', { class: 'btn', type: 'button', text: 'Clear', onclick: () => sound.clearSongs() }) : null));
      if (msg) panel.append(msg);
      if (sound.songs.length) {
        panel.append(el('ul', { class: 'songs' }, ...sound.songs.map((s, i) => el('li', {}, el('button', {
          type: 'button',
          'aria-current': String(i === sound.song),
          onclick: () => sound.playSong(i),
        }, el('span', { class: 'n', text: String(i + 1) }), s.name)))));
      }
      if (sound.locked) panel.append(el('p', { class: 'note warn', text: 'Tap the screen once to let the music start.' }));
    } else if (source === 'system') {
      panel.append(el('p', { class: 'note', text: sound.status === 'live'
        ? 'Listening to what this phone plays. Start a song in any app. A few apps (some video and banking apps) keep their sound to themselves.'
        : 'Android asks whether to share your screen; choose "Entire screen" (Machina only takes the sound, never the picture). A notification shows while it listens.' }));
      if (msg) panel.append(msg);
      panel.append(el('div', { class: 'row', style: 'margin-top:10px' }, sound.status === 'live'
        ? el('button', { class: 'btn', type: 'button', text: 'Stop sharing', onclick: () => app.stopSystem() })
        : el('button', { class: 'btn primary', type: 'button', text: sound.status === 'starting' ? 'Waiting…' : 'Start', onclick: () => app.useSource('system', true) })));
    } else {
      panel.append(el('p', { class: 'note', text: 'A 124 BPM test song with a voice, a build-up every 16 bars and a drop. Pick another source to hear real music.' }));
    }
    parts.push(panel);

    parts.push(el('h3', { text: 'Sensitivity' }), this._seg(SENSITIVITY, app.settings.sensitivity, (v) => app.set('sensitivity', v)));
    parts.push(el('p', { class: 'note', text: 'Raise it when the music is quiet or far away.' }));

    const meter = el('div', { class: 'meter' }, ...Array.from({ length: 24 }, () => el('i')));
    const bar = () => el('span', { class: 'bar' }, el('i'));
    const level = bar(), voice = bar(), bass = bar(), jaw = bar();
    const readout = el('div', { class: 'readout', text: '…' });
    parts.push(el('h3', { text: 'What Machina hears' }), meter, el('div', { class: 'levels' }, 'Level', level, 'Voice', voice, 'Bass', bass, 'Mouth', jaw), readout);
    this._meter = { bars: [...meter.children], level: level.firstChild, voice: voice.firstChild, bass: bass.firstChild, jaw: jaw.firstChild, readout };
    page.replaceChildren(...parts);
  }

  _look() {
    const { app } = this;
    const s = app.settings;
    const parts = [];
    parts.push(this._setting('Quality', 'Ultra and High add shadows, depth of field and light rays; Saver halves the pixels and runs at 30 fps.', this._seg(QUALITY, s.quality, (v) => app.set('quality', v))));
    parts.push(this._setting('Frame rate', null, this._seg(FPS, s.fps, (v) => app.set('fps', v))));
    parts.push(this._setting('Readout on screen', 'The small panel with the singer\'s name, the spectrum and the clock.', this._seg(HUD, s.hudStyle, (v) => app.set('hudStyle', v))));
    parts.push(this._slider('Beat flash', 'intensity', s.intensity, 0.3, 1.3, 0.05, (v) => app.set('intensity', v)));
    for (const [part, name, lo, hi, step] of LOOK) parts.push(this._slider(name, part, s.look[part], lo, hi, step, (v) => app.setLook(part, v)));
    parts.push(this._slider('Camera motion', 'cameraMotion', s.cameraMotion, 0, 1.5, 0.05, (v) => app.set('cameraMotion', v)));
    parts.push(this._toggle('Eyes follow your finger', null, s.followMouse, (v) => app.set('followMouse', v)));
    parts.push(this._toggle('Ripples where you tap', null, s.clickRipples, (v) => app.set('clickRipples', v)));
    parts.push(this._toggle('Fall asleep when quiet', 'The singer dozes off after a stretch of silence and wakes with the music.', s.allowSleep, (v) => app.set('allowSleep', v)));
    if (s.allowSleep) parts.push(this._setting('Fall asleep after', null, this._seg(SLEEP, s.sleepAfter, (v) => app.set('sleepAfter', v))));
    parts.push(this._toggle('Keep the screen on', 'While Machina is open.', s.keepAwake, (v) => app.set('keepAwake', v)));
    const fps = el('div', { class: 'readout', text: '' });
    this._fps = fps;
    parts.push(el('div', { class: 'row', style: 'margin-top:14px;justify-content:space-between' }, fps, el('button', { class: 'btn', type: 'button', onclick: () => app.resetLook() }, icon('reset'), 'Reset look')));
    $('#lookPage').replaceChildren(...parts);
  }

  _about() {
    const { app } = this;
    const b = app.build;
    const release = app.changelog && app.changelog.releases && app.changelog.releases[0];
    const os = app.platform === 'android' ? 'Android' : app.platform === 'ios' ? 'iOS' : 'a web browser';
    $('#aboutPage').replaceChildren(el('div', { class: 'about' },
      el('div', { class: 'about-head' }, el('img', { src: 'assets/logo.svg', alt: '' }), el('div', {}, el('h2', { text: 'Machina' }), el('p', { text: `Version ${b.version} for ${os}` }))),
      el('p', { class: 'body', text: `The same ${app.scenes.length} worlds as Machina for Windows, built from the same scene code, now on your phone. Each singer sings along with what it hears: its mouth follows the voice, the lights answer the drums.` }),
      release ? el('h3', { text: `New in ${release.version}` }) : null,
      release ? el('ul', {}, ...release.items.slice(0, 6).map((t) => el('li', { text: t }))) : null,
      el('h3', { text: 'Made with' }),
      el('ul', {}, el('li', { text: `three.js ${b.three} (MIT license)` }), el('li', { text: 'Capacitor (MIT license)' })),
      el('p', { class: 'note', text: `Built ${new Date(b.built).toLocaleDateString()}.` })));
  }

  // ---------------------------------------------------------------- controls

  _setting(name, help, control) {
    return el('div', { class: 'setting' }, el('div', { class: 'setting-name', text: name }), help ? el('div', { class: 'setting-help', text: help }) : null, control);
  }

  _seg(options, value, onPick) {
    const seg = el('div', { class: 'seg', role: 'radiogroup' });
    for (const [v, label] of options) {
      seg.append(el('button', {
        type: 'button',
        role: 'radio',
        'aria-checked': String(v === value),
        text: label,
        onclick: () => {
          for (const b of seg.children) b.setAttribute('aria-checked', 'false');
          seg.children[options.findIndex((o) => o[0] === v)].setAttribute('aria-checked', 'true');
          onPick(v);
        },
      }));
    }
    return seg;
  }

  _toggle(name, help, value, onChange) {
    const sw = el('button', { class: 'switch', type: 'button', role: 'switch', 'aria-checked': String(!!value), 'aria-label': name });
    sw.addEventListener('click', () => {
      const next = sw.getAttribute('aria-checked') !== 'true';
      sw.setAttribute('aria-checked', String(next));
      onChange(next);
    });
    return el('div', { class: 'setting' }, el('div', { class: 'setting-head' }, el('div', {}, el('div', { class: 'setting-name', text: name }), help ? el('div', { class: 'setting-help', text: help }) : null), sw));
  }

  _slider(name, key, value, lo, hi, step, onChange) {
    const out = el('output', { text: `${Math.round(value * 100)}%` });
    const input = el('input', { type: 'range', min: lo, max: hi, step, value, 'aria-label': name });
    const fill = () => input.style.setProperty('--fill', `${((input.value - lo) / (hi - lo)) * 100}%`);
    fill();
    input.addEventListener('input', () => {
      fill();
      out.textContent = `${Math.round(Number(input.value) * 100)}%`;
      onChange(Number(input.value));
    });
    return el('div', { class: 'setting' }, el('div', { class: 'setting-head' }, el('div', { class: 'setting-name', text: name }), out), input);
  }

  // ---------------------------------------------------------------- live meters

  telemetry(d) {
    if (this._fps && this.tab === 'look') this._fps.textContent = d.fps ? `Drawing ${Math.round(d.fps)} fps` : 'Paused';
    const m = this._meter;
    if (!m || this.tab !== 'sound' || !this.isOpen) return;
    for (let i = 0; i < m.bars.length; i++) m.bars[i].style.transform = `scaleY(${Math.max(0.02, d.bars[i] || 0)})`;
    m.level.style.transform = `scaleX(${d.level || 0})`;
    m.voice.style.transform = `scaleX(${d.voice || 0})`;
    m.bass.style.transform = `scaleX(${d.bass || 0})`;
    m.jaw.style.transform = `scaleX(${d.jaw || 0})`;
    const words = { live: 'Hearing sound', listening: 'Listening… (silence)', demo: 'Demo signal', idle: 'Waiting for sound', connecting: 'Connecting…', error: 'No sound' };
    const asleep = d.sleep > 0.5 ? ' · asleep' : '';
    m.readout.textContent = `${words[d.status] || d.status}${d.beats ? ` · ${d.beats} beats` : ''}${asleep}`;
  }

  // ---------------------------------------------------------------- first start

  welcome(onPick) {
    const box = $('#welcomeSources');
    box.replaceChildren(this.sourceList(onPick));
    $('#welcome').hidden = false;
  }

  endWelcome() {
    $('#welcome').hidden = true;
  }

  get welcoming() {
    return !$('#welcome').hidden;
  }
}
