// System-audio analysis. Primary source: native WASAPI loopback PCM streamed from the main process
// (see src/main/loopback.js). Fallback: Chromium's getDisplayMedia loopback. Either way the result
// is a handful of smooth, auto-gained 0..1 control signals plus a log-spaced spectrum.
//
// The samples are analysed at a fixed hop (about 10.7 ms), not once per rendered frame, so lip sync
// and kick sensitivity are the same at 30, 60 and 144 fps. On top of the band levels the engine
// finds kick / snare / hat onsets, tracks the tempo and the beat phase, follows the song's sections
// (build, drop, loudness) and judges how likely it is that someone is singing.

const VIZ_BINS = 96;
const FFT_SIZE = 2048;
const HOP = 512; // samples between analyses
const BLOCK = 16384; // what the browser's analyser hands over at once
const MIN_DB = -100;
const MAX_DB = -10;
const FRAME = 1 / 60;
const SMOOTH_LAG = (FRAME * 0.35) / 0.65; // spectrum smoothing: the lag of the AnalyserNode's 0.35 per 60 Hz frame
const GATE_RMS = 0.0004; // below this the speakers are effectively silent
const LEVELS = ['sub', 'bass', 'lowMid', 'mid', 'high', 'level', 'energy', 'voice', 'jaw', 'sibilance', 'tone'];
const DEMO_BPM = 124;
const DEMO_HOP = HOP / 48000;

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const compress = (power) => Math.pow(power, 0.3);
const smooth = (e0, e1, x) => {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};

// Attack/release follower: fast rise, slower fall. Times in seconds, with the feel they have when
// stepped once per 60 Hz frame, which is how they were tuned: a one-pole filter stepped every
// `step` seconds lags by step * a / (1 - a), and that lag is kept at any other step.
function follow(current, target, dt, attack, release) {
  const tau = Math.max(target > current ? attack : release, 1e-4);
  const a = Math.exp(-FRAME / tau);
  return current + ((target - current) * dt) / ((FRAME * a) / (1 - a) + dt);
}

// A level that follows its target hop by hop. A frame that lands between two hops reads it a little
// further along the same move, so motion stays smooth on fast displays and never trails the samples.
class Level {
  constructor() {
    this.value = 0;
    this.target = 0;
    this.attack = 0.05;
    this.release = 0.12;
    this.out = 0; // what the last frame was given
  }

  step(target, dt, attack, release) {
    this.target = target;
    this.attack = attack;
    this.release = release;
    this.value = follow(this.value, target, dt, attack, release);
  }

  at(ahead) {
    this.out = follow(this.value, this.target, ahead, this.attack, this.release);
    return this.out;
  }
}

// Power spectrum of `n` real samples through a complex FFT of half the size (even samples as the
// real part, odd ones as the imaginary part), with the bit reversal and twiddles worked out once.
class RealFFT {
  constructor(n) {
    const h = n >> 1;
    this.h = h;
    this.rev = new Uint16Array(h);
    for (let i = 1, j = 0; i < h; i++) {
      let bit = h >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      this.rev[i] = j;
    }
    this.cos = new Float32Array(h);
    this.sin = new Float32Array(h);
    for (let i = 0; i < h; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / n);
      this.sin[i] = -Math.sin((2 * Math.PI * i) / n);
    }
    this.re = new Float32Array(h);
    this.im = new Float32Array(h);
  }

  // out[k] = |X[k]|² / n² for the first `count` bins (at most n/2).
  power(x, out, count) {
    const { h, rev, cos, sin, re, im } = this;
    for (let i = 0; i < h; i++) {
      const j = rev[i];
      re[j] = x[2 * i];
      im[j] = x[2 * i + 1];
    }
    for (let i = 0; i < h; i += 2) {
      const ar = re[i], ai = im[i], br = re[i + 1], bi = im[i + 1];
      re[i] = ar + br; im[i] = ai + bi;
      re[i + 1] = ar - br; im[i + 1] = ai - bi;
    }
    for (let len = 4, step = h >> 1; len <= h; len <<= 1, step >>= 1) {
      const half = len >> 1;
      for (let i = 0; i < h; i += len) {
        for (let k = 0, w = 0; k < half; k++, w += step) {
          const a = i + k;
          const b = a + half;
          const vr = re[b] * cos[w] - im[b] * sin[w];
          const vi = re[b] * sin[w] + im[b] * cos[w];
          const ar = re[a], ai = im[a];
          re[b] = ar - vr; im[b] = ai - vi;
          re[a] = ar + vr; im[a] = ai + vi;
        }
      }
    }
    // Untangle the even and odd halves: X[k] = E[k] + e^(-2πik/n) O[k].
    const norm = 1 / (4 * h * h);
    for (let k = 0; k < count; k++) {
      const m = (h - k) & (h - 1);
      const er = (re[k] + re[m]) * 0.5, ei = (im[k] - im[m]) * 0.5;
      const dr = (re[k] - re[m]) * 0.5, di = (im[k] + im[m]) * 0.5;
      const xr = er + cos[k] * di + sin[k] * dr;
      const xi = ei - cos[k] * dr + sin[k] * di;
      out[k] = (xr * xr + xi * xi) * norm;
    }
  }
}

// One drum voice. A hit is a rise in the log power of its sub-bands (so it reads the same at any
// playback volume) over a threshold that rides on the median of the last ~0.46 s; how hard it hit
// is the rise in amplitude against the band's own recent peak.
class Onset {
  constructor(edges) {
    const n = edges.length - 1;
    this.edges = edges; // Hz
    this.bins = new Int32Array(n * 2);
    this.p1 = new Float32Array(n); // sub-band power one and two hops ago
    this.p2 = new Float32Array(n);
    this.peak = new Float32Array(n);
    this.amp = new Float32Array(4); // band amplitude against its slow peak, newest first
    this.power = 0; // band power of this hop
    this.top = 0;
    this.flux = 0;
    this.thr = 1;
    this.wide = 0; // sub-bands that rose together
    this.prev = 0; // flux, threshold and width of the hop before: hits are judged one hop late
    this.prevThr = 1;
    this.prevWide = 0;
    this.rise = 0;
    this.strength = 0;
    this.best = 0; // strength of the hardest recent hits
    this.wait = 0; // refractory time left
    this.pos = 0;
    this.configure(48000 / FFT_SIZE, HOP / 48000);
  }

  configure(binHz, dt) {
    const half = FFT_SIZE / 2;
    for (let i = 0; i < this.p1.length; i++) {
      const a = Math.min(half - 1, Math.max(1, Math.round(this.edges[i] / binHz)));
      this.bins[i * 2] = a;
      this.bins[i * 2 + 1] = Math.min(half, Math.max(a + 1, Math.round(this.edges[i + 1] / binHz)));
    }
    const len = Math.max(8, Math.round(0.46 / dt));
    this.hist = new Float32Array(len);
    this.sorted = new Float32Array(len);
    this.pos = 0;
  }

  step(power, dt) {
    const n = this.p1.length;
    const keep = Math.exp(-dt / 15);
    let sum = 0;
    let wide = 0;
    let total = 0;
    for (let i = 0; i < n; i++) {
      let p = 0;
      for (let k = this.bins[i * 2]; k < this.bins[i * 2 + 1]; k++) p += power[k];
      total += p;
      const peak = Math.max(p, this.peak[i] * keep);
      this.peak[i] = peak;
      // Changes more than ~27 dB under the sub-band's recent peak are noise, not hits.
      const eps = peak * 0.002 + 1e-16;
      const rise = Math.log((p + eps) / (this.p2[i] + eps));
      if (rise > 0) sum += rise;
      if (rise > 0.35) wide++;
      this.p2[i] = this.p1[i];
      this.p1[i] = p;
    }
    this.power = total;
    this.top = Math.max(total, this.top * keep);
    const a = this.amp;
    a[3] = a[2]; a[2] = a[1]; a[1] = a[0];
    a[0] = Math.sqrt(total / (this.top + 1e-20));
    this.rise = Math.max(0, a[0] - a[2]);
    this.strength = a[0] - Math.min(a[2], a[3]);

    this.sorted.set(this.hist);
    this.sorted.sort();
    this.prev = this.flux;
    this.prevThr = this.thr;
    this.prevWide = this.wide;
    this.flux = sum / n;
    this.thr = 0.3 + 2.5 * this.sorted[this.sorted.length >> 1];
    this.wide = wide;
    this.hist[this.pos] = this.flux;
    this.pos = (this.pos + 1) % this.hist.length;
    this.best *= Math.exp(-dt / 6);
    this.wait -= dt;
  }

  // The hop before crossed its threshold and the voice is not still ringing from its last hit.
  get hit() {
    return this.prev > this.prevThr && this.wait <= 0;
  }

  // A hit counts when it is at least `share` as hard as the hardest recent ones.
  take(share) {
    const ok = this.strength >= this.best * share;
    if (this.strength > this.best) this.best = this.strength;
    return ok;
  }
}

// Tempo and beat phase. Every half second the last six seconds of onset strength are autocorrelated
// to find the beat period (60..200 BPM, leaning towards 120 and towards the pace of the kicks) and
// where the beats fall; in between the phase free-runs and is nudged by the kicks as they land.
class Tempo {
  constructor() {
    this.nov = new Float32Array(1024); // onset strength per hop
    this.pos = 0;
    this.x = new Float32Array(640);
    this.r = new Float32Array(330);
    this.top = 0; // longest lag in r
    this.period = 0; // beat length in hops, 0 = no tempo yet
    this.phase = 0; // 0..1 through the current beat
    this.index = 0; // beats counted (bar = index % 4)
    this.confidence = 0;
    this.salience = 0;
    this.agree = 0; // estimates in a row that matched the tracked tempo
    this.miss = 0; // ...and that matched each other instead
    this.candidate = 0;
    this.timer = 0;
    this.sinceKick = 9;
    this.gaps = new Float32Array(8); // seconds between the last kicks
    this.gapPos = 0;
    this.gapCount = 0;
    this.sorted = new Float32Array(8);
    this.interval = 0.5; // their median, the fallback beat length
    this.steady = 0; // 1 when the kicks come evenly
    this.back = [0, 0]; // snare hits on even / odd beats (the backbeat tells the two apart)
    this.dt = HOP / 48000;
  }

  reset() {
    this.period = 0;
    this.confidence = 0;
    this.agree = 0;
    this.miss = 0;
    this.gapCount = 0;
    this.steady = 0;
    this.nov.fill(0);
  }

  step(novelty, dt, live) {
    this.dt = dt;
    this.nov[this.pos] = novelty;
    this.pos = (this.pos + 1) & 1023;
    this.sinceKick += dt;
    if (this.period) {
      this.phase += 1 / this.period;
      if (this.phase >= 1) {
        this.phase -= 1;
        this._beat();
      }
    } else {
      this.phase = Math.min(1, this.sinceKick / this.interval);
    }
    this.timer -= dt;
    if (this.timer <= 0) {
      this.timer = 0.5;
      this._estimate(live);
    }
    const target = this.period && live ? smooth(0.1, 0.36, this.salience) * Math.min(1, this.agree / 3) : 0;
    this.confidence = follow(this.confidence, target, dt, 0.9, 1.6);
  }

  _beat() {
    this.index++;
    this.back[0] *= 0.94;
    this.back[1] *= 0.94;
    // Snares belong on beats 2 and 4: if they keep landing on the even count, the count is one off.
    if (this.back[0] > 3 && this.back[0] > this.back[1] * 3 + 1) {
      this.index++;
      const t = this.back[0]; this.back[0] = this.back[1]; this.back[1] = t;
    }
  }

  // A kick landed: without a tempo it is the beat; with one, it pulls the phase towards itself.
  kick() {
    if (this.sinceKick > 0.25 && this.sinceKick < 2) {
      this.gaps[this.gapPos] = this.sinceKick;
      this.gapPos = (this.gapPos + 1) & 7;
      this.gapCount = Math.min(8, this.gapCount + 1);
      const n = this.gapCount;
      this.sorted.fill(99);
      for (let i = 0; i < n; i++) this.sorted[i] = this.gaps[i];
      this.sorted.sort();
      this.interval = this.sorted[n >> 1];
      this.steady = n >= 4 && this.sorted[(n * 3) >> 2] - this.sorted[n >> 2] < this.interval * 0.12 ? 1 : 0;
    } else if (this.sinceKick >= 2) {
      this.gapCount = 0;
      this.steady = 0;
    }
    this.sinceKick = 0;
    if (!this.period) {
      this.index++;
      this.phase = 0;
      return;
    }
    const e = this.phase > 0.5 ? this.phase - 1 : this.phase;
    if (Math.abs(e) < 0.2) this.phase = Math.max(0, this.phase - e * 0.25); // never back over a beat
  }

  snare() {
    if (!this.period) return;
    const e = this.phase > 0.5 ? this.phase - 1 : this.phase;
    if (Math.abs(e) < 0.2) this.back[(this.index + (e < 0 ? 1 : 0)) & 1]++;
  }

  // The beat nearest to now becomes the first of a bar (a drop lands on the one).
  downbeat() {
    this.index = this.period && this.phase > 0.5 ? 3 : 0;
    this.back[0] = this.back[1] = 0;
  }

  // How well a beat of `p` hops explains the onsets: the autocorrelation at its first multiples.
  _comb(p) {
    const r = this.r;
    let sum = 0;
    let n = 0;
    for (let lag = p; lag <= this.top && n < 4; lag += p, n++) {
      const i = Math.floor(lag);
      sum += r[i] + (r[i + 1] - r[i]) * (lag - i);
    }
    return n ? sum / n : 0;
  }

  _estimate(live) {
    const dt = this.dt;
    const x = this.x;
    const r = this.r;
    const W = Math.min(x.length, Math.round(6 / dt));
    let mean = 0;
    for (let i = 0; i < W; i++) {
      x[i] = this.nov[(this.pos - W + i) & 1023];
      mean += x[i];
    }
    mean /= W;
    let r0 = 0;
    for (let i = 0; i < W; i++) {
      x[i] -= mean;
      r0 += x[i] * x[i];
    }
    if (!live || r0 < 0.02) {
      this.salience = 0;
      this.agree = Math.max(0, this.agree - 1);
      if (!this.agree && this.confidence < 0.02) this.period = 0;
      return;
    }
    const lo = Math.floor(60 / 200 / dt);
    const hi = Math.min(Math.ceil(60 / 60 / dt), W >> 1);
    const top = Math.min(r.length - 2, W >> 1);
    this.top = top;
    for (let lag = lo; lag <= top + 1; lag++) {
      let sum = 0;
      for (let i = lag; i < W; i++) sum += x[i] * x[i - lag];
      r[lag] = ((sum / r0) * W) / (W - lag);
    }
    // Evenly spaced kicks say what the beat is (or its double or half); otherwise 120 BPM is likelier
    // than 60 or 200.
    const pace = this.interval / dt;
    let best = lo;
    let bestScore = -1;
    for (let p = lo; p <= hi; p += 0.25) {
      const octaves = Math.log2(60 / (p * dt) / 120);
      const q = p / pace;
      const kicks = 0.8 * Math.exp(-0.5 * ((q - 1) / 0.04) ** 2) + 0.3 * Math.exp(-0.5 * ((q - 2) / 0.08) ** 2) + 0.3 * Math.exp(-0.5 * ((q - 0.5) / 0.02) ** 2);
      const score = this._comb(p) * Math.exp(-0.5 * (octaves / 0.6) ** 2) * (1 + this.steady * kicks);
      if (score > bestScore) { bestScore = score; best = p; }
    }
    const s0 = this._comb(best - 0.25);
    const s1 = this._comb(best);
    const s2 = this._comb(best + 0.25);
    const curve = s0 - 2 * s1 + s2;
    const p = curve < 0 ? best + (0.125 * (s0 - s2)) / curve : best;
    this.salience = Math.max(0, s1);

    // Where the beats fall: the offset (hops before now) whose comb through the onsets is strongest.
    // A hit is counted about two hops after its rise peaks.
    let ago = 0;
    let agoScore = -1e9;
    for (let o = 0; o < p; o++) {
      let sum = 0;
      for (let at = W - 1 - o; at >= 1; at -= p) {
        const i = Math.floor(at);
        sum += x[i] + (x[i + 1 < W ? i + 1 : i] - x[i]) * (at - i);
      }
      if (sum > agoScore) { agoScore = sum; ago = o; }
    }
    const phase = (((ago - 2) / p) % 1 + 1) % 1;

    if (!this.period) {
      if (this.salience > 0.16) this._lock(p, phase);
      return;
    }
    const ratio = p / this.period;
    if (Math.abs(ratio - 1) < 0.05) {
      this.agree = Math.min(8, this.agree + 1);
      this.miss = 0;
      this.period += (p - this.period) * 0.4;
      let e = this.phase - phase;
      e -= Math.round(e);
      // Without kicks to hold on to, a big disagreement is settled at once.
      if (Math.abs(e) > 0.3 && this.sinceKick > this.period * dt * 2.5) this.phase = phase;
      else this.phase = Math.min(0.9999, Math.max(0, this.phase - e * 0.3)); // never back over a beat
      return;
    }
    // Twice or half the tracked tempo is the same grid counted differently: it costs no confidence.
    // Three estimates in a row that agree with each other replace the tracked tempo either way.
    const octave = Math.abs(ratio - 2) < 0.1 || Math.abs(ratio - 0.5) < 0.025;
    this.miss = Math.abs(p / this.candidate - 1) < 0.05 ? this.miss + 1 : 1;
    this.candidate = p;
    this.agree = octave ? Math.min(8, this.agree + 1) : Math.max(0, this.agree - 1);
    if (this.miss >= 3 && this.salience > 0.16) {
      const agree = octave ? this.agree : 1;
      this._lock(p, phase);
      this.agree = agree;
    }
  }

  _lock(period, phase) {
    this.period = period;
    this.phase = phase;
    this.agree = 1;
    this.miss = 0;
    this.back[0] = this.back[1] = 0;
  }
}

export class AudioEngine {
  constructor({ demo = false } = {}) {
    this.demo = demo;
    this.sensitivity = 1;
    this.status = 'idle';
    this.source = null; // 'native' | 'browser'
    this.ready = false;
    this.rate = 48000;
    this.binHz = 48000 / FFT_SIZE;
    this.rms = 0;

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
    this.beat = 0; // 1 on the frame of a kick, then decays in ~0.2 s
    this.beatCount = 0;
    this.energy = 0; // slow overall intensity, good for "mood"
    this.active = false; // anything audible playing
    this.silentFor = 999;

    this.snare = 0; // like beat, for snares and claps
    this.hat = 0; // ...and for hi-hats (gone in ~0.1 s)
    this.snareCount = 0;
    this.hatCount = 0;
    this.bpm = 0; // 0 while no tempo is known
    this.tempoConfidence = 0;
    this.beatPhase = 0; // 0..1 sawtooth from one predicted kick to the next
    this.bar = 0; // beat in the bar, 0..3
    this.drop = 0; // 1 when the beat comes back in after a break, gone in ~2 s
    this.build = 0; // rising tension before a drop
    this.vocal = 0; // confidence that someone is singing
    this.loudness = 0; // long-term level without auto-gain: 0 = -48 dBFS, 1 = full scale

    this._levels = {};
    for (const name of LEVELS) this._levels[name] = new Level();
    this._gain = {}; // per-feature running peaks for auto-gain
    this._specPeak = -60;
    this._t = 0;
    this._audible = false;
    this._kicks = 0; // onsets found during the current frame
    this._snares = 0;
    this._hats = 0;
    this._dropped = false;

    // Rhythm and section state.
    this._kick = new Onset([30, 62, 100, 150]);
    this._body = new Onset([150, 250, 400, 700, 1200]); // where the beat shows when there is no low end
    this._snare = new Onset([2000, 2800, 3800, 5000, 7000, 10000]);
    this._hat = new Onset([7000, 9000, 11500, 14000]);
    this._tempo = new Tempo();
    this._voiceHist = new Float32Array(4); // raw voice level of the last hops, newest first
    this._nonVocal = 0; // how sure we are that nothing is singing (slow to rise, quick to fall)
    this._voxMean = 0;
    this._voxSlow = 0;
    this._voxMove = 0;
    this._crest = 0;
    this._crestWeight = 0;
    this._loud = 0;
    this._lowFast = 0; // low-end power, quick and ~4 s averages
    this._lowSlow = 0;
    this._lowHist = new Float32Array(128); // quick low-end power per hop, ~1 s
    this._lowPos = 0;
    this._audibleFor = 0;
    this._kickGap = 99; // audible seconds since the last kick
    this._kickEvery = 0.5; // typical gap between kicks
    this._dropWatch = 0; // seconds left to confirm a drop after a kick
    this._dropFloor = 0;
    this._lastDrop = 99;
    this._rateFast = 0; // drum hits per second, quick and slow averages
    this._rateSlow = 0;
    this._topFast = 0; // top-end level, likewise
    this._topSlow = 0;

    this._hop = 0; // demo song clock: hops and sixteenth notes done
    this._sixteenth = 0;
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

  // The latest analysis window and its spectrum in dB, for anyone who wants the raw data.
  get wave() {
    const wave = (this._wave ??= new Float32Array(FFT_SIZE));
    if (this.ring) {
      const mask = this.ring.length - 1;
      let p = this.ringPos - this._pending - FFT_SIZE;
      for (let i = 0; i < FFT_SIZE; i++) wave[i] = this.ring[(p++) & mask];
    }
    return wave;
  }

  get freq() {
    const freq = (this._freq ??= new Float32Array(FFT_SIZE / 2).fill(-200));
    if (this._mag) for (let k = 0; k < freq.length; k++) freq[k] = this._mag[k] > 1e-10 ? 20 * Math.log10(this._mag[k]) : -200;
    return freq;
  }

  // ---------------------------------------------------------------- sample sources

  _open(rate) {
    this.ring = new Float32Array(FFT_SIZE * 8);
    this.ringPos = 0;
    this._pending = 0; // samples written but not analysed yet
    this._late = 0; // seconds since the newest samples arrived (native stream)
    this._fft = new RealFFT(FFT_SIZE);
    this._frame = new Float32Array(FFT_SIZE); // windowed samples of the hop being analysed
    this._raw = new Float32Array(FFT_SIZE / 2); // power per bin of this hop
    this._mag = new Float32Array(FFT_SIZE / 2); // smoothed magnitude per bin, and its square
    this._pow = new Float32Array(FFT_SIZE / 2);
    this._win = new Float32Array(FFT_SIZE);
    for (let i = 0; i < FFT_SIZE; i++) {
      const x = (2 * Math.PI * i) / (FFT_SIZE - 1);
      this._win[i] = 0.42 - 0.5 * Math.cos(x) + 0.08 * Math.cos(2 * x); // Blackman, as AnalyserNode
    }
    this._bands = new Int32Array(18);
    this._setRate(rate);
  }

  _startNative() {
    this.source = 'native';
    this.status = 'listening';
    this.lastPcm = performance.now();
    this._starved = false;
    this._open(48000);
    window.machina.onPcm((rate, samples) => this._push(rate, samples));
    this.ready = true;
  }

  // 96 and 192 kHz devices are averaged down to 48 kHz, so the bands and the window keep their
  // width in Hz and in milliseconds.
  _setRate(device) {
    this._device = device;
    this._decimate = device > 128000 ? 4 : device > 64000 ? 2 : 1;
    this._sum = 0;
    this._summed = 0;
    const rate = device / this._decimate;
    this.rate = rate;
    this.binHz = rate / FFT_SIZE;
    this._vizMap = this._buildVizMap();
    // sub, bass, lowMid, mid, high, voice, low and high vowel bands, and the band a voice is judged in
    const edges = [25, 70, 60, 250, 250, 600, 600, 2400, 2400, 9000, 280, 3400, 250, 900, 1400, 3400, 800, 3400];
    for (let i = 0; i < edges.length; i += 2) {
      this._bands[i] = Math.max(1, Math.floor(edges[i] / this.binHz));
      this._bands[i + 1] = Math.min(FFT_SIZE / 2, Math.ceil(edges[i + 1] / this.binHz));
    }
    const dt = HOP / rate;
    this._kick.configure(this.binHz, dt);
    this._body.configure(this.binHz, dt);
    this._snare.configure(this.binHz, dt);
    this._hat.configure(this.binHz, dt);
    this._tempo.reset();
    // Nothing above 15 kHz is used: those bins are neither untangled nor smoothed.
    this._bins = Math.min(FFT_SIZE / 2, Math.ceil(15000 / this.binHz) + 1);
    this._raw.fill(0);
    this._mag.fill(0);
    this._pow.fill(0);
  }

  _push(rate, samples) {
    if (rate !== this._device) this._setRate(rate);
    this._write(samples, 0, samples.length);
    this.lastPcm = performance.now();
    this._starved = false;
    this.status = 'live';
  }

  _write(samples, from, count) {
    const ring = this.ring;
    const mask = ring.length - 1;
    const n = this._decimate;
    let written = 0;
    for (let i = 0; i < count; i++) {
      this._sum += samples ? samples[from + i] : 0;
      if (++this._summed < n) continue;
      ring[this.ringPos] = this._sum / n;
      this.ringPos = (this.ringPos + 1) & mask;
      this._sum = 0;
      this._summed = 0;
      written++;
    }
    // A stalled reader skips ahead rather than analysing samples that were overwritten.
    this._pending = Math.min(this._pending + written, ring.length - FFT_SIZE);
  }

  _feedNative() {
    // WASAPI loopback delivers nothing while nothing plays: feed silence so features decay, and keep
    // it flowing every frame until samples arrive again.
    const now = performance.now();
    const stale = now - this.lastPcm;
    this._late = Math.min(0.02, Math.max(0, stale / 1000));
    if (stale > 80 || this._starved) {
      this._write(null, 0, Math.min(FFT_SIZE * this._decimate, Math.round((stale / 1000) * this._device)));
      this.lastPcm = now;
      this._starved = true;
      this._late = 0;
      if (stale > 3000) this.status = 'listening';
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
      this.analyser.fftSize = BLOCK;
      src.connect(this.analyser); // never to destination: we only listen
      this._open(this.ctx.sampleRate);
      this._block = new Float32Array(BLOCK);
      this._pulled = this.ctx.currentTime;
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

  // The analyser only hands out its latest window: copy what is new since the last frame into the
  // ring the native path fills, so both sources share one analysis.
  _feedBrowser() {
    const elapsed = Math.round((this.ctx.currentTime - this._pulled) * this._device);
    if (elapsed <= 0) return;
    const count = Math.min(BLOCK, elapsed);
    this._pulled = elapsed > BLOCK ? this.ctx.currentTime : this._pulled + count / this._device;
    this.analyser.getFloatTimeDomainData(this._block);
    this._write(this._block, BLOCK - count, count);
  }

  // ---------------------------------------------------------------- analysis

  // Log-spaced bin ranges for the visualizer, 35 Hz → 14 kHz.
  _buildVizMap() {
    const map = new Int32Array(VIZ_BINS * 2);
    const lo = Math.log(35);
    const hi = Math.log(14000);
    for (let i = 0; i < VIZ_BINS; i++) {
      const f0 = Math.exp(lo + ((hi - lo) * i) / VIZ_BINS);
      const f1 = Math.exp(lo + ((hi - lo) * (i + 1)) / VIZ_BINS);
      const a = Math.max(1, Math.floor(f0 / this.binHz));
      map[i * 2] = a;
      map[i * 2 + 1] = Math.max(a + 1, Math.ceil(f1 / this.binHz));
    }
    return map;
  }

  // Mean smoothed power of band `i` (see the edges in _setRate).
  _band(i) {
    const a = this._bands[i * 2];
    const b = this._bands[i * 2 + 1];
    let sum = 0;
    for (let k = a; k < b; k++) sum += this._pow[k];
    return sum / Math.max(1, b - a);
  }

  // Normalize against a slowly decaying running peak so quiet and loud sources both animate.
  _autoGain(key, value, dt, floor, gain = this.sensitivity) {
    const decay = Math.exp(-dt / 6);
    const peak = Math.max(value, (this._gain[key] ?? floor) * decay, floor);
    this._gain[key] = peak;
    return clamp01((value / peak) * gain);
  }

  update(dt) {
    dt = Math.min(dt, 0.1);
    this._t += dt;
    this._kicks = this._snares = this._hats = 0;
    // A level someone wrote from outside (the snapshot views force a few) carries on from there.
    const levels = this._levels;
    for (const name of LEVELS) if (this[name] !== levels[name].out) levels[name].value = this[name];

    let ahead = 0; // seconds from the last hop to this frame
    if (this.demo) {
      ahead = this._demo(dt);
    } else if (!this.ready) {
      this._rest(dt);
      this._fade(dt);
      this.silentFor += dt;
      this.active = false;
    } else {
      if (this.source === 'native') this._feedNative();
      else this._feedBrowser();
      const step = HOP / this.rate;
      while (this._pending >= HOP) {
        this._pending -= HOP;
        this._analyze(step);
      }
      // How far the present is past the last hop: the samples left over, plus the time since the
      // newest ones arrived.
      ahead = this._pending / this.rate + this._late;
      if (this._audible) this._spectrum(dt);
      else this._fade(dt);
      // The beat clock runs on between hops too.
      const tempo = this._tempo;
      const phase = tempo.period ? tempo.phase + ahead / step / tempo.period : tempo.phase;
      this.beatPhase = tempo.period ? phase % 1 : Math.min(1, phase);
      this.bar = (tempo.index + (tempo.period && phase >= 1 ? 1 : 0)) & 3;
      this.bpm = tempo.period ? 60 / (tempo.period * step) : 0;
      this.tempoConfidence = tempo.confidence;
    }
    for (const name of LEVELS) this[name] = levels[name].at(ahead);

    // Onset envelopes run per frame, decay first, so each reads exactly 1 on the frame of its hit.
    this.beat = Math.max(0, this.beat - dt * 4.5);
    this.snare = Math.max(0, this.snare - dt * 5);
    this.hat = Math.max(0, this.hat - dt * 9);
    this.drop = this.drop > 0.02 ? this.drop * Math.exp(-dt / 0.55) : 0;
    if (this._kicks) { this.beat = 1; this.beatCount += this._kicks; }
    if (this._snares) { this.snare = 1; this.snareCount += this._snares; }
    if (this._hats) { this.hat = 1; this.hatCount += this._hats; }
    if (this._dropped) { this.drop = 1; this._dropped = false; }
    return this;
  }

  // One hop: the window that ends `_pending` samples before the newest one.
  _analyze(dt) {
    const ring = this.ring;
    const mask = ring.length - 1;
    const frame = this._frame;
    let p = this.ringPos - this._pending - FFT_SIZE;
    let sq = 0;
    for (let i = 0; i < FFT_SIZE; i++) {
      const s = ring[(p++) & mask];
      sq += s * s;
      frame[i] = s * this._win[i];
    }
    const rms = Math.sqrt(sq / FFT_SIZE);
    this.rms = rms;
    this._fft.power(frame, this._raw, this._bins);
    const keep = SMOOTH_LAG / (SMOOTH_LAG + dt);
    for (let k = 0; k < this._bins; k++) {
      const m = keep * this._mag[k] + (1 - keep) * Math.sqrt(this._raw[k]);
      this._mag[k] = m;
      this._pow[k] = m * m;
    }

    const audible = rms > GATE_RMS;
    this._audible = audible;
    this.silentFor = audible ? 0 : this.silentFor + dt;
    this.active = this.silentFor < 1.5;
    this._audibleFor = audible ? this._audibleFor + dt : 0;
    this._loud = follow(this._loud, audible ? sq / FFT_SIZE : 0, dt, 0.5, 3);
    this.loudness = clamp01(1 + (10 * Math.log10(this._loud + 1e-12)) / 48);
    if (!audible) {
      this._rest(dt);
      this._rhythm(dt, 0);
      return;
    }

    // Perceptual compression (power → ~loudness) before auto-gain.
    const c = compress;
    const sub = this._autoGain('sub', c(this._band(0)), dt, 0.006);
    const bass = this._autoGain('bass', c(this._band(1)), dt, 0.006);
    const lowMid = this._autoGain('lowMid', c(this._band(2)), dt, 0.005);
    const mid = this._autoGain('mid', c(this._band(3)), dt, 0.004);
    const high = this._autoGain('high', c(this._band(4)), dt, 0.003);
    const voice = this._autoGain('voice', c(this._band(5)), dt, 0.004);
    const level = this._autoGain('level', Math.sqrt(rms), dt, 0.03);
    const sibilance = clamp01(high / (mid + 0.05) - 0.6);
    // Vowel color: low-mid heavy reads as "oo/oh", upper-mid heavy as "ee/eh". -1..1.
    const lowVox = c(this._band(6));
    const highVox = c(this._band(7));
    const tone = Math.max(-1, Math.min(1, (highVox - lowVox) / (highVox + lowVox + 1e-6) * 2.2));
    const levels = this._levels;
    levels.sibilance.step(sibilance, dt, 0.02, 0.08);
    levels.tone.step(tone, dt, 0.04, 0.12);
    levels.sub.step(sub, dt, 0.01, 0.12);
    levels.bass.step(bass, dt, 0.015, 0.14);
    levels.lowMid.step(lowMid, dt, 0.02, 0.15);
    levels.mid.step(mid, dt, 0.02, 0.12);
    levels.high.step(high, dt, 0.01, 0.1);
    levels.level.step(level, dt, 0.02, 0.2);
    levels.energy.step(level, dt, 0.6, 2.5);

    this._voicing(dt);

    // Lip sync: gate the voice band, expand it so syllables read as distinct openings,
    // and close a little on sibilants (teeth together on "s"/"t"). The onset term is the rise of
    // the voice over the last 60th of a second, whatever the hop.
    const hist = this._voiceHist;
    hist[3] = hist[2]; hist[2] = hist[1]; hist[1] = hist[0]; hist[0] = voice;
    const back = FRAME / dt;
    const i = Math.min(2, Math.floor(back));
    const before = hist[i] + (hist[i + 1] - hist[i]) * Math.min(1, back - i);
    const onset = Math.max(0, voice - before);
    let jawTarget = clamp01((voice - 0.28) / 0.62);
    jawTarget = Math.pow(jawTarget, 1.35) * (1 - 0.45 * sibilance) + onset * 0.6;
    // Clearly instrumental passages move the mouth a little less (never under 70%); anything that
    // could be a voice gets the full range.
    jawTarget *= 1 - 0.3 * smooth(0.55, 0.9, this._nonVocal);
    levels.voice.step(voice, dt, 0.02, 0.1);
    levels.jaw.step(clamp01(jawTarget), dt, 0.035, 0.085);

    this._rhythm(dt, (sq / FFT_SIZE) * 0.152); // what the whole spectrum sums to under this window
  }

  // How voice-like the band above the bass harmonics is: tonal (a few strong partials, not noise)
  // while it is loud, and moving at the pace of syllables. Drums fail the first test, pads and
  // drones the second; anything else is given the benefit of the doubt.
  _voicing(dt) {
    const a = this._bands[16];
    const b = this._bands[17];
    let sum = 0;
    let peak = 0;
    for (let k = a; k < b; k++) {
      const p = this._pow[k];
      sum += p;
      if (p > peak) peak = p;
    }
    const level = this._autoGain('vox', compress(sum / (b - a)), dt, 0.004, 1);
    const crest = (peak * (b - a)) / (sum + 1e-20);
    const w = 1 - Math.exp(-dt / 0.5);
    this._crest += (crest * level - this._crest) * w;
    this._crestWeight += (level - this._crestWeight) * w;
    const tonal = smooth(4.5, 9, this._crest / (this._crestWeight + 1e-3));

    this._voxSlow += (level - this._voxSlow) * (1 - Math.exp(-dt / 0.1));
    this._voxMean += (level - this._voxMean) * w;
    this._voxMove += (Math.abs(level - this._voxSlow) - this._voxMove) * w;
    const moving = smooth(0.04, 0.09, this._voxMove / (this._voxMean + 0.05));

    const vocal = tonal * moving * smooth(0.2, 0.4, this._voxMean);
    this.vocal = follow(this.vocal, vocal, dt, 0.15, 0.6);
    this._nonVocal = follow(this._nonVocal, 1 - vocal, dt, 1.5, 0.12);
  }

  // Onsets, tempo and sections for one hop. `total` is the spectrum's whole power (0 when silent).
  _rhythm(dt, total) {
    const kick = this._kick;
    const body = this._body;
    const snare = this._snare;
    const hat = this._hat;
    const tempo = this._tempo;
    body.step(this._raw, dt);
    kick.step(this._raw, dt);
    snare.step(this._raw, dt);
    hat.step(this._raw, dt);
    const live = total > 0;

    this._lowFast = follow(this._lowFast, kick.power, dt, 0.02, 0.25);
    this._lowSlow += (kick.power - this._lowSlow) * (1 - Math.exp(-dt / 4));
    this._lowHist[this._lowPos] = this._lowFast;
    this._lowPos = (this._lowPos + 1) & 127;
    if (live) this._kickGap += dt;
    this._lastDrop += dt;

    // Kick: the low end jumps, carries a real share of the mix (not the leak of a snare) and hits
    // about as hard as the other kicks. Once the tempo is known, hits between the beats (bass
    // notes, mostly) have to be harder still.
    let hits = 0;
    let beat = false;
    if (live && kick.hit && kick.power > total * 0.03 && kick.amp[0] * this.sensitivity > 0.25) {
      const off = Math.abs(tempo.phase - Math.round(tempo.phase));
      if (kick.take(0.5 + 0.35 * tempo.confidence * smooth(0.15, 0.35, off))) {
        kick.wait = 0.22;
        beat = true;
        // A kick after a long gap may be a drop: confirmed below once the low end has really jumped.
        if (this._kickGap > Math.max(1, this._kickEvery * 2.5) && this._audibleFor > 1 && this._lastDrop > 4) {
          let floor = 0;
          const span = Math.min(120, Math.round(1 / dt));
          for (let i = 4; i < span; i++) floor = Math.max(floor, this._lowHist[(this._lowPos - 1 - i) & 127]);
          this._dropFloor = floor;
          this._dropWatch = 0.09;
        }
        if (this._kickGap < 2) this._kickEvery += (this._kickGap - this._kickEvery) * 0.25;
        this._kickGap = 0;
      }
    } else if (live && this._kickGap > 1.5 && body.hit && body.amp[0] * this.sensitivity > 0.25 && body.take(0.7)) {
      // Music without a low end (a guitar, a piano, a voice alone) still has a beat: once no kick
      // has landed for a while, its hardest accents in the low mids stand in.
      body.wait = 0.3;
      beat = true;
    }
    if (beat) {
      this._kicks++;
      hits++;
      tempo.kick();
    }
    if (this._dropWatch > 0) {
      this._dropWatch -= dt;
      if (this._lowFast > this._dropFloor * 4 && this._lowFast > this._lowSlow * 2) {
        this._dropWatch = 0;
        this._lastDrop = 0;
        this._dropped = true;
        this.build = 0;
        tempo.downbeat();
      }
    }

    // Snare / clap: a burst of noise right across 2..10 kHz (a sung vowel only lifts its formants)
    // with its weight under 5 kHz (a hat's is above). On top of a kick it must be more than the
    // kick's own click.
    const kicked = kick.wait > 0.17 || kick.flux > kick.thr || kick.prev > kick.prevThr;
    const weight = snare.p1[0] + snare.p1[1] + snare.p1[2];
    if (live && snare.hit && snare.prevWide >= 4 && weight > hat.power * 0.6 && (!kicked || snare.power > kick.top * 0.01) && snare.take(0.45)) {
      snare.wait = 0.1;
      this._snares++;
      hits++;
      tempo.snare();
    }
    // Hat: the top octave alone. A snare lives up there too, so it wins.
    if (live && hat.hit && snare.wait < 0.07 && (!kicked || hat.power > kick.top * 0.003) && hat.take(0.35)) {
      hat.wait = 0.06;
      this._hats++;
      hits++;
    }

    // Tempo follows all three voices, the kick most.
    tempo.step(live ? kick.rise + 0.6 * snare.rise + 0.4 * body.rise + 0.3 * hat.rise : 0, dt, this.active);

    // Build: the drums speed up or the top end swells, most of all while the kick is away.
    const top = snare.amp[0];
    this._rateFast += (hits / dt - this._rateFast) * (1 - Math.exp(-dt / 0.7));
    this._rateSlow += (hits / dt - this._rateSlow) * (1 - Math.exp(-dt / 5));
    this._topFast += (top - this._topFast) * (1 - Math.exp(-dt / 0.8));
    // ...measured against the last few seconds (a song's first second and a half only sets the level)
    this._topSlow += (top - this._topSlow) * (1 - Math.exp(-dt / (this._audibleFor < 1.5 ? 0.8 : 5)));
    const faster = clamp01(this._rateFast / (this._rateSlow + 1) - 1.15);
    const swell = clamp01((this._topFast - this._topSlow) * 5);
    const away = this._lastDrop > 2 ? smooth(1.5, 3, this._kickGap / Math.max(0.3, this._kickEvery)) : 0;
    const build = live ? clamp01(faster * 0.8 + swell * 1.2) * (0.45 + 0.55 * away) : 0;
    this.build = follow(this.build, build, dt, 1.2, 0.5);
  }

  _spectrum(dt) {
    // Auto-gain the visualizer too: lift quiet sources so the loudest bins reach the top.
    const mag = this._mag;
    let loudest = 0;
    for (let k = 1; k < this._bins; k++) if (mag[k] > loudest) loudest = mag[k];
    this._specPeak = Math.max(loudest > 1e-10 ? 20 * Math.log10(loudest) : -200, this._specPeak - dt * 4);
    const lift = Math.min(40, Math.max(0, -22 - this._specPeak));
    for (let i = 0; i < VIZ_BINS; i++) {
      const end = Math.min(mag.length, this._vizMap[i * 2 + 1]);
      let m = 0;
      for (let j = this._vizMap[i * 2]; j < end; j++) if (mag[j] > m) m = mag[j];
      const db = m > 1e-10 ? 20 * Math.log10(m) : -200;
      // dB → 0..1, tilt so highs (naturally quieter) still show up.
      const tilt = (i / VIZ_BINS) * 18;
      let v = clamp01((db + lift + tilt - MIN_DB - 18) / (MAX_DB - MIN_DB - 18));
      v = clamp01(Math.pow(v, 1.6) * 1.25 * this.sensitivity);
      this.spectrum[i] = follow(this.spectrum[i], v, dt, 0.015, 0.16);
      this.peaks[i] = Math.max(this.spectrum[i], this.peaks[i] - dt * 0.5);
    }
  }

  // Silence: every level eases back to rest.
  _rest(dt) {
    const levels = this._levels;
    for (const name of LEVELS) levels[name].step(0, dt, 0.05, 0.12);
    levels.energy.step(0, dt, 0.5, 3);
    this.vocal = follow(this.vocal, 0, dt, 0.15, 0.6);
    this.build = follow(this.build, 0, dt, 1.2, 0.5);
    this._nonVocal = 0;
    this._voiceHist.fill(0);
  }

  _fade(dt) {
    for (let i = 0; i < VIZ_BINS; i++) {
      this.spectrum[i] = follow(this.spectrum[i], 0, dt, 0.05, 0.2);
      this.peaks[i] = Math.max(this.spectrum[i], this.peaks[i] - dt * 0.5);
    }
  }

  // ---------------------------------------------------------------- demo song

  // Synthetic "song with vocals" at 124 BPM, for previews and snapshots: kick on every beat, snare
  // on 2 and 4, hats on the eighths. Every 16 bars it builds for two bars (the snare rolls, and the
  // kick drops out for the second) and then drops; the first drop lands on beat 32, 15.5 s in.
  _demo(dt) {
    // The song steps on the hop grid, like live audio, so it does not depend on the frame rate.
    while ((this._hop + 1) * DEMO_HOP <= this._t + 1e-9) {
      this._hop++;
      this._demoStep(this._hop * DEMO_HOP, DEMO_HOP);
    }
    const t = this._t;
    const pos = (t * DEMO_BPM) / 60;
    const lift = demoLift(pos);
    const kick = demoFill(Math.floor(pos)) ? 0 : Math.exp(-(pos % 1) * 7);
    const syll = Math.max(0, Math.sin(t * 9.3) * 0.6 + Math.sin(t * 5.1 + 1) * 0.5 + 0.2);
    const phrase = Math.sin(t * 0.7) > -0.6 ? 1 : 0.1;

    this.active = true;
    this.silentFor = 0;
    this.bpm = DEMO_BPM;
    this.beatPhase = pos % 1;
    this.bar = Math.floor(pos) & 3;

    for (let i = 0; i < VIZ_BINS; i++) {
      const x = i / VIZ_BINS;
      const shape = Math.exp(-x * 2.2) * (0.55 + kick * 0.45) + 0.25 * Math.exp(-((x - 0.45) ** 2) / 0.02) * syll * phrase
        + 0.3 * lift * Math.exp(-((x - 0.5 - 0.4 * lift) ** 2) / 0.008); // the riser sweeping up
      const n = 0.5 + 0.5 * Math.sin(i * 1.7 + t * 6.0) * Math.sin(i * 0.37 - t * 2.3);
      const v = clamp01(shape * (0.6 + 0.6 * n));
      this.spectrum[i] = follow(this.spectrum[i], v, dt, 0.015, 0.16);
      this.peaks[i] = Math.max(this.spectrum[i], this.peaks[i] - dt * 0.5);
    }
    return Math.max(0, t - this._hop * DEMO_HOP);
  }

  _demoStep(t, dt) {
    const pos = (t * DEMO_BPM) / 60;
    const frac = pos % 1;
    const beat = Math.floor(pos);
    const fill = demoFill(beat);
    const lift = demoLift(pos);
    const after = (beat & 63) >= 32 && (beat & 63) < 40 ? 1 : 0; // two heavier bars after the drop
    const kick = fill ? 0 : Math.exp(-frac * 7);
    const syll = Math.max(0, Math.sin(t * 9.3) * 0.6 + Math.sin(t * 5.1 + 1) * 0.5 + 0.2);
    const phrase = Math.sin(t * 0.7) > -0.6 ? 1 : 0.1;

    // The hits of every sixteenth this hop passed. They are counted here, not by the frame clock, so
    // the frame that reports a kick also shows the low end it brings.
    const to = Math.floor(pos * 4 + 1e-9);
    for (let s = this._sixteenth + 1; s <= to; s++) {
      const sub = s & 3;
      const c = (s >> 2) & 63;
      const quiet = demoFill(s >> 2);
      if (sub === 0 && !quiet) this._kicks++;
      // Snare on 2 and 4; through the build on every beat, then eighths, then sixteenths.
      const every = c >= 30 && c < 32 ? 1 : c >= 28 && c < 30 ? 2 : 4;
      if (sub % every === 0 && ((c >= 24 && c < 32) || ((s >> 2) & 1) === 1)) this._snares++;
      if (quiet || (sub & 1) === 0) this._hats++;
      if (sub === 0 && c === 32) this._dropped = true;
    }
    this._sixteenth = to;

    const levels = this._levels;
    levels.sub.step(kick, dt, 0.01, 0.1);
    levels.bass.step(fill ? 0.12 : 0.3 + kick * 0.7, dt, 0.01, 0.12);
    levels.lowMid.step(0.4 + 0.2 * Math.sin(t * 2), dt, 0.02, 0.1);
    levels.mid.step(0.5 + 0.3 * syll * phrase, dt, 0.02, 0.1);
    levels.high.step(0.35 + 0.3 * Math.max(0, Math.sin(t * 15.5)) + 0.25 * lift, dt, 0.01, 0.08);
    levels.voice.step(syll * phrase, dt, 0.02, 0.1);
    levels.jaw.step(clamp01(syll * phrase * 0.9), dt, 0.035, 0.085);
    levels.sibilance.step(Math.max(0, Math.sin(t * 3.7)) ** 6 * phrase, dt, 0.02, 0.08);
    levels.tone.step(Math.sin(t * 2.3) * 0.8, dt, 0.04, 0.12);
    levels.level.step(0.55 + kick * 0.35 + lift * 0.1, dt, 0.02, 0.2);
    levels.energy.step(0.75 + 0.15 * after, dt, 0.5, 2);
    this.build = follow(this.build, Math.pow(lift, 1.4), dt, 0.1, 0.15);
    this.vocal = follow(this.vocal, phrase > 0.5 ? 0.95 : 0.08, dt, 0.15, 0.6);
    this.loudness = follow(this.loudness, 0.62 + 0.08 * after - (fill ? 0.1 : 0), dt, 0.5, 1.5);
    this.tempoConfidence = follow(this.tempoConfidence, 1, dt, 0.8, 0.8);
  }
}

// Demo arrangement, in beats of a 64-beat (16-bar) loop: beats 24..31 build, 28..31 have no kick.
const demoFill = (beat) => (beat & 63) >= 28 && (beat & 63) < 32;
const demoLift = (pos) => ((pos % 64) >= 24 && (pos % 64) < 32 ? ((pos % 64) - 24) / 8 : 0);

AudioEngine.VIZ_BINS = VIZ_BINS;
