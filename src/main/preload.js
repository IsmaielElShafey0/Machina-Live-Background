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

// State the page must not miss: the settings and whether the desktop is covered. The page only
// starts listening once its scene has loaded, which can take seconds, and a message sent before
// that would be lost (a setting changed meanwhile, a scene set aside because it failed to load).
// So the latest one is kept here and handed over when the page subscribes.
function sticky(channel) {
  const listeners = [];
  let waiting = null; // [payload] while nobody listens
  ipcRenderer.on(channel, (_e, payload) => {
    if (listeners.length) for (const fn of listeners) fn(payload);
    else waiting = [payload];
  });
  return {
    subscribe(fn) {
      listeners.push(fn);
      if (!waiting) return;
      const [payload] = waiting;
      waiting = null;
      Promise.resolve().then(() => fn(payload));
    },
    // What was kept is older than a fresh answer from the main process.
    forget() { waiting = null; },
  };
}

const settings = sticky('settings');
const covered = sticky('covered');
// Also states rather than events: on battery or not, and the track that is playing.
const power = sticky('power');
const nowPlaying = sticky('now-playing');

contextBridge.exposeInMainWorld('machina', {
  demo: arg('demo'),
  snapshot: arg('snapshot'),
  snapshotAt: Number(value('at')) || 3.4,
  wallpaper: arg('wallpaper'),
  // The answer includes `covered`, so both kept messages are superseded by it.
  getSettings: async () => {
    const answer = await ipcRenderer.invoke('get-settings');
    settings.forget();
    covered.forget();
    return answer;
  },
  // fn is also called with the latest message that arrived before the page subscribed.
  onSettings: (fn) => settings.subscribe(fn),
  onCursor: (fn) => ipcRenderer.on('cursor', (_e, p) => fn(p)),
  onCovered: (fn) => covered.subscribe(fn),
  onPcm: (fn) => ipcRenderer.on('pcm', (_e, p) => fn(p.rate, p.samples)),
  // A click on the desktop: { x, y } in the wallpaper's -1..1 coordinates (x right, y down).
  onClick: (fn) => ipcRenderer.on('click', (_e, p) => fn(p)),
  // { title, artist, playing }, or null when nothing is playing.
  onNowPlaying: (fn) => nowPlaying.subscribe(fn),
  // { onBattery }
  onPower: (fn) => power.subscribe(fn),
  // What the page hears and how fast it draws, for the settings window's meters; to be sent about
  // ten times a second, and only while settings.telemetry is true.
  telemetry: (data) => ipcRenderer.send('telemetry', data),
  log: (msg) => ipcRenderer.send('log', String(msg)),
  snapshotReady: () => ipcRenderer.send('ready-for-snapshot'),
  sceneFailed: (id, message) => ipcRenderer.send('scene-failed', String(id), String(message)),
});
