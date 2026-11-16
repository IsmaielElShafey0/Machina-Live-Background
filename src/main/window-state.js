'use strict';

// Where the settings window was left, so it opens there again. No Electron in here.

const { isPlain } = require('./checks');

const VIEW = /^[a-z][a-z0-9-]{0,31}$/;
const isView = (v) => typeof v === 'string' && VIEW.test(v);
const whole = (v) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 1e6;

// settings.window as the file holds it → { bounds: { x, y, width, height } | null, maximized, view }.
function cleanWindowState(v) {
  if (!isPlain(v)) return undefined;
  const b = v.bounds;
  const bounds = isPlain(b) && [b.x, b.y, b.width, b.height].every(whole) && b.width > 0 && b.height > 0
    ? { x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) } : null;
  return { bounds, maximized: v.maximized === true, view: isView(v.view) ? v.view : '' };
}

const overlap = (a, b) => Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x))
  * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));

// The remembered rectangle, made to fit a display that exists now: the monitor it was on may be
// gone or smaller. areas: the work areas of the displays. → { x, y, width, height }, or null when
// there is nothing usable to restore (the window then opens centred at its default size).
function fitBounds(saved, areas, { minWidth, minHeight }) {
  if (!saved || !areas.length) return null;
  // The display that shows most of it; none at all means it was left on a monitor that is gone.
  const area = areas.reduce((best, a) => (overlap(saved, a) > overlap(saved, best) ? a : best), areas[0]);
  const width = Math.min(Math.max(saved.width, minWidth), area.width);
  const height = Math.min(Math.max(saved.height, minHeight), area.height);
  const x = Math.min(Math.max(saved.x, area.x), area.x + area.width - width);
  const y = Math.min(Math.max(saved.y, area.y), area.y + area.height - height);
  return { x, y, width, height };
}

module.exports = { isView, cleanWindowState, fitBounds };
