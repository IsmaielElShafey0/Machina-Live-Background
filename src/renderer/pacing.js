// Frame pacing and the resolution budget of the wallpaper loop (src/renderer/main.js). Small pure
// functions, so they can be checked with node; nothing here touches the page.

// Render every n-th display refresh. A time accumulator on a 144 or 165 Hz panel alternates two
// and three refreshes per frame (visible judder); an integer divisor is always even. The result
// runs at the target or a little over it, never more than 25% over: 144 Hz at 60 gives 72 fps,
// 165 Hz at 60 gives 55, 165 Hz at 120 gives 82.5.
export function frameDivisor(hz, target) {
  if (!(hz > 0) || !(target > 0)) return 1;
  let n = Math.max(1, Math.round(hz / target));
  if (hz / n > target * 1.25) n++;
  return n;
}

// Internal render scale of a quality tier: its own scale, lowered further when the canvas has more
// pixels than the tier's budget (a 4K panel on 'high' renders two thirds of its pixels per axis and
// the present pass upsamples), never below a quarter.
export function renderScale(tierScale, budget, pixels) {
  if (!(pixels > 0) || !(budget > 0)) return tierScale;
  return Math.max(0.25, Math.min(tierScale, Math.sqrt(budget / pixels)));
}

// The display's refresh rate from requestAnimationFrame timestamps: the median of 30 intervals,
// re-measured all the time (a laptop drops to 60 Hz on battery, a window moves to another screen).
export class RefreshMeter {
  constructor(hz = 60) {
    this.hz = hz;
    this._gaps = new Float32Array(30);
    this._sorted = new Float32Array(30);
    this._count = 0;
    this._prev = 0;
  }

  // Forget the last timestamp (the loop stopped for a while).
  reset() {
    this._prev = 0;
    this._count = 0;
  }

  sample(now) {
    const gap = this._prev ? now - this._prev : 0;
    this._prev = now;
    // A stall or a resume is not a refresh interval.
    if (gap > 1 && gap < 100) {
      this._gaps[this._count++] = gap;
      if (this._count === this._gaps.length) {
        this._count = 0;
        this._sorted.set(this._gaps);
        this._sorted.sort();
        const hz = 1000 / this._sorted[this._sorted.length >> 1];
        // Hold the estimate against timer noise, so the divisor cannot flip between two values.
        if (Math.abs(hz - this.hz) > this.hz * 0.03) this.hz = hz;
      }
    }
    return this.hz;
  }
}

// Delay before reload attempt `n` (1, 2, ...) after a lost WebGL context: 0.5 s, 2 s, 8 s, 32 s.
export const retryDelay = (n) => 500 * 4 ** Math.max(0, n - 1);
