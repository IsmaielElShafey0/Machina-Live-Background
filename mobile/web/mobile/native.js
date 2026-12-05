// The phone's native side, through Capacitor: lifecycle and the back button (@capacitor/app),
// storage (@capacitor/preferences) and Machina's own plugin (keep the screen on; Android: capture
// what the phone plays, open the live wallpaper's picker, show over the lock screen). In a desktop
// browser, which is how the shell is tried out (npm run serve), each one is missing and the shell
// does without.

const cap = typeof window !== 'undefined' ? window.Capacitor : undefined; // (no window: the unit tests)

export const platform = cap && typeof cap.getPlatform === 'function' ? cap.getPlatform() : 'web';
export const native = platform === 'android' || platform === 'ios';

function plugin(name) {
  if (!native || !cap.isPluginAvailable(name)) return null;
  try {
    return cap.registerPlugin(name);
  } catch {
    return null;
  }
}

export const App = plugin('App');
export const Preferences = plugin('Preferences');
export const Machina = plugin('Machina');

// What this phone can do that the shell needs to know before offering it.
export async function features() {
  // sharing: Android still shares what the phone plays (kept on for the live wallpaper). liveWallpaper:
  // Machina can be the wallpaper (Android); wallpaper: it is, on the home or lock screen.
  // home/lock: which screens have Machina (lock is null where Android can't tell); wallpaperLost:
  // it was set and the phone put another back; stillWallpaper: a picture can be set (every phone).
  // resting: the live world crashed and a still picture stands in for it until restUntil
  // (WallpaperHealth.java); batteryExempt: the phone lets Machina run in the background freely.
  // lockMode: the app can show over the lock screen (Android); lockOverlay: it may come up by
  // itself when the phone locks; lockNames: this build can read the name of the song another app
  // plays (only one made with -PsongTitles: Play Protect blocks an APK from a file that can);
  // lockTitles: the user allowed it.
  const out = { lockMode: false, lockOverlay: false, lockNames: false, lockTitles: false, systemAudio: false, systemAudioWhy: 'Only Android 10 and newer can share what other apps play.', keepAwake: false, sharing: false, liveWallpaper: false, wallpaper: false, home: false, lock: null, wallpaperLost: false, stillWallpaper: false, manufacturer: '', lastExit: '', lastExitAt: 0, resting: false, restUntil: 0, restWhy: '', batteryExempt: false, refreshRate: 0, modeHz: 0, modes: [], askedHz: 0, thermal: '', headroom: -1, powerSave: false, sdk: 0 };
  if (!Machina) return out;
  try {
    return { ...out, ...(await Machina.getInfo()) };
  } catch {
    return out;
  }
}

// What Android recorded about how Machina's processes ended, for the diagnostics report (Copy
// report): plain text, '' where there is nothing.
export async function diagnostics() {
  if (!Machina || typeof Machina.getDiagnostics !== 'function') return '';
  try {
    const r = await Machina.getDiagnostics();
    return (r && typeof r.text === 'string' && r.text) || '';
  } catch {
    return '';
  }
}

export async function keepAwake(on) {
  if (Machina) {
    try {
      await Machina.setKeepAwake({ on: !!on });
      return;
    } catch {
      // fall through to the browser's own wake lock
    }
  }
  try {
    if (on && navigator.wakeLock && !keepAwake.lock) keepAwake.lock = await navigator.wakeLock.request('screen');
    if (!on && keepAwake.lock) {
      await keepAwake.lock.release();
      keepAwake.lock = null;
    }
  } catch {
    keepAwake.lock = null; // no wake lock here: the screen may dim
  }
}
