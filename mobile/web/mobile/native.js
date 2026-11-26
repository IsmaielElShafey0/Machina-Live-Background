// The phone's native side, through Capacitor: lifecycle and the back button (@capacitor/app),
// storage (@capacitor/preferences) and Machina's own plugin (keep the screen on; Android: capture
// what the phone plays, open the live wallpaper's picker). In a desktop browser, which is how the
// shell is tried out (npm run serve), each one is missing and the shell does without.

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
  const out = { systemAudio: false, systemAudioWhy: 'Only Android 10 and newer can share what other apps play.', keepAwake: false, sharing: false, liveWallpaper: false, wallpaper: false, sdk: 0 };
  if (!Machina) return out;
  try {
    return { ...out, ...(await Machina.getInfo()) };
  } catch {
    return out;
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
