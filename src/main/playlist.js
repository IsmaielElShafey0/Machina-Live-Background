'use strict';

// Which wallpaper comes next (Next, Previous, Random, the rotation), and when the rotation is due.
// No Electron in here.

const MEMORY = 50; // how far back "Previous" can go

class Playlist {
  // left: what has not played yet in the current round of the shuffle (settings.rotateBag), so a
  // round goes on after a restart.
  constructor({ random = Math.random, left = [] } = {}) {
    this.random = random;
    this.left = [...left];
    this.history = [];
  }

  // The wallpaper changed from `from` to `to`. back: it was a step backwards ("Previous"), which
  // is not remembered as something to go back to.
  moved(from, to, back = false) {
    if (!back && from && from !== to) {
      this.history.push(from);
      if (this.history.length > MEMORY) this.history.shift();
    }
    this.left = this.left.filter((id) => id !== to);
  }

  // The wallpaper to show after `current`, or null when there is no other one to go to.
  //   dir       +1 next, -1 previous, 'random'
  //   pool      the ids the playlist draws from (all wallpapers, or the favourites), in menu order
  //   playable  every id that can be shown now: "Previous" may go back to one outside the pool
  //   order     'shuffle' | 'sequence': what +1 means
  // → { id, back }; back: true when it was a step backwards (not to be remembered as history).
  pick(dir, { pool, playable = pool, current, order = 'shuffle' }) {
    if (dir === -1) {
      while (this.history.length) {
        const id = this.history.pop();
        if (id !== current && playable.includes(id)) return { id, back: true };
      }
      const id = this._neighbour(pool, current, -1);
      return id ? { id, back: true } : null;
    }
    const id = dir === 'random' || order === 'shuffle' ? this._draw(pool, current) : this._neighbour(pool, current, 1);
    return id ? { id, back: false } : null;
  }

  // Shuffle without repeats: every wallpaper of the pool plays once before any plays again, and
  // the one showing never follows itself (it counts as the first of a new round).
  _draw(pool, current) {
    this.left = this.left.filter((id) => id !== current && pool.includes(id));
    if (!this.left.length) this.left = pool.filter((id) => id !== current);
    if (!this.left.length) return null;
    const [id] = this.left.splice(Math.min(this.left.length - 1, Math.floor(this.random() * this.left.length)), 1);
    return id;
  }

  _neighbour(pool, current, step) {
    const others = pool.filter((id) => id !== current);
    if (!others.length) return null;
    const at = pool.indexOf(current);
    // A wallpaper outside the pool is showing: start at the pool's first (or last, going back).
    if (at < 0) return step > 0 ? pool[0] : pool[pool.length - 1];
    return pool[(at + step + pool.length) % pool.length];
  }
}

// Counts the seconds a wallpaper has been watched. Driven by the app's once-a-second tick, so time
// spent paused, covered or asleep does not count and a PC waking up does not skip ahead.
class RotationClock {
  constructor() {
    this.elapsed = 0;
  }

  // A wallpaper was just picked: it gets its full time.
  reset() {
    this.elapsed = 0;
  }

  // → true when `seconds` of watching have passed: time for the next wallpaper.
  tick(seconds, watching, dt = 1) {
    if (!watching || !(seconds > 0)) return false;
    this.elapsed += dt;
    if (this.elapsed < seconds) return false;
    this.elapsed = 0;
    return true;
  }

  remaining(seconds) {
    return Math.max(0, Math.round(seconds - this.elapsed));
  }
}

module.exports = { Playlist, RotationClock };
