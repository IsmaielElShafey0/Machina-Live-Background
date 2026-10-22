'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const arg = (name) => {
  const hit = process.argv.find((a) => a.startsWith(`--machina-${name}=`));
  return hit ? hit.split('=')[1] === '1' : false;
};

const value = (name) => {
  const hit = process.argv.find((a) => a.startsWith(`--machina-${name}=`));
  return hit ? hit.split('=')[1] : null;
};

contextBridge.exposeInMainWorld('machina', {
  demo: arg('demo'),
  snapshot: arg('snapshot'),
  snapshotAt: Number(value('at')) || 3.4,
  wallpaper: arg('wallpaper'),
  getSettings: () => ipcRenderer.invoke('get-settings'),
  onSettings: (fn) => ipcRenderer.on('settings', (_e, s) => fn(s)),
  onCursor: (fn) => ipcRenderer.on('cursor', (_e, p) => fn(p)),
  onCovered: (fn) => ipcRenderer.on('covered', (_e, c) => fn(c)),
  onPcm: (fn) => ipcRenderer.on('pcm', (_e, p) => fn(p.rate, p.samples)),
  log: (msg) => ipcRenderer.send('log', String(msg)),
  snapshotReady: () => ipcRenderer.send('ready-for-snapshot'),
  sceneFailed: (id, message) => ipcRenderer.send('scene-failed', String(id), String(message)),
});
