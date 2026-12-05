package com.machina.wallpaper;

import android.app.ActivityManager;
import android.app.AlarmManager;
import android.app.Application;
import android.app.KeyguardManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.media.AudioManager;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.provider.Settings;
import android.util.AtomicFile;
import android.util.Log;
import androidx.annotation.Nullable;
import androidx.core.content.ContextCompat;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.List;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Lock screen mode, the part both processes share: the mode's two switches as the app last saved
 * them, and the app's screen brought to the front once the phone has locked, so that the next look
 * at the phone shows the world instead of the phone's own lock screen (MainActivity shows over
 * it: LockScreen).
 *
 * The start comes from the wallpaper's process when it runs (Android keeps it running while
 * Machina is the wallpaper, and stops telling a closed app about the screen), else from the
 * app's. Android lets an app that is not in front start a screen only with "Display over other
 * apps" (SYSTEM_ALERT_WINDOW): without it nothing is started, and the mode still works whenever
 * Machina was the app in front as the phone locked.
 */
final class LockMode {

    private static final String TAG = "MachinaLock";
    /** Marks a start as the lock screen's own, not the user's (MainActivity, LockScreen). */
    static final String EXTRA_FROM_LOCK = "com.machina.wallpaper.FROM_LOCK";
    private static final String FILE = "lock-mode.json";
    // When the lock screen is looked for, counted from the screen going off. After the power
    // button Android puts it up at once. After the screen timed out it waits for "lock after
    // screen timeout" first: 5 seconds unless changed, 30 minutes at most.
    private static final long[] LOOKS_MS = { 300, 6_000, 17_000, 33_000, 65_000, 125_000, 305_000, 605_000, 1_805_000 };
    // A phone with no PIN, pattern or password may have no lock screen at all, and nothing tells
    // an app which: there the looking ends after the usual wait.
    private static final int LOOKS_UNSECURED = 2;

    /** The mode's switches: show over the lock screen at all, and keep the screen on there. */
    static final class Choice {
        final boolean lockScreen;
        final boolean keepOn;

        Choice(boolean lockScreen, boolean keepOn) {
            this.lockScreen = lockScreen;
            this.keepOn = keepOn;
        }
    }

    private static final Choice OFF = new Choice(false, true);
    @Nullable
    private static volatile Choice known; // the app's process: what it last saved or read

    private LockMode() {}

    /** The switches as the app has them. For the app's process: the wallpaper's uses read(). */
    static Choice get(Context context) {
        Choice choice = known;
        if (choice == null) {
            choice = read(context);
            known = choice;
        }
        return choice;
    }

    // Saved in one step (write, then rename), like the wallpaper's settings: the wallpaper's
    // process reads this file as the phone locks, and must never find half of it.
    static void save(Context context, boolean lockScreen, boolean keepOn) {
        known = new Choice(lockScreen, keepOn);
        AtomicFile file = new AtomicFile(new File(context.getFilesDir(), FILE));
        FileOutputStream out = null;
        try {
            String json = new JSONObject().put("lockScreen", lockScreen).put("lockKeepOn", keepOn).toString();
            out = file.startWrite();
            out.write(json.getBytes(StandardCharsets.UTF_8));
            file.finishWrite(out);
        } catch (IOException | JSONException e) {
            if (out != null) {
                file.failWrite(out);
            }
            Log.w(TAG, "the lock screen's switches could not be saved", e);
        }
    }

    /** The switches as saved, read anew: a few bytes, once each time the screen goes off. */
    static Choice read(Context context) {
        try {
            AtomicFile file = new AtomicFile(new File(context.getFilesDir(), FILE));
            JSONObject saved = new JSONObject(new String(file.readFully(), StandardCharsets.UTF_8));
            return new Choice(saved.optBoolean("lockScreen", false), saved.optBoolean("lockKeepOn", true));
        } catch (IOException | JSONException | RuntimeException e) {
            return OFF; // never saved: the mode is off
        }
    }

    // ------------------------------------------------------------------ the start

    /** From MachinaApp, in both processes: watch the screen go off for as long as the process lives. */
    static void install(Application app, boolean wallpaperProcess) {
        IntentFilter screen = new IntentFilter(Intent.ACTION_SCREEN_OFF);
        screen.addAction(Intent.ACTION_SCREEN_ON);
        try {
            ContextCompat.registerReceiver(app, new Watch(app, wallpaperProcess), screen, ContextCompat.RECEIVER_NOT_EXPORTED);
        } catch (RuntimeException e) {
            Log.w(TAG, "the screen could not be watched; lock screen mode starts with the app only", e);
        }
    }

    private static final class Watch extends BroadcastReceiver implements AlarmManager.OnAlarmListener {

        private final Application app;
        private final boolean wallpaperProcess;
        private final Handler main = new Handler(Looper.getMainLooper());
        private final Runnable first = this::look;
        private int look = -1; // which of LOOKS_MS comes next; -1: not looking
        private long offAt; // when the screen went off (SystemClock.elapsedRealtime)

        Watch(Application app, boolean wallpaperProcess) {
            this.app = app;
            this.wallpaperProcess = wallpaperProcess;
        }

        @Override
        public void onReceive(Context context, Intent intent) {
            try {
                stop();
                if (Intent.ACTION_SCREEN_OFF.equals(intent.getAction())) {
                    offAt = SystemClock.elapsedRealtime();
                    look = 0;
                    main.postDelayed(first, LOOKS_MS[0]);
                }
            } catch (RuntimeException e) { // never in the way of the wallpaper, whose process this may be
                Log.w(TAG, "screen change not handled", e);
            }
        }

        @Override
        public void onAlarm() {
            look();
        }

        private void stop() {
            if (look < 0) {
                return;
            }
            look = -1;
            main.removeCallbacks(first);
            AlarmManager alarms = app.getSystemService(AlarmManager.class);
            if (alarms != null) {
                alarms.cancel(this);
            }
        }

        // The lock screen is up: the app's screen goes in front of it. Not up yet: look again
        // later, with an alarm (a sleeping phone runs no timers).
        private void look() {
            try {
                if (look < 0) {
                    return;
                }
                KeyguardManager keyguard = app.getSystemService(KeyguardManager.class);
                if (keyguard == null || !wanted()) {
                    look = -1;
                    return;
                }
                if (keyguard.isKeyguardLocked()) {
                    look = -1;
                    bringUp();
                    return;
                }
                look++;
                AlarmManager alarms = app.getSystemService(AlarmManager.class);
                if (alarms == null || look >= (keyguard.isDeviceSecure() ? LOOKS_MS.length : LOOKS_UNSECURED)) {
                    look = -1;
                    return;
                }
                alarms.set(AlarmManager.ELAPSED_REALTIME_WAKEUP, offAt + LOOKS_MS[look], "machina.lock", this, main);
            } catch (RuntimeException e) {
                look = -1;
                Log.w(TAG, "the lock screen start failed", e);
            }
        }

        // Only with the mode on and the permission given, while the screen is still off (a look
        // that runs late must not land on a call or an alarm that woke the phone), with no call
        // going on, and from one process only.
        private boolean wanted() {
            if (!read(app).lockScreen || !Settings.canDrawOverlays(app)) {
                return false;
            }
            PowerManager power = app.getSystemService(PowerManager.class);
            if (power == null || power.isInteractive()) {
                return false;
            }
            AudioManager audio = app.getSystemService(AudioManager.class);
            if (audio != null && audio.getMode() != AudioManager.MODE_NORMAL) {
                return false; // ringing or in a call: that screen stays in front
            }
            return wallpaperProcess || !wallpaperRuns();
        }

        private boolean wallpaperRuns() {
            ActivityManager activities = app.getSystemService(ActivityManager.class);
            List<ActivityManager.RunningAppProcessInfo> ours = activities == null ? null : activities.getRunningAppProcesses();
            if (ours != null) {
                for (ActivityManager.RunningAppProcessInfo process : ours) {
                    if (process.processName != null && process.processName.endsWith(":wallpaper")) {
                        return true;
                    }
                }
            }
            return false;
        }

        private void bringUp() {
            Intent start = new Intent(app, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT | Intent.FLAG_ACTIVITY_NO_ANIMATION)
                .putExtra(EXTRA_FROM_LOCK, true);
            app.startActivity(start);
            CrashLog.trail("lock screen: the app's screen brought up, " + (SystemClock.elapsedRealtime() - offAt) + " ms after the screen went off");
        }
    }
}
