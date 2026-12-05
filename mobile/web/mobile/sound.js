// What the singer hears on a phone. The desktop app captures everything the PC plays; a phone
// offers four ways in, and every one of them ends as the same mono PCM batches the desktop
// renderer's audio engine analyses (src/renderer/audio.js, "native" source):
//   mic     the microphone hears the music around the phone (both platforms)
//   music   songs picked from the phone, played here and listened to on the way out (both)
//   system  what other apps play, through Android's playback capture (Android 10+)
//   demo    the renderer's built-in test song (no PCM at all; the page runs its demo signal)

import { Machina, platform } from './native.js';

const MIC = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };

// Android sends 16-bit little-endian PCM as base64.
export function decodePcm16(b64) {
  const bin = atob(b64);
  const n = bin.length >> 1;
  const out = new Float32Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 2) {
    let v = bin.charCodeAt(j) | (bin.charCodeAt(j + 1) << 8);
    if (v >= 32768) v -= 65536;
    out[i] = v / 32768;
  }
  return out;
}

// The same samples as raw bytes, from Android's binary channel (window.MachinaPcm): no base64 and
// no JSON on the way. Android is little-endian, as Int16Array reads them.
export function pcm16ToFloat(buffer) {
  const n = buffer.byteLength >> 1;
  const view = new Int16Array(buffer, 0, n);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = view[i] / 32768;
  return out;
}

const songName = (file) => String(file.name || 'Song').replace(/\.[a-z0-9]{1,5}$/i, '').replace(/[_]+/g, ' ').trim() || 'Song';

export class Sound {
  // onPcm(rate, Float32Array), onChange() when the state or the song changes.
  constructor({ onPcm, onChange, player, log = console.log }) {
    this.onPcm = onPcm;
    this.onChange = onChange;
    this.player = player;
    this.log = log;
    this.source = 'demo';
    this.status = 'off'; // 'off' | 'starting' | 'live' | 'blocked' | 'error' | 'empty' | 'demo' | 'paused'
    this.message = '';
    this.ctx = null;
    this.tap = null;
    this.mic = null; // { stream, node }
    this.media = null; // MediaElementAudioSourceNode for the player, made once
    this.songs = []; // { name, url }
    this.song = -1;
    this.wasPlaying = false;
    this.system = null; // listener handles while the phone's audio is shared
    this._token = 0; // bumps on every switch, so a slow start that lost the race undoes itself

    player.addEventListener('ended', () => this.next());
    player.addEventListener('play', () => this.onChange());
    player.addEventListener('pause', () => this.onChange());
    player.addEventListener('error', () => {
      if (this.source !== 'music' || this.song < 0) return;
      this.log(`song could not play: ${this.songs[this.song] && this.songs[this.song].name}`);
      this.songs.splice(this.song, 1);
      this.song = Math.min(this.song, this.songs.length - 1);
      if (this.songs.length) this.playSong(this.song);
      else this._set('empty', 'That file could not be played. Try another song.');
    });
  }

  _set(status, message = '') {
    this.status = status;
    this.message = message;
    this.onChange();
  }

  // ---------------------------------------------------------------- the audio graph

  // The context itself is made from a tap where there is one (warm()): iOS only lets audio start
  // inside a touch, and the tap is gone by the time the worklet below has loaded.
  _makeContext() {
    if (this.ctx) return this.ctx;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) throw new Error('This web view has no Web Audio.');
    // 'balanced': its output is muted or music, so the shortest buffers would only cost a phone
    // a busier audio thread.
    this.ctx = new Ctx({ latencyHint: 'balanced' });
    this.ctx.addEventListener('statechange', () => {
      // iOS interrupts audio for calls and alarms; pick up again when it lets go.
      if (this.ctx.state === 'interrupted' && !document.hidden) this.ctx.resume().catch(() => {});
    });
    return this.ctx;
  }

  warm() {
    try {
      const ctx = this._makeContext();
      if (ctx.state !== 'running') ctx.resume().catch(() => {});
    } catch {
      // no Web Audio: the source that needs it says so when it starts
    }
  }

  async _context() {
    if (this.tap) return this.ctx;
    this._tapping ??= this._makeTap();
    await this._tapping;
    return this.ctx;
  }

  async _makeTap() {
    const ctx = this._makeContext();
    const mute = ctx.createGain();
    mute.gain.value = 0;
    mute.connect(ctx.destination);
    let tap;
    try {
      await ctx.audioWorklet.addModule('mobile/pcm-tap.js');
      tap = new AudioWorkletNode(ctx, 'machina-pcm-tap', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
      tap.port.onmessage = (e) => this.onPcm(ctx.sampleRate, e.data);
    } catch (err) {
      // No audio worklets (an old web view): the deprecated processor does the same job.
      this.log(`audio worklet unavailable (${err && err.message}), using a script processor`);
      tap = ctx.createScriptProcessor(1024, 2, 1);
      tap.onaudioprocess = (e) => {
        const a = e.inputBuffer.getChannelData(0);
        const b = e.inputBuffer.numberOfChannels > 1 ? e.inputBuffer.getChannelData(1) : null;
        const out = new Float32Array(a.length);
        for (let i = 0; i < a.length; i++) out[i] = b ? (a[i] + b[i]) * 0.5 : a[i];
        this.onPcm(ctx.sampleRate, out);
      };
    }
    tap.connect(mute);
    this.tap = tap;
  }

  // A web view may only start audio from a touch: every touch calls this until it has.
  unlock() {
    if (this.ctx && this.ctx.state !== 'running' && !document.hidden && (this.source === 'mic' || this.source === 'music')) this.ctx.resume().catch(() => {});
  }

  get locked() {
    return !!this.ctx && this.ctx.state !== 'running' && (this.source === 'mic' || this.source === 'music');
  }

  // ---------------------------------------------------------------- switching

  async use(source) {
    const token = ++this._token;
    await this._stop();
    this.source = source;
    // The demo and the phone's own audio need no audio thread here.
    if ((source === 'demo' || source === 'system') && this.ctx && this.ctx.state === 'running') this.ctx.suspend().catch(() => {});
    if (source === 'demo') return this._set('demo');
    this._set('starting');
    try {
      if (source === 'mic') await this._startMic(token);
      else if (source === 'music') await this._startMusic();
      else if (source === 'system') await this._startSystem(token);
    } catch (err) {
      if (token !== this._token) return;
      this._fail(err);
    }
  }

  // Stops listening but keeps the source chosen: the phone's own audio after "Stop sharing", or
  // before Android has been asked again on a new start.
  async halt(message = '') {
    ++this._token;
    await this._stop();
    this._set('off', message);
  }

  standBy(source, message = '') {
    this.source = source;
    this._set('off', message);
  }

  _fail(err) {
    const name = err && err.name;
    const msg = (err && err.message) || String(err);
    this.log(`sound source ${this.source} failed: ${name || ''} ${msg}`);
    if (name === 'NotAllowedError' || /denied|permission/i.test(msg)) {
      const where = platform === 'ios' ? 'Settings > Machina > Microphone' : 'Settings > Apps > Machina > Permissions';
      this._set('blocked', this.source === 'system' ? 'Sharing was cancelled. Tap Start to try again.' : `Machina may not use the microphone. Allow it in ${where}.`);
    } else if (name === 'NotFoundError') {
      this._set('error', 'This phone has no microphone Machina can use.');
    } else {
      this._set('error', msg);
    }
  }

  async _stop() {
    if (this.mic) {
      for (const track of this.mic.stream.getTracks()) track.stop();
      try { this.mic.node.disconnect(); } catch { /* already gone */ }
      this.mic = null;
    }
    if (this.media) {
      try { this.media.disconnect(this.tap); } catch { /* not connected */ }
    }
    if (!this.player.paused) this.player.pause();
    if (this.system) {
      const handles = this.system;
      this.system = null;
      for (const h of handles) h.remove();
      try { await Machina.stopSystemAudio(); } catch { /* not running */ }
    }
  }

  // ---------------------------------------------------------------- microphone

  async _startMic(token) {
    const ctx = await this._context();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('This web view cannot open the microphone.');
    const stream = await navigator.mediaDevices.getUserMedia({ audio: MIC, video: false });
    if (token !== this._token) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }
    const node = ctx.createMediaStreamSource(stream);
    node.connect(this.tap);
    this.mic = { stream, node };
    for (const track of stream.getAudioTracks()) {
      track.addEventListener('ended', () => {
        if (this.mic && this.mic.stream === stream && !document.hidden) this._set('error', 'The microphone stopped. Pick the source again to restart it.');
      });
    }
    this.unlock();
    this._set('live');
  }

  // ---------------------------------------------------------------- songs on the phone

  async _startMusic() {
    const ctx = await this._context();
    this.media ??= ctx.createMediaElementSource(this.player);
    this.media.connect(ctx.destination);
    this.media.connect(this.tap);
    if (!this.songs.length) return this._set('empty', 'Add songs from this phone to play them here.');
    this._set('live');
    if (this.song < 0) this.song = 0;
    if (this.player.src) this.player.play().catch(() => {});
    else this.playSong(this.song);
  }

  addSongs(files) {
    const added = [...files].filter((f) => f && (!f.type || f.type.startsWith('audio/') || /\.(mp3|m4a|aac|wav|ogg|oga|opus|flac|webm)$/i.test(f.name)));
    for (const file of added) this.songs.push({ name: songName(file), url: URL.createObjectURL(file) });
    if (!added.length) return 0;
    if (this.source === 'music') {
      if (this.status === 'empty' || this.song < 0) this.playSong(this.songs.length - added.length);
      else this.onChange();
    }
    return added.length;
  }

  playSong(i) {
    if (!this.songs.length) return;
    this.song = ((i % this.songs.length) + this.songs.length) % this.songs.length;
    this.player.src = this.songs[this.song].url;
    this.unlock();
    this.player.play().catch((err) => this.log(`play failed: ${err && err.message}`));
    if (this.source === 'music') this._set('live');
  }

  toggle() {
    if (this.source !== 'music' || !this.songs.length) return;
    this.unlock();
    if (this.player.paused) this.player.play().catch(() => {});
    else this.player.pause();
  }

  next() { if (this.songs.length) this.playSong(this.song + 1); }
  previous() {
    if (!this.songs.length) return;
    if (this.player.currentTime > 4) this.player.currentTime = 0;
    else this.playSong(this.song - 1);
  }

  clearSongs() {
    this.player.pause();
    this.player.removeAttribute('src');
    this.player.load();
    for (const s of this.songs) URL.revokeObjectURL(s.url);
    this.songs = [];
    this.song = -1;
    if (this.source === 'music') this._set('empty', 'Add songs from this phone to play them here.');
  }

  // { title, artist, playing } for the HUD, or null.
  get nowPlaying() {
    if (this.source !== 'music' || this.song < 0 || !this.songs[this.song]) return null;
    return { title: this.songs[this.song].name, artist: '', playing: !this.player.paused };
  }

  // ---------------------------------------------------------------- the phone's own audio (Android)

  async _startSystem(token) {
    if (!Machina) throw new Error('Only the Android app can listen to what other apps play.');
    const handles = [];
    // The samples come as raw bytes where the web view can take them (MachinaPlugin's MachinaPcm
    // channel, 48 kHz), else as base64 in a 'pcm' event: Android uses one or the other.
    const channel = typeof window !== 'undefined' ? window.MachinaPcm : null;
    if (channel && typeof channel.postMessage === 'function') {
      channel.onmessage = (e) => {
        if (e && e.data instanceof ArrayBuffer) this.onPcm(48000, pcm16ToFloat(e.data));
      };
      channel.postMessage('hello');
      handles.push({ remove: async () => { channel.onmessage = null; } });
    }
    handles.push(await Machina.addListener('pcm', (e) => {
      if (e && e.data) this.onPcm(e.rate || 48000, decodePcm16(e.data));
    }));
    handles.push(await Machina.addListener('systemAudioState', (e) => {
      if (this.system !== handles) return;
      if (e.state === 'stopped') this._set('off', e.message || 'Sharing stopped. Tap Start to share again.');
      else if (e.state === 'error') this._set('error', e.message || 'Sharing stopped.');
    }));
    this.system = handles;
    await Machina.startSystemAudio();
    if (token !== this._token) return;
    this._set('live');
  }

  // ---------------------------------------------------------------- the app in the background

  async pause() {
    if (this.source === 'mic' && this.mic) {
      // The microphone is let go while nobody looks, and taken again on return.
      for (const track of this.mic.stream.getTracks()) track.stop();
      try { this.mic.node.disconnect(); } catch { /* gone */ }
      this.mic = null;
      this.status = 'paused';
    }
    if (this.source === 'music') {
      this.wasPlaying = !this.player.paused;
      this.player.pause();
    }
    if (this.ctx && this.ctx.state === 'running' && this.source !== 'music') this.ctx.suspend().catch(() => {});
  }

  async resume() {
    if (this.ctx && this.ctx.state !== 'running' && (this.source === 'mic' || this.source === 'music')) await this.ctx.resume().catch(() => {});
    if (this.source === 'mic' && !this.mic && (this.status === 'paused' || this.status === 'live')) {
      const token = ++this._token;
      try {
        await this._startMic(token);
      } catch (err) {
        if (token === this._token) this._fail(err);
      }
    }
    if (this.source === 'music' && this.wasPlaying) this.player.play().catch(() => {});
  }
}
