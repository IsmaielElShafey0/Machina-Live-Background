'use strict';

// Clicks on the desktop, for wallpapers that answer them (a ripple where the click landed). The
// wallpaper sits behind the icons and never gets mouse input, and Machina installs no hooks: the
// mouse button is looked at in the cursor poll and a click counts only when it landed on the
// desktop itself. The Win32 calls are handed in (see desktop.js). No Electron in here.

// The windows the desktop is made of: Progman or a WorkerW at the top, the icon view inside it.
const DESKTOP_ROOTS = new Set(['Progman', 'WorkerW']);
const DESKTOP_PARTS = new Set(['Progman', 'WorkerW', 'SHELLDLL_DefView', 'SysListView32']);

// hit: { cls, rootCls, own } of the window under the pointer (own: one of Machina's, which is what
// is there when the desktop icons are switched off). An app window, the taskbar, a menu: not the
// desktop.
const onDesktop = (hit) => !!hit && DESKTOP_ROOTS.has(hit.rootCls) && (DESKTOP_PARTS.has(hit.cls) || hit.own === true);

// A screen point → the wallpaper's own -1..1 coordinates (x right, y down), or null outside of it.
function toWallpaper(point, rect) {
  if (!point || !rect || !(rect.width > 0) || !(rect.height > 0)) return null;
  const x = ((point.x - rect.x) / rect.width) * 2 - 1;
  const y = ((point.y - rect.y) / rect.height) * 2 - 1;
  if (!(Math.abs(x) <= 1 && Math.abs(y) <= 1)) return null;
  return { x: Math.round(x * 1000) / 1000, y: Math.round(y * 1000) / 1000 };
}

class ClickWatcher {
  // button() → { down, pressed }: the main mouse button is down now / went down since the last
  // look; cursor() → the pointer in physical pixels; hit(point) → the window under it; rect() →
  // the wallpaper in physical pixels (asked only when a click happened).
  constructor({ button, cursor, hit, rect }) {
    this.button = button;
    this.cursor = cursor;
    this.hit = hit;
    this.rect = rect;
    this.wasDown = false;
  }

  // Call it at the poll's pace. → { x, y } on the poll in which the button went down over the
  // desktop, else null. A click shorter than one poll is caught by `pressed`.
  poll() {
    const { down, pressed } = this.button();
    const click = (down || pressed) && !this.wasDown;
    this.wasDown = down;
    if (!click) return null;
    const point = this.cursor();
    return point && onDesktop(this.hit(point)) ? toWallpaper(point, this.rect()) : null;
  }
}

module.exports = { onDesktop, toWallpaper, ClickWatcher };
