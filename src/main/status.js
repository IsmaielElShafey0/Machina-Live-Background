'use strict';

// What the wallpaper is doing, in words (tray, settings window, log), and the two small things the
// wallpaper page and the settings window tell each other through the main process. No Electron.

const { isPlain, cleanText } = require('./checks');

const PAUSE_LABELS = {
  user: 'by you',
  asleep: 'PC asleep',
  locked: 'screen locked',
  battery: 'on battery',
  covered: 'behind a fullscreen app',
};

// Why the wallpaper stands still: a key of PAUSE_LABELS, or '' while it is live. The person's own
// pause comes first, because it is the one the menu can undo.
function pauseReason({ paused, asleep, locked, battery, covered }) {
  if (paused) return 'user';
  if (asleep) return 'asleep';
  if (locked) return 'locked';
  if (battery) return 'battery';
  return covered ? 'covered' : '';
}

// What the wallpaper does, from what is known about the desktop and the rules the user set
// (settings.whenCovered: 'pause' | 'slow' | 'keep', settings.onBattery: 'keep' | 'saver' | 'pause').
//   stopped  the page is told to stop drawing: nobody can see it, or the battery rule says so
//   slowed   it draws at a low frame rate behind a fullscreen app
//   hidden   stopped, or paused by the user: nothing needs to be sent to the page
//   reason   why it stands still, '' while it is live (also while slowed)
function runState({ covered, whenCovered, locked, asleep, onBattery, batteryRule, paused }) {
  const battery = !!onBattery && batteryRule === 'pause';
  const behind = !!covered && whenCovered === 'pause';
  const stopped = behind || !!locked || !!asleep || battery;
  return {
    stopped,
    slowed: !!covered && whenCovered === 'slow' && !stopped,
    hidden: stopped || !!paused,
    reason: pauseReason({ paused, asleep, locked, battery, covered: behind }),
  };
}

const stateLabel = (reason) => (reason ? `Paused (${PAUSE_LABELS[reason] || reason})` : 'Live');

// Windows cuts a tray tooltip at 127 characters.
const trayTooltip = (sceneName, reason) => `Machina — ${sceneName} — ${stateLabel(reason)}`.slice(0, 127);

// How far the taskbar (on any edge) reaches into a display, in CSS pixels: the HUD moves clear of it.
function hudInset(bounds, workArea) {
  const gap = (v) => Math.max(0, Math.round(v));
  return {
    left: gap(workArea.x - bounds.x),
    top: gap(workArea.y - bounds.y),
    right: gap(bounds.x + bounds.width - (workArea.x + workArea.width)),
    bottom: gap(bounds.y + bounds.height - (workArea.y + workArea.height)),
  };
}

const unit = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0);
const count = (v, max) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(max, v)) : 0);

// The wallpaper page's report for the settings window's meters. The page runs code from added
// wallpapers and the settings window is trusted with far more, so only the known fields get
// through, as plain numbers and short words. → null for anything that is not a report.
function cleanTelemetry(t) {
  if (!isPlain(t)) return null;
  return {
    status: cleanText(t.status, 24),
    source: cleanText(t.source, 24),
    level: unit(t.level),
    bass: unit(t.bass),
    voice: unit(t.voice),
    jaw: unit(t.jaw),
    beat: unit(t.beat),
    beats: Math.floor(count(t.beats, 1e9)),
    silentFor: count(t.silentFor, 1e5),
    sleep: unit(t.sleep),
    fps: count(t.fps, 1000),
    ms: count(t.ms, 10000),
    bars: Array.isArray(t.bars) ? t.bars.slice(0, 24).map(unit) : [],
  };
}

module.exports = { PAUSE_LABELS, pauseReason, runState, stateLabel, trayTooltip, hudInset, cleanTelemetry };
