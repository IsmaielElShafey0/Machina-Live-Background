'use strict';

// Bridge for the settings window (src/settings): read the state, change one setting, run an action,
// and manage added wallpapers and custom colours.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('machinaSettings', {
  state: () => ipcRenderer.invoke('settings:state'),
  set: (key, value) => ipcRenderer.invoke('settings:set', key, value),
  // arg: only 'toggle-favorite' takes one (a scene id).
  action: (name, arg) => ipcRenderer.invoke('settings:action', name, arg),
  onState: (fn) => ipcRenderer.on('settings:state', (_e, s) => fn(s)),
  onToast: (fn) => ipcRenderer.on('settings:toast', (_e, t) => fn(t)),
  // What the wallpaper hears and how fast it draws, about ten times a second while this window is
  // on screen.
  onTelemetry: (fn) => ipcRenderer.on('settings:telemetry', (_e, t) => fn(t)),
  // The view to switch to (a tray item or `--settings=<view>` while the window is open); view()
  // tells the app which one is showing, so the window opens there the next time.
  onView: (fn) => ipcRenderer.on('settings:view', (_e, view) => fn(view)),
  view: (name) => ipcRenderer.invoke('settings:view', name),
  // A text by name ('licenses'), or null.
  doc: (name) => ipcRenderer.invoke('settings:doc', name),
  // Custom colours of a scene. draft: { id?, name, base, primary, secondary, accent }.
  paletteSave: (sceneId, draft) => ipcRenderer.invoke('settings:palette-save', sceneId, draft),
  paletteDelete: (sceneId, id) => ipcRenderer.invoke('settings:palette-delete', sceneId, id),
  // Shows a draft on the desktop without saving it; null goes back to the saved colours.
  palettePreview: (sceneId, draft) => ipcRenderer.invoke('settings:palette-preview', sceneId, draft),
  // mode: 'files' | 'folder' | 'live'
  importWallpaper: (mode) => ipcRenderer.invoke('settings:import', mode),
  importPaths: (paths) => ipcRenderer.invoke('settings:import-paths', paths),
  pathOf: (file) => webUtils.getPathForFile(file),
  pickPicture: (video) => ipcRenderer.invoke('settings:pick-picture', !!video),
  portrait: (name, files) => ipcRenderer.invoke('settings:portrait', name, files),
  remove: (id) => ipcRenderer.invoke('settings:remove', id),
  reveal: (id) => ipcRenderer.invoke('settings:reveal', id),
  option: (id, key, value) => ipcRenderer.invoke('settings:option', id, key, value),
});
