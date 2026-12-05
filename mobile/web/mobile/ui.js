// The phone's controls: a sheet over the world (a side panel in landscape) with the worlds, their
// colors, the sound, the look and an About page, and the first-start chooser of what the singer
// listens to. Icons are the desktop settings window's (src/settings/icons.js: icon(), placeIcons()).

/* global icon, placeIcons */

import { glyph } from './lock.js';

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

// What keeps a live wallpaper running, by phone maker: their power managers stop apps they don't
// know, and Android then puts its default wallpaper back.
// realme, OPPO and OnePlus share one system. Since its Flux themes (Android 15) another app's live
// wallpaper goes behind the home screen only, and its picker can refuse one when the lock screen
// is included.
const homeOnly = (maker = '') => /realme|oppo|oneplus/.test(String(maker).toLowerCase());

function keepAliveSteps(maker = '') {
  const m = String(maker).toLowerCase();
  if (homeOnly(m)) return "On this phone: Settings > Battery > App battery management > Machina: allow background activity and auto launch. In recent apps, lock Machina (swipe its card down) and don't clear it.";
  if (/xiaomi|redmi|poco/.test(m)) return "On this phone: Settings > Apps > Manage apps > Machina: turn on Autostart and set Battery saver to No restrictions. Lock Machina in recent apps.";
  if (/samsung/.test(m)) return "On this phone: Settings > Battery > Background usage limits: add Machina to Never sleeping apps.";
  if (/vivo|iqoo/.test(m)) return "On this phone: Settings > Battery > Background power consumption management > Machina: allow. Turn on Autostart for Machina too.";
  if (/huawei|honor/.test(m)) return "On this phone: Settings > Battery > App launch > Machina: manage manually and allow auto-launch and running in the background.";
  return "Set Machina's battery use to Unrestricted (Battery settings below), then try again.";
}

// A permission of their own that some makers put in front of an app that shows over the lock
// screen, on top of Android's. ("Lock screen cover" is reported from OPPO's ColorOS and is not on
// every model; Xiaomi's two are on all of theirs.)
function lockSteps(maker = '') {
  const m = String(maker).toLowerCase();
  if (homeOnly(m)) return "Some OPPO, realme and OnePlus phones have one more permission for this. If Machina doesn't show on the lock screen, look for Lock screen cover in Settings > Privacy > Permission manager and allow Machina.";
  if (/xiaomi|redmi|poco/.test(m)) return 'Xiaomi phones have two more permissions for this. In App info > Other permissions, allow Show on Lock screen and Display pop-up windows while running in the background.';
  return '';
}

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
    if (this.app.locked && this.app.locked()) return; // not over a locked phone (lock screen mode)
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
    this._lock();
  }

  // Android: "Set as wallpaper" opens the system's picker on Machina's live wallpaper. When it
  // doesn't stick (the picker refused it, or the phone's power manager put its own wallpaper back)
  // the card says what to do on this phone, and offers a still picture, which works on every phone.
  // A live world that crashed rests a while with its picture in its place (WallpaperHealth.java):
  // the card says so, and when it starts again.
  _wall() {
    const { app } = this;
    const f = app.features;
    const box = $('#wall');
    box.hidden = !f.liveWallpaper && !f.stillWallpaper;
    if (box.hidden) return;
    const on = f.wallpaper;
    const trouble = app.wall.lost || (app.wall.tried && !on);
    const parts = [el('div', { class: 'wall' },
      el('span', { class: 'ico-wrap' }, icon('image')),
      el('span', { class: 'wall-text' },
        el('b', { text: on ? 'Machina is your wallpaper' : 'Your wallpaper' }),
        el('span', { text: on && f.resting
          ? 'A still picture of this world shows behind your apps for now.'
          : `${on ? 'This world sings' : 'Make this world sing'} behind your apps. ${WALL_HEARS[app.settings.source] || ''}` })),
      f.liveWallpaper ? el('button', { class: on ? 'btn' : 'btn primary', type: 'button', onclick: () => app.setWallpaper(0) }, on ? 'Change' : 'Set as wallpaper') : null)];
    if (f.liveWallpaper && !on && homeOnly(f.manufacturer)) {
      parts.push(el('p', { class: 'note', text: 'On this phone, choose Home screen if it asks where to apply. If its preview stays blank, tap Apply anyway.' }));
    }
    // Android 14+ tells which screens have it: many phones keep their own lock screen picture.
    if (on && f.lock === false) {
      parts.push(el('p', { class: 'note', text: 'Your lock screen keeps its own picture on this phone.' }),
        el('div', { class: 'row' }, el('button', { class: 'btn', type: 'button', onclick: () => app.setStill('lock') }, 'Put this world on the lock screen')));
    }
    if (on && f.resting) {
      parts.push(el('p', { class: 'note warn', text: `The live world stopped${f.restWhy ? ` (${f.restWhy})` : ''}, so your home screen shows a still picture of it for now. Machina starts it again ${app.clock(f.restUntil)}.` }),
        el('div', { class: 'row still' },
          el('span', { class: 'note', text: 'If it keeps stopping, send the report from About.' }),
          el('button', { class: 'btn primary', type: 'button', onclick: () => app.retryWallpaper() }, 'Try now')));
    }
    if (trouble) {
      parts.push(el('p', { class: 'note warn', text: app.wall.lost
        ? `Your phone put its own wallpaper back${f.lastExit ? ` (${f.lastExit})` : ''}. Phones stop apps to save battery, and the wallpaper stops with them.`
        : 'Machina did not become the wallpaper.' }));
      parts.push(el('p', { class: 'note', text: keepAliveSteps(f.manufacturer) }));
      parts.push(el('div', { class: 'row' },
        app.wall.next >= 0 ? el('button', { class: 'btn primary', type: 'button', onclick: () => app.setWallpaper(app.wall.next) }, 'Try another way') : null,
        el('button', { class: 'btn', type: 'button', onclick: () => app.openBatterySettings() }, 'Battery settings'),
        el('button', { class: 'btn', type: 'button', onclick: () => app.openAppSettings() }, 'App settings')));
    }
    // Android's own question, one tap: without it a phone's battery saving may stop the wallpaper.
    if (f.liveWallpaper && (on || trouble) && !f.batteryExempt) {
      parts.push(el('div', { class: 'row still' },
        el('span', { class: 'note', text: 'Phones stop apps to save battery, and a wallpaper stops with them. Let Machina keep running:' }),
        el('button', { class: trouble ? 'btn primary' : 'btn', type: 'button', onclick: () => app.keepRunning() }, 'Keep it running')));
    }
    if (f.stillWallpaper) {
      parts.push(el('div', { class: 'row still' },
        el('span', { class: 'note', text: trouble || !f.liveWallpaper ? 'Or set a still picture of this world. That works on every phone.' : 'Or a still picture of this world:' }),
        el('button', { class: 'btn', type: 'button', onclick: () => app.setStill('both') }, 'Still picture')));
    }
    box.replaceChildren(el('div', { class: 'panel' }, ...parts));
  }

  // Android: lock screen mode. With it on, the app shows over the phone's lock screen
  // (LockScreen.java) with a music button and a worlds button instead of these controls
  // (lock.js). Coming up by itself when the phone locks is the phone's to allow, in its
  // settings. So is reading the name of the song another app plays, in a build that can
  // (lockNames: one made with -PsongTitles; Play Protect blocks an APK from a file that can).
  _lock() {
    const { app } = this;
    const f = app.features;
    const s = app.settings;
    const box = $('#lockCard');
    box.hidden = !f.lockMode;
    if (box.hidden) return;
    const parts = [el('div', { class: 'wall' },
      el('span', { class: 'ico-wrap' }, glyph('lock')),
      el('span', { class: 'wall-text' },
        el('b', { text: 'Lock screen' }),
        el('span', { text: 'Your lock screen shows this world, with a music button and a button for other worlds.' })),
      this._switch('Lock screen', s.lockScreen, (v) => app.set('lockScreen', v)))];
    if (s.lockScreen) {
      parts.push(this._toggle('Keep the screen on', 'Until you press the power button. It lets go in a pocket, and at 15% battery.', s.lockKeepOn, (v) => app.set('lockKeepOn', v)));
      parts.push(el('div', { class: 'ask' },
        el('div', { class: 'note', text: f.lockOverlay
          ? 'Machina comes up by itself when you lock the phone.'
          : 'It shows when you lock the phone with Machina open. Give it this permission and it comes up by itself, whatever app you were in.' }),
        f.lockOverlay ? null : el('button', { class: 'btn primary', type: 'button', onclick: () => app.openOverlaySettings() }, 'Display over other apps')));
      if (f.lockNames) {
        parts.push(el('div', { class: 'ask' },
          el('div', { class: 'note', text: f.lockTitles
            ? "The music button shows the song's name."
            : "Give it notification access and the music button shows the song's name." }),
          f.lockTitles ? null : el('button', { class: 'btn', type: 'button', onclick: () => app.openNotificationAccess() }, 'Notification access')));
      }
      // An app installed from a file (not a store) finds these switches greyed out on Android 13
      // and later, until its App info allows them.
      const waiting = !f.lockOverlay || (f.lockNames && !f.lockTitles);
      if (waiting) {
        parts.push(el('div', { class: 'ask' },
          el('div', { class: 'note', text: 'If the phone says the setting is restricted: open App info, tap the three dots at the top, choose Allow restricted settings, then try again.' }),
          el('button', { class: 'btn', type: 'button', onclick: () => app.openAppSettings() }, 'App info')));
      }
      const makers = lockSteps(f.manufacturer);
      if (makers) {
        parts.push(el('div', { class: 'ask' },
          el('div', { class: 'note', text: makers }),
          waiting ? null : el('button', { class: 'btn', type: 'button', onclick: () => app.openAppSettings() }, 'App info')));
      }
      const own = s.lockScene && app.scenes.find((m) => m.id === s.lockScene);
      if (own) {
        parts.push(el('div', { class: 'row still' },
          el('span', { class: 'note', text: `The lock screen has its own world, ${splitName(own.name)[0]}.` }),
          el('button', { class: 'btn', type: 'button', onclick: () => app.set('lockScene', null) }, "Use the app's world")));
      }
    }
    box.replaceChildren(el('div', { class: 'panel' }, ...parts));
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
    parts.push(this._setting('Quality', 'Ultra and High add shadows, depth of field and light rays. Saver draws a plainer picture at 30 fps.', this._seg(QUALITY, s.quality, (v) => app.set('quality', v))));
    // What the chosen rate comes to on this screen (a 90 Hz screen draws 60 as an even 45).
    const rate = this._setting('Frame rate', ' ', this._seg(FPS, s.fps, (v) => app.set('fps', v)));
    this._rateNote = rate.querySelector('.setting-help');
    parts.push(rate);
    if (s.fps > 60) {
      parts.push(this._toggle('Sharp before fast', 'When the phone has to choose, the picture stays sharp and the world draws 60 or 90 frames a second instead of 120. Off, the frame rate comes first and the picture gets coarser.', s.sharpFirst, (v) => app.set('sharpFirst', v)));
    }
    parts.push(this._setting('Readout on screen', 'The small panel with the singer\'s name, the spectrum and the clock.', this._seg(HUD, s.hudStyle, (v) => app.set('hudStyle', v))));
    parts.push(this._slider('Beat flash', 'intensity', s.intensity, 0.3, 1.3, 0.05, (v) => app.set('intensity', v)));
    for (const [part, name, lo, hi, step] of LOOK) parts.push(this._slider(name, part, s.look[part], lo, hi, step, (v) => app.setLook(part, v)));
    parts.push(this._slider('Camera motion', 'cameraMotion', s.cameraMotion, 0, 1.5, 0.05, (v) => app.set('cameraMotion', v)));
    parts.push(this._toggle('Eyes follow your finger', null, s.followMouse, (v) => app.set('followMouse', v)));
    parts.push(this._toggle('Ripples where you tap', null, s.clickRipples, (v) => app.set('clickRipples', v)));
    parts.push(this._toggle('Fall asleep when quiet', 'The singer dozes off after a stretch of silence and wakes with the music.', s.allowSleep, (v) => app.set('allowSleep', v)));
    if (s.allowSleep) parts.push(this._setting('Fall asleep after', null, this._seg(SLEEP, s.sleepAfter, (v) => app.set('sleepAfter', v))));
    parts.push(this._toggle('Keep the screen on', 'While Machina is open.', s.keepAwake, (v) => app.set('keepAwake', v)));
    if (app.features.liveWallpaper) {
      parts.push(this._toggle('Sharper live wallpaper', 'As your wallpaper, a world draws about a third of the pixels it holds here, so your home screen stays smooth. Turn this on if your phone keeps up.', s.wallpaperSharp, (v) => app.set('wallpaperSharp', v)));
      parts.push(this._toggle('Still while the home screen moves', 'The wallpaper keeps its picture while you swipe, open an app or pull the shade down, so the home screen gets the whole graphics chip. Off, the world keeps moving then.', s.wallpaperHold, (v) => app.set('wallpaperHold', v)));
    }
    const fps = el('div', { class: 'readout', text: '' });
    this._fps = fps;
    parts.push(el('div', { class: 'row', style: 'margin-top:14px;justify-content:space-between' }, fps, el('button', { class: 'btn', type: 'button', onclick: () => app.resetLook() }, icon('reset'), 'Reset look')));
    $('#lookPage').replaceChildren(...parts);
    this.rateNote();
  }

  // The words under "Frame rate": they change with the screen's refresh rate, which Android
  // may switch at any moment, so they are set apart from the page's own drawing.
  rateNote() {
    const note = this._rateNote;
    if (!note || !note.isConnected) return;
    const text = this.app.frameRateNote ? this.app.frameRateNote() : '';
    note.textContent = text || '';
    note.hidden = !text;
  }

  _about() {
    const { app } = this;
    const b = app.build;
    if (app.loadDiagnostics) app.loadDiagnostics(); // for Copy report
    const release = app.changelog && app.changelog.releases && app.changelog.releases[0];
    const os = app.platform === 'android' ? 'Android' : app.platform === 'ios' ? 'iOS' : 'a web browser';
    $('#aboutPage').replaceChildren(el('div', { class: 'about' },
      el('div', { class: 'about-head' }, el('img', { src: 'assets/logo.svg', alt: '' }), el('div', {}, el('h2', { text: 'Machina' }), el('p', { text: `Version ${b.version} for ${os}` }))),
      el('p', { class: 'body', text: `The same ${app.scenes.length} worlds as Machina for Windows, built from the same scene code, now on your phone. Each singer sings along with what it hears: its mouth follows the voice, the lights answer the drums.` }),
      release ? el('h3', { text: `New in ${release.version}` }) : null,
      release ? el('ul', {}, ...release.items.slice(0, 6).map((t) => el('li', { text: t }))) : null,
      el('h3', { text: 'Made with' }),
      el('ul', {}, el('li', { text: `three.js ${b.three} (MIT license)` }), el('li', { text: 'Capacitor (MIT license)' })),
      el('p', { class: 'note', text: `Built ${new Date(b.built).toLocaleDateString()}.` }),
      // What this phone does with Machina, to copy into a message when something is wrong.
      el('h3', { text: 'On this phone' }),
      el('pre', { class: 'report', text: app.report() }),
      el('div', { class: 'row' }, el('button', { class: 'btn', type: 'button', onclick: (e) => this._copy(e.currentTarget, app.fullReport ? app.fullReport() : app.report()) }, icon('copy'), 'Copy report'))));
  }

  async _copy(button, report) {
    let ok = false;
    const text = String(report);
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      const area = el('textarea', { style: 'position:fixed;opacity:0' });
      area.value = text;
      document.body.append(area);
      area.select();
      try { ok = document.execCommand('copy'); } catch { ok = false; }
      area.remove();
    }
    button.lastChild.textContent = ok ? 'Copied' : 'Copy failed';
    setTimeout(() => { button.lastChild.textContent = 'Copy report'; }, 2000);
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

  _switch(name, value, onChange) {
    const sw = el('button', { class: 'switch', type: 'button', role: 'switch', 'aria-checked': String(!!value), 'aria-label': name });
    sw.addEventListener('click', () => {
      const next = sw.getAttribute('aria-checked') !== 'true';
      sw.setAttribute('aria-checked', String(next));
      onChange(next);
    });
    return sw;
  }

  _toggle(name, help, value, onChange) {
    return el('div', { class: 'setting' }, el('div', { class: 'setting-head' }, el('div', {}, el('div', { class: 'setting-name', text: name }), help ? el('div', { class: 'setting-help', text: help }) : null), this._switch(name, value, onChange)));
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
