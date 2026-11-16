// The small pure parts of the shell: why the wallpaper is paused, the telemetry gate, the HUD inset,
// desktop clicks, the settings window's place, picture file names, and the tray menu.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pauseReason, runState, stateLabel, trayTooltip, hudInset, cleanTelemetry, PAUSE_LABELS } = require('../../src/main/status');
const { onDesktop, toWallpaper, ClickWatcher } = require('../../src/main/clicks');
const { isView, cleanWindowState, fitBounds } = require('../../src/main/window-state');
const { pictureName, frameFile, previewFiles } = require('../../src/main/capture');
const { trayTemplate } = require('../../src/main/tray-menu');
const { DEFAULTS } = require('../../src/main/settings-store');

test('why it is paused: the most telling reason, and words for each', () => {
  assert.equal(pauseReason({}), '');
  assert.equal(pauseReason({ covered: true }), 'covered');
  assert.equal(pauseReason({ covered: true, battery: true }), 'battery');
  assert.equal(pauseReason({ battery: true, locked: true }), 'locked');
  assert.equal(pauseReason({ locked: true, asleep: true }), 'asleep');
  assert.equal(pauseReason({ paused: true, asleep: true, locked: true, battery: true, covered: true }), 'user');
  for (const reason of ['user', 'asleep', 'locked', 'battery', 'covered']) assert.equal(stateLabel(reason), `Paused (${PAUSE_LABELS[reason]})`);
  assert.equal(stateLabel(''), 'Live');
  assert.equal(trayTooltip('Abyss', ''), 'Machina — Abyss — Live');
  assert.equal(trayTooltip('Abyss', 'battery'), 'Machina — Abyss — Paused (on battery)');
  assert.equal(trayTooltip('x'.repeat(300), 'covered').length, 127);
});

test('the rules for fullscreen apps and for battery power decide what the wallpaper does', () => {
  const state = (facts) => runState({ whenCovered: 'pause', batteryRule: 'keep', ...facts });
  assert.deepEqual(state({}), { stopped: false, slowed: false, hidden: false, reason: '' });
  // Behind a fullscreen app: pause, slow down, or carry on.
  assert.deepEqual(state({ covered: true }), { stopped: true, slowed: false, hidden: true, reason: 'covered' });
  assert.deepEqual(state({ covered: true, whenCovered: 'slow' }), { stopped: false, slowed: true, hidden: false, reason: '' });
  assert.deepEqual(state({ covered: true, whenCovered: 'keep' }), { stopped: false, slowed: false, hidden: false, reason: '' });
  // On battery: only the rule "pause" stops it ("saver" is the page's business).
  assert.deepEqual(state({ onBattery: true }), { stopped: false, slowed: false, hidden: false, reason: '' });
  assert.deepEqual(state({ onBattery: true, batteryRule: 'saver' }).stopped, false);
  assert.deepEqual(state({ onBattery: true, batteryRule: 'pause' }), { stopped: true, slowed: false, hidden: true, reason: 'battery' });
  assert.deepEqual(state({ batteryRule: 'pause' }).stopped, false, 'plugged in');
  // The user's pause hides it without telling the page it is covered; it is the reason shown.
  assert.deepEqual(state({ paused: true }), { stopped: false, slowed: false, hidden: true, reason: 'user' });
  assert.deepEqual(state({ paused: true, locked: true }), { stopped: true, slowed: false, hidden: true, reason: 'user' });
  // A locked or sleeping PC stops it whatever the rules; nothing is "slowed" then.
  assert.deepEqual(state({ locked: true, covered: true, whenCovered: 'slow' }), { stopped: true, slowed: false, hidden: true, reason: 'locked' });
  assert.deepEqual(state({ asleep: true, whenCovered: 'keep' }).reason, 'asleep');
});

test('the HUD inset is the taskbar, whichever edge it is on', () => {
  const bounds = { x: 0, y: 0, width: 1536, height: 864 };
  assert.deepEqual(hudInset(bounds, { x: 0, y: 0, width: 1536, height: 816 }), { left: 0, top: 0, right: 0, bottom: 48 });
  assert.deepEqual(hudInset(bounds, { x: 0, y: 48, width: 1536, height: 816 }), { left: 0, top: 48, right: 0, bottom: 0 });
  assert.deepEqual(hudInset(bounds, { x: 62, y: 0, width: 1474, height: 864 }), { left: 62, top: 0, right: 0, bottom: 0 });
  assert.deepEqual(hudInset({ x: -1920, y: 0, width: 1920, height: 1080 }, { x: -1920, y: 0, width: 1858, height: 1080 }), { left: 0, top: 0, right: 62, bottom: 0 });
  assert.deepEqual(hudInset(bounds, { ...bounds, width: 1600 }), { left: 0, top: 0, right: 0, bottom: 0 }, 'never negative');
});

test('telemetry: only the known fields, as bounded numbers and short words', () => {
  const report = cleanTelemetry({
    status: 'ok', source: 'native', level: 0.5, bass: 2, voice: -1, jaw: 'x', beat: NaN, beats: 12.7, silentFor: 3.2, sleep: 0.1, fps: 164.9, ms: 1.2,
    bars: Array.from({ length: 40 }, (_, i) => i / 10), evil: '<script>', nested: { a: 1 },
  });
  assert.deepEqual(Object.keys(report), ['status', 'source', 'level', 'bass', 'voice', 'jaw', 'beat', 'beats', 'silentFor', 'sleep', 'fps', 'ms', 'bars']);
  assert.deepEqual([report.level, report.bass, report.voice, report.jaw, report.beat, report.beats, report.fps], [0.5, 1, 0, 0, 0, 12, 164.9]);
  assert.equal(report.bars.length, 24);
  assert.equal(report.bars.every((v) => v >= 0 && v <= 1), true);
  assert.equal(cleanTelemetry({ status: 'x'.repeat(500), bars: 'no' }).status.length, 24);
  assert.deepEqual(cleanTelemetry({ bars: 'no' }).bars, []);
  for (const junk of [null, 'text', 5, [1, 2]]) assert.equal(cleanTelemetry(junk), null);
});

test('a click counts only on the desktop itself', () => {
  assert.equal(onDesktop({ cls: 'SysListView32', rootCls: 'Progman' }), true);
  assert.equal(onDesktop({ cls: 'SHELLDLL_DefView', rootCls: 'WorkerW' }), true);
  assert.equal(onDesktop({ cls: 'Progman', rootCls: 'Progman' }), true);
  assert.equal(onDesktop({ cls: 'Chrome_RenderWidgetHostHWND', rootCls: 'Progman', own: true }), true, 'the wallpaper itself, with the icons hidden');
  assert.equal(onDesktop({ cls: 'Chrome_RenderWidgetHostHWND', rootCls: 'Chrome_WidgetWin_1', own: true }), false, "Machina's own settings window");
  assert.equal(onDesktop({ cls: 'SysListView32', rootCls: 'CabinetWClass' }), false, 'a list in an Explorer window');
  assert.equal(onDesktop({ cls: 'MSTaskSwWClass', rootCls: 'Shell_TrayWnd' }), false, 'the taskbar');
  assert.equal(onDesktop({ cls: 'Chrome_RenderWidgetHostHWND', rootCls: 'Progman', own: false }), false, "another program's wallpaper");
  assert.equal(onDesktop(null), false);
});

test('screen points map to -1..1 on the wallpaper', () => {
  const rect = { x: 1920, y: 0, width: 2560, height: 1440 };
  assert.deepEqual(toWallpaper({ x: 1920, y: 0 }, rect), { x: -1, y: -1 });
  assert.deepEqual(toWallpaper({ x: 3200, y: 720 }, rect), { x: 0, y: 0 });
  assert.deepEqual(toWallpaper({ x: 4480, y: 1440 }, rect), { x: 1, y: 1 });
  assert.equal(toWallpaper({ x: 100, y: 100 }, rect), null, 'another monitor');
  assert.equal(toWallpaper({ x: 0, y: 0 }, { x: 0, y: 0, width: 0, height: 0 }), null);
});

test('the click watcher reports the press, once, and short clicks too', () => {
  const state = { down: false, pressed: false, cls: 'SysListView32', point: { x: 960, y: 540 } };
  const watcher = new ClickWatcher({
    button: () => ({ down: state.down, pressed: state.pressed }),
    cursor: () => state.point,
    hit: () => ({ cls: state.cls, rootCls: 'Progman' }),
    rect: () => ({ x: 0, y: 0, width: 1920, height: 1080 }),
  });
  assert.equal(watcher.poll(), null);
  state.down = true;
  assert.deepEqual(watcher.poll(), { x: 0, y: 0 });
  assert.equal(watcher.poll(), null, 'held down: no second click');
  state.down = false;
  assert.equal(watcher.poll(), null);
  // Down and up between two polls: only "was pressed" tells.
  state.pressed = true;
  assert.deepEqual(watcher.poll(), { x: 0, y: 0 });
  state.pressed = false;
  // A press on a window is not a click on the desktop, and is not reported later either.
  state.cls = 'Notepad';
  state.down = true;
  assert.equal(watcher.poll(), null);
  state.cls = 'SysListView32';
  assert.equal(watcher.poll(), null);
  // The secure desktop: no pointer position.
  state.down = false;
  watcher.poll();
  state.down = true;
  state.point = null;
  assert.equal(watcher.poll(), null);
});

test('the settings window comes back where it was, on a display that exists', () => {
  const size = { minWidth: 780, minHeight: 560 };
  const one = [{ x: 0, y: 0, width: 1536, height: 816 }];
  const saved = { x: 200, y: 100, width: 1080, height: 700 };
  assert.deepEqual(fitBounds(saved, one, size), saved);
  assert.deepEqual(fitBounds({ ...saved, x: 2000, y: 50 }, one, size), { x: 456, y: 50, width: 1080, height: 700 }, 'its monitor is gone: moved onto the one left');
  assert.deepEqual(fitBounds({ x: -500, y: -80, width: 3000, height: 2000 }, one, size), { x: 0, y: 0, width: 1536, height: 816 }, 'never larger than the work area');
  assert.deepEqual(fitBounds({ x: 10, y: 10, width: 100, height: 100 }, one, size), { x: 10, y: 10, width: 780, height: 560 });
  const two = [...one, { x: 1536, y: 0, width: 1920, height: 1040 }];
  assert.deepEqual(fitBounds({ x: 1700, y: 200, width: 1080, height: 700 }, two, size), { x: 1700, y: 200, width: 1080, height: 700 }, 'stays on the second display');
  assert.equal(fitBounds(null, one, size), null);
  assert.equal(fitBounds(saved, [], size), null);
});

test('the stored window state and view names are checked', () => {
  assert.deepEqual(cleanWindowState({ bounds: { x: 1, y: 2, width: 3, height: 4 }, maximized: true, view: 'look' }), { bounds: { x: 1, y: 2, width: 3, height: 4 }, maximized: true, view: 'look' });
  assert.deepEqual(cleanWindowState({ bounds: { x: 1, y: 2, width: 0, height: 4 }, view: '#x' }), { bounds: null, maximized: false, view: '' });
  assert.deepEqual(cleanWindowState({ bounds: { x: 'a', y: 2, width: 3, height: 4 } }).bounds, null);
  assert.equal(cleanWindowState('x'), undefined);
  for (const good of ['about', 'look', 'whats-new', 'v2']) assert.equal(isView(good), true, good);
  for (const bad of ['', 'About', '2x', 'a b', '../x', 'x'.repeat(40), null, 5, 'a/b', 'a#b']) assert.equal(isView(bad), false, String(bad));
});

test('picture and frame file names', () => {
  assert.equal(pictureName('abyss', new Date(2026, 10, 11, 21, 5, 9)), 'abyss-2026-11-11-210509.png');
  assert.equal(pictureName('my video (1)', new Date(2026, 0, 2, 3, 4, 5)), 'my-video-1-2026-01-02-030405.png');
  assert.equal(pictureName('///', new Date(2026, 0, 2, 3, 4, 5)).startsWith('wallpaper-'), true);
  assert.equal(frameFile('shots/x.png', 3), 'shots/x-03.png');
  assert.equal(frameFile('C:\\out.dir\\frame', 12), 'C:\\out.dir\\frame-12');
  assert.equal(frameFile('a.b/c.jpg', 0), 'a.b/c-00.jpg');
});

test('the previews a scene ships are found by name, the loop up to its first gap', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'machina-previews-'));
  assert.deepEqual(previewFiles(dir, ['neon', 'ice']), { thumbs: {}, frames: [] });
  fs.mkdirSync(path.join(dir, 'preview'));
  for (const name of ['thumb.jpg', 'thumb-neon.jpg', 'thumb-custom-1.jpg', 'preview/00.jpg', 'preview/01.jpg', 'preview/03.jpg']) fs.writeFileSync(path.join(dir, name), '');
  assert.deepEqual(previewFiles(dir, ['neon', 'ice', '../thumb', 'a b']), { thumbs: { neon: 'thumb-neon.jpg' }, frames: ['preview/00.jpg', 'preview/01.jpg'] });
  fs.rmSync(dir, { recursive: true, force: true });
});

function menuModel(overrides = {}) {
  return {
    sceneName: 'Abyss', sceneId: 'abyss', version: '1.3.0', reason: '', startup: true, favorite: true,
    scenes: [{ id: 'machina', name: 'Machina', favorite: false }, { id: 'abyss', name: 'Abyss', favorite: true }],
    palettes: [{ id: 'deep', name: 'Deep' }, { id: 'custom-1', name: 'Mine' }], paletteId: 'custom-1',
    settings: structuredClone(DEFAULTS), hotkeys: { next: 'Ctrl+Alt+Right' },
    ...overrides,
  };
}

test('the tray menu: its rows, what is ticked, and what the items do', () => {
  const calls = [];
  const act = new Proxy({}, { get: (_t, name) => (...a) => calls.push([name, ...a]) });
  const menu = trayTemplate(menuModel(), act);
  const labels = menu.filter((i) => i.type !== 'separator').map((i) => i.label);
  assert.deepEqual(labels, ['MACHINA · Abyss', 'Live', 'Open settings…', 'Pause', 'Next scene', 'Previous scene', 'Random scene', 'Scene', 'Colors', 'Options', 'Save a picture', 'About', 'Reload', 'Quit Machina']);
  const item = (label, list = menu) => list.find((i) => i.label === label);

  // The hotkey is shown beside its item and never registered by the menu.
  assert.deepEqual([item('Next scene').accelerator, item('Next scene').registerAccelerator], ['Ctrl+Alt+Right', false]);
  assert.equal('accelerator' in item('Previous scene'), false);

  const scene = item('Scene').submenu;
  assert.equal(item('Favorite', scene).checked, true);
  assert.deepEqual(scene.filter((i) => i.type === 'radio').map((i) => [i.label, i.checked]), [['Machina', false], ['Abyss  ★', true]]);
  assert.deepEqual(item('Colors').submenu.filter((i) => i.type === 'radio').map((i) => [i.label, i.checked]), [['Deep', false], ['Mine', true]]);

  const options = item('Options').submenu;
  assert.deepEqual(options.filter((i) => i.submenu).map((i) => i.label), ['Quality', 'Frame rate', 'Audio sensitivity', 'Fall asleep after']);
  assert.deepEqual(options.filter((i) => i.type === 'checkbox').map((i) => [i.label, i.checked]), [
    ['Follow mouse cursor', true], ['Fall asleep when quiet', true], ['HUD overlay', true], ['Pause behind fullscreen apps', true], ['Start with Windows', true],
  ]);
  assert.equal(item('Quality', options).submenu.find((i) => i.checked).label, 'High');
  assert.equal(item('Fall asleep after', options).submenu.find((i) => i.checked).label, '20 seconds');
  assert.equal(item('About').submenu[0].label, 'Machina 1.3.0');

  item('Pause').click();
  item('Next scene').click();
  item('Previous scene').click();
  item('Random scene').click();
  scene.find((i) => i.label === 'Machina').click();
  item('Favorite', scene).click();
  item('Colors').submenu[0].click();
  item('Custom colors…', item('Colors').submenu).click();
  item('Quality', options).submenu[0].click();
  item('HUD overlay', options).click({ checked: false });
  item('Start with Windows', options).click({ checked: false });
  item('Save a picture').click();
  item("About and what's new…", item('About').submenu).click();
  item('Copy diagnostics', item('About').submenu).click();
  item('Reload').click();
  item('Quit Machina').click();
  assert.deepEqual(calls, [
    ['set', 'paused', true], ['step', 1], ['step', -1], ['step', 'random'], ['scene', 'machina'], ['favorite'], ['palette', 'deep'], ['openSettings', 'colors'],
    ['set', 'quality', 'ultra'], ['set', 'hud', false], ['startup', false], ['picture'], ['openSettings', 'about'], ['diagnostics'], ['reload'], ['quit'],
  ]);
});

test('the tray menu follows the state: paused, a web wallpaper, the choices behind the switches', () => {
  const act = new Proxy({}, { get: () => () => {} });
  const settings = { ...structuredClone(DEFAULTS), paused: true, hudStyle: 'off', hud: false, whenCovered: 'slow', allowSleep: false };
  const menu = trayTemplate(menuModel({ reason: 'user', palettes: null, settings, hotkeys: {} }), act);
  const labels = menu.map((i) => i.label);
  assert.equal(labels.includes('Colors'), false, 'a web wallpaper has no colours to choose');
  assert.equal(labels[1], 'Paused (by you)');
  assert.equal(labels.includes('Resume'), true);
  const options = menu.find((i) => i.label === 'Options').submenu;
  const ticked = Object.fromEntries(options.filter((i) => i.type === 'checkbox').map((i) => [i.label, i.checked]));
  assert.equal(ticked['HUD overlay'], false);
  assert.equal(ticked['Pause behind fullscreen apps'], true, '"slow down" still reacts to fullscreen apps');
  assert.equal(ticked['Fall asleep when quiet'], false);
  assert.equal(options.find((i) => i.label === 'Fall asleep after').enabled, false);
});
