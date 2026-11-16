// "Pause while a maximized or fullscreen window covers the desktop": the decision, on made-up
// window lists (top of the z-order first), including two-monitor setups this PC does not have.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { isCovered, judge, rectMatches } = require('../../src/main/cover');

const LEFT = { x: 0, y: 0, width: 1920, height: 1080 };
const RIGHT = { x: 1920, y: 0, width: 2560, height: 1440 };

const rect = (x, y, w, h) => ({ left: x, top: y, right: x + w, bottom: y + h });
const win = (r, extra = {}) => ({ cls: 'App', rect: r, iconic: false, zoomed: false, own: false, cloaked: false, desktop: false, ex: 0, alpha: null, ...extra });
const maximizedOn = (m, extra) => win(rect(m.x - 8, m.y - 8, m.width + 16, m.height + 16 - 40), { zoomed: true, ...extra });
const fullscreenOn = (m, extra) => win(rect(m.x, m.y, m.width, m.height), extra);
const small = (x, y) => win(rect(x, y, 600, 400));
const taskbar = win(rect(0, 1040, 1920, 40), { cls: 'Shell_TrayWnd', ex: 0x88 });
const progman = win(rect(0, 0, 4480, 1440), { cls: 'Progman', desktop: true });

test('an empty desktop is not covered', () => {
  assert.equal(isCovered([taskbar, small(100, 100), progman], LEFT), false);
});

test('a maximized window covers its monitor', () => {
  assert.equal(isCovered([taskbar, maximizedOn(LEFT), progman], LEFT), true);
});

test('still covered when a small window has the focus above the maximized one', () => {
  assert.equal(isCovered([taskbar, small(300, 200), small(900, 300), maximizedOn(LEFT), progman], LEFT), true);
});

test('still covered when the focus is on the other monitor', () => {
  const windows = [taskbar, small(2500, 300), fullscreenOn(LEFT), progman];
  assert.equal(isCovered(windows, LEFT), true);
  assert.equal(isCovered(windows, RIGHT), false, 'the other monitor shows its desktop');
});

test('a window maximized on one monitor leaves the other alone', () => {
  const windows = [maximizedOn(RIGHT), progman];
  assert.equal(isCovered(windows, RIGHT), true);
  assert.equal(isCovered(windows, LEFT), false);
});

test('a window spanning both monitors covers both', () => {
  const windows = [win(rect(0, 0, 4480, 1440)), progman];
  assert.equal(isCovered(windows, LEFT), true);
  assert.equal(isCovered(windows, RIGHT), true);
});

test('minimized, cloaked (another virtual desktop) and our own windows do not count', () => {
  assert.equal(isCovered([maximizedOn(LEFT, { iconic: true, rect: rect(-32000, -32000, 160, 28) }), progman], LEFT), false);
  assert.equal(isCovered([fullscreenOn(LEFT, { cloaked: true }), progman], LEFT), false);
  assert.equal(isCovered([maximizedOn(LEFT, { own: true }), progman], LEFT), false);
});

test('click-through and invisible overlays do not count', () => {
  const overlay = fullscreenOn(LEFT, { ex: 0x00080000 | 0x00000020 | 0x08000000 }); // layered, transparent, no-activate
  const dimmer = fullscreenOn(LEFT, { ex: 0x00080000, alpha: 0 });
  const toolLayer = fullscreenOn(LEFT, { ex: 0x00080000 | 0x00000080 });
  assert.equal(isCovered([overlay, dimmer, toolLayer, small(10, 10), progman], LEFT), false);
  // A game drawn in a layered window is still a game.
  assert.equal(isCovered([fullscreenOn(LEFT, { ex: 0x00080000, alpha: 255 }), progman], LEFT), true);
});

test('shell surfaces that fill the screen (Start, search) do not count', () => {
  assert.equal(isCovered([fullscreenOn(LEFT, { cls: 'Windows.UI.Core.CoreWindow' }), progman], LEFT), false);
});

test('Win+D: the desktop raised above windows that are still maximized ends the walk', () => {
  assert.equal(isCovered([taskbar, progman, maximizedOn(LEFT), fullscreenOn(LEFT)], LEFT), false);
  // Legacy layout: the WorkerW hosting the icons is the desktop.
  const workerW = win(rect(0, 0, 4480, 1440), { cls: 'WorkerW', desktop: true });
  assert.equal(isCovered([workerW, maximizedOn(LEFT)], LEFT), false);
});

test('a window almost as large as the screen does not cover it', () => {
  assert.equal(isCovered([win(rect(0, 0, 1920, 1040)), progman], LEFT), false);
  assert.equal(isCovered([win(rect(10, 0, 1920, 1080)), progman], LEFT), false);
});

test('the expensive checks are only made for windows that span the monitor', () => {
  const peeked = [];
  const lazy = (r) => new Proxy(win(r), { get(target, key) { peeked.push(key); return target[key]; } });
  assert.equal(judge(lazy(rect(100, 100, 600, 400)), LEFT), 'pass');
  for (const costly of ['own', 'cloaked', 'ex', 'alpha', 'cls']) assert.equal(peeked.includes(costly), false, costly);
});

test('the walk can be a generator and stops at the first answer', () => {
  let seen = 0;
  function* windows() {
    for (const w of [small(0, 0), maximizedOn(LEFT), small(5, 5), progman]) { seen++; yield w; }
  }
  assert.equal(isCovered(windows(), LEFT), true);
  assert.equal(seen, 2);
});

test('rectMatches forgives a pixel or two, not a wrong monitor', () => {
  const phys = { x: 1920, y: 0, width: 2560, height: 1440 };
  assert.equal(rectMatches(rect(1920, 0, 2560, 1440), phys), true);
  assert.equal(rectMatches(rect(1921, -1, 2559, 1442), phys), true);
  assert.equal(rectMatches(rect(0, 0, 1920, 1080), phys), false);
  assert.equal(rectMatches(rect(1920, 0, 1920, 1080), phys), false);
  assert.equal(rectMatches(null, phys), false);
});
