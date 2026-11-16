'use strict';

// What to do when the wallpaper page's process dies (or was stopped because it hung). A single
// crash, a driver hiccup, just loads the page again. A page that keeps dying must not be reloaded
// forever: every reload costs a burst of GPU work, and the cause is usually the scene or the
// quality tier in use.
//
// No Electron in here, so scripts/tests can load it.

const MINUTE = 60000;

class CrashGuard {
  // A page that stayed up for `healthy` ms is doing fine, and its next crash counts as the first.
  // Crashes sooner than that after a (re)load form a streak:
  //   delays     wait before each reload, by the length of the streak
  //   safeAfter  streak at which the caller should fall back to something lighter
  //   stopAfter  streak at which reloading stops until someone asks for it
  constructor({ delays = [1500, 5000, 15000], healthy = 5 * MINUTE, safeAfter = 3, stopAfter = 6 } = {}) {
    this.delays = delays;
    this.healthy = healthy;
    this.safeAfter = safeAfter;
    this.stopAfter = stopAfter;
    this.streak = 0;
    this.loadedAt = 0;
    this.stopped = false;
  }

  // The page was (re)loaded.
  loaded(now = Date.now()) {
    this.loadedAt = now;
  }

  // → { action, delay }
  //   'reload'  load the page again after `delay` ms
  //   'safe'    the same, after switching to a safer scene or quality
  //   'stop'    leave it; it keeps crashing
  crashed(now = Date.now()) {
    this.streak = now - this.loadedAt >= this.healthy ? 1 : this.streak + 1;
    if (this.stopped || this.streak >= this.stopAfter) {
      this.stopped = true;
      return { action: 'stop', delay: 0 };
    }
    const delay = this.delays[Math.min(this.streak, this.delays.length) - 1];
    return { action: this.streak >= this.safeAfter ? 'safe' : 'reload', delay };
  }

  // Someone asked for a reload, or chose another wallpaper: a clean slate.
  reset() {
    this.streak = 0;
    this.stopped = false;
  }
}

module.exports = { CrashGuard };
