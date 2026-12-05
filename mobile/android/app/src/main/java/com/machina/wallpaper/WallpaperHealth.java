package com.machina.wallpaper;

import android.app.ActivityManager;
import android.app.ApplicationExitInfo;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.AtomicFile;
import android.util.Log;
import androidx.annotation.Nullable;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Keeps Machina the phone's wallpaper when its world can't run there.
 *
 * Android gives a live wallpaper that keeps dying a short rope: two ends of its process within ten
 * seconds, or a process that crashes again within about two minutes (its service is then not
 * started again in time), and the phone's own wallpaper comes back for good. A world that crashes
 * the graphics driver on some phone would do exactly that, every time, and the user would only see
 * that Machina "does not stay".
 *
 * So the wallpaper's process remembers how the one before it ended (the system's exit records) and
 * builds its world only when that is safe:
 *
 *   - after a crash (a Java or native crash, a process that stopped responding) the world rests
 *     and the still picture of the world shows instead (WallpaperPoster, drawn straight onto the
 *     wallpaper's surface: no display, no window, no web view), for HOLD_MS: 2.5 minutes after
 *     the first crash, then longer each time, up to a day. No two crashes are ever close enough
 *     for Android to give up on Machina;
 *   - a process that starts right after the last one ended builds nothing for SETTLE_MS,
 *     whatever ended it;
 *   - stopped by the phone three times in ten minutes with the world running: ten minutes' rest;
 *   - a phone that has just started is busy: nothing is built in its first 45 seconds;
 *   - a phone that showed a black screen in place of a world that drew (dark) rests it the same
 *     way as a crash, with the picture in its place;
 *   - once the world has run in view for three minutes, what went wrong before is forgotten;
 *   - a new version of Machina starts afresh: what the one before it did is forgotten, and ends
 *     from before it was installed are not counted.
 *
 * It also says whether the wallpaper may take touches (touchOk). A process whose main thread is
 * late with a touch for five seconds is stopped as "not responding", and a world that builds or
 * a GPU that is busy can make it that late. So a process that ended that way takes no touches from
 * then on (until the app is updated), and one whose main thread was seen stalling while it took
 * touches takes none for ten minutes.
 *
 * The state lives in files/wallpaper-health.json, written by the wallpaper's process. The app
 * reads it (status) to say what the wallpaper is doing, and may ask for another go (tryAgain),
 * which never shortens the rest after the latest crash to less than the first hold.
 */
final class WallpaperHealth {

    private static final String TAG = "MachinaWallpaper";
    /** From the app: the rest was changed in the file; read it again and try. */
    static final String ACTION_RETRY = "com.machina.wallpaper.RETRY";
    private static final String FILE = "wallpaper-health.json";
    private static final String WALLPAPER_PROCESS = ":wallpaper";

    static final long[] HOLD_MS = { 150_000L, 10 * 60_000L, 60 * 60_000L, 6 * 3600_000L, 24 * 3600_000L };
    private static final long RECENT_MS = 60_000L;
    private static final long SETTLE_MS = 15_000L;
    private static final int KILL_LIMIT = 3;
    private static final long KILL_WINDOW_MS = 10 * 60_000L;
    private static final long KILL_HOLD_MS = 10 * 60_000L;
    private static final long HEALTHY_MS = 3 * 60_000L;
    private static final long BOOT_MS = 45_000L;
    private static final long CALM_MS = 10 * 60_000L;

    /** What is kept between processes. */
    static final class State {
        int strikes; // crashes (and black screens, dark) in a row
        long until; // the world rests until then (wall clock); 0: it does not
        String why = ""; // what ended the process that began the rest, in plain words
        long counted; // when the last end counted here happened (the exit record's time)
        boolean live; // a world was building or running when this was written
        boolean calm; // a process here stopped responding: no touches are taken any more
        long installed; // when the version this was written by was installed (lastUpdateTime)
        final List<Long> kills = new ArrayList<>(); // ends that were not crashes, world running

        static State from(@Nullable JSONObject o) {
            State s = new State();
            if (o == null) {
                return s;
            }
            s.strikes = Math.max(0, Math.min(HOLD_MS.length, o.optInt("strikes")));
            s.until = o.optLong("until");
            s.why = o.optString("why");
            s.counted = o.optLong("counted");
            s.live = o.optBoolean("live");
            s.calm = o.optBoolean("calm");
            s.installed = o.optLong("installed");
            JSONArray kills = o.optJSONArray("kills");
            for (int i = 0; kills != null && i < kills.length(); i++) {
                s.kills.add(kills.optLong(i));
            }
            return s;
        }

        JSONObject json() {
            JSONObject o = new JSONObject();
            try {
                o.put("strikes", strikes);
                o.put("until", until);
                o.put("why", why);
                o.put("counted", counted);
                o.put("live", live);
                o.put("calm", calm);
                o.put("installed", installed);
                o.put("kills", new JSONArray(kills));
            } catch (JSONException e) {
                throw new IllegalStateException(e);
            }
            return o;
        }
    }

    /** How a process ended: when, the exit record's reason and subreason, and the signal. */
    static final class End {
        final long time;
        final int reason;
        final int sub;
        final int status;

        End(long time, int reason, int sub, int status) {
            this.time = time;
            this.reason = reason;
            this.sub = sub;
            this.status = status;
        }
    }

    // A crash of Machina's own: a Java crash (4), a native one (5), a process that stopped
    // responding (6) or could not start (7); and a deadly signal the system has not yet named a
    // native crash (the tombstone joins its record a moment after the process is gone).
    static boolean isCrash(int reason, int status) {
        if (reason == 4 || reason == 5 || reason == 6 || reason == 7) {
            return true;
        }
        return reason == 2 && (status == 4 || status == 5 || status == 6 || status == 7 || status == 8 || status == 11 || status == 31);
    }

    // Stopped from outside or gone of its own accord, not a crash: it exited (1), was signaled
    // (2), the phone needed memory (3), it used too much (9), what it depends on died (12),
    // "other" (13, what phone makers' power managers mostly say), frozen (14). Not: updated,
    // stopped by the user, a permission taken away.
    static boolean isKill(int reason) {
        return reason == 1 || reason == 2 || reason == 3 || reason == 9 || reason == 12 || reason == 13 || reason == 14;
    }

    /**
     * Counts the end of the process before this one into s. Returns what it means for now:
     * true when the world should also wait SETTLE_MS (the end was moments ago).
     */
    static boolean count(State s, End end, long now) {
        if (end.time <= s.counted) {
            return false; // counted by an earlier start (a start with no end in between: a reboot)
        }
        boolean wasLive = s.live;
        s.counted = end.time;
        if (isCrash(end.reason, end.status)) {
            s.strikes = Math.min(s.strikes + 1, HOLD_MS.length);
            s.until = end.time + HOLD_MS[s.strikes - 1];
            s.why = CrashLog.inWords(end.reason == 2 ? 5 : end.reason, end.sub);
            if (end.reason == 6) {
                s.calm = true; // not responding: mostly with a touch waiting
            }
        } else if (end.reason == 16 || end.sub == 25) {
            s.calm = false; // a new version of Machina: touches get another chance
        } else if (wasLive && isKill(end.reason)) {
            s.kills.add(end.time);
            while (!s.kills.isEmpty() && end.time - s.kills.get(0) > KILL_WINDOW_MS) {
                s.kills.remove(0);
            }
            if (s.kills.size() >= KILL_LIMIT) {
                s.kills.clear();
                s.until = Math.max(s.until, end.time + KILL_HOLD_MS);
                s.why = CrashLog.inWords(end.reason, end.sub) + ", three times in ten minutes";
            }
        }
        return now - end.time < RECENT_MS;
    }

    // ------------------------------------------------------------------ in the wallpaper's process

    @Nullable
    private static WallpaperHealth instance;

    private final Context app;
    private final Handler main = new Handler(Looper.getMainLooper());
    private State state = new State();
    private long settleUntil; // SystemClock.elapsedRealtime(); 0: no wait
    private int running; // engines whose world runs in view
    private long runningSince;
    private long ranFor;
    private long calmUntil; // SystemClock.elapsedRealtime(); no touches before
    private final Runnable well = this::well;

    /** The wallpaper process's own, read once: on the main thread, before the first engine builds. */
    static WallpaperHealth of(Context context) {
        if (instance == null) {
            instance = new WallpaperHealth(context.getApplicationContext());
        }
        return instance;
    }

    private WallpaperHealth(Context app) {
        this.app = app;
        long now = System.currentTimeMillis();
        try {
            state = State.from(read(app));
            if (renew(state, installedAt(app))) {
                CrashLog.trail("a new version of Machina: earlier trouble forgotten");
            }
            End end = lastEnd(app);
            boolean settle = false;
            if (end != null && end.time < state.installed) {
                // The version before this one ended that way: not this one's doing.
                state.counted = Math.max(state.counted, end.time);
                settle = now - end.time < RECENT_MS;
            } else if (end != null) {
                long before = state.until;
                int strikes = state.strikes;
                settle = count(state, end, now);
                if (state.until != before || state.strikes != strikes) {
                    CrashLog.trail("the last process " + CrashLog.reasonName(end.reason) + " " + ago(now - end.time) + " ago: strikes " + state.strikes
                        + (state.until > now ? ", still picture for " + ago(state.until - now) : ""));
                }
            }
            if (settle) {
                settleUntil = SystemClock.elapsedRealtime() + SETTLE_MS;
            }
            if (SystemClock.elapsedRealtime() < BOOT_MS) {
                settleUntil = Math.max(settleUntil, BOOT_MS); // the phone has only just started
            }
        } catch (RuntimeException e) {
            Log.w(TAG, "the wallpaper's health could not be read", e);
            state = new State();
        }
        state.live = false;
        write(app, state.json()); // now, not later: the next start must find it whatever happens
    }

    /**
     * A state that another version of Machina wrote starts afresh: what made the one before it
     * crash may be what this one fixes. True when there was trouble to forget.
     */
    static boolean renew(State s, long installed) {
        if (installed == 0 || s.installed == installed) {
            return false;
        }
        boolean trouble = s.strikes > 0 || s.until != 0 || s.calm || !s.kills.isEmpty();
        s.strikes = 0;
        s.until = 0;
        s.why = "";
        s.calm = false;
        s.kills.clear();
        s.installed = installed;
        return trouble;
    }

    // The saved state as this version of Machina sees it (renew): for the app's process too, which
    // may read the file before the wallpaper's process has started under the new version.
    private static State saved(Context app) {
        State s = State.from(read(app));
        renew(s, installedAt(app));
        return s;
    }

    // When this version of Machina was installed; 0 when Android won't say.
    private static long installedAt(Context app) {
        try {
            return app.getPackageManager().getPackageInfo(app.getPackageName(), 0).lastUpdateTime;
        } catch (PackageManager.NameNotFoundException | RuntimeException e) {
            return 0;
        }
    }

    /** How long the world must still wait, in ms; 0: it may be built now. */
    long waitMs() {
        long now = System.currentTimeMillis();
        long longest = HOLD_MS[HOLD_MS.length - 1];
        if (state.until - now > longest + 60_000L) {
            state.until = now + longest; // the clock was set back
            save();
        }
        long rest = Math.max(0, state.until - now);
        long settle = settleUntil == 0 ? 0 : Math.max(0, settleUntil - SystemClock.elapsedRealtime());
        return Math.max(rest, settle);
    }

    /** Whether the wait is a rest after trouble (a long one), not just the start's settling. */
    boolean resting() {
        return state.until > System.currentTimeMillis();
    }

    /** Whether the wallpaper may take touches now (see the top of this file). */
    boolean touchOk() {
        return !state.calm && SystemClock.elapsedRealtime() >= calmUntil;
    }

    /** How long until touches may be taken, in ms: 0 for now, Long.MAX_VALUE for not at all. */
    long touchWait() {
        return state.calm ? Long.MAX_VALUE : Math.max(0, calmUntil - SystemClock.elapsedRealtime());
    }

    /** The main thread stalled while touches were taken: none for a while. Returns how long, in ms. */
    long stalled() {
        calmUntil = SystemClock.elapsedRealtime() + CALM_MS;
        return CALM_MS;
    }

    /**
     * The phone showed a black screen in place of a world that drew: the world rests as after a
     * crash, longer each time, and the picture shows instead.
     */
    void dark() {
        state.strikes = Math.min(state.strikes + 1, HOLD_MS.length);
        state.until = System.currentTimeMillis() + HOLD_MS[state.strikes - 1];
        state.why = "this phone showed it as a black screen";
        save();
    }

    /** A world starts to build in this process. */
    void building() {
        if (!state.live) {
            state.live = true;
            save();
        }
    }

    /** No world is left in this process (dropped, not lost): an end from here on is not its doing. */
    void idle() {
        if (state.live) {
            state.live = false;
            save();
        }
    }

    /** A world started (or stopped) running where it can be seen. Balanced calls, main thread. */
    void running(boolean on) {
        long now = SystemClock.elapsedRealtime();
        if (on) {
            if (running++ == 0) {
                runningSince = now;
                main.removeCallbacks(well);
                main.postDelayed(well, Math.max(0, HEALTHY_MS - ranFor));
            }
        } else if (running > 0 && --running == 0) {
            ranFor += now - runningSince;
            main.removeCallbacks(well);
        }
    }

    private void well() {
        if (state.strikes == 0 && state.kills.isEmpty() && state.until == 0) {
            return;
        }
        state.strikes = 0;
        state.kills.clear();
        state.until = 0;
        state.why = "";
        CrashLog.trail("the world ran in view for three minutes: earlier trouble forgotten");
        save();
    }

    /** The app changed the rest (tryAgain): what it wrote counts from here on. */
    void reload() {
        try {
            State saved = State.from(read(app));
            state.until = saved.until;
            state.why = saved.why;
            state.strikes = saved.strikes;
            settleUntil = 0;
        } catch (RuntimeException e) {
            Log.w(TAG, "the wallpaper's health could not be read again", e);
        }
    }

    private void save() {
        JSONObject json = state.json();
        CrashLog.later(() -> write(app, json));
    }

    // ------------------------------------------------------------------ for the app's process

    /** How the wallpaper is doing: { resting, until, why, strikes }. */
    static JSONObject status(Context context) {
        State s = saved(context.getApplicationContext());
        JSONObject o = new JSONObject();
        try {
            o.put("resting", s.until > System.currentTimeMillis());
            o.put("until", s.until);
            o.put("why", s.why);
            o.put("strikes", s.strikes);
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
        return o;
    }

    /**
     * The user asks for the live world again. At once, unless the last crash was moments ago:
     * the first hold after a crash stays (see the top of this file). Returns the new status.
     */
    static JSONObject tryAgain(Context context) {
        Context app = context.getApplicationContext();
        State s = saved(app);
        long now = System.currentTimeMillis();
        long floor = s.strikes > 0 ? s.counted + HOLD_MS[0] : 0;
        s.until = floor > now ? floor : 0;
        write(app, s.json());
        app.sendBroadcast(new Intent(ACTION_RETRY).setPackage(app.getPackageName()));
        return status(app);
    }

    /** One line for the report: "Live world: resting, still picture until 12-03 14:05 (it crashed), stopped 2 times in a row". */
    static String describe(Context context) {
        State s = saved(context.getApplicationContext());
        long now = System.currentTimeMillis();
        if (s.until > now) {
            return "Live world: resting, still picture until " + new SimpleDateFormat("MM-dd HH:mm", Locale.US).format(new Date(s.until))
                + (s.why.isEmpty() ? "" : " (" + s.why + ")") + ", stopped " + s.strikes + (s.strikes == 1 ? " time" : " times") + " in a row"
                + (s.calm ? ", takes no touches" : "");
        }
        return "Live world: allowed" + (s.strikes > 0 ? ", " + s.strikes + (s.strikes == 1 ? " stop" : " stops") + " not yet forgotten" : "")
            + (s.calm ? ", takes no touches (it stopped responding before)" : "");
    }

    // ------------------------------------------------------------------ the file and the records

    @Nullable
    private static JSONObject read(Context app) {
        AtomicFile file = new AtomicFile(new File(app.getFilesDir(), FILE));
        if (!file.getBaseFile().exists()) {
            return null;
        }
        try {
            return new JSONObject(new String(file.readFully(), StandardCharsets.UTF_8));
        } catch (IOException | JSONException e) {
            return null; // half a file, or none: as if nothing had happened
        }
    }

    private static synchronized void write(Context app, JSONObject json) {
        AtomicFile file = new AtomicFile(new File(app.getFilesDir(), FILE));
        FileOutputStream out = null;
        try {
            out = file.startWrite();
            out.write(json.toString().getBytes(StandardCharsets.UTF_8));
            file.finishWrite(out);
        } catch (IOException e) {
            if (out != null) {
                file.failWrite(out);
            }
            Log.w(TAG, "the wallpaper's health could not be saved", e);
        }
    }

    // The newest end of the wallpaper's process. Android 11+: the system's exit records. Before:
    // only its last Java crash is known (CrashLog's file).
    @Nullable
    private static End lastEnd(Context app) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            try {
                ActivityManager am = app.getSystemService(ActivityManager.class);
                String name = app.getPackageName() + WALLPAPER_PROCESS;
                ApplicationExitInfo newest = null;
                for (ApplicationExitInfo exit : am.getHistoricalProcessExitReasons(app.getPackageName(), 0, 0)) {
                    if (name.equals(exit.getProcessName()) && (newest == null || exit.getTimestamp() > newest.getTimestamp())) {
                        newest = exit;
                    }
                }
                if (newest == null) {
                    return null;
                }
                int sub = 0;
                try {
                    sub = Integer.parseInt(ExitTrace.subreason(newest.toString())[0]);
                } catch (RuntimeException ignored) {
                    // no subreason in this record
                }
                return new End(newest.getTimestamp(), newest.getReason(), sub, newest.getStatus());
            } catch (RuntimeException e) {
                Log.w(TAG, "exit reasons", e);
                return null;
            }
        }
        File crash = new File(new File(app.getFilesDir(), "diagnostics"), "crash-wallpaper.txt");
        return crash.exists() ? new End(crash.lastModified(), 4, 0, 0) : null;
    }

    private static String ago(long ms) {
        long s = Math.max(0, ms / 1000);
        return s < 120 ? s + " s" : s < 7200 ? (s / 60) + " min" : (s / 3600) + " h";
    }
}
