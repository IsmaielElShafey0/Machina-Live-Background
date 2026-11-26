// The phone's stand-in for Electron's preload (src/main/preload.js). The build puts this script in
// front of the wallpaper page's own scripts (scripts/build-web.js), so `window.machina` exists before
// src/renderer/main.js reads it, with the same methods the desktop app gives it. Everything comes
// from the shell page around this frame (mobile/shell.js), which plays the main process: settings,
// what the singer hears, touches, and whether anyone can see the screen.
'use strict';

(() => {
  let shell = null;
  try {
    shell = window.parent !== window ? window.parent.MachinaShell : null;
  } catch {
    shell = null; // a frame of another origin: no shell to talk to
  }
  // Opened on its own (a desktop browser on www/src/renderer/index.html): the renderer has its own
  // stand-in for a missing bridge.
  if (!shell) return;
  window.machina = shell.connect(window);
})();
