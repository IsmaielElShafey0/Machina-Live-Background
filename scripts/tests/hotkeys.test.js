// Global hotkeys: which combinations are accepted, and registering them.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseAccelerator, cleanHotkeys, Hotkeys } = require('../../src/main/hotkeys');

const quiet = { log() {}, error() {} };

test('accepted combinations come back in the form that is registered', () => {
  const cases = {
    'ctrl+alt+right': 'Ctrl+Alt+Right',
    'Alt + Control + n': 'Ctrl+Alt+N',
    'win+shift+m': 'Shift+Super+M',
    'CmdOrCtrl+Alt+F5': 'Ctrl+Alt+F5',
    'Ctrl+Alt+Shift+Super+F24': 'Ctrl+Alt+Shift+Super+F24',
    'Ctrl+Alt+7': 'Ctrl+Alt+7',
    'ctrl+alt+pagedown': 'Ctrl+Alt+PageDown',
    'Alt+Return': 'Alt+Enter',
    'Ctrl+Alt+Plus': 'Ctrl+Alt+Plus',
    'Ctrl+Alt+.': 'Ctrl+Alt+.',
    'ctrl+alt+NUM5': 'Ctrl+Alt+num5',
    'Ctrl+Shift+Esc': 'Ctrl+Shift+Escape',
  };
  for (const [typed, stored] of Object.entries(cases)) assert.equal(parseAccelerator(typed), stored, typed);
});

test('a bare key, Shift alone, two keys and unknown keys are refused', () => {
  const refused = [
    'N', 'F5', 'Space', 'Shift+N', 'Shift+F5', // nothing that is typed in normal use
    'Ctrl', 'Ctrl+Alt', 'Ctrl+Alt+', '+', '', // no key
    'Ctrl+A+B', 'Ctrl+Ctrl+A', 'Ctrl+Alt+F25', 'Ctrl+Alt+Banana', 'Ctrl+Alt+MediaPlayPause', 'Ctrl+Alt+é',
    'Ctrl+C', 'ctrl+v', 'Alt+F4', 'Alt+Tab', 'Ctrl+Alt+Delete', // what every program relies on
    null, 5, {}, 'Ctrl+Alt+'.padEnd(60, 'A'),
  ];
  for (const text of refused) assert.equal(parseAccelerator(text), null, String(text));
});

test('settings.hotkeys as loaded: four actions, bad ones emptied', () => {
  assert.deepEqual(cleanHotkeys({ next: 'ctrl+alt+right', previous: 'X', pause: 7, extra: 'Ctrl+Alt+E' }), { next: 'Ctrl+Alt+Right', previous: '', pause: '', settings: '' });
  assert.deepEqual(cleanHotkeys(null), { next: '', previous: '', pause: '', settings: '' });
});

function fakeShortcuts({ taken = [] } = {}) {
  const registered = new Map();
  return {
    registered,
    register: (accelerator, fn) => {
      if (taken.includes(accelerator)) return false;
      registered.set(accelerator, fn);
      return true;
    },
    unregister: (accelerator) => registered.delete(accelerator),
  };
}

test('apply registers what is set and reports what could not be', () => {
  const os = fakeShortcuts({ taken: ['Ctrl+Alt+P'] });
  const hotkeys = new Hotkeys({ ...os, log: quiet });
  const ran = [];
  const run = Object.fromEntries(['next', 'previous', 'pause', 'settings'].map((a) => [a, () => ran.push(a)]));
  const errors = hotkeys.apply({ next: 'Ctrl+Alt+Right', previous: 'ctrl+alt+right', pause: 'Ctrl+Alt+P', settings: '' }, run);
  assert.deepEqual(errors, { previous: 'duplicate', pause: 'taken' });
  assert.deepEqual(hotkeys.errors, errors);
  assert.deepEqual([...hotkeys.active], [['next', 'Ctrl+Alt+Right']]);
  os.registered.get('Ctrl+Alt+Right')();
  assert.deepEqual(ran, ['next']);
});

test('applying again replaces the old registrations; clear removes them all', () => {
  const os = fakeShortcuts();
  const hotkeys = new Hotkeys({ ...os, log: quiet });
  const run = { next() {}, previous() {}, pause() {}, settings() {} };
  hotkeys.apply({ next: 'Ctrl+Alt+N', settings: 'Ctrl+Alt+S' }, run);
  assert.deepEqual([...os.registered.keys()], ['Ctrl+Alt+N', 'Ctrl+Alt+S']);
  assert.deepEqual(hotkeys.apply({ next: 'Ctrl+Alt+M', pause: 'Bad' }, run), { pause: 'invalid' });
  assert.deepEqual([...os.registered.keys()], ['Ctrl+Alt+M']);
  hotkeys.clear();
  assert.equal(os.registered.size, 0);
  assert.deepEqual(hotkeys.errors, {});
});

test('a register call that throws counts as taken, not as a crash', () => {
  const hotkeys = new Hotkeys({ register: () => { throw new Error('boom'); }, unregister() {}, log: quiet });
  assert.deepEqual(hotkeys.apply({ next: 'Ctrl+Alt+N' }, { next() {} }), { next: 'taken' });
});
