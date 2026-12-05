package com.machina.wallpaper;

import android.app.KeyguardManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.util.Log;
import android.view.WindowManager;
import androidx.annotation.Nullable;
import androidx.core.content.ContextCompat;

/**
 * Lock screen mode, the screen's side. With the mode on, the app's own screen shows over the
 * phone's lock screen: the same page and the same world as in the app, nothing built twice. The
 * page hears when it is in front of a locked phone and when that ends (MachinaPlugin's "lock"
 * events), and swaps its controls for the lock screen's few buttons (web/mobile/lock.js).
 *
 * There the screen stays on until the power button, for as long as the mode's second switch is
 * on. Two guards let go of it: a pocket (the proximity sensor says near; a phone without that
 * sensor has no such guard) and a battery at 15% or less that is not charging. The phone's own
 * screen timeout counts again until the guard clears.
 *
 * A visit that LockMode started (the phone locked while the user was elsewhere) ends with the
 * unlock: the screen steps back behind what was open before.
 */
final class LockScreen implements SensorEventListener {

    /** locked: in front of a locked phone. leaving: this unlock sends the screen to the back. */
    interface Listener {
        void lockChanged(boolean locked, boolean leaving);
    }

    private static final String TAG = "MachinaLock";
    private static final int LOW_BATTERY_PERCENT = 15;
    private static final float NEAR_CM = 5f;
    // Static, all three: a screen made again (MainActivity.remake) is the same visit.
    // The screen is the one in front, as far as it can tell: from its start, or LockMode's, until
    // it is left with the phone awake. A phone that goes to sleep leaves it in front.
    private static boolean inFront;
    // The user is elsewhere: the app was left with the phone awake, or its process is new, and no
    // start has brought it in front since. (A new process: Android may make the screen again from
    // what it kept, and hand LockMode's start over only after that. It is still LockMode's visit.)
    private static boolean away = true;
    // This visit was LockMode's start, and the user has not opened the app themselves since.
    private static boolean fromLock;

    private final MainActivity activity;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Runnable recheck = this::check;
    @Nullable
    private Listener listener;
    private boolean created;
    private boolean started;
    private boolean resumed;
    private boolean locked; // as the page was last told
    private boolean told;
    private boolean appKeepAwake; // the app's own "Keep the screen on" (MachinaPlugin.setKeepAwake)
    private boolean holding; // the window keeps the screen on
    private boolean guarding; // the pocket and battery guards are listening
    private boolean near;
    private boolean lowBattery;

    private final BroadcastReceiver screen = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            String action = intent.getAction();
            if (Intent.ACTION_USER_PRESENT.equals(action)) {
                // This word can be old. Android holds it back from an app that rests in the
                // background (frozen) and hands it over when the app wakes, which is the moment
                // LockMode's start brings the screen up over a phone that has locked again. So
                // only a phone that is open ends the visit. One that still closes its lock
                // screen is looked at again (check() ends the visit then).
                if (!keyguardLocked()) {
                    unlocked();
                }
                main.postDelayed(recheck, 300);
                main.postDelayed(recheck, 1_000);
            } else if (Intent.ACTION_SCREEN_OFF.equals(action)) {
                // After the power button the phone locks at once: the page hears it while the
                // screen is dark, and has the lock screen's world ready for the next look. A
                // screen that timed out locks a few seconds later (LockMode.LOOKS_MS).
                main.postDelayed(recheck, 500);
                main.postDelayed(recheck, 6_000);
            } else {
                check();
            }
        }
    };

    private final BroadcastReceiver battery = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            boolean low = low(intent);
            if (low != lowBattery) {
                lowBattery = low;
                keepOn();
            }
        }
    };

    LockScreen(MainActivity activity) {
        this.activity = activity;
    }

    void listen(@Nullable Listener listener) {
        this.listener = listener;
    }

    // ------------------------------------------------------------------ the screen's life

    void onCreate() {
        created = true;
        IntentFilter changes = new IntentFilter(Intent.ACTION_USER_PRESENT);
        changes.addAction(Intent.ACTION_SCREEN_ON);
        changes.addAction(Intent.ACTION_SCREEN_OFF);
        // Exported: the word of an unlock comes from the lock screen's own app, which is not
        // "the system" to Android, and a receiver that is not exported never hears it. Only the
        // system's apps can send these three.
        ContextCompat.registerReceiver(activity, screen, changes, ContextCompat.RECEIVER_EXPORTED);
        modeChanged();
    }

    /** A start reached the screen: LockMode's (marked) or the user's. fresh: it made the screen. */
    void arrived(boolean marked, boolean fresh) {
        if (!marked) {
            fromLock = false;
            away = false;
            return;
        }
        // (away: a phone that starts the screen before it hands over the start has set inFront
        // by now.)
        if (fresh || away || !inFront) {
            fromLock = true; // the user was elsewhere as the phone locked
        }
        away = false;
        inFront = true;
        if (created) {
            check();
        }
    }

    void onStart() {
        started = true;
        inFront = true;
    }

    void onResume() {
        resumed = true;
        away = false; // back in front, by the lock screen's start or the user's own
        if (fromLock && !keyguardLocked()) {
            unlocked(); // the phone opened without a word (no lock screen came, or its news was lost)
        }
        check();
    }

    void onPause() {
        resumed = false;
        keepOn();
    }

    void onStop() {
        started = false;
        PowerManager power = activity.getSystemService(PowerManager.class);
        if (power == null || power.isInteractive()) {
            inFront = false; // left with the phone awake
            away = true;
        }
    }

    void onDestroy() {
        main.removeCallbacksAndMessages(null);
        guard(false);
        if (created) {
            created = false;
            try {
                activity.unregisterReceiver(screen);
            } catch (IllegalArgumentException ignored) {
                // never registered
            }
        }
        listener = null;
    }

    // ------------------------------------------------------------------ locked or not

    /** The mode's switches changed (or were read for the first time): MachinaPlugin.setLockMode. */
    void modeChanged() {
        boolean on = LockMode.get(activity).lockScreen;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            activity.setShowWhenLocked(on);
        } else if (on) {
            activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED);
        } else {
            activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED);
        }
        check();
    }

    @Nullable
    private KeyguardManager keyguard() {
        return activity.getSystemService(KeyguardManager.class);
    }

    private boolean keyguardLocked() {
        KeyguardManager keyguard = keyguard();
        return keyguard != null && keyguard.isKeyguardLocked();
    }

    /** In front of a locked phone, which only the mode makes possible. */
    boolean isLocked() {
        return inFront && LockMode.get(activity).lockScreen && keyguardLocked();
    }

    /** Looks again, and tells the page when it changed. */
    void check() {
        if (!created) {
            return;
        }
        boolean now = isLocked();
        if (locked && !now && !keyguardLocked()) {
            unlocked(); // opened by a fingerprint or a face, and found out here before the word came
            return;
        }
        if (now != locked || !told) {
            tell(now, false);
        }
        keepOn();
    }

    private void tell(boolean now, boolean leaving) {
        locked = now;
        told = true;
        if (listener != null) {
            listener.lockChanged(now, leaving);
        }
    }

    // The phone was unlocked. A visit of the lock screen's own ends here.
    private void unlocked() {
        boolean leaving = fromLock;
        fromLock = false;
        if (locked || !told) {
            tell(false, leaving && started);
        }
        if (leaving && started) {
            CrashLog.trail("lock screen: unlocked, the app's screen steps back");
            try {
                activity.moveTaskToBack(true);
            } catch (RuntimeException e) {
                Log.w(TAG, "the screen could not step back", e);
            }
        }
        keepOn();
    }

    /** Brings up what unlocks this phone: its PIN pad, pattern or fingerprint prompt. */
    void unlock() {
        KeyguardManager keyguard = keyguard();
        if (keyguard == null || !keyguard.isKeyguardLocked()) {
            unlocked(); // open already: only the page had not heard
            return;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            keyguard.requestDismissKeyguard(activity, new KeyguardManager.KeyguardDismissCallback() {
                @Override
                public void onDismissSucceeded() {
                    unlocked();
                }
            });
        } else {
            // Android 7 takes no such request: step back, and the phone's own lock screen is there.
            activity.moveTaskToBack(true);
        }
    }

    // ------------------------------------------------------------------ keeping the screen on

    /** The app's own wish (its "Keep the screen on" switch). On the lock screen the mode decides. */
    void setAppKeepAwake(boolean on) {
        appKeepAwake = on;
        keepOn();
    }

    // One window flag for both: the app's wish while the phone is open, the mode's switch and its
    // guards on the lock screen.
    private void keepOn() {
        if (!created) {
            return;
        }
        boolean want;
        String why = "";
        if (locked) {
            boolean wished = LockMode.get(activity).keepOn;
            guard(wished && resumed);
            want = wished && !near && !lowBattery;
            why = !wished ? "its switch is off" : near ? "in a pocket" : lowBattery ? "battery low" : "";
        } else {
            guard(false);
            want = appKeepAwake;
        }
        if (want == holding) {
            return;
        }
        holding = want;
        if (want) {
            activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        } else {
            activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        }
        if (locked) {
            CrashLog.trail(want ? "lock screen: the screen stays on" : "lock screen: the screen may turn off (" + why + ")");
        }
    }

    // The guards listen only while they decide something: on the lock screen, in view, with the
    // switch on.
    private void guard(boolean on) {
        if (on == guarding) {
            return;
        }
        guarding = on;
        near = false;
        lowBattery = false;
        SensorManager sensors = activity.getSystemService(SensorManager.class);
        if (on) {
            Sensor proximity = sensors == null ? null : sensors.getDefaultSensor(Sensor.TYPE_PROXIMITY);
            if (proximity != null) {
                sensors.registerListener(this, proximity, SensorManager.SENSOR_DELAY_NORMAL);
            }
            // (The battery's state is kept by Android: registering hands over the latest at once.)
            Intent latest = ContextCompat.registerReceiver(activity, battery, new IntentFilter(Intent.ACTION_BATTERY_CHANGED), ContextCompat.RECEIVER_NOT_EXPORTED);
            lowBattery = latest != null && low(latest);
        } else {
            if (sensors != null) {
                sensors.unregisterListener(this);
            }
            try {
                activity.unregisterReceiver(battery);
            } catch (IllegalArgumentException ignored) {
                // not registered
            }
        }
    }

    private static boolean low(Intent battery) {
        int level = battery.getIntExtra(BatteryManager.EXTRA_LEVEL, -1);
        int scale = battery.getIntExtra(BatteryManager.EXTRA_SCALE, 100);
        boolean charging = battery.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) != 0;
        return level >= 0 && scale > 0 && level * 100 / scale <= LOW_BATTERY_PERCENT && !charging;
    }

    @Override
    public void onSensorChanged(SensorEvent event) {
        if (!guarding || event.sensor.getType() != Sensor.TYPE_PROXIMITY || event.values.length == 0) {
            return;
        }
        boolean now = event.values[0] < Math.min(event.sensor.getMaximumRange(), NEAR_CM);
        if (now != near) {
            near = now;
            keepOn();
        }
    }

    @Override
    public void onAccuracyChanged(Sensor sensor, int accuracy) {}
}
