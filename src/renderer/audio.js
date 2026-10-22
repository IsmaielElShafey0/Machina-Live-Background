// System-audio analysis. Primary source: native WASAPI loopback PCM streamed from the main process
// (see src/main/loopback.js). Fallback: Chromium's getDisplayMedia loopback. Either way the result
// is a handful of smooth, auto-gained 0..1 control signals plus a log-spaced spectrum.

const VIZ_BINS = 96;
const FFT_SIZE = 2048;
const MIN_DB = -100;
const MAX_DB = -10;
const SMOOTHING = 0.35;
const GATE_RMS = 0.0004; // below this the speakers are effectively silent

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

// Attack/release follower: fast rise, slower fall. Times in seconds.
function follow(current, target, dt, attack, release) {
  const tau = target > current ? attack : release;
  return current + (target - current) * (1 - Math.exp(-dt / Math.max(tau, 1e-4)));
}

// In-place iterative radix-2 FFT.
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < half; k++) {
        const a = i + k;
        const b = a + half;
        const vr = re[b] * cr - im[b] * ci;
        const vi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - vr;
        im[b] = im[a] - vi;
        re[a] += vr;
        im[a] += vi;
        const t = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = t;
      }
    }
  }
}

export class AudioEngine {
  constructor({ demo = false } = {}) {
    this.demo = demo;
    this.sensitivity = 1;
    this.status = 'idle';
    this.source = null; // 'native' | 'browser'
    this.ready = false;

    this.freq = new Float32Array(FFT_SIZE / 2).fill(-200); // dB per bin
    this.wave = new Float32Array(FFT_SIZE); // latest time-domain window
    this.binHz = 48000 / FFT_SIZE;

    this.spectrum = new Float32Array(VIZ_BINS);
    this.peaks = new Float32Array(VIZ_BINS);

    // Public, smoothed 0..1 features.
    this.level = 0;
    this.sub = 0;
    this.bass = 0;
    this.lowMid = 0;
    this.mid = 0;
    this.high = 0;
    this.voice = 0;
    this.jaw = 0;
    this.sibilance = 0; // "s/t/sh" energy, 0..1
    this.tone = 0; // vowel color: -1 dark (oo) … +1 bright (ee)
    this.beat = 0; // spikes to 1 on a kick, decays
    this.beatCount = 0;
    this.energy = 0; // slow overall intensity, good for "mood"
    this.active = false; // anything audible playing
    this.silentFor = 999;

    this._gain = {}; // per-feature running peaks for auto-gain
    this._specPeak = -60;
    this._bassAvg = 0;
    this._beatCooldown = 0;
    this._prevVoice = 0;
    this._t = 0;
  }

  async start({ native = false } = {}) {
    if (this.demo) {
      this.status = 'demo';
      return;
    }
    if (native && window.machina?.onPcm) {
      this._startNative();
      return;
    }
    await this._startBrowser();
  }

  suspend() { this.ctx?.suspend(); }
  resume() { this.ctx?.resume(); }

  // ---------------------------------------------------------------- native PCM

  _startNative() {
    this.source = 'native';
    this.status = 'listening';
    this.rate = 48000;
    this.ring = new Float32Array(FFT_SIZE * 8);
    this.ringPos = 0;
    this.lastPcm = performance.now();
    this._re = new Float32Array(FFT_SIZE);
    this._im = new Float32Array(FFT_SIZE);
    this._mag = new Float32Array(FFT_SIZE / 2);
    this._win = new Float32Array(FFT_SIZE);
    for (let i = 0; i < FFT_SIZE; i++) {
      const x = (2 * Math.PI * i) / (FFT_SIZE - 1);
      this._win[i] = 0.42 - 0.5 * Math.cos(x) + 0.08 * Math.cos(2 * x); // Blackman, as AnalyserNode
    }
    this._setRate(48000);
    window.machina.onPcm((rate, samples) => this._push(rate, samples));
    this.ready = true;
  }

  _setRate(rate) {
    this.rate = rate;
    this.binHz = rate / FFT_SIZE;
    this._vizMap = this._buildVizMap();
  }

  _push(rate, samples) {
    if (rate !== this.rate) this._setRate(rate);
    this._write(samples, samples.length);
    this.lastPcm = performance.now();
    this.status = 'live';
  }

  _write(samples, count) {
    const ring = this.ring;
    const size = ring.length;
    for (let i = 0; i < count; i++) {
      ring[this.ringPos] = samples ? samples[i] : 0;
      this.ringPos = (this.ringPos + 1) % size;
    }
  }

  _analyzeNative() {
    // WASAPI loopback delivers nothing while nothing plays: feed silence so features decay.
    const now = performance.now();
    const stale = now - this.lastPcm;
    if (stale > 80) {
      this._write(null, Math.min(FFT_SIZE, Math.round((stale / 1000) * this.rate)));
      this.lastPcm = now;
      if (stale > 3000) this.status = 'listening';
    }
    const size = this.ring.length;
    let p = (this.ringPos - FFT_SIZE + size) % size;
    for (let i = 0; i < FFT_SIZE; i++) {
      const s = this.ring[p];
      this.wave[i] = s;
      this._re[i] = s * this._win[i];
      this._im[i] = 0;
      p = (p + 1) % size;
    }
    fft(this._re, this._im);
    const half = FFT_SIZE / 2;
    for (let k = 0; k < half; k++) {
      const m = Math.hypot(this._re[k], this._im[k]) / FFT_SIZE;
      this._mag[k] = SMOOTHING * this._mag[k] + (1 - SMOOTHING) * m;
      this.freq[k] = this._mag[k] > 1e-10 ? 20 * Math.log10(this._mag[k]) : -200;
    }
  }

  // ---------------------------------------------------------------- browser fallback

  async _startBrowser() {
    try {
      this.status = 'connecting';
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { width: 16, height: 16, frameRate: 1 },
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
      for (const track of stream.getVideoTracks()) {
        track.stop();
        stream.removeTrack(track);
      }
      if (!stream.getAudioTracks().length) throw new Error('no loopback audio track');
      this.source = 'browser';
      this.ctx = new AudioContext({ latencyHint: 'interactive' });
      const src = this.ctx.createMediaStreamSource(stream);
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = FFT_SIZE;
      this.analyser.smoothingTimeConstant = SMOOTHING;
      this.analyser.minDecibels = MIN_DB;
      this.analyser.maxDecibels = MAX_DB;
      src.connect(this.analyser); // never to destination: we only listen
      this.binHz = this.ctx.sampleRate / FFT_SIZE;
      this._vizMap = this._buildVizMap();
      this.status = 'live';
      this.ready = true;
      stream.getAudioTracks()[0].addEventListener('ended', () => {
        this.ready = false;
        this.status = 'error';
        setTimeout(() => this._startBrowser(), 2000);
      });
    } catch (err) {
      this.status = 'error';
      window.machina?.log(`audio capture failed: ${err && err.message}`);
      setTimeout(() => this._startBrowser(), 5000);
    }
  }

  // ---------------------------------------------------------------- analysis

  // Log-spaced bin ranges for the visualizer, 35 Hz → 14 kHz.
  _buildVizMap() {
    const map = [];
    const lo = Math.log(35);
    const hi = Math.log(14000);
    for (let i = 0; i < VIZ_BINS; i++) {
      const f0 = Math.exp(lo + ((hi - lo) * i) / VIZ_BINS);
      const f1 = Math.exp(lo + ((hi - lo) * (i + 1)) / VIZ_BINS);
      const a = Math.max(1, Math.floor(f0 / this.binHz));
      const b = Math.max(a + 1, Math.ceil(f1 / this.binHz));
      map.push([a, b]);
    }
    return map;
  }

  // Mean linear power in [f0, f1) Hz.
  _band(f0, f1) {
    const a = Math.max(1, Math.floor(f0 / this.binHz));
    const b = Math.min(this.freq.length, Math.ceil(f1 / this.binHz));
    let sum = 0;
    for (let i = a; i < b; i++) sum += 10 ** (this.freq[i] / 10);
    return sum / Math.max(1, b - a);
  }

  // Normalize against a slowly decaying running peak so quiet and loud sources both animate.
  _autoGain(key, value, dt, floor) {
    const decay = Math.exp(-dt / 6);
    const peak = Math.max(value, (this._gain[key] ?? floor) * decay, floor);
    this._gain[key] = peak;
    return clamp01((value / peak) * this.sensitivity);
  }

  update(dt) {
    dt = Math.min(dt, 0.1);
    this._t += dt;
    if (this.demo) return this._demo(dt);
    if (!this.ready) return this._decay(dt);

    if (this.source === 'native') {
      this._analyzeNative();
    } else {
      this.analyser.getFloatFrequencyData(this.freq);
      this.analyser.getFloatTimeDomainData(this.wave);
    }

    let rms = 0;
    for (let i = 0; i < this.wave.length; i++) rms += this.wave[i] * this.wave[i];
    rms = Math.sqrt(rms / this.wave.length);
    this.rms = rms;

    const audible = rms > GATE_RMS;
    this.silentFor = audible ? 0 : this.silentFor + dt;
    this.active = this.silentFor < 1.5;
    if (!audible) return this._decay(dt);

    // Perceptual compression (power → ~loudness) before auto-gain.
    const p = (x) => Math.pow(x, 0.3);
    const sub = this._autoGain('sub', p(this._band(25, 70)), dt, 0.006);
    const bass = this._autoGain('bass', p(this._band(60, 250)), dt, 0.006);
    const lowMid = this._autoGain('lowMid', p(this._band(250, 600)), dt, 0.005);
    const mid = this._autoGain('mid', p(this._band(600, 2400)), dt, 0.004);
    const high = this._autoGain('high', p(this._band(2400, 9000)), dt, 0.003);
    const voice = this._autoGain('voice', p(this._band(280, 3400)), dt, 0.004);
    const level = this._autoGain('level', Math.sqrt(rms), dt, 0.03);
    const sibilance = clamp01(high / (mid + 0.05) - 0.6);
    // Vowel color: low-mid heavy reads as "oo/oh", upper-mid heavy as "ee/eh". -1..1.
    const lowVox = p(this._band(250, 900));
    const highVox = p(this._band(1400, 3400));
    const tone = Math.max(-1, Math.min(1, (highVox - lowVox) / (highVox + lowVox + 1e-6) * 2.2));
    this.sibilance = follow(this.sibilance, sibilance, dt, 0.02, 0.08);
    this.tone = follow(this.tone, tone, dt, 0.04, 0.12);

    this.sub = follow(this.sub, sub, dt, 0.01, 0.12);
    this.bass = follow(this.bass, bass, dt, 0.015, 0.14);
    this.lowMid = follow(this.lowMid, lowMid, dt, 0.02, 0.15);
    this.mid = follow(this.mid, mid, dt, 0.02, 0.12);
    this.high = follow(this.high, high, dt, 0.01, 0.1);
    this.level = follow(this.level, level, dt, 0.02, 0.2);
    this.energy = follow(this.energy, level, dt, 0.6, 2.5);

    // Lip sync: gate the voice band, expand it so syllables read as distinct openings,
    // and close a little on sibilants (teeth together on "s"/"t").
    const onset = Math.max(0, voice - this._prevVoice);
    this._prevVoice = voice;
    let jawTarget = clamp01((voice - 0.28) / 0.62);
    jawTarget = Math.pow(jawTarget, 1.35) * (1 - 0.45 * sibilance) + onset * 0.6;
    this.voice = follow(this.voice, voice, dt, 0.02, 0.1);
    this.jaw = follow(this.jaw, clamp01(jawTarget), dt, 0.035, 0.085);

    // Kick detection on the low end: energy jump over its own running mean.
    const kick = sub * 0.6 + bass * 0.4;
    this._bassAvg += (kick - this._bassAvg) * (1 - Math.exp(-dt / 0.35));
    this._beatCooldown -= dt;
    if (kick > this._bassAvg * 1.18 + 0.08 && kick > 0.45 && this._beatCooldown <= 0) {
      this.beat = 1;
      this.beatCount++;
      this._beatCooldown = 0.22;
    }
    this.beat = Math.max(0, this.beat - dt * 4.5);

    this._spectrum(dt);
    return this;
  }

  _spectrum(dt) {
    // Auto-gain the visualizer too: lift quiet sources so the loudest bins reach the top.
    let loudest = -200;
    for (let k = 1; k < this.freq.length; k++) loudest = Math.max(loudest, this.freq[k]);
    this._specPeak = Math.max(loudest, this._specPeak - dt * 4);
    const lift = Math.min(40, Math.max(0, -22 - this._specPeak));
    for (let i = 0; i < VIZ_BINS; i++) {
      const [a, b] = this._vizMap[i];
      let m = -200;
      for (let j = a; j < b && j < this.freq.length; j++) m = Math.max(m, this.freq[j]);
      // dB → 0..1, tilt so highs (naturally quieter) still show up.
      const tilt = (i / VIZ_BINS) * 18;
      let v = clamp01((m + lift + tilt - MIN_DB - 18) / (MAX_DB - MIN_DB - 18));
      v = clamp01(Math.pow(v, 1.6) * 1.25 * this.sensitivity);
      this.spectrum[i] = follow(this.spectrum[i], v, dt, 0.015, 0.16);
      this.peaks[i] = Math.max(this.spectrum[i], this.peaks[i] - dt * 0.5);
    }
  }

  _decay(dt) {
    for (const k of ['sub', 'bass', 'lowMid', 'mid', 'high', 'voice', 'jaw', 'level', 'sibilance', 'tone']) {
      this[k] = follow(this[k], 0, dt, 0.05, 0.12);
    }
    this.energy = follow(this.energy, 0, dt, 0.5, 3);
    this.beat = Math.max(0, this.beat - dt * 4.5);
    for (let i = 0; i < VIZ_BINS; i++) {
      this.spectrum[i] = follow(this.spectrum[i], 0, dt, 0.05, 0.2);
      this.peaks[i] = Math.max(this.spectrum[i], this.peaks[i] - dt * 0.5);
    }
    if (!this.ready) {
      this.silentFor += dt;
      this.active = false;
    }
    return this;
  }

  // Synthetic "song with vocals" at 124 BPM, for previews and snapshots.
  _demo(dt) {
    const t = this._t;
    const bpm = 124;
    const beatPhase = (t * bpm) / 60;
    const frac = beatPhase % 1;
    const kick = Math.exp(-frac * 7);
    const syll = Math.max(0, Math.sin(t * 9.3) * 0.6 + Math.sin(t * 5.1 + 1) * 0.5 + 0.2);
    const phrase = Math.sin(t * 0.7) > -0.6 ? 1 : 0.1;

    this.active = true;
    this.silentFor = 0;
    this.sub = follow(this.sub, kick, dt, 0.01, 0.1);
    this.bass = follow(this.bass, 0.3 + kick * 0.7, dt, 0.01, 0.12);
    this.lowMid = follow(this.lowMid, 0.4 + 0.2 * Math.sin(t * 2), dt, 0.02, 0.1);
    this.mid = follow(this.mid, 0.5 + 0.3 * syll * phrase, dt, 0.02, 0.1);
    this.high = follow(this.high, 0.35 + 0.3 * Math.max(0, Math.sin(t * 15.5)), dt, 0.01, 0.08);
    this.voice = follow(this.voice, syll * phrase, dt, 0.02, 0.1);
    this.jaw = follow(this.jaw, clamp01(syll * phrase * 0.9), dt, 0.035, 0.085);
    this.sibilance = follow(this.sibilance, Math.max(0, Math.sin(t * 3.7)) ** 6 * phrase, dt, 0.02, 0.08);
    this.tone = follow(this.tone, Math.sin(t * 2.3) * 0.8, dt, 0.04, 0.12);
    this.level = follow(this.level, 0.55 + kick * 0.35, dt, 0.02, 0.2);
    this.energy = follow(this.energy, 0.75, dt, 0.5, 2);
    if (frac < this._lastFrac) {
      this.beat = 1;
      this.beatCount++;
    }
    this._lastFrac = frac;
    this.beat = Math.max(0, this.beat - dt * 4.5);
    for (let i = 0; i < VIZ_BINS; i++) {
      const x = i / VIZ_BINS;
      const shape = Math.exp(-x * 2.2) * (0.55 + kick * 0.45) + 0.25 * Math.exp(-((x - 0.45) ** 2) / 0.02) * syll * phrase;
      const n = 0.5 + 0.5 * Math.sin(i * 1.7 + t * 6.0) * Math.sin(i * 0.37 - t * 2.3);
      const v = clamp01(shape * (0.6 + 0.6 * n));
      this.spectrum[i] = follow(this.spectrum[i], v, dt, 0.015, 0.16);
      this.peaks[i] = Math.max(this.spectrum[i], this.peaks[i] - dt * 0.5);
    }
    return this;
  }
}

AudioEngine.VIZ_BINS = VIZ_BINS;
