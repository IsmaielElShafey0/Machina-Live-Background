'use strict';

// The tray menu as a template for Electron's Menu.buildFromTemplate. Built from a plain description
// of the state, so it can be checked without a tray. No Electron in here.

const { QUALITIES } = require('./settings-store');
const { stateLabel } = require('./status');

const FPS = [[30, '30 fps'], [60, '60 fps'], [120, '120 fps']];
const SENSITIVITY = [[0.6, 'Low'], [1, 'Normal'], [1.6, 'High'], [2.4, 'Maximum']];
const SLEEP_AFTER = [[10, '10 seconds'], [20, '20 seconds'], [60, '1 minute'], [300, '5 minutes']];

// m (what the menu shows):
//   sceneName, sceneId, version, reason ('' or why it is paused, see status.js), startup (bool),
//   scenes [{ id, name, favorite }], favorite (the showing wallpaper is one),
//   palettes [{ id, name }] or null (a web wallpaper has no colours to choose), paletteId,
//   settings (the settings object), hotkeys { action: accelerator } (the registered ones)
// act (what the items do):
//   openSettings(view?), set(key, value), step(+1 | -1 | 'random'), scene(id), palette(id),
//   favorite(), addWallpaper(), rescan(), startup(on), picture(), diagnostics(), reload(), quit()
function trayTemplate(m, act) {
  const s = m.settings;
  const radio = (list, key) => list.map(([value, label]) => ({ label, type: 'radio', checked: s[key] === value, click: () => act.set(key, value) }));
  const check = (label, key, checked = !!s[key]) => ({ label, type: 'checkbox', checked, click: (item) => act.set(key, item.checked) });
  // The hotkey beside its item, for reading only: the menu must not register it a second time.
  const key = (action) => (m.hotkeys[action] ? { accelerator: m.hotkeys[action], registerAccelerator: false } : {});
  const sep = { type: 'separator' };

  return [
    { label: `MACHINA · ${m.sceneName}`, enabled: false },
    { label: stateLabel(m.reason), enabled: false },
    sep,
    { label: 'Open settings…', click: () => act.openSettings(), ...key('settings') },
    { label: s.paused ? 'Resume' : 'Pause', click: () => act.set('paused', !s.paused), ...key('pause') },
    sep,
    { label: 'Next scene', click: () => act.step(1), ...key('next') },
    { label: 'Previous scene', click: () => act.step(-1), ...key('previous') },
    { label: 'Random scene', click: () => act.step('random') },
    {
      label: 'Scene',
      submenu: [
        { label: 'Favorite', type: 'checkbox', checked: m.favorite, click: () => act.favorite() },
        sep,
        ...m.scenes.map((scene) => ({
          label: scene.favorite ? `${scene.name}  ★` : scene.name, type: 'radio', checked: scene.id === m.sceneId, click: () => act.scene(scene.id),
        })),
        sep,
        { label: 'Add wallpaper…', click: () => act.addWallpaper() },
        { label: 'Rescan scenes', click: () => act.rescan() },
      ],
    },
    ...(m.palettes ? [{
      label: 'Colors',
      submenu: [
        ...m.palettes.map((p) => ({ label: p.name, type: 'radio', checked: p.id === m.paletteId, click: () => act.palette(p.id) })),
        sep,
        { label: 'Custom colors…', click: () => act.openSettings('colors') },
      ],
    }] : []),
    {
      label: 'Options',
      submenu: [
        { label: 'Quality', submenu: radio(QUALITIES, 'quality') },
        { label: 'Frame rate', submenu: radio(FPS, 'fps') },
        { label: 'Audio sensitivity', submenu: radio(SENSITIVITY, 'sensitivity') },
        { label: 'Fall asleep after', enabled: s.allowSleep !== false, submenu: radio(SLEEP_AFTER, 'sleepAfter') },
        sep,
        check('Follow mouse cursor', 'followMouse'),
        check('Fall asleep when quiet', 'allowSleep', s.allowSleep !== false),
        check('HUD overlay', 'hud', s.hudStyle !== 'off'),
        check('Pause behind fullscreen apps', 'pauseWhenCovered', s.whenCovered !== 'keep'),
        { label: 'Start with Windows', type: 'checkbox', checked: m.startup, click: (item) => act.startup(item.checked) },
      ],
    },
    sep,
    { label: 'Save a picture', click: () => act.picture() },
    {
      label: 'About',
      submenu: [
        { label: `Machina ${m.version}`, enabled: false },
        { label: "About and what's new…", click: () => act.openSettings('about') },
        { label: 'Copy diagnostics', click: () => act.diagnostics() },
      ],
    },
    { label: 'Reload', click: () => act.reload() },
    { label: 'Quit Machina', click: () => act.quit() },
  ];
}

module.exports = { trayTemplate };
