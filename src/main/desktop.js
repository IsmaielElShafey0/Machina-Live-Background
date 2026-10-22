'use strict';

// Win32 plumbing for living behind the desktop icons.
//
// Two shell layouts exist:
//  * Windows 11 24H2+ ("raised desktop"): Progman has WS_EX_NOREDIRECTIONBITMAP and owns both
//    SHELLDLL_DefView (icons) and a WorkerW (static wallpaper) as children. The wallpaper window
//    becomes a layered WS_CHILD of Progman, z-ordered between DefView and WorkerW.
//  * Older builds: message 0x052C spawns a top-level WorkerW behind the icon host; we parent to it.

const koffi = require('koffi');

const user32 = koffi.load('user32.dll');
const dwmapi = koffi.load('dwmapi.dll');

const RECT = koffi.struct('MACHINA_RECT', { left: 'long', top: 'long', right: 'long', bottom: 'long' });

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
const GetForegroundWindow = user32.func('intptr_t __stdcall GetForegroundWindow()');
const GetAncestor = user32.func('intptr_t __stdcall GetAncestor(intptr_t hwnd, uint32 flags)');
const GetWindowRect = user32.func('bool __stdcall GetWindowRect(intptr_t hwnd, _Out_ MACHINA_RECT *rect)');
const GetClassNameW = user32.func('int __stdcall GetClassNameW(intptr_t hwnd, _Out_ uint16_t *buf, int max)');
const GetWindowThreadProcessId = user32.func('uint32 __stdcall GetWindowThreadProcessId(intptr_t hwnd, _Out_ uint32 *pid)');
const GetSystemMetrics = user32.func('int __stdcall GetSystemMetrics(int index)');
const SystemParametersInfoW = user32.func('bool __stdcall SystemParametersInfoW(uint32 action, uint32 param, void *pv, uint32 flags)');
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
const SPI_GETDESKWALLPAPER = 0x73;
const SPI_SETDESKWALLPAPER = 0x14;
const SPIF_UPDATEINIFILE = 0x1;
const DWMWA_CLOAKED = 14;
const GA_ROOT = 2;

const SHELL_CLASSES = new Set([
  'Progman', 'WorkerW', 'Shell_TrayWnd', 'Shell_SecondaryTrayWnd', 'SHELLDLL_DefView',
  'Windows.UI.Core.CoreWindow', 'XamlExplorerHostIslandWindow', 'TopLevelWindowForOverflowXamlIsland',
]);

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

function locateShell() {
  const progman = Number(FindWindowW('Progman', null));
  if (!progman) return null;
  spawnWorkerW(progman);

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

// True when the foreground app is maximized or fullscreen on the given monitor (physical pixels),
// i.e. the wallpaper is hidden and rendering can stop.
function isMonitorCovered(phys) {
  const fg = Number(GetAncestor(GetForegroundWindow(), GA_ROOT));
  if (!fg || !IsWindowVisible(fg) || IsIconic(fg)) return false;
  const pid = [0];
  GetWindowThreadProcessId(fg, pid);
  if (pid[0] === process.pid) return false;
  if (SHELL_CLASSES.has(className(fg))) return false;
  const cloaked = [0];
  if (DwmGetWindowAttribute(fg, DWMWA_CLOAKED, cloaked, 4) === 0 && cloaked[0]) return false;

  const r = rectOf(fg);
  if (!r) return false;
  const cx = (r.left + r.right) / 2;
  const cy = (r.top + r.bottom) / 2;
  const onMonitor = cx >= phys.x && cx < phys.x + phys.width && cy >= phys.y && cy < phys.y + phys.height;
  if (!onMonitor) return false;
  if (IsZoomed(fg)) return true;
  return r.left <= phys.x && r.top <= phys.y &&
    r.right >= phys.x + phys.width && r.bottom >= phys.y + phys.height;
}

// Legacy shells cache the last frame in WorkerW; re-applying the wallpaper repaints it.
function refreshWallpaper() {
  const buf = Buffer.alloc(520 * 2);
  if (!SystemParametersInfoW(SPI_GETDESKWALLPAPER, 520, buf, 0)) return;
  const current = buf.toString('utf16le').split('\0')[0];
  SystemParametersInfoW(SPI_SETDESKWALLPAPER, 0, Buffer.from(current + '\0', 'utf16le'), SPIF_UPDATEINIFILE);
}

module.exports = { attach, restack, place, isAttached, describe, isMonitorCovered, refreshWallpaper };
