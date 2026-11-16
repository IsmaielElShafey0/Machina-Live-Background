'use strict';

// Runs first in every web wallpaper page Machina hosts (src/main/protocol.js puts it in <head>). It
// speaks the APIs web wallpapers are written for:
//   Wallpaper Engine  window.wallpaperRegisterAudioListener(fn): fn(128 levels, 64 left + 64 right)
//                     window.wallpaperPropertyListener = { applyUserProperties(props), setPaused(paused) }
//   Lively            window.livelyAudioListener(levels), window.livelyPropertyListener(name, value)
// and moves and clicks the mouse over the page. Machina's wallpaper page (src/renderer/kinds/web.js)
// posts { machina: 1, type: 'audio' | 'properties' | 'cursor' | 'click' | 'paused' } messages.
(() => {
  const audioListeners = [];
  window.wallpaperRegisterAudioListener = (fn) => {
    if (typeof fn === 'function') audioListeners.push(fn);
  };

  const safely = (fn, ...args) => {
    try {
      fn(...args);
    } catch (err) {
      console.error(err);
    }
  };

  window.addEventListener('message', (e) => {
    if (e.source !== window.parent) return;
    const m = e.data;
    if (!m || m.machina !== 1) return;
    if (m.type === 'audio') {
      for (const fn of audioListeners) safely(fn, m.bins.slice());
      if (typeof window.livelyAudioListener === 'function') safely(window.livelyAudioListener, m.bins.slice());
    } else if (m.type === 'properties') {
      const we = window.wallpaperPropertyListener;
      if (we && typeof we.applyUserProperties === 'function') safely(() => we.applyUserProperties(m.we));
      if (typeof window.livelyPropertyListener === 'function') {
        for (const [key, value] of Object.entries(m.lively)) safely(window.livelyPropertyListener, key, value);
      }
    } else if (m.type === 'cursor') {
      const init = { clientX: m.x, clientY: m.y, screenX: m.x, screenY: m.y, bubbles: true, cancelable: true, view: window };
      const target = document.elementFromPoint(m.x, m.y) || document.documentElement;
      target.dispatchEvent(new PointerEvent('pointermove', { ...init, pointerType: 'mouse', isPrimary: true }));
      target.dispatchEvent(new MouseEvent('mousemove', init));
    } else if (m.type === 'click') {
      // A click on the desktop: the press, the release and the click a real left button gives.
      const init = { clientX: m.x, clientY: m.y, screenX: m.x, screenY: m.y, button: 0, bubbles: true, cancelable: true, view: window };
      const pointer = { ...init, pointerType: 'mouse', isPrimary: true };
      const target = document.elementFromPoint(m.x, m.y) || document.documentElement;
      target.dispatchEvent(new PointerEvent('pointerdown', { ...pointer, buttons: 1 }));
      target.dispatchEvent(new MouseEvent('mousedown', { ...init, buttons: 1, detail: 1 }));
      target.dispatchEvent(new PointerEvent('pointerup', pointer));
      target.dispatchEvent(new MouseEvent('mouseup', { ...init, detail: 1 }));
      target.dispatchEvent(new MouseEvent('click', { ...init, detail: 1 }));
    } else if (m.type === 'paused') {
      const we = window.wallpaperPropertyListener;
      if (we && typeof we.setPaused === 'function') safely(() => we.setPaused(!!m.paused));
    }
  });
})();
