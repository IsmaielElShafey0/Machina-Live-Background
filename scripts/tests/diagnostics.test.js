// "Copy diagnostics": everything support needs, nothing that names the PC's owner.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildReport, scrub, describeSettings } = require('../../src/main/diagnostics');

const who = { home: 'C:\\Users\\Jane Doe', user: 'Jane Doe' };

test('the account name is taken out of paths, in every spelling', () => {
  assert.equal(scrub('saved C:\\Users\\Jane Doe\\AppData\\Roaming\\Machina\\settings.json', who), 'saved %USERPROFILE%\\AppData\\Roaming\\Machina\\settings.json');
  assert.equal(scrub('at c:/users/jane doe/AppData/x.js:3', who), 'at %USERPROFILE%/AppData/x.js:3');
  assert.equal(scrub('file:///C:/Users/Jane%20Doe/Videos/a.mp4', who), 'file:///%USERPROFILE%/Videos/a.mp4');
  assert.equal(scrub('D:\\Backup\\Users\\Jane Doe\\clip.mp4', who), 'D:\\Backup\\Users\\%USERNAME%\\clip.mp4');
  assert.equal(scrub('nothing private here', who), 'nothing private here');
});

test('settings are listed without what a web wallpaper stored in them', () => {
  const out = describeSettings({ scene: 'city', quality: 'high', wallpaperOptions: { city: { effects: 'full', props: { text: 'C:\\Users\\Jane Doe\\secret.txt', bars: 64 } }, clip: { fit: 'cover' } } });
  assert.deepEqual(out, { scene: 'city', quality: 'high', wallpaperOptions: { city: { effects: 'full', props: ['text', 'bars'] }, clip: { fit: 'cover', props: undefined } } });
});

const facts = {
  app: { version: '1.2.0', packaged: true, electron: '44.5.1', chrome: '140.0', node: '24.1', uptime: 3725, autostart: true, startup: true },
  system: { version: 'Windows 11 Home', release: '10.0.26100', arch: 'x64', memoryGb: 16, cpu: 'Some CPU (16 threads)' },
  displays: [
    { primary: true, bounds: { x: 0, y: 0, width: 2560, height: 1440 }, workArea: { x: 0, y: 0, width: 2560, height: 1392 }, scale: 1.25, hz: 165, rotation: 0, internal: false },
    { primary: false, bounds: { x: 2560, y: 0, width: 1920, height: 1080 }, workArea: { x: 2560, y: 0, width: 1920, height: 1040 }, scale: 1, hz: 60, rotation: 90, internal: true },
  ],
  gpu: { devices: [{ active: true, name: 'vendor 0x10de device 0x2520, driver 32.0.15' }], renderer: 'ANGLE (NVIDIA RTX 3060)', features: { webgl: 'enabled', webgl2: 'enabled' } },
  wallpaper: { scene: 'city', type: 'web', palette: 'neon', window: 'behind the icons (raised layout)', state: 'showing', failed: ['clip: no codec'], crashes: 2 },
  audio: { source: 'Chromium capture', helper: 'failed', format: '', lastError: 'could not start (spawn UNKNOWN)' },
  scenes: { builtin: ['machina', 'anime'], added: ['city (web)', 'clip (video)'] },
  processes: [{ type: 'browser', cpu: '0.4', memoryMb: 120 }, { type: 'gpu', cpu: '3.1', memoryMb: 310 }],
  settings: { scene: 'city', quality: 'high', wallpaperOptions: { city: { props: { note: 'private text' } } } },
  log: ['2026-11-10 10:00:00.000   [machina] attached: raised', '2026-11-10 10:00:01.000 E [machina] could not open C:\\Users\\Jane Doe\\AppData\\Roaming\\Machina\\guide'],
};

test('the report has every part, in plain text', () => {
  const report = buildReport(facts, who);
  for (const part of ['Machina: 1.2.0', 'Electron: 44.5.1 (Chromium 140.0, Node 24.1)', 'Windows: Windows 11 Home build 10.0.26100 x64',
    'Running for: 62 min', 'Started by: Windows sign-in', '== Displays', '* 2560x1440 at 0,0, scale 1.25, 165 Hz; work area 2560x1392 at 0,0',
    '  1920x1080 at 2560,0, scale 1, 60 Hz, rotated 90, built-in', '== Graphics', 'Renderer: ANGLE (NVIDIA RTX 3060)', 'Features: webgl=enabled, webgl2=enabled',
    'Showing: city (web), colors neon', 'Failed this session: clip: no codec', 'Page restarts: 2', 'Source: Chromium capture', 'Helper: failed',
    'Last problem: could not start (spawn UNKNOWN)', 'Format: -', 'Built in: machina, anime', 'Added: city (web), clip (video)', '== Settings', '== Log (last 2 lines)']) {
    assert.ok(report.includes(part), `missing: ${part}`);
  }
});

test('the report names nobody and leaks no wallpaper property', () => {
  const report = buildReport(facts, who);
  assert.equal(report.includes('Jane'), false);
  assert.equal(report.includes('private text'), false);
  assert.ok(report.includes('could not open %USERPROFILE%\\AppData\\Roaming\\Machina\\guide'));
});
