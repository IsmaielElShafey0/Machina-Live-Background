'use strict';

// Bridge for the settings window (src/settings): read the state, change one setting, run an action.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('machinaSettings', {
  state: () => ipcRenderer.invoke('settings:state'),
  set: (key, value) => ipcRenderer.invoke('settings:set', key, value),
  action: (name) => ipcRenderer.invoke('settings:action', name),
  onState: (fn) => ipcRenderer.on('settings:state', (_e, s) => fn(s)),
});
