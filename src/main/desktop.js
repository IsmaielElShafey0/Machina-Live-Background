'use strict';

// Win32 plumbing for living behind the desktop icons.
//
// Two shell layouts exist:
//  * Windows 11 24H2+ ("raised desktop"): Progman has WS_EX_NOREDIRECTIONBITMAP and owns both
//    SHELLDLL_DefView (icons) and a WorkerW (static wallpaper) as children. The wallpaper window
//    becomes a layered WS_CHILD of Progman, z-ordered between DefView and WorkerW.
//  * Older builds: message 0x052C spawns a top-level WorkerW behind the icon host; we parent to it.

const koffi = require('koffi');
const cover = require('./cover');

const user32 = koffi.load('user32.dll');
const dwmapi = koffi.load('dwmapi.dll');

const RECT = koffi.struct('MACHINA_RECT', { left: 'long', top: 'long', right: 'long', bottom: 'long' });
const POINT = koffi.struct('MACHINA_POINT', { x: 'long', y: 'long' });

const FindWindowW = user32.func('intptr_t __stdcall FindWindowW(str16 cls, str16 name)');
const FindWindowExW = user32.func('intptr_t __stdcall FindWindowExW(intptr_t parent, intptr_t after, str16 cls, str16 name)');
const SendMessageTimeoutW = user32.func('intptr_t __stdcall SendMessageTimeoutW(intptr_t hwnd, uint32 msg, uintptr_t wp, intptr_t lp, uint32 flags, uint32 timeout, _Out_ uintptr_t *result)');
const SetParent = user32.func('intptr_t __stdcall SetParent(intptr_t child, intptr_t parent)');
const GetParent = user32.func('intptr_t __stdcall GetParent(intptr_t hwnd)');
const SetWindowPos = user32.func('bool __stdcall SetWindowPos(intptr_t hwnd, intptr_t after, int x, int y, int cx, int cy, uint32 flags)');
const GetWindowLongPtrW = user32.func('intptr_t __stdcall GetWindowLongPtrW(intptr_t hwnd, int index)');
const SetWindowLongPtrW = user32.func('intptr_t __stdcall SetWindowLongPtrW(intptr_t hwnd, int index, intptr_t value)');
const SetLayeredWindowAttributes = user32.func('bool __stdcall SetLayeredWindowAttributes(intptr_t hwnd, uint32 key, uint8 alpha, uint32 flags)');
const ShowWindow = user32.func('bool __stdcall ShowWindow(intptr_t hwnd, int cmd)');
const IsWindow = user32.func('bool __stdcall IsWindow(intptr_t hwnd)');
const IsWindowVisible = user32.func('bool __stdcall IsWindowVisible(intptr_t hwnd)');
const IsZoomed = user32.func('bool __stdcall IsZoomed(intptr_t hwnd)');
const IsIconic = user32.func('bool __stdcall IsIconic(intptr_t hwnd)');
const GetTopWindow = user32.func('intptr_t __stdcall GetTopWindow(intptr_t hwnd)');
const GetWindow = user32.func('intptr_t __stdcall GetWindow(intptr_t hwnd, uint32 cmd)');
const GetLayeredWindowAttributes = user32.func('bool __stdcall GetLayeredWindowAttributes(intptr_t hwnd, _Out_ uint32 *key, _Out_ uint8 *alpha, _Out_ uint32 *flags)');
const GetWindowRect = user32.func('bool __stdcall GetWindowRect(intptr_t hwnd, _Out_ MACHINA_RECT *rect)');
const GetClassNameW = user32.func('int __stdcall GetClassNameW(intptr_t hwnd, _Out_ uint16_t *buf, int max)');
const GetWindowThreadProcessId = user32.func('uint32 __stdcall GetWindowThreadProcessId(intptr_t hwnd, _Out_ uint32 *pid)');
const GetSystemMetrics = user32.func('int __stdcall GetSystemMetrics(int index)');
const SystemParametersInfoW = user32.func('bool __stdcall SystemParametersInfoW(uint32 action, uint32 param, void *pv, uint32 flags)');
const GetAsyncKeyState = user32.func('short __stdcall GetAsyncKeyState(int key)');
const GetCursorPos = user32.func('bool __stdcall GetCursorPos(_Out_ MACHINA_POINT *point)');
const WindowFromPoint = user32.func('intptr_t __stdcall WindowFromPoint(MACHINA_POINT point)');
const GetAncestor = user32.func('intptr_t __stdcall GetAncestor(intptr_t hwnd, uint32 flags)');
const DwmGetWindowAttribute = dwmapi.func('int32 __stdcall DwmGetWindowAttribute(intptr_t hwnd, uint32 attr, _Out_ uint32 *value, uint32 size)');

const GWL_STYLE = -16;
const GWL_EXSTYLE = -20;
const WS_CHILD = 0x40000000;
const WS_POPUP = 0x80000000;
const WS_CAPTION = 0x00c00000;
const WS_THICKFRAME = 0x00040000;
const WS_SYSMENU = 0x00080000;
const WS_EX_LAYERED = 0x00080000;
const WS_EX_NOREDIRECTIONBITMAP = 0x00200000;
const WS_EX_APPWINDOW = 0x00040000;
const WS_EX_TOOLWINDOW = 0x00000080;
const WS_EX_NOACTIVATE = 0x08000000;
const LWA_ALPHA = 0x2;
const SWP_NOSIZE = 0x1;
const SWP_NOMOVE = 0x2;
const SWP_NOZORDER = 0x4;
const SWP_NOACTIVATE = 0x10;
const SWP_FRAMECHANGED = 0x20;
const SWP_SHOWWINDOW = 0x40;
const HWND_BOTTOM = 1;
const SM_XVIRTUALSCREEN = 76;
const SM_YVIRTUALSCREEN = 77;
const SM_SWAPBUTTON = 23;
const VK_LBUTTON = 1;
const VK_RBUTTON = 2;
const GA_ROOT = 2;
const SPI_GETDESKWALLPAPER = 0x73;
const SPI_SETDESKWALLPAPER = 0x14;
const SPIF_UPDATEINIFILE = 0x1;
const DWMWA_CLOAKED = 14;
const GW_HWNDNEXT = 2;
// More windows than any desktop has; the z-order can change under a walk, and a walk must end.
const MAX_WALK = 4000;

const hwndOf = (win) => Number(win.getNativeWindowHandle().readBigUInt64LE(0));

function className(hwnd) {
  const buf = new Uint16Array(256);
  const n = GetClassNameW(hwnd, buf, 256);
  return String.fromCharCode(...buf.subarray(0, n));
}

function rectOf(hwnd) {
  const r = {};
  return GetWindowRect(hwnd, r) ? r : null;
}

function hasExStyle(hwnd, flag) {
  return (Number(GetWindowLongPtrW(hwnd, GWL_EXSTYLE)) & flag) !== 0;
}

function spawnWorkerW(progman) {
  const out = [0];
  // Undocumented: asks Explorer to split wallpaper rendering into a separate WorkerW.
  SendMessageTimeoutW(progman, 0x052c, 0xd, 0x1, 0, 1000, out);
  SendMessageTimeoutW(progman, 0x052c, 0, 0, 0, 1000, out);
}

// spawn: false only looks (the watchdog asks every second and must not message Explorer each time).
function locateShell({ spawn = true } = {}) {
  const progman = Number(FindWindowW('Progman', null));
  if (!progman) return null;
  if (spawn) spawnWorkerW(progman);

  if (hasExStyle(progman, WS_EX_NOREDIRECTIONBITMAP)) {
    const defView = Number(FindWindowExW(progman, 0, 'SHELLDLL_DefView', null));
    const workerW = Number(FindWindowExW(progman, 0, 'WorkerW', null));
    if (defView) return { mode: 'raised', progman, defView, workerW, parent: progman };
  }

  let workerW = 0;
  let top = 0;
  while ((top = Number(FindWindowExW(0, top, 'WorkerW', null)))) {
    if (FindWindowExW(top, 0, 'SHELLDLL_DefView', null)) {
      workerW = Number(FindWindowExW(0, top, 'WorkerW', null));
      break;
    }
  }
  if (!workerW) workerW = Number(FindWindowExW(0, progman, 'WorkerW', null));
  return { mode: 'legacy', progman, defView: 0, workerW, parent: workerW || progman };
}

// Parent the Electron window into the desktop. Returns the shell description, or null on failure.
function attach(win) {
  const hwnd = hwndOf(win);
  const shell = locateShell();
  if (!shell) return null;

  if (shell.mode === 'raised') {
    let style = Number(GetWindowLongPtrW(hwnd, GWL_STYLE));
    style = (style | WS_CHILD) & ~(WS_POPUP | WS_CAPTION | WS_THICKFRAME | WS_SYSMENU);
    SetWindowLongPtrW(hwnd, GWL_STYLE, style >>> 0);
    let ex = Number(GetWindowLongPtrW(hwnd, GWL_EXSTYLE));
    ex = (ex | WS_EX_LAYERED | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE) & ~WS_EX_APPWINDOW;
    SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex >>> 0);
    SetLayeredWindowAttributes(hwnd, 0, 255, LWA_ALPHA);
  }

  SetParent(hwnd, shell.parent);
  if (Number(GetParent(hwnd)) !== shell.parent) return null;

  restack(win, shell);
  return shell;
}

// Keep the wallpaper directly beneath the icon layer and the stock wallpaper beneath us.
function restack(win, shell) {
  const hwnd = hwndOf(win);
  if (shell.mode !== 'raised') return;
  SetWindowPos(hwnd, shell.defView, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
  if (shell.workerW && IsWindow(shell.workerW)) {
    SetWindowPos(shell.workerW, HWND_BOTTOM, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
  }
}

// Place the window over a monitor given in physical (screen) pixels. Child coordinates are relative
// to the parent's client origin, which for Progman/WorkerW is the virtual-screen origin.
function place(win, shell, phys) {
  const hwnd = hwndOf(win);
  const origin = rectOf(shell.parent) || {
    left: GetSystemMetrics(SM_XVIRTUALSCREEN),
    top: GetSystemMetrics(SM_YVIRTUALSCREEN),
  };
  SetWindowPos(hwnd, 0, phys.x - origin.left, phys.y - origin.top, phys.width, phys.height,
    SWP_NOZORDER | SWP_NOACTIVATE | SWP_SHOWWINDOW | SWP_FRAMECHANGED);
  ShowWindow(hwnd, 4 /* SW_SHOWNOACTIVATE */);
}

function isAttached(win, shell) {
  if (!shell || win.isDestroyed()) return false;
  const hwnd = hwndOf(win);
  return IsWindow(shell.parent) && Number(GetParent(hwnd)) === shell.parent && IsWindowVisible(hwnd);
}

function describe(win) {
  const hwnd = hwndOf(win);
  const parent = Number(GetParent(hwnd));
  return {
    hwnd,
    parent,
    parentClass: parent ? className(parent) : null,
    rect: rectOf(hwnd),
    visible: IsWindowVisible(hwnd),
    style: (Number(GetWindowLongPtrW(hwnd, GWL_STYLE)) >>> 0).toString(16),
    exStyle: (Number(GetWindowLongPtrW(hwnd, GWL_EXSTYLE)) >>> 0).toString(16),
  };
}

// The parent's children from the top of their z-order down.
function childOrder(parent) {
  const order = [];
  for (let h = Number(GetTopWindow(parent)); h && order.length < MAX_WALK; h = Number(GetWindow(h, GW_HWNDNEXT))) order.push(h);
  return order;
}

// Raised layout: icons above the wallpaper, the stock wallpaper below it. Another wallpaper app may
// sit in between, so only a wrong order counts, not a missing neighbour.
function isStacked(hwnd, shell) {
  if (shell.mode !== 'raised') return true;
  const order = childOrder(shell.parent);
  const at = order.indexOf(hwnd);
  const icons = order.indexOf(shell.defView);
  const stock = shell.workerW ? order.indexOf(shell.workerW) : -1;
  return at >= 0 && icons >= 0 && icons < at && (stock < 0 || at < stock);
}

// What the once-a-second watchdog needs to know about an embedded wallpaper:
//   'attach'  Explorer rebuilt its desktop windows (restart, the desktop raised after sign-in) or the
//             window lost its parent: embed again
//   'place'   right parent, wrong rectangle or z-order (a display change Explorer applied late)
//   'ok'
function check(win, shell, phys) {
  if (!isAttached(win, shell)) return 'attach';
  const now = locateShell({ spawn: false });
  // No Progman: Explorer is between two desktops, and there is nothing to attach to yet.
  if (!now) return 'ok';
  if (now.progman !== shell.progman || now.mode !== shell.mode) return 'attach';
  if (shell.mode === 'raised') {
    if (now.defView !== shell.defView) return 'attach';
    // Explorer may replace the stock wallpaper layer on its own; restack() needs the current one.
    shell.workerW = now.workerW;
  }
  const hwnd = hwndOf(win);
  return cover.rectMatches(rectOf(hwnd), phys) && isStacked(hwnd, shell) ? 'ok' : 'place';
}

// One top-level window for cover.judge(). Every field costs a system call, so each is read on first
// use only: most windows are ruled out by their class and rectangle.
function topWindow(hwnd) {
  const memo = new Map();
  const once = (key, read) => {
    if (!memo.has(key)) memo.set(key, read());
    return memo.get(key);
  };
  return {
    hwnd,
    get cls() { return once('cls', () => className(hwnd)); },
    get desktop() {
      return once('desktop', () => this.cls === 'Progman'
        || (this.cls === 'WorkerW' && Number(FindWindowExW(hwnd, 0, 'SHELLDLL_DefView', null)) !== 0));
    },
    get iconic() { return once('iconic', () => IsIconic(hwnd)); },
    get zoomed() { return once('zoomed', () => IsZoomed(hwnd)); },
    get rect() { return once('rect', () => rectOf(hwnd)); },
    get own() {
      return once('own', () => {
        const pid = [0];
        GetWindowThreadProcessId(hwnd, pid);
        return pid[0] === process.pid;
      });
    },
    get cloaked() {
      return once('cloaked', () => {
        const cloaked = [0];
        return DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, cloaked, 4) === 0 && cloaked[0] !== 0;
      });
    },
    get ex() { return once('ex', () => Number(GetWindowLongPtrW(hwnd, GWL_EXSTYLE)) >>> 0); },
    get alpha() {
      return once('alpha', () => {
        const key = [0], alpha = [0], flags = [0];
        return GetLayeredWindowAttributes(hwnd, key, alpha, flags) && (flags[0] & LWA_ALPHA) ? alpha[0] : null;
      });
    },
  };
}

// Top-level windows from the top of the z-order down: the visible ones, or all of them (hidden: true).
function* topWindows({ hidden = false } = {}) {
  let seen = 0;
  for (let h = Number(GetTopWindow(0)); h && seen++ < MAX_WALK; h = Number(GetWindow(h, GW_HWNDNEXT))) {
    if (hidden || IsWindowVisible(h)) yield topWindow(h);
  }
}

// True when a maximized or fullscreen window hides the desktop of the given monitor (physical
// pixels), whichever window or monitor has the focus: the wallpaper is unseen and rendering can stop.
function isMonitorCovered(phys) {
  return cover.isCovered(topWindows(), phys);
}

// The main mouse button (the right one for people who swapped them), read without a hook: `down`
// now, `pressed` at some moment since the last look (a click shorter than the time between two).
function mouseButton() {
  const state = GetAsyncKeyState(GetSystemMetrics(SM_SWAPBUTTON) ? VK_RBUTTON : VK_LBUTTON);
  return { down: (state & 0x8000) !== 0, pressed: (state & 1) !== 0 };
}

// The pointer in physical pixels, the unit window rectangles use; null while Windows won't say
// (the secure desktop is up).
function cursor() {
  const point = {};
  return GetCursorPos(point) ? point : null;
}

// The window under a point, for clicks.onDesktop(): its class, the class of the top-level window
// it belongs to, and whether it is one of Machina's.
function windowAt(point) {
  const hwnd = Number(WindowFromPoint(point));
  if (!hwnd) return null;
  const root = Number(GetAncestor(hwnd, GA_ROOT)) || hwnd;
  const pid = [0];
  GetWindowThreadProcessId(hwnd, pid);
  return { cls: className(hwnd), rootCls: root === hwnd ? className(hwnd) : className(root), own: pid[0] === process.pid };
}

// Legacy shells cache the last frame in WorkerW; re-applying the wallpaper repaints it.
function refreshWallpaper() {
  const buf = Buffer.alloc(520 * 2);
  if (!SystemParametersInfoW(SPI_GETDESKWALLPAPER, 520, buf, 0)) return;
  const current = buf.toString('utf16le').split('\0')[0];
  SystemParametersInfoW(SPI_SETDESKWALLPAPER, 0, Buffer.from(current + '\0', 'utf16le'), SPIF_UPDATEINIFILE);
}

module.exports = { attach, restack, place, isAttached, check, describe, isMonitorCovered, topWindows, refreshWallpaper, mouseButton, cursor, windowAt };
