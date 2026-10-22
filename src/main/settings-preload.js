'use strict';

// Bridge for the settings window (src/settings): read the state, change one setting, run an action,
// and manage added wallpapers.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('machinaSettings', {
  state: () => ipcRenderer.invoke('settings:state'),
  set: (key, value) => ipcRenderer.invoke('settings:set', key, value),
  action: (name) => ipcRenderer.invoke('settings:action', name),
  onState: (fn) => ipcRenderer.on('settings:state', (_e, s) => fn(s)),
  onToast: (fn) => ipcRenderer.on('settings:toast', (_e, t) => fn(t)),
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
