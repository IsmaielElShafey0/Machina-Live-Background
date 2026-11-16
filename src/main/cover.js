'use strict';

// Is the desktop hidden behind another window? The decision for one window, without any Win32 calls,
// so scripts/tests can run it against made-up window lists. desktop.js walks the real z-order.

const WS_EX_TRANSPARENT = 0x00000020;
const WS_EX_TOOLWINDOW = 0x00000080;
const WS_EX_LAYERED = 0x00080000;
const WS_EX_NOACTIVATE = 0x08000000;

// Shell surfaces that span the screen without hiding the desktop for the user (taskbar hosts, the
// Start and search panes, XAML islands).
const SHELL_CLASSES = new Set([
  'Shell_TrayWnd', 'Shell_SecondaryTrayWnd', 'SHELLDLL_DefView', 'WorkerW',
  'Windows.UI.Core.CoreWindow', 'XamlExplorerHostIslandWindow', 'TopLevelWindowForOverflowXamlIsland',
]);

// Click-through or invisible layers (GPU overlays, screen dimmers, capture frames) sit on top of
// everything without hiding anything.
function isOverlay(w) {
  if (w.ex & WS_EX_TRANSPARENT) return true;
  if (!(w.ex & WS_EX_LAYERED)) return false;
  if (w.alpha === 0) return true;
  return !w.zoomed && (w.ex & (WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW)) !== 0;
}

// One visible top-level window against one monitor (physical pixels):
//   'desktop'  the walk reached the desktop itself: nothing above it covered the monitor
//   'covers'   this window hides the monitor's desktop
//   'pass'     keep walking
// `w` may compute its fields lazily (getters); the cheap ones are read first, and most windows are
// ruled out by their rectangle alone.
function judge(w, mon) {
  // Win+D raises the desktop above windows that still count as maximized, so the desktop ends the walk.
  if (w.desktop) return 'desktop';
  if (w.iconic) return 'pass';
  const r = w.rect;
  if (!r) return 'pass';
  const fills = r.left <= mon.x && r.top <= mon.y && r.right >= mon.x + mon.width && r.bottom >= mon.y + mon.height;
  if (!fills) {
    // A maximized window overhangs its monitor by the frame width, so it is matched by its centre.
    const cx = (r.left + r.right) / 2;
    const cy = (r.top + r.bottom) / 2;
    const here = cx >= mon.x && cx < mon.x + mon.width && cy >= mon.y && cy < mon.y + mon.height;
    if (!here || !w.zoomed) return 'pass';
  }
  if (w.own || w.cloaked || SHELL_CLASSES.has(w.cls) || isOverlay(w)) return 'pass';
  return 'covers';
}

// windows: top-level windows from the top of the z-order down (visible ones only).
function isCovered(windows, mon) {
  for (const w of windows) {
    const verdict = judge(w, mon);
    if (verdict === 'covers') return true;
    if (verdict === 'desktop') return false;
  }
  return false;
}

// Where the wallpaper window should be (physical pixels) against where it is. Explorer and DPI
// rounding may leave it a pixel or two off, which is not worth a move.
function rectMatches(rect, phys, slack = 2) {
  return !!rect
    && Math.abs(rect.left - phys.x) <= slack && Math.abs(rect.top - phys.y) <= slack
    && Math.abs(rect.right - (phys.x + phys.width)) <= slack && Math.abs(rect.bottom - (phys.y + phys.height)) <= slack;
}

module.exports = { judge, isCovered, isOverlay, rectMatches, SHELL_CLASSES };
