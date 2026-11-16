#!/usr/bin/env node
// Runs Machina for real behind the desktop icons, for a few seconds and with a profile of its own,
// to check what only an embedded wallpaper shows: attaching to the desktop, staying in place,
// being put back after something moved it, noticing a maximized window, the diagnostics report,
// and leaving nothing behind on quit.
//
//   node scripts/tests/embedded-run.js --profile=<folder>
//
// --profile: the folder for this run's settings, logs and single-instance lock (MACHINA_USER_DATA);
//            use the one scripts/tests/window-run.js made, or a new one.
// The run always ends with `--quit`. Do not use it while another Machina is on the desktop: two
// wallpapers would sit in the same place.
'use strict';

const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const koffi = require('koffi');

const ROOT = path.join(__dirname, '..', '..');
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const profile = path.resolve((process.argv.slice(2).find((a) => a.startsWith('--profile=')) || '').slice(10) || '.');
if (!process.argv.slice(2).some((a) => a.startsWith('--profile='))) {
  console.log('usage: node scripts/tests/embedded-run.js --profile=<folder>');
  process.exit(2);
}

const user32 = koffi.load('user32.dll');
const RECT = koffi.struct('TEST_RECT', { left: 'long', top: 'long', right: 'long', bottom: 'long' });
const FindWindowW = user32.func('intptr_t __stdcall FindWindowW(str16 cls, str16 name)');
const FindWindowExW = user32.func('intptr_t __stdcall FindWindowExW(intptr_t parent, intptr_t after, str16 cls, str16 name)');
const GetWindowThreadProcessId = user32.func('uint32 __stdcall GetWindowThreadProcessId(intptr_t hwnd, _Out_ uint32 *pid)');
const GetWindowRect = user32.func('bool __stdcall GetWindowRect(intptr_t hwnd, _Out_ TEST_RECT *rect)');
const SetWindowPos = user32.func('bool __stdcall SetWindowPos(intptr_t hwnd, intptr_t after, int x, int y, int cx, int cy, uint32 flags)');
const GetWindow = user32.func('intptr_t __stdcall GetWindow(intptr_t hwnd, uint32 cmd)');
const GetClassNameW = user32.func('int __stdcall GetClassNameW(intptr_t hwnd, _Out_ uint16_t *buf, int max)');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let failed = 0;
const check = (ok, what) => {
  if (!ok) failed++;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`);
};
const className = (h) => {
  const buf = new Uint16Array(256);
  return String.fromCharCode(...buf.subarray(0, GetClassNameW(h, buf, 256)));
};
const rectOf = (h) => {
  const r = {};
  return GetWindowRect(h, r) ? r : null;
};

// The desktop's child windows, top of the z-order first, with the process that owns each.
function desktopChildren() {
  const progman = Number(FindWindowW('Progman', null));
  const out = [];
  for (let h = Number(FindWindowExW(progman, 0, null, null)); h && out.length < 50; h = Number(GetWindow(h, 2))) {
    const pid = [0];
    GetWindowThreadProcessId(h, pid);
    out.push({ hwnd: h, cls: className(h), pid: pid[0] });
  }
  return out;
}

const env = { ...process.env, MACHINA_USER_DATA: profile };
const second = (...flags) => spawnSync(ELECTRON, [ROOT, ...flags], { env, timeout: 20000, cwd: profile }).status;

(async () => {
  fs.mkdirSync(profile, { recursive: true });
  const before = desktopChildren().map((c) => c.cls);
  const child = spawn(ELECTRON, [ROOT, '--demo', '--autostart'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  let exited = null;
  child.stdout.on('data', (d) => { output += d; });
  child.stderr.on('data', (d) => { output += d; });
  child.on('exit', (code) => { exited = code; });
  const seen = async (text, timeout = 20000) => {
    const until = Date.now() + timeout;
    while (Date.now() < until && exited === null) {
      if (output.includes(text)) return true;
      await sleep(100);
    }
    return output.includes(text);
  };

  try {
    check(await seen('[machina] attached:'), `attached to the desktop (${(/attached: (\w+)/.exec(output) || [])[1]} layout)`);
    await sleep(4000);
    const mine = desktopChildren().find((c) => c.pid === child.pid);
    check(!!mine, `the wallpaper window is a child of the desktop (${desktopChildren().map((c) => c.cls).join(' > ')})`);
    check(!/out of place|desktop layer changed/.test(output), 'four checks by the watchdog found it attached, in place and under the icons');

    if (mine) {
      const order = desktopChildren();
      const icons = order.findIndex((c) => c.cls === 'SHELLDLL_DefView');
      const at = order.findIndex((c) => c.hwnd === mine.hwnd);
      if (icons >= 0) check(icons < at, 'it sits below the icon layer');

      // Something moves the wallpaper (a display change Explorer applies late does the same).
      const home = rectOf(mine.hwnd);
      SetWindowPos(mine.hwnd, 0, 300, 200, 640, 360, 0x4 | 0x10); // no z-order change, no activation
      const moved = rectOf(mine.hwnd);
      check(moved.right - moved.left !== home.right - home.left, `moved it away (${moved.right - moved.left}x${moved.bottom - moved.top})`);
      check(await seen('the wallpaper was out of place, moving it back', 5000), 'the watchdog notices within a second or two');
      await sleep(300);
      const back = rectOf(mine.hwnd);
      check(JSON.stringify(back) === JSON.stringify(home), `and puts it back (${back.right - back.left}x${back.bottom - back.top} at ${back.left},${back.top})`);

      // Pushed above the icons: the same check restores the order.
      const defView = order[icons] && order[icons].hwnd;
      if (defView) {
        SetWindowPos(mine.hwnd, 0 /* HWND_TOP */, 0, 0, 0, 0, 0x1 | 0x2 | 0x10);
        const raised = desktopChildren();
        check(raised.findIndex((c) => c.hwnd === mine.hwnd) < raised.findIndex((c) => c.hwnd === defView), 'raised it above the icons');
        await sleep(2500);
        const restored = desktopChildren();
        check(restored.findIndex((c) => c.hwnd === defView) < restored.findIndex((c) => c.hwnd === mine.hwnd), 'the watchdog puts it back under the icons');
      }
    }

    // Whether a maximized window covers the desktop right now is for the person running this to
    // know; the line below says what Machina saw.
    console.log(`  note desktop ${/covered by a maximized\/fullscreen app, pausing/.test(output) ? 'seen as covered by a maximized or fullscreen window (rendering paused)' : 'seen as visible'}`);

    const report = path.join(profile, 'diagnostics.txt');
    fs.rmSync(report, { force: true });
    second('--diagnostics=diagnostics.txt');
    check(await seen('[machina] diagnostics written', 15000) && fs.existsSync(report), '--diagnostics=<file> writes the report');
    if (fs.existsSync(report)) {
      const text = fs.readFileSync(report, 'utf8');
      check(/^Machina diagnostics/.test(text) && /== Displays\n[* ] \d+x\d+/.test(text) && /Renderer: \S/.test(text) && /behind the icons \((raised|legacy) layout\)/.test(text) && /== Log \(last \d+ lines\)/.test(text), 'with displays, the GPU, the wallpaper state and the log');
      check(!text.includes(require('os').userInfo().username), 'without the Windows account name');
    }
  } finally {
    second('--quit');
    const until = Date.now() + 15000;
    while (exited === null && Date.now() < until) await sleep(100);
    check(exited === 0, `--quit ends it cleanly (exit code ${exited})`);
    if (exited === null) child.kill();
    await sleep(500);
    const after = desktopChildren();
    check(!after.some((c) => c.pid === child.pid), 'no wallpaper window is left in the desktop');
    check(JSON.stringify(after.map((c) => c.cls)) === JSON.stringify(before), `the desktop's layers are as they were (${after.map((c) => c.cls).join(' > ')})`);
  }
  if (failed) console.log(output.split(/\r?\n/).filter((l) => l.trim() && !/^\[\d+:\d+\//.test(l)).slice(-30).map((l) => `      ${l}`).join('\n'));
  console.log(failed ? `FAILED: ${failed} check(s)` : 'OK');
  process.exit(failed ? 1 : 0);
})();
