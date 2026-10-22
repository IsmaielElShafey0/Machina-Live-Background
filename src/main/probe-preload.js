'use strict';

// Bridge for the hidden probe page (src/probe): hands its result back to the main process.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('probe', {
  done: (result) => ipcRenderer.send('probe:done', result),
});
