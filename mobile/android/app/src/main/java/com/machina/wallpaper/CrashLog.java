package com.machina.wallpaper;

import android.app.ActivityManager;
import android.app.ApplicationExitInfo;
import android.content.Context;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.Looper;
import android.os.Process;
import android.os.SystemClock;
import android.util.AtomicFile;
import android.util.Log;
import androidx.annotation.Nullable;
import androidx.annotation.RequiresApi;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * What the next "Copy report" needs to say exactly how a Machina process ended. One class for
 * both processes (the app, ":wallpaper"); everything lives in files/diagnostics/, which both
 * processes can read (same uid), each writing only its own files:
 *
 *   crash-app.txt, crash-wallpaper.txt    the last uncaught Java exception of that process:
 *                                         time, pid, thread, stack (Thread default handler)
 *   trail-app.txt, trail-wallpaper.txt    the last ~40 lifecycle events of that process (engine,
 *                                         surface, display, page, render process gone, stalls),
 *                                         so a native crash or ANR, which runs no Java, still
 *                                         leaves what was going on
 *   exits-app.json, exits-wallpaper.json  every ApplicationExitInfo of the package each process
 *                                         has seen, with its ANR or tombstone excerpt, kept past
 *                                         the system's 16-record history
 *
 * MachinaPlugin.getInfo asks lastWallpaperExit() (plain words, for the app's own sentence) and
 * MachinaPlugin.getDiagnostics returns report() for "Copy report".
 */
final class CrashLog {

    private static final String TAG = "MachinaCrashLog";
    private static final String DIR = "diagnostics";
    private static final String WALLPAPER_PROCESS = ":wallpaper";
    private static final int TRAIL_KEEP = 40;
    private static final int TRAIL_MAX_BYTES = 12 * 1024;
    private static final int EXITS_KEEP = 24; // of Machina's own processes, and as many of its pages'
    static final int REPORT_MAX = 7000; // characters, so the report still pastes into a chat
    private static final long STALL_MS = 2500; // main thread this late: its stack goes to the trail
    // An ANR or native crash of Machina's own whose trace is not there yet (a tombstone joins its
    // record a moment after the record appears): read again on later collections, while the
    // system still lists it, at most this many reads and for this long.
    private static final int TRACE_TRIES = 3;
    private static final long TRACE_WAIT_MS = 10 * 60 * 1000;

    private static volatile File dir;
    private static volatile String proc = "app";
    private static volatile Handler io;
    private static final Object exitsLock = new Object();

    private CrashLog() {}

    // ------------------------------------------------------------------ setup

    /** From Application.onCreate, before anything else of Machina runs in this process. */
    static synchronized void install(Context context, String which) {
        if (dir != null) {
            return;
        }
        Context app = context.getApplicationContext();
        proc = which;
        File d = new File(app.getFilesDir(), DIR);
        //noinspection ResultOfMethodCallIgnored
        d.mkdirs();
        dir = d;
        HandlerThread thread = new HandlerThread("machina-diag", Process.THREAD_PRIORITY_BACKGROUND);
        thread.start();
        io = new Handler(thread.getLooper());

        final Thread.UncaughtExceptionHandler previous = Thread.getDefaultUncaughtExceptionHandler();
        Thread.setDefaultUncaughtExceptionHandler((t, error) -> {
            try {
                writeJavaCrash(t, error);
            } catch (Throwable ignored) {
                // never in the way of the crash itself
            }
            if (previous != null) {
                previous.uncaughtException(t, error); // Android's: logs, tells the system, kills
            } else {
                Process.killProcess(Process.myPid());
                System.exit(10);
            }
        });

        trail("process start pid=" + Process.myPid() + " sdk=" + Build.VERSION.SDK_INT + " " + Build.MANUFACTURER + " " + Build.MODEL);
        // How the processes before this one ended, saved now: the system keeps only 16 exit
        // records per package uid, and WebView's page (renderer) processes, which end often,
        // share them, so a wallpaper crash leaves that history after a few page restarts. Each
        // process start saves the new ones (and each getInfo and report, see there).
        io.post(() -> collectExits(app));
    }

    /** Runs r on the diagnostics thread: reading exit records and traces can take a moment. */
    static void later(Runnable r) {
        Handler h = io;
        if (h == null || !h.post(r)) {
            r.run();
        }
    }

    // ------------------------------------------------------------------ Java crashes

    private static void writeJavaCrash(Thread t, Throwable error) throws IOException {
        File d = dir;
        if (d == null) {
            return;
        }
        StringWriter stack = new StringWriter();
        error.printStackTrace(new PrintWriter(stack));
        String text = "time=" + System.currentTimeMillis()
            + "\npid=" + Process.myPid()
            + "\nprocess=" + proc
            + "\nthread=" + t.getName()
            + "\n" + ExitTrace.cut(stack.toString(), 6000);
        AtomicFile file = new AtomicFile(new File(d, "crash-" + proc + ".txt"));
        FileOutputStream out = file.startWrite();
        try {
            out.write(text.getBytes(StandardCharsets.UTF_8));
            file.finishWrite(out);
        } catch (IOException e) {
            file.failWrite(out);
            throw e;
        }
        // The trail too, synchronously: the io thread will not run again.
        appendTrail(stamp(System.currentTimeMillis()) + " uncaught " + error.getClass().getName() + " on " + t.getName());
    }

    // ------------------------------------------------------------------ the trail

    /** One line about what this process is doing; cheap, written off the calling thread. */
    static void trail(String event) {
        Handler h = io;
        if (h == null) {
            return;
        }
        final String line = stamp(System.currentTimeMillis()) + " " + event;
        Log.i(TAG, proc + ": " + event);
        h.post(() -> appendTrail(line));
    }

    private static void appendTrail(String line) {
        File d = dir;
        if (d == null) {
            return;
        }
        File file = new File(d, "trail-" + proc + ".txt");
        try {
            if (file.length() > TRAIL_MAX_BYTES) {
                List<String> keep = tail(readText(file, TRAIL_MAX_BYTES * 2), TRAIL_KEEP - 1);
                try (FileOutputStream out = new FileOutputStream(file, false)) {
                    out.write((String.join("\n", keep) + "\n").getBytes(StandardCharsets.UTF_8));
                }
            }
            // Appended with write(): it is in the page cache the moment this returns, so it
            // outlives a native crash or kill of this process a millisecond later.
            try (FileOutputStream out = new FileOutputStream(file, true)) {
                out.write((line.replace('\n', ' ') + "\n").getBytes(StandardCharsets.UTF_8));
            }
        } catch (IOException e) {
            Log.w(TAG, "trail", e);
        }
    }

    // ------------------------------------------------------------------ main thread stalls

    private static volatile long pong;
    private static boolean watching; // io thread only
    private static boolean stallReported; // io thread only
    private static final Handler mainHandler = new Handler(Looper.getMainLooper());
    // One of each, so that removeCallbacks finds the tick: never two tick loops at once.
    private static final Runnable TICK = CrashLog::tick;
    private static final Runnable PONG = () -> pong = SystemClock.uptimeMillis();
    // Told on the main thread, once it runs again, that it was late by more than STALL_MS.
    @Nullable
    private static volatile Runnable stallListener;

    static void onStall(@Nullable Runnable listener) {
        stallListener = listener;
    }

    /**
     * While the wallpaper can be seen (touches arrive, and a main thread late by 5 s with one
     * pending is an input ANR): a tick a second on the io thread; a main thread more than
     * STALL_MS late gets its stack written to the trail before the system kills the process.
     * A frozen process freezes this thread too, so freezing leaves no false stall. Switched on
     * the io thread itself, so a tick running at that moment cannot post a second loop.
     */
    static void watchMain(boolean on) {
        Handler h = io;
        if (h == null) {
            return;
        }
        h.post(() -> {
            if (watching == on) {
                return;
            }
            watching = on;
            h.removeCallbacks(TICK);
            if (on) {
                pong = SystemClock.uptimeMillis();
                stallReported = false;
                h.post(TICK);
            }
        });
    }

    private static void tick() {
        Handler h = io;
        if (!watching || h == null) {
            return;
        }
        long now = SystemClock.uptimeMillis();
        long late = now - pong;
        if (late > STALL_MS && !stallReported) {
            stallReported = true;
            StringBuilder s = new StringBuilder("main thread stalled " + late + " ms at");
            StackTraceElement[] stack = Looper.getMainLooper().getThread().getStackTrace();
            for (int i = 0; i < Math.min(10, stack.length); i++) {
                s.append(" | ").append(stack[i]);
            }
            appendTrail(stamp(System.currentTimeMillis()) + " " + s);
            Runnable listener = stallListener;
            if (listener != null) {
                mainHandler.post(listener);
            }
        } else if (late <= STALL_MS) {
            stallReported = false;
        }
        mainHandler.post(PONG);
        h.removeCallbacks(TICK);
        h.postDelayed(TICK, 1000);
    }

    // ------------------------------------------------------------------ exit records

    /** Reads the package's exit records and saves the new ones, with their traces. */
    static void collectExits(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R || dir == null) {
            return;
        }
        synchronized (exitsLock) {
            try {
                ActivityManager am = context.getSystemService(ActivityManager.class);
                String pkg = context.getPackageName();
                List<ApplicationExitInfo> exits = am.getHistoricalProcessExitReasons(pkg, 0, 0);
                AtomicFile file = new AtomicFile(new File(dir, "exits-" + proc + ".json"));
                Map<String, JSONObject> seen = load(file.getBaseFile());
                long now = System.currentTimeMillis();
                boolean changed = false;
                for (ApplicationExitInfo exit : exits) {
                    String key = exit.getPid() + "@" + exit.getTimestamp();
                    JSONObject known = seen.get(key);
                    if (known == null) {
                        seen.put(key, describe(exit, pkg, now));
                        changed = true;
                    } else if (known.has("traceTries")) {
                        readTraceAgain(known, exit, now);
                        changed = true;
                    }
                }
                if (changed) {
                    save(file, trim(seen.values()));
                }
            } catch (RuntimeException e) {
                Log.w(TAG, "exit reasons", e);
            }
        }
    }

    @RequiresApi(Build.VERSION_CODES.R)
    private static JSONObject describe(ApplicationExitInfo exit, String pkg, long now) {
        JSONObject o = new JSONObject();
        try {
            String name = exit.getProcessName() == null ? "" : exit.getProcessName();
            String who = name.equals(pkg) ? "app" : name.equals(pkg + WALLPAPER_PROCESS) ? "wallpaper" : "renderer";
            String[] sub = ExitTrace.subreason(exit.toString());
            String description = String.valueOf(exit.getDescription());
            o.put("who", who);
            o.put("time", exit.getTimestamp());
            o.put("pid", exit.getPid());
            o.put("reason", exit.getReason());
            o.put("reasonName", reasonName(exit.getReason()));
            o.put("sub", toInt(sub[0]));
            o.put("subName", sub[1]);
            o.put("status", exit.getStatus()); // the signal for SIGNALED and CRASH_NATIVE
            o.put("importance", exit.getImportance());
            o.put("pssMb", exit.getPss() / 1024);
            o.put("rssMb", exit.getRss() / 1024);
            // The words that say the GPU hung end a long description: searched in all of it.
            o.put("gpu", exit.getReason() == ApplicationExitInfo.REASON_ANR ? ExitTrace.gpuHang(description) : "");
            o.put("description", ExitTrace.cut(description, 300));
            if (wantsTrace(who, exit.getReason())) {
                o.put("traceTries", 0);
                o.put("traceSince", now);
                readTraceAgain(o, exit, now);
            }
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
        return o;
    }

    // Machina's own ANRs and native crashes. A page process's trace is WebView's, and long.
    private static boolean wantsTrace(String who, int reason) {
        return !"renderer".equals(who) && (reason == 6 || reason == 5); // ANR, CRASH_NATIVE
    }

    // One more read of the trace of o; after TRACE_TRIES reads or TRACE_WAIT_MS without one, o
    // stays without.
    @RequiresApi(Build.VERSION_CODES.R)
    private static void readTraceAgain(JSONObject o, ApplicationExitInfo exit, long now) {
        int tries = o.optInt("traceTries") + 1;
        String[] trace = readTrace(exit);
        try {
            if (!trace[0].isEmpty()) {
                o.put("trace", trace[0]);
                if (o.optString("gpu").isEmpty()) {
                    o.put("gpu", trace[1]);
                }
                o.remove("traceTries");
                o.remove("traceSince");
            } else if (tries >= TRACE_TRIES || now - o.optLong("traceSince", now) > TRACE_WAIT_MS) {
                o.remove("traceTries"); // the system kept none
                o.remove("traceSince");
            } else {
                o.put("traceTries", tries);
            }
        } catch (JSONException e) {
            Log.w(TAG, "trace", e);
        }
    }

    // { excerpt, GPU line } of the trace the system keeps for exit; { "", "" } while it has none.
    // Kept in a global circular buffer: read as soon as it is there, it may be gone later.
    @RequiresApi(Build.VERSION_CODES.R)
    private static String[] readTrace(ApplicationExitInfo exit) {
        boolean anr = exit.getReason() == ApplicationExitInfo.REASON_ANR;
        try (InputStream in = exit.getTraceInputStream()) {
            if (in == null) {
                return new String[] { "", "" };
            }
            byte[] trace = readUpTo(in, anr ? 512 * 1024 : 4 * 1024 * 1024);
            if (trace.length == 0) {
                return new String[] { "", "" };
            }
            if (anr) {
                String text = new String(trace, StandardCharsets.UTF_8);
                return new String[] { ExitTrace.anr(text, 12), ExitTrace.gpuHang(ExitTrace.subject(text)) };
            }
            return new String[] { ExitTrace.tombstone(trace, 10), "" };
        } catch (IOException | RuntimeException e) {
            Log.w(TAG, "exit trace", e);
            return new String[] { "", "" };
        }
    }

    static String reasonName(int reason) {
        switch (reason) {
            case 1: return "EXIT_SELF";
            case 2: return "SIGNALED";
            case 3: return "LOW_MEMORY";
            case 4: return "CRASH";
            case 5: return "CRASH_NATIVE";
            case 6: return "ANR";
            case 7: return "INITIALIZATION_FAILURE";
            case 8: return "PERMISSION_CHANGE";
            case 9: return "EXCESSIVE_RESOURCE_USAGE";
            case 10: return "USER_REQUESTED";
            case 11: return "USER_STOPPED";
            case 12: return "DEPENDENCY_DIED";
            case 13: return "OTHER";
            case 14: return "FREEZER";
            case 15: return "PACKAGE_STATE_CHANGE";
            case 16: return "PACKAGE_UPDATED";
            default: return "UNKNOWN(" + reason + ")";
        }
    }

    // For the app's own sentence: "Your phone put its own wallpaper back (it crashed)".
    static String inWords(int reason, int sub) {
        switch (reason) {
            case 4: // CRASH
            case 7: // INITIALIZATION_FAILURE
                return "it crashed";
            case 5: // CRASH_NATIVE: for a WebGL page mostly the GPU driver; the report's trace says
                return "it crashed, most likely in the graphics driver";
            case 6: // ANR
                return "it stopped responding";
            case 3: // LOW_MEMORY
                return "the phone needed memory";
            case 14: // FREEZER
                return "the phone froze it";
            case 2: // SIGNALED
            case 10: // USER_REQUESTED
            case 11: // USER_STOPPED
                return "it was stopped";
            case 15: // PACKAGE_STATE_CHANGE
            case 16: // PACKAGE_UPDATED
                return "it was updated";
            default:
                return sub == 25 ? "it was updated" : "it stopped"; // 25: SUBREASON_PACKAGE_UPDATE
        }
    }

    // ActivityManager.RunningAppProcessInfo importance, in words: the wallpaper is 125 while the
    // screen is on (WallpaperManagerService binds it with BIND_FOREGROUND_SERVICE_WHILE_AWAKE).
    static String importanceName(int importance) {
        if (importance <= 100) return "foreground";
        if (importance <= 125) return "foreground service (screen on)";
        if (importance <= 200) return "visible";
        if (importance <= 230) return "perceptible";
        if (importance <= 300) return "service";
        if (importance <= 325) return "top, screen off";
        if (importance <= 350) return "can't save state";
        if (importance <= 400) return "cached";
        return "gone";
    }

    // ------------------------------------------------------------------ for the app

    /** How the wallpaper's process last ended: plain words and when. */
    static final class Stop {
        final String words; // "" when no end is known
        final long at; // epoch ms, 0 when none

        Stop(String words, long at) {
            this.words = words;
            this.at = at;
        }
    }

    /**
     * The wallpaper process's last end, from the system's records and the saved ones. Quick, for
     * getInfo at every start and resume; the records are saved, traces and all, on the io thread.
     */
    static Stop lastWallpaperExit(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R || dir == null) {
            return new Stop("", 0);
        }
        Context app = context.getApplicationContext();
        later(() -> collectExits(app));
        String pkg = app.getPackageName();
        long at = 0;
        int reason = 0;
        int sub = 0;
        try {
            ActivityManager am = app.getSystemService(ActivityManager.class);
            ApplicationExitInfo newest = null;
            for (ApplicationExitInfo exit : am.getHistoricalProcessExitReasons(pkg, 0, 0)) {
                if ((pkg + WALLPAPER_PROCESS).equals(exit.getProcessName()) && (newest == null || exit.getTimestamp() > newest.getTimestamp())) {
                    newest = exit;
                }
            }
            if (newest != null) {
                at = newest.getTimestamp();
                reason = newest.getReason();
                sub = toInt(ExitTrace.subreason(newest.toString())[0]);
            }
        } catch (RuntimeException e) {
            Log.w(TAG, "exit reasons", e);
        }
        for (JSONObject o : savedExits()) {
            if ("wallpaper".equals(o.optString("who")) && o.optLong("time") > at) {
                at = o.optLong("time");
                reason = o.optInt("reason");
                sub = o.optInt("sub");
            }
        }
        return at == 0 ? new Stop("", 0) : new Stop(inWords(reason, sub), at);
    }

    /**
     * For "Copy report": a line per process first (the wallpaper, the app, the pages), then each
     * end with its trace, the last Java crashes and the last events of both processes. Reads
     * traces: not on the UI thread.
     */
    static String report(Context context) {
        if (dir == null) {
            return "";
        }
        Context app = context.getApplicationContext();
        collectExits(app); // what happened since this process last looked
        List<JSONObject> all = savedExits();
        Map<String, Integer> running = running(app);
        StringBuilder out = new StringBuilder();
        out.append(summary("Wallpaper", "wallpaper", all, running.get("wallpaper")));
        try {
            out.append('\n').append(WallpaperHealth.describe(app));
        } catch (RuntimeException e) {
            Log.w(TAG, "wallpaper health", e);
        }
        out.append('\n').append(summary("App", "app", all, running.get("app")));
        int renderers = 0;
        int rendererLowMemory = 0;
        int rendererCrash = 0;
        for (JSONObject o : all) {
            if ("renderer".equals(o.optString("who"))) {
                int reason = o.optInt("reason");
                renderers++;
                if (reason == 3) rendererLowMemory++;
                if (reason == 4 || reason == 5) rendererCrash++;
            }
        }
        out.append("\nWeb pages: ").append(renderers == 0 ? "no ends recorded" : renderers + " page processes ended ("
            + rendererLowMemory + " for memory, " + rendererCrash + " crashed)");

        out.append("\n\nProcess ends, newest first:");
        int shown = 0;
        for (JSONObject o : all) {
            String who = o.optString("who");
            if ("renderer".equals(who) || shown++ >= 8) {
                continue;
            }
            int reason = o.optInt("reason");
            out.append("\n  ").append(stamp(o.optLong("time"))).append(' ').append(who).append(": ").append(what(o))
                .append(o.optLong("rssMb") > 0 ? ", rss " + o.optLong("rssMb") + " MB" : "")
                .append(o.optLong("pssMb") > 0 ? ", pss " + o.optLong("pssMb") + " MB" : "");
            String gpu = o.optString("gpu");
            if (!gpu.isEmpty()) {
                out.append("\n    ").append(gpu);
            }
            String description = o.optString("description");
            String trace = o.optString("trace");
            // An ANR's trace starts with the same words ("Subject: ..."); without a trace, the
            // description is all there is ("bg anr: Input dispatching timed out" for a frozen
            // process).
            if (!description.isEmpty() && !"null".equals(description) && !"crash".equals(description) && (reason != 6 || trace.isEmpty())) {
                out.append("\n    ").append(ExitTrace.cut(description, 160));
            }
            if (!trace.isEmpty()) {
                for (String line : trace.split("\n")) {
                    out.append("\n    ").append(ExitTrace.cut(line, 160));
                }
            } else if (wantsTrace(who, reason)) {
                out.append("\n    ").append(o.has("traceTries") ? "no trace yet (read again later)" : "the system kept no trace");
            }
        }
        if (shown == 0) {
            out.append(" none recorded");
        }
        for (String p : new String[] { "wallpaper", "app" }) {
            String crash = readText(new File(dir, "crash-" + p + ".txt"), 4000);
            if (!crash.isEmpty()) {
                out.append("\n\nLast Java crash, ").append(p).append(":\n  ")
                    .append(String.join("\n  ", head(crash, 16)));
            }
        }
        String trail = readText(new File(dir, "trail-wallpaper.txt"), TRAIL_MAX_BYTES * 2);
        if (!trail.isEmpty()) {
            out.append("\n\nWallpaper's last events:\n  ").append(String.join("\n  ", tail(trail, 14)));
        }
        String appTrail = readText(new File(dir, "trail-app.txt"), TRAIL_MAX_BYTES * 2);
        if (!appTrail.isEmpty()) {
            out.append("\n\nApp's last events:\n  ").append(String.join("\n  ", tail(appTrail, 8)));
        }
        String text = out.toString();
        return text.length() <= REPORT_MAX ? text : ExitTrace.cut(text, REPORT_MAX - 3);
    }

    // "Wallpaper: running (pid 5761). Last ended 11-28 15:36:49, 3 min ago: CRASH_NATIVE, signal
    // 11, foreground. 3 ends kept: CRASH_NATIVE 2, ANR 1."
    private static String summary(String label, String who, List<JSONObject> all, @Nullable Integer pid) {
        StringBuilder s = new StringBuilder(label).append(": ").append(pid == null ? "not running" : "running (pid " + pid + ")");
        JSONObject last = null;
        Map<String, Integer> counts = new LinkedHashMap<>();
        int n = 0;
        for (JSONObject o : all) {
            if (!who.equals(o.optString("who"))) {
                continue;
            }
            if (last == null) {
                last = o;
            }
            n++;
            String name = o.optString("reasonName");
            Integer before = counts.get(name);
            counts.put(name, before == null ? 1 : before + 1);
        }
        if (last == null) {
            return s.append(", no ends recorded.").toString();
        }
        s.append(". Last ended ").append(stamp(last.optLong("time"))).append(", ").append(ago(last.optLong("time"))).append(": ").append(what(last));
        if (!last.optString("gpu").isEmpty()) {
            s.append(", GPU hang");
        }
        s.append(". ").append(n).append(n == 1 ? " end kept." : " ends kept:");
        if (n > 1) {
            String sep = " ";
            for (Map.Entry<String, Integer> c : counts.entrySet()) {
                s.append(sep).append(c.getKey()).append(' ').append(c.getValue());
                sep = ", ";
            }
            s.append('.');
        }
        return s.toString();
    }

    // "ANR / input dispatching timeout anr, foreground service (screen on)"
    private static String what(JSONObject o) {
        int reason = o.optInt("reason");
        String sub = o.optString("subName");
        return o.optString("reasonName")
            + (sub.isEmpty() || "UNKNOWN".equals(sub) ? "" : " / " + sub.toLowerCase(Locale.ROOT))
            + (reason == 2 || reason == 5 ? ", signal " + o.optInt("status") : "")
            + ", " + importanceName(o.optInt("importance"));
    }

    // Machina's processes that run now: "app" and "wallpaper", with their pids.
    private static Map<String, Integer> running(Context context) {
        Map<String, Integer> out = new HashMap<>();
        try {
            ActivityManager am = context.getSystemService(ActivityManager.class);
            List<ActivityManager.RunningAppProcessInfo> list = am == null ? null : am.getRunningAppProcesses();
            String pkg = context.getPackageName();
            if (list != null) {
                for (ActivityManager.RunningAppProcessInfo p : list) {
                    if (pkg.equals(p.processName)) out.put("app", p.pid);
                    else if ((pkg + WALLPAPER_PROCESS).equals(p.processName)) out.put("wallpaper", p.pid);
                }
            }
        } catch (RuntimeException e) {
            Log.w(TAG, "processes", e);
        }
        return out;
    }

    // Both processes' saved records, newest first. Where both saved one, the copy with a trace.
    private static List<JSONObject> savedExits() {
        Map<String, JSONObject> merged = new LinkedHashMap<>();
        File d = dir;
        if (d == null) {
            return new ArrayList<>();
        }
        for (String p : new String[] { "app", "wallpaper" }) {
            for (Map.Entry<String, JSONObject> e : load(new File(d, "exits-" + p + ".json")).entrySet()) {
                JSONObject before = merged.get(e.getKey());
                if (before == null || (before.optString("trace").isEmpty() && !e.getValue().optString("trace").isEmpty())) {
                    merged.put(e.getKey(), e.getValue());
                }
            }
        }
        return newest(merged.values(), Integer.MAX_VALUE);
    }

    // ------------------------------------------------------------------ small helpers

    // Read straight from the file, not through AtomicFile.openRead: that deletes a ".new" file it
    // finds, which may be the other process's write in progress. A rename replaces the file whole.
    private static Map<String, JSONObject> load(File file) {
        Map<String, JSONObject> out = new LinkedHashMap<>();
        String text = readText(file, 1024 * 1024);
        if (text.isEmpty()) {
            return out;
        }
        try {
            JSONArray list = new JSONArray(text);
            for (int i = 0; i < list.length(); i++) {
                JSONObject o = list.getJSONObject(i);
                out.put(o.optInt("pid") + "@" + o.optLong("time"), o);
            }
        } catch (JSONException e) {
            Log.w(TAG, "exits file", e);
        }
        return out;
    }

    private static void save(AtomicFile file, List<JSONObject> list) {
        FileOutputStream out = null;
        try {
            out = file.startWrite();
            out.write(new JSONArray(list).toString().getBytes(StandardCharsets.UTF_8));
            file.finishWrite(out);
        } catch (IOException e) {
            if (out != null) {
                file.failWrite(out);
            }
        }
    }

    // The newest EXITS_KEEP of Machina's own processes and as many page processes: pages end
    // often and would push a wallpaper crash out.
    private static List<JSONObject> trim(Iterable<JSONObject> all) {
        List<JSONObject> own = new ArrayList<>();
        List<JSONObject> pages = new ArrayList<>();
        for (JSONObject o : all) {
            ("renderer".equals(o.optString("who")) ? pages : own).add(o);
        }
        List<JSONObject> out = newest(own, EXITS_KEEP);
        out.addAll(newest(pages, EXITS_KEEP));
        return out;
    }

    private static List<JSONObject> newest(Iterable<JSONObject> all, int keep) {
        List<JSONObject> list = new ArrayList<>();
        for (JSONObject o : all) {
            list.add(o);
        }
        list.sort((a, b) -> Long.compare(b.optLong("time"), a.optLong("time")));
        return list.size() > keep ? new ArrayList<>(list.subList(0, keep)) : list;
    }

    private static int toInt(String s) {
        try {
            return Integer.parseInt(s);
        } catch (NumberFormatException e) {
            return 0;
        }
    }

    private static byte[] readUpTo(InputStream in, int max) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] chunk = new byte[16 * 1024];
        int n;
        while (out.size() < max && (n = in.read(chunk, 0, Math.min(chunk.length, max - out.size()))) > 0) {
            out.write(chunk, 0, n);
        }
        return out.toByteArray();
    }

    private static String readText(@Nullable File file, int max) {
        if (file == null || !file.exists()) {
            return "";
        }
        try (InputStream in = new FileInputStream(file)) {
            return new String(readUpTo(in, max), StandardCharsets.UTF_8).trim();
        } catch (IOException e) {
            return "";
        }
    }

    private static List<String> head(String text, int n) {
        String[] lines = text.trim().split("\n");
        List<String> out = new ArrayList<>();
        for (int i = 0; i < Math.min(n, lines.length); i++) {
            out.add(lines[i]);
        }
        return out;
    }

    private static List<String> tail(String text, int n) {
        String[] lines = text.trim().split("\n");
        List<String> out = new ArrayList<>();
        for (int i = Math.max(0, lines.length - n); i < lines.length; i++) {
            out.add(lines[i]);
        }
        return out;
    }

    private static String stamp(long epochMs) {
        return new SimpleDateFormat("MM-dd HH:mm:ss", Locale.ROOT).format(new Date(epochMs));
    }

    private static String ago(long epochMs) {
        long minutes = Math.max(0, (System.currentTimeMillis() - epochMs) / 60000);
        if (minutes < 60) return minutes + " min ago";
        if (minutes < 48 * 60) return (minutes / 60) + " h ago";
        return (minutes / 1440) + " days ago";
    }
}
