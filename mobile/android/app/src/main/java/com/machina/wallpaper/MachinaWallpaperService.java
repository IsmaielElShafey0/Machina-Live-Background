package com.machina.wallpaper;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Presentation;
import android.app.WallpaperColors;
import android.app.WallpaperManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Insets;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.service.wallpaper.WallpaperService;
import android.util.AtomicFile;
import android.util.Log;
import android.view.Display;
import android.view.MotionEvent;
import android.view.PixelCopy;
import android.view.Surface;
import android.view.SurfaceHolder;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.ImageView;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.core.content.ContextCompat;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebViewAssetLoader;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.atomic.AtomicInteger;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Machina as the phone's live wallpaper, behind the home screen and on the lock screen (Android
 * only: iOS does not let apps make live wallpapers).
 *
 * A wallpaper draws into a Surface, not into a view. So each engine hands its Surface to a private
 * virtual display and shows a Presentation on that display, holding a WebView that runs the same
 * web app as the Machina app (www, which Capacitor copies into the APK's assets, served here by
 * WebViewAssetLoader). Its page, wallpaper.html, plays the desktop app's main process for the
 * unchanged wallpaper renderer the way the app's own shell does, without the controls: the world
 * and colors come from the app's saved settings, touches become the cursor and clicks, and
 * nothing is drawn while the wallpaper can't be seen.
 *
 * The service runs in a process of its own (":wallpaper"). Android puts its default wallpaper
 * back when a live wallpaper's process keeps dying, and in the app's process the wallpaper died
 * whenever the app did: swiped away, cleaned up in the background, or its page's process ending.
 * So nothing static is shared with the app: settings come by broadcast (MachinaPlugin
 * settingsSaved) or from the saved file, and what the phone plays comes through SystemAudioLink
 * and on to the page as ArrayBuffers on "MachinaPcm" (base64 in a script call where the WebView
 * can't). When the page can't run, the world's picture shows instead of black (WallpaperPoster),
 * and the page is tried again. CrashLog keeps how this process ended, for the app's report.
 *
 * What keeps Machina the wallpaper on phones where its world has trouble:
 *   - the picture goes straight onto the surface the moment there is one, and the display, the
 *     window and the page are built only once the wallpaper is seen, so a start is never black
 *     and costs nothing while nobody looks;
 *   - WallpaperHealth says when the world may be built at all: after a crash of this process the
 *     picture stays for a while, longer each time, so Android never sees the crash loop that
 *     makes it put the phone's own wallpaper back;
 *   - a process holds one world: the engine that is seen builds it, and an engine that is
 *     covered gives its own up for it (the picker's preview once the wallpaper is set), as does
 *     one covered for ten minutes or when the phone asks for memory;
 *   - a phone that shows a black screen in place of a world that draws (the wallpaper reads
 *     its own surface back, lookAtSurface) gets the picture instead, as after a crash;
 *   - touches are taken only once a world has drawn for a few seconds: a main thread that is
 *     late with a touch for five seconds gets its process stopped as "not responding", and a
 *     world that builds, or draws its first frames, can make it late (WallpaperHealth.touchOk
 *     has the rest).
 */
public class MachinaWallpaperService extends WallpaperService {

    static final String TAG = "MachinaWallpaper";
    // The app saved new settings (MachinaPlugin.settingsSaved), with them as JSON when they fit.
    static final String ACTION_SETTINGS = "com.machina.wallpaper.SETTINGS";
    static final String EXTRA_JSON = "json";
    private static final String HOST = "appassets.androidplatform.net";
    private static final String PAGE = "https://" + HOST + "/wallpaper.html";
    // Where @capacitor/preferences keeps the app's settings (web/mobile/store.js).
    private static final String PREFERENCES = "CapacitorStorage";
    private static final String SETTINGS_KEY = "machina.settings.v1";
    private static final long TAP_MS = 350;
    private static final long MOVE_MS = 33; // cursor updates at the wallpaper's 30 fps
    // A wallpaper that could not start (no web view, no display) tries again after these waits,
    // then each time it comes into view.
    private static final long[] RETRY_MS = { 1000, 5000, 30000 };
    // A new page after the page's process ended or the system closed its window. The third time
    // within five minutes, the picture stays until the wallpaper is seen after a quiet spell.
    private static final long[] RESTART_MS = { 2000, 10000, 60000 };
    private static final long TROUBLE_WINDOW_MS = 5 * 60 * 1000;
    private static final int TROUBLE_LIMIT = 3;
    // The page shows the same picture itself once it runs (wallpaper.js): then this one fades.
    private static final long POSTER_HOLD_MS = 800;
    private static final long POSTER_FADE_MS = 400;
    // The world is built once the wallpaper has been in view this long: a new surface is reported
    // seen and covered again in one breath, and the home screen's own way in (an app closing, the
    // unlock) should have the phone to itself. The picture shows meanwhile.
    private static final long SEEN_MS = 400;
    // Touches come this long after a world's first frames: those are its heaviest (shaders are
    // compiled, textures go to the GPU), and nobody misses a ripple in a world that just appeared.
    private static final long TOUCH_AFTER_MS = 8000;
    // This long after a world's first frames, the wallpaper looks at what its surface shows and
    // writes it to the trail. A phone that shows nothing of a world that draws can't be told from
    // one whose world never started any other way. Black twice, LOOK_AGAIN_MS apart: the world
    // rests and its picture shows (WallpaperHealth.dark).
    private static final long LOOK_MS = 6000;
    private static final long LOOK_AGAIN_MS = 4000;
    private static final int BLACK = 8; // no channel of any pixel brighter, of 255
    // Covered this long, the page is let go and its memory with it: a small process is not the
    // one a phone's cleaner picks. The picture shows until the wallpaper is seen again.
    private static final long IDLE_MS = 10 * 60 * 1000;
    // A wait this long gets its picture by any means, a canvas included (WallpaperPoster).
    private static final long LASTING_MS = 60 * 1000;
    private static final long LONGEST_TIMER_MS = 60 * 60 * 1000;

    // The settings the app last sent. Null until it sends any: the saved copy is read then.
    private static volatile String latestSettings;
    // The app's copy of its settings for this process (MachinaPlugin.settingsSaved), in files/.
    static final String SETTINGS_FILE = "wallpaper-settings.json";

    @Override
    public void onCreate() {
        // Two processes of one app may not share a web view's data folder (Android 9+). MachinaApp
        // set it already, earlier still; again here in case it could not (harmless while no web
        // view exists in this process).
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            try {
                WebView.setDataDirectorySuffix("wallpaper");
            } catch (IllegalStateException e) {
                // This process ran a web view already (an earlier wallpaper service): its folder
                // was set by MachinaApp before that.
                Log.d(TAG, "the web views' data folder was set before");
            }
        }
        super.onCreate();
        CrashLog.trail("service created");
        // A process kept from an earlier wallpaper may hold settings from before; the saved copy
        // is newer than anything kept from then.
        latestSettings = null;
        // How the process before this one ended, and so whether a world may be built now.
        health = WallpaperHealth.of(this);
        CrashLog.onStall(this::stalled);
    }

    // The main thread was late by seconds (CrashLog.watchMain) while a touch could have waited
    // on it: no touches for a while, so the next time it is late none does. Late while no engine
    // takes touches (a web view that starts, a world that builds) harms nothing.
    private void stalled() {
        boolean taken = false;
        for (MachinaEngine e : engines) {
            taken |= e.touching;
        }
        if (!taken || !health.touchOk()) {
            return;
        }
        health.stalled();
        CrashLog.trail("the main thread stalled with touches on: none for ten minutes");
        for (MachinaEngine e : engines) {
            e.touchesChanged(); // (each asks again by itself when the ten minutes are over)
        }
    }

    // The phone runs short of memory: the worlds nobody sees go (Android 14+ tells only
    // "background"; before, also while running).
    @Override
    public void onTrimMemory(int level) {
        super.onTrimMemory(level);
        if (level == TRIM_MEMORY_RUNNING_LOW || level == TRIM_MEMORY_RUNNING_CRITICAL || level >= TRIM_MEMORY_BACKGROUND) {
            for (MachinaEngine e : new ArrayList<>(engines)) {
                e.letGo("the phone needs memory (" + level + ")");
            }
        }
    }

    @Override
    public void onDestroy() {
        latestSettings = null;
        CrashLog.onStall(null);
        watchDisplay(false);
        super.onDestroy();
    }

    private WallpaperHealth health;
    // Which kind of virtual display the engines ask for: a plain private one, or, on a phone
    // that would not show a window on that, a presentation display. Whichever worked last.
    private boolean presentationDisplay;
    private static final AtomicInteger NEXT_ENGINE = new AtomicInteger();
    // The engines alive in this process (main thread only), from their onCreate to their
    // onDestroy. The system keeps destroyed preview engines in its own list a while longer.
    private final Set<MachinaEngine> engines = new HashSet<>();

    // Whether any engine can be seen: the main thread is watched for stalls only then (touches
    // arrive only then, and a main thread 5 s late with a touch pending is an input ANR).
    private boolean anyShown() {
        for (MachinaEngine e : engines) {
            if (e.shown) {
                return true;
            }
        }
        return false;
    }

    // For the crash log's trail: how many engines and web views (WebGL worlds) this process holds.
    private String counts() {
        int pages = 0;
        for (MachinaEngine e : engines) {
            if (e.web != null) {
                pages++;
            }
        }
        return "engines " + engines.size() + ", web views " + pages;
    }

    private void engineUp(MachinaEngine engine) {
        if (engines.add(engine) && engines.size() == 1) {
            watchDisplay(true);
        }
    }

    private void engineGone(MachinaEngine engine) {
        if (engines.remove(engine) && engines.isEmpty()) {
            watchDisplay(false);
        }
    }

    // One world in this process: a phone has the memory, and the GPU, for one. The engine about
    // to build takes the place of those that can't be seen.
    private void makeRoomFor(MachinaEngine builder) {
        for (MachinaEngine e : new ArrayList<>(engines)) {
            if (e != builder) {
                e.letGo("another engine builds");
            }
        }
    }

    // With no world left here, an end of this process is not a world's doing (WallpaperHealth).
    private void worldsChanged() {
        for (MachinaEngine e : engines) {
            if (e.web != null) {
                return;
            }
        }
        health.idle();
    }

    @Override
    public Engine onCreateEngine() {
        MachinaEngine engine = new MachinaEngine();
        // Printed here on purpose, before Android attaches it. realme, OPPO and OnePlus phones
        // print every new engine at this point (OplusWallpaperServiceHelper.addEngine), so an
        // engine whose toString() asks Android anything ends the process there, each time it
        // starts. Every phone now goes through the same call.
        Log.d(TAG, "new " + engine);
        return engine;
    }

    // ------------------------------------------------------------------ the panel's rate

    // The phone's own screen, not the engines' virtual displays (those say a nominal 60 Hz).
    private float shownHz;
    // The rates already written to the trail: a screen that goes back and forth between two
    // (Android may tell a wallpaper that draws 30 frames a second a rate of 30) fills it otherwise.
    private final Set<Integer> ratesSeen = new HashSet<>();
    @Nullable
    private DisplayManager.DisplayListener displayListener;

    float displayHz() {
        DisplayManager displays = getSystemService(DisplayManager.class);
        Display screen = displays == null ? null : displays.getDisplay(Display.DEFAULT_DISPLAY);
        return screen == null ? 0 : screen.getRefreshRate();
    }

    // While an engine exists: a new panel rate goes to every page (wallpaper.display(hz)), which
    // plans its frames on it. Android 16+ tells refresh rate changes only to those who ask.
    private void watchDisplay(boolean on) {
        DisplayManager displays = getSystemService(DisplayManager.class);
        if (displays == null) {
            return;
        }
        if (!on) {
            if (displayListener != null) {
                displays.unregisterDisplayListener(displayListener);
                displayListener = null;
            }
            return;
        }
        if (displayListener != null) {
            return;
        }
        shownHz = displayHz();
        DisplayManager.DisplayListener listener = new DisplayManager.DisplayListener() {
            @Override
            public void onDisplayAdded(int displayId) {}

            @Override
            public void onDisplayRemoved(int displayId) {}

            @Override
            public void onDisplayChanged(int displayId) {
                if (displayId == Display.DEFAULT_DISPLAY) {
                    rateChanged();
                }
            }
        };
        try {
            if (Build.VERSION.SDK_INT >= 36) {
                displays.registerDisplayListener(ContextCompat.getMainExecutor(this),
                    DisplayManager.EVENT_TYPE_DISPLAY_CHANGED | DisplayManager.EVENT_TYPE_DISPLAY_REFRESH_RATE, listener);
            } else {
                displays.registerDisplayListener(listener, new Handler(Looper.getMainLooper()));
            }
            displayListener = listener;
        } catch (RuntimeException e) {
            Log.w(TAG, "the display's rate can't be watched", e);
        }
    }

    private void rateChanged() {
        float hz = displayHz();
        if (hz <= 0 || Math.abs(hz - shownHz) <= 0.5) {
            return;
        }
        shownHz = hz;
        if (ratesSeen.add(Math.round(hz))) {
            CrashLog.trail("display " + Math.round(hz * 10) / 10.0 + " Hz");
        }
        for (MachinaEngine e : engines) {
            e.call("display", String.valueOf(hz));
        }
    }

    // The app's saved settings, as the app stored them (web/mobile/store.js cleans them): the last
    // ones it sent, else its copy for this process (written whole, MachinaPlugin.writeSettings),
    // else, for an app that has never sent any, its preferences as they were when this process
    // started.
    String settingsJson() {
        String latest = latestSettings;
        if (latest != null) {
            return latest;
        }
        AtomicFile file = new AtomicFile(new File(getFilesDir(), SETTINGS_FILE));
        if (file.getBaseFile().exists()) {
            try {
                return new String(file.readFully(), StandardCharsets.UTF_8);
            } catch (IOException e) {
                Log.w(TAG, "the wallpaper's settings could not be read", e);
            }
        }
        try {
            return getSharedPreferences(PREFERENCES, MODE_PRIVATE).getString(SETTINGS_KEY, "");
        } catch (RuntimeException e) {
            return ""; // not a string: the defaults
        }
    }

    private class MachinaEngine extends Engine implements SystemAudioLink.Client {

        private final int id = NEXT_ENGINE.incrementAndGet();
        private boolean preview; // isPreview(), read once the engine is attached (onCreate)
        private final Handler main = new Handler(Looper.getMainLooper());
        private final SystemAudioLink link = new SystemAudioLink(MachinaWallpaperService.this, this);
        private VirtualDisplay display;
        private Presentation presentation;
        private FrameLayout root; // the presentation's content: the page, with the poster over it
        private ImageView posterView;
        private WebView web;
        private int width;
        private int height;
        private boolean alive;
        private volatile boolean shown; // the wallpaper can be seen
        private volatile boolean pageUp; // the page has asked for its state
        private boolean systemAudio; // the page listens to what the phone plays
        private int[] colors; // the world's palette, for the system's colors (Android 8.1+)
        private volatile String insets = "{}";
        // The page's end of "MachinaPcm", from its "hello"; null until then and once the page is gone.
        @Nullable
        private JavaScriptReplyProxy pcmReply;

        // When something fails.
        private int failures; // starts in a row that failed (RETRY_MS)
        private final ArrayDeque<Long> trouble = new ArrayDeque<>(); // when the page or window was lost
        private int streak; // losses since the last quiet spell (RESTART_MS)
        private boolean gaveUp; // lost too often: the poster stays for now
        private boolean restartWhenSeen; // lost while covered: a new page once it can be seen
        private boolean surfaceHeld; // a canvas drew the poster: the surface takes no display until it is new
        private int paintTries;
        private boolean paintLasting; // this picture stays a while: a canvas may draw it
        private boolean started; // the page's world is drawing
        private boolean running; // told so to WallpaperHealth (in view and drawing)
        private boolean waiting; // the world waits (WallpaperHealth): said once in the trail
        private long restartAt; // when a new page is due after the last was lost; 0: none is
        private String posterKey;
        private Bitmap posterBitmap;

        private final Runnable retry = this::ensure;
        private final Runnable restartPage = this::restart;
        private final Runnable fade = this::fadePoster;
        private final Runnable paintAgain = this::paintPosterNow;
        private final Runnable idle = () -> letGo("covered for ten minutes");
        // Touches only once a world has drawn for TOUCH_AFTER_MS and may take them
        // (WallpaperHealth.touchOk): a picture needs none, and a main thread busy with a world
        // that builds can then not be late with one (an input ANR). Posted: the system lays the
        // surface out again for it, which must not happen inside a surface callback.
        private boolean touching;
        private long startedAt; // SystemClock.uptimeMillis() of the world's first frames
        private final Runnable touches = this::setTouches;

        private void setTouches() {
            if (!alive) {
                return;
            }
            boolean drawing = web != null && pageUp && started;
            // How long until touches may come: the world's first seconds, a stall's ten minutes.
            long wait = drawing ? Math.max(startedAt + TOUCH_AFTER_MS - SystemClock.uptimeMillis(), health.touchWait()) : 0;
            boolean on = drawing && wait <= 0;
            if (on != touching) {
                touching = on;
                setTouchEventsEnabled(on);
                Log.d(TAG, on ? "touches on" : "touches off");
            }
            main.removeCallbacks(touches);
            if (wait > 0 && wait < Long.MAX_VALUE) {
                main.postDelayed(touches, wait + 50);
            }
        }

        private void touchesChanged() {
            main.removeCallbacks(touches);
            main.post(touches);
        }

        // What the surface shows once a world draws (LOOK_MS), read back small. Asked on a thread
        // of its own: before Android 14 the answer is waited for.
        private boolean looked; // this world's picture was looked at
        private int world; // counts the worlds that started here: an answer for an earlier one is old
        private int blackLooks; // looks in a row that found this world's surface black
        private final Runnable look = this::lookAtSurface;

        private void lookAtSurface() {
            if (!alive || looked || !shown || !started || web == null || display == null) {
                return;
            }
            Surface surface = getSurfaceHolder().getSurface();
            if (surface == null || !surface.isValid()) {
                return;
            }
            looked = true;
            String who = toString();
            int asked = world;
            new Thread(() -> {
                Bitmap small = Bitmap.createBitmap(18, 40, Bitmap.Config.ARGB_8888);
                try {
                    PixelCopy.request(surface, small, result -> {
                        String seen = "unreadable (" + result + ")";
                        boolean black = false;
                        if (result == PixelCopy.SUCCESS) {
                            int[] px = new int[small.getWidth() * small.getHeight()];
                            small.getPixels(px, 0, small.getWidth(), 0, 0, small.getWidth(), small.getHeight());
                            int brightest = 0;
                            for (int c : px) {
                                brightest = Math.max(brightest, Math.max(Color.red(c), Math.max(Color.green(c), Color.blue(c))));
                            }
                            black = brightest <= BLACK;
                            seen = (black ? "black" : "a picture") + " (brightest " + brightest + " of 255)";
                        }
                        small.recycle();
                        CrashLog.trail(who + " on screen: " + seen);
                        if (asked == world) {
                            lookedAt(black);
                        }
                    }, main);
                } catch (RuntimeException e) {
                    small.recycle(); // the surface went meanwhile
                    CrashLog.trail(who + " on screen: unreadable (" + e.getClass().getSimpleName() + ")");
                }
            }, "machina-look").start();
        }

        // What a look found, on the main thread. A world that draws and a screen that stays black:
        // this phone does not show the world (its display, or its WebGL picture, never reaches
        // the wallpaper). The picture is better than black, so the world rests like one that
        // crashed, and the next try asks for the other kind of display.
        private void lookedAt(boolean black) {
            if (!black) {
                blackLooks = 0;
                return;
            }
            if (!alive || !shown || !started || web == null || display == null) {
                return; // covered or gone meanwhile: the next world is looked at afresh
            }
            if (++blackLooks < 2) {
                looked = false; // an intro may start dark: once more
                main.removeCallbacks(look);
                main.postDelayed(look, LOOK_AGAIN_MS);
                return;
            }
            blackLooks = 0;
            Log.w(TAG, "the phone shows a black screen in place of the world; its picture shows instead");
            CrashLog.trail(this + " black twice while the world draws: the picture shows instead");
            presentationDisplay = !presentationDisplay;
            health.dark();
            waiting = false;
            release();
            ensure();
        }

        // The finger: tap or drag.
        private float downX;
        private float downY;
        private long downAt;
        private boolean moved;
        private boolean finger; // the page was told a finger is down
        private long zoomTold;
        private long lastMove;

        // The app saved new settings: the page reads them, and the poster follows the world.
        private final BroadcastReceiver settingsReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                if (WallpaperHealth.ACTION_RETRY.equals(intent.getAction())) {
                    tryAgain();
                    return;
                }
                latestSettings = intent.getStringExtra(EXTRA_JSON); // none: the saved file
                settingsChanged();
            }
        };

        @Override
        public void onCreate(SurfaceHolder holder) {
            super.onCreate(holder);
            preview = isPreview(); // attached now: before this, isPreview() fails
            alive = true;
            engineUp(this);
            CrashLog.trail(this + " created, " + counts());
            setTouchEventsEnabled(false); // until a world draws (touches)
            setOffsetNotificationsEnabled(false);
            IntentFilter told = new IntentFilter(ACTION_SETTINGS);
            told.addAction(WallpaperHealth.ACTION_RETRY);
            ContextCompat.registerReceiver(MachinaWallpaperService.this, settingsReceiver, told, ContextCompat.RECEIVER_NOT_EXPORTED);
        }

        @Override
        public void onSurfaceChanged(SurfaceHolder holder, int format, int w, int h) {
            super.onSurfaceChanged(holder, format, w, h);
            CrashLog.trail(this + " surface " + w + "x" + h + (display == null ? "" : " (display kept)"));
            boolean resized = w != width || h != height;
            width = w;
            height = h;
            try {
                insets = measureInsets();
            } catch (RuntimeException e) {
                Log.w(TAG, "the screen's bars could not be measured", e); // the readout sits a little higher
            }
            if (display != null && resized && Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
                // Android 11 and older close a presentation whose display changes size: a new
                // display and window at the new size instead.
                release();
            }
            if (display == null) {
                if (shown && !gaveUp && !surfaceHeld) {
                    // Seen already: the picture at once, the world in a moment (SEEN_MS).
                    paintPoster();
                    main.removeCallbacks(retry);
                    main.postDelayed(retry, SEEN_MS);
                } else {
                    ensure();
                }
                return;
            }
            try {
                if (resized) {
                    display.resize(w, h, getResources().getDisplayMetrics().densityDpi);
                }
                display.setSurface(holder.getSurface());
            } catch (RuntimeException e) {
                // The display went away under us (a binder error is rethrown as a runtime one):
                // a new display and window, as after the system closed the window.
                CrashLog.trail(this + " display could not take the new surface: " + e);
                release();
                ensure();
                return;
            }
            call("insets", insets);
        }

        // The wallpaper's surface asks for no frame rate (Surface.setFrameRate), on purpose. Android
        // already lets a wallpaper's layer ask for the least, and lets a touch and the home screen
        // raise the panel's rate over it. A rate asked for here counts as an app's own wish: with
        // 30 asked (1.3.3), a Realme 12 Pro+ ran its whole screen at 30 Hz whenever the wallpaper
        // drew, and no touch raised it. Android also slowed this app's own frames to that rate, as
        // both processes share one user id.

        @Override
        public void onSurfaceRedrawNeeded(SurfaceHolder holder) {
            super.onSurfaceRedrawNeeded(holder);
            // With a display, the poster shows in its window until the page is up: drawing here
            // as well would take the surface from the display. Without one, the poster goes
            // straight onto the surface.
            if (display == null) {
                paintPoster();
            }
        }

        // Builds what is missing: the display and its window, then the page, once the wallpaper is
        // seen and the world may run (WallpaperHealth); until then the poster, straight onto the
        // surface. What fails leaves the poster and is tried again (RETRY_MS, then each time the
        // wallpaper comes into view).
        private void ensure() {
            main.removeCallbacks(retry);
            if (!alive || surfaceHeld || width == 0 || height == 0) {
                return;
            }
            if (gaveUp) {
                if (display == null) {
                    paintPoster();
                }
                return;
            }
            if (display != null && web != null) {
                return;
            }
            long wait = shown ? health.waitMs() : -1; // -1: nobody sees it
            if (wait != 0) {
                if (display == null) {
                    paintPoster();
                }
                if (wait > 0) {
                    if (!waiting) {
                        waiting = true;
                        CrashLog.trail(this + " the world waits " + (wait + 500) / 1000 + " s" + (health.resting() ? " (resting after trouble)" : ""));
                    }
                    main.postDelayed(retry, Math.min(wait, LONGEST_TIMER_MS) + 200);
                }
                return;
            }
            waiting = false;
            SurfaceHolder holder = getSurfaceHolder();
            Surface surface = holder == null ? null : holder.getSurface();
            if (surface == null || !surface.isValid()) {
                return;
            }
            try {
                if (display == null) {
                    show(holder);
                }
                if (web == null) {
                    makeRoomFor(this);
                    buildPage();
                }
                failures = 0;
            } catch (RuntimeException e) {
                // No usable web view on this phone right now (missing, or being updated), or no display.
                Log.e(TAG, "the wallpaper could not start", e);
                CrashLog.trail(this + " could not start: " + e);
                failures++;
                if (presentation == null) {
                    release();
                    paintPoster();
                }
                worldsChanged(); // no page came of it
                if (failures <= RETRY_MS.length) {
                    main.postDelayed(retry, RETRY_MS[failures - 1]);
                }
            }
        }

        private void show(SurfaceHolder holder) {
            try {
                DisplayManager displays = getSystemService(DisplayManager.class);
                int dpi = getResources().getDisplayMetrics().densityDpi;
                // A private display: only this engine's own window shows on it. With no flags at
                // first; a phone that would not show a window on that one is asked for a
                // presentation display that shows only its own content (the catch below).
                int flags = presentationDisplay ? DisplayManager.VIRTUAL_DISPLAY_FLAG_PRESENTATION | DisplayManager.VIRTUAL_DISPLAY_FLAG_OWN_CONTENT_ONLY : 0;
                display = displays.createVirtualDisplay("Machina wallpaper", width, height, dpi, holder.getSurface(), flags);
                if (display == null) {
                    throw new IllegalStateException("no virtual display");
                }
                Presentation p = new Presentation(MachinaWallpaperService.this, display.getDisplay());
                p.getWindow().setType(WindowManager.LayoutParams.TYPE_PRIVATE_PRESENTATION);
                p.getWindow().setFlags(
                    WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED | WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
                    WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED | WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                );
                p.getWindow().setBackgroundDrawableResource(android.R.color.black);
                FrameLayout frame = new FrameLayout(p.getContext());
                ImageView picture = new ImageView(p.getContext());
                picture.setScaleType(ImageView.ScaleType.CENTER_CROP);
                picture.setImageBitmap(poster());
                frame.addView(picture, fill());
                p.setContentView(frame, fill());
                // The system closes a presentation whose display changed or went away: a new one.
                p.setOnDismissListener((dialog) -> {
                    if (alive && presentation == p) {
                        Log.w(TAG, "the wallpaper's window was closed; building it again");
                        CrashLog.trail(MachinaEngine.this + " window closed by the system");
                        main.post(this::rebuild);
                    }
                });
                p.show();
                CrashLog.trail(this + " display and window up " + width + "x" + height + (flags == 0 ? "" : " (presentation display)"));
                presentation = p;
                root = frame;
                posterView = picture;
            } catch (RuntimeException e) {
                release();
                presentationDisplay = !presentationDisplay; // the next try asks for the other kind
                throw e;
            }
        }

        // The page, under the poster. Throws when no web view can run on this phone right now.
        private void buildPage() {
            pageUp = false;
            started = false;
            showPoster();
            health.building(); // before the first risky call: an end from here on is the world's
            WebView view = createWebView(presentation.getContext());
            try {
                root.addView(view, 0, fill());
            } catch (RuntimeException e) {
                view.destroy();
                throw e;
            }
            web = view;
            pcmReply = null;
            openPcmChannel(view);
            PackageInfo webview = WebViewCompat.getCurrentWebViewPackage(view.getContext());
            CrashLog.trail(this + " page building, webview " + (webview == null ? "?" : webview.packageName + " " + webview.versionName) + ", " + counts());
            view.loadUrl(PAGE);
        }

        // "MachinaPcm" for the page: the phone's sound as ArrayBuffers (onPcm). Before loadUrl:
        // only pages loaded after this get it. The page posts "hello" on it to get the samples.
        private void openPcmChannel(WebView view) {
            if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
                return;
            }
            try {
                WebViewCompat.addWebMessageListener(view, "MachinaPcm", Collections.singleton("https://" + HOST), (v, message, origin, mainFrame, reply) -> {
                    if (v == web && mainFrame && message.getType() == WebMessageCompat.TYPE_STRING && "hello".equals(message.getData())) {
                        pcmReply = reply;
                    }
                });
            } catch (RuntimeException e) {
                Log.w(TAG, "no binary channel for the samples; they go as script calls", e);
            }
        }

        private FrameLayout.LayoutParams fill() {
            return new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
        }

        @SuppressLint("SetJavaScriptEnabled")
        private WebView createWebView(Context context) {
            if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
                WebView.setWebContentsDebuggingEnabled(true);
            }
            WebViewAssetLoader.PathHandler assets = new WebViewAssetLoader.AssetsPathHandler(context);
            // www sits in the APK's assets as public/ (Capacitor's copy).
            WebViewAssetLoader loader = new WebViewAssetLoader.Builder()
                .setDomain(HOST)
                .addPathHandler("/", (path) -> assets.handle("public/" + path))
                .build();
            WebView view = new WebView(context);
            view.setBackgroundColor(Color.BLACK);
            view.setFocusable(false);
            view.setVerticalScrollBarEnabled(false);
            view.setHorizontalScrollBarEnabled(false);
            WebSettings settings = view.getSettings();
            settings.setJavaScriptEnabled(true);
            settings.setDomStorageEnabled(true);
            settings.setMediaPlaybackRequiresUserGesture(false); // nobody taps a wallpaper's page
            settings.setAllowFileAccess(false);
            settings.setAllowContentAccess(false);
            settings.setSupportZoom(false);
            view.addJavascriptInterface(new Host(), "MachinaHost");
            view.setWebViewClient(new WebViewClient() {
                @Override
                public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest request) {
                    return loader.shouldInterceptRequest(request.getUrl());
                }

                @Override
                public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) {
                    return !HOST.equals(request.getUrl().getHost()); // the wallpaper never leaves its own pages
                }

                @Override
                public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail detail) {
                    // The page's process ended (low memory, or a crash). This web view can't be
                    // used again: a new one takes over after a pause, the poster up meanwhile.
                    // Handled here, the process (and so the wallpaper) lives on.
                    Log.w(TAG, "the page's process ended");
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) { // (only ever called there)
                        CrashLog.trail(MachinaEngine.this + " page process gone, crashed " + detail.didCrash() + ", priority " + detail.rendererPriorityAtExit());
                    }
                    // Already on the main thread: nothing may call into this web view again, not
                    // even the next pcm or touch, so it is dropped now rather than posted.
                    if (v == web) {
                        pageGone();
                    }
                    return true;
                }
            });
            view.setWebChromeClient(new WebChromeClient() {
                @Override
                public void onPermissionRequest(PermissionRequest request) {
                    Uri origin = request.getOrigin();
                    boolean ours = origin != null && HOST.equals(origin.getHost());
                    for (String resource : request.getResources()) {
                        if (!ours || !PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource) || !microphoneAllowed()) {
                            request.deny();
                            return;
                        }
                    }
                    request.grant(request.getResources());
                }

                @Override
                public boolean onConsoleMessage(ConsoleMessage message) {
                    if (message.messageLevel() == ConsoleMessage.MessageLevel.ERROR || message.messageLevel() == ConsoleMessage.MessageLevel.WARNING) {
                        Log.w(TAG, message.message() + " @ " + message.sourceId() + ":" + message.lineNumber());
                    }
                    return true;
                }
            });
            return view;
        }

        // ------------------------------------------------------------ when something is lost

        // The page's process ended: the poster, then a new page.
        private void pageGone() {
            dropPage();
            showPoster();
            if (!mayGoOn()) {
                return;
            }
            main.removeCallbacks(restartPage);
            if (shown) {
                long wait = RESTART_MS[Math.min(streak, RESTART_MS.length) - 1];
                restartAt = SystemClock.elapsedRealtime() + wait;
                main.postDelayed(restartPage, wait);
            } else {
                restartAt = 0;
                restartWhenSeen = true; // nobody would see it build: it waits
            }
        }

        // A new web view for one whose page process ended (built by ensure, if it is still seen).
        private void restart() {
            restartAt = 0;
            if (!alive || gaveUp || web != null) {
                return;
            }
            if (!shown) {
                restartWhenSeen = true;
                return;
            }
            ensure();
        }

        // The app asks for the live world again (WallpaperHealth.tryAgain): what was counted
        // against it here is forgotten too.
        private void tryAgain() {
            health.reload();
            CrashLog.trail(this + " asked to try again");
            gaveUp = false;
            trouble.clear();
            streak = 0;
            failures = 0;
            waiting = false;
            restartWhenSeen = false;
            restartAt = 0;
            main.removeCallbacks(restartPage);
            if (shown) {
                ensure();
            }
        }

        // The page of an engine nobody sees, given up: for another engine's world, for memory,
        // or after a long time covered. Its window keeps the picture; seen again, it builds anew.
        private void letGo(String why) {
            main.removeCallbacks(idle);
            if (!alive || shown || web == null) {
                return;
            }
            CrashLog.trail(this + " page let go: " + why);
            dropPage();
            showPoster();
        }

        // The system closed the window: a new display and window.
        private void rebuild() {
            if (!alive) {
                return;
            }
            release();
            if (mayGoOn()) {
                ensure();
            } else {
                paintPoster();
            }
        }

        // Counts a loss. False the third time within five minutes: the poster stays for now.
        private boolean mayGoOn() {
            long now = SystemClock.elapsedRealtime();
            forgetOldTrouble(now);
            if (trouble.isEmpty()) {
                streak = 0; // the last loss is long past: the waits start short again
            }
            trouble.addLast(now);
            streak++;
            if (trouble.size() < TROUBLE_LIMIT) {
                return true;
            }
            gaveUp = true;
            main.removeCallbacks(restartPage);
            restartAt = 0;
            restartWhenSeen = false;
            listen(false); // sharing need not stay on for a picture
            Log.w(TAG, "the wallpaper keeps being lost; its picture stays for now");
            CrashLog.trail(this + " lost 3 times in 5 minutes; the picture stays");
            return false;
        }

        private void forgetOldTrouble(long now) {
            while (!trouble.isEmpty() && now - trouble.peekFirst() > TROUBLE_WINDOW_MS) {
                trouble.pollFirst();
            }
        }

        // The wallpaper is seen again: what waited for it, or what failed, is tried now.
        private void comeBack() {
            if (gaveUp) {
                forgetOldTrouble(SystemClock.elapsedRealtime());
                if (trouble.size() >= TROUBLE_LIMIT) {
                    return;
                }
                gaveUp = false;
                Log.i(TAG, "trying the wallpaper again");
                ensure();
                return;
            }
            if (restartWhenSeen) {
                restartWhenSeen = false;
                main.removeCallbacks(restartPage);
                main.postDelayed(restartPage, SEEN_MS);
                return;
            }
            if (restartAt != 0) {
                return; // a new page is on its way (pageGone)
            }
            // What is missing is built now that someone looks; in a moment, since a new surface
            // is reported seen and covered again in one breath.
            if (display == null || web == null) {
                main.removeCallbacks(retry);
                main.postDelayed(retry, SEEN_MS);
            }
        }

        // ------------------------------------------------------------ the poster

        // The world's picture, read again when the app picked another world or colors.
        @Nullable
        private Bitmap poster() {
            String[] pick = WallpaperPoster.choose(settingsJson());
            String key = pick[0] + "/" + pick[1];
            if (!key.equals(posterKey)) {
                posterKey = key;
                posterBitmap = WallpaperPoster.load(MachinaWallpaperService.this, pick[0], pick[1]);
            }
            return posterBitmap;
        }

        private void showPoster() {
            main.removeCallbacks(fade);
            if (posterView == null) {
                return;
            }
            posterView.animate().cancel();
            posterView.setImageBitmap(poster());
            posterView.setAlpha(1f);
            posterView.setVisibility(View.VISIBLE);
        }

        private void fadePoster() {
            ImageView picture = posterView;
            if (picture == null || !pageUp) {
                return;
            }
            picture.animate().alpha(0f).setDuration(POSTER_FADE_MS).withEndAction(() -> {
                if (pageUp && posterView == picture) {
                    picture.setVisibility(View.GONE); // costs nothing to draw from here on
                }
            });
        }

        // Straight onto the surface, when no display holds it. A picture that will stay a while
        // (the world rests, or could not start) is drawn by any means; one that only bridges the
        // moment until the world is built never with a canvas, which would keep the surface.
        private void paintPoster() {
            main.removeCallbacks(paintAgain);
            paintTries = 0;
            paintLasting = gaveUp || failures > RETRY_MS.length || health.waitMs() > LASTING_MS;
            paintPosterNow();
        }

        private void paintPosterNow() {
            SurfaceHolder holder = getSurfaceHolder();
            if (!alive || display != null || holder == null || width == 0 || height == 0) {
                return;
            }
            Bitmap picture = poster();
            if (surfaceHeld) {
                WallpaperPoster.paintCanvas(holder, picture);
                return;
            }
            if (WallpaperPoster.paintGl(holder.getSurface(), picture, width, height)) {
                return;
            }
            // A display that just let go of the surface may hold it a moment longer.
            if (++paintTries < 4) {
                main.postDelayed(paintAgain, 250L * paintTries);
                return;
            }
            if (!paintLasting) {
                CrashLog.trail(this + " the picture could not be drawn onto the surface");
                return;
            }
            if (WallpaperPoster.paintCanvas(holder, picture)) {
                surfaceHeld = true;
                Log.w(TAG, "the wallpaper's picture was drawn with a canvas; the world waits for a new surface");
            }
        }

        // ------------------------------------------------------------ seen or covered

        @Override
        public void onVisibilityChanged(boolean visible) {
            super.onVisibilityChanged(visible);
            if (visible == shown) {
                return;
            }
            shown = visible;
            Log.d(TAG, visible ? "visible" : "covered");
            CrashLog.trail(this + (visible ? " visible" : " covered"));
            CrashLog.watchMain(anyShown());
            // Covered by an app, or the screen is off: the page stops drawing and listening, as on
            // Windows, and then costs nothing. The web view itself is never paused: a paused page's
            // timers wait up to ~10 s, so a world picked in the app would only start to build once
            // the home screen is back in view.
            call("covered", visible ? "false" : "true");
            if (systemAudio) {
                link.want(wantsPcm());
            }
            main.removeCallbacks(idle);
            main.removeCallbacks(look);
            if (visible) {
                comeBack();
                if (started && !looked) {
                    main.postDelayed(look, LOOK_MS); // covered before it was looked at
                }
            } else {
                main.removeCallbacks(retry); // nothing is built unseen; comeBack asks again
                if (web != null) {
                    main.postDelayed(idle, IDLE_MS);
                }
            }
            noteRunning();
        }

        // Tells WallpaperHealth while this engine's world draws where it can be seen.
        private void noteRunning() {
            boolean now = alive && shown && started && web != null;
            if (now != running) {
                running = now;
                health.running(now);
            }
        }

        @Override
        public void onTouchEvent(MotionEvent event) {
            if (web == null || !pageUp || width == 0 || height == 0) {
                return;
            }
            long now = event.getEventTime();
            switch (event.getActionMasked()) {
                case MotionEvent.ACTION_DOWN:
                    downX = event.getX();
                    downY = event.getY();
                    downAt = now;
                    moved = false;
                    finger = true; // (told again even if the last finger's end never came)
                    call("held", "true");
                    touch("cursor", event);
                    break;
                case MotionEvent.ACTION_POINTER_DOWN:
                    moved = true; // a second finger: a pinch, not a tap
                    break;
                case MotionEvent.ACTION_MOVE:
                    if (!moved && Math.hypot(event.getX() - downX, event.getY() - downY) > 12 * getResources().getDisplayMetrics().density) {
                        moved = true;
                    }
                    if (now - lastMove >= MOVE_MS) {
                        lastMove = now;
                        touch("cursor", event);
                    }
                    break;
                case MotionEvent.ACTION_UP:
                    touch("cursor", event);
                    if (!moved && now - downAt < TAP_MS) {
                        touch("tap", event);
                    }
                    lift();
                    break;
                case MotionEvent.ACTION_CANCEL:
                    lift();
                    break;
                default:
                    break;
            }
        }

        // A finger is on the home screen. Whatever it does there, the launcher answers with 60 to
        // 120 frames a second on the GPU this world shares: pages scroll, a drawer or the shade
        // opens, an app zooms open. So the page keeps its picture from the touch until a moment
        // after the finger is up (wallpaper.js held).
        private void lift() {
            if (finger) {
                finger = false;
                call("held", "false");
            }
        }

        // The launcher says a tap fell on its empty space (Launcher3 does, some makers' launchers
        // don't): nothing of its own moves for that, so the world answers the tap at once.
        @Override
        public Bundle onCommand(String action, int x, int y, int z, Bundle extras, boolean resultRequested) {
            if (WallpaperManager.COMMAND_TAP.equals(action)) {
                call("settled", "");
            }
            return super.onCommand(action, x, y, z, extras, resultRequested);
        }

        // Android zooms the wallpaper out and in while an app opens or closes, the overview comes
        // up or the shade is pulled. It scales the surface itself, and it animates on the same
        // GPU: the world keeps its picture for as long as the zoom changes.
        @Override
        public void onZoomChanged(float zoom) {
            long now = SystemClock.uptimeMillis();
            if (now - zoomTold >= 100) {
                zoomTold = now;
                call("still", "300");
            }
        }

        // The page's -1..1 screen coordinates, x right, y down (the desktop cursor's).
        private void touch(String what, MotionEvent event) {
            float x = Math.round((event.getX() / width * 2 - 1) * 1000) / 1000f;
            float y = Math.round((event.getY() / height * 2 - 1) * 1000) / 1000f;
            call(what, x + "," + y);
        }

        // Runs wallpaper.<name>(args) in the page, on the main thread.
        private void call(String name, String args) {
            if (web == null || !pageUp) {
                return;
            }
            web.evaluateJavascript("window.wallpaper&&wallpaper." + name + "(" + args + ")", null);
        }

        // The status bar, the navigation bar and the cutout, in CSS pixels: room for the readout.
        private String measureInsets() {
            float density = getResources().getDisplayMetrics().density;
            int top = 0;
            int right = 0;
            int bottom = 0;
            int left = 0;
            Context visual = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R ? getDisplayContext() : null;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && visual != null) {
                WindowManager windows = visual.getSystemService(WindowManager.class);
                Insets bars = windows.getMaximumWindowMetrics().getWindowInsets()
                    .getInsetsIgnoringVisibility(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                top = bars.top;
                right = bars.right;
                bottom = bars.bottom;
                left = bars.left;
            } else {
                top = dimension("status_bar_height");
                bottom = dimension("navigation_bar_height");
            }
            return "{top:" + Math.round(top / density) + ",right:" + Math.round(right / density) + ",bottom:" + Math.round(bottom / density) + ",left:" + Math.round(left / density) + "}";
        }

        @SuppressLint("DiscouragedApi")
        private int dimension(String name) {
            int id = getResources().getIdentifier(name, "dimen", "android");
            return id == 0 ? 0 : getResources().getDimensionPixelSize(id);
        }

        private boolean microphoneAllowed() {
            return checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
        }

        private void settingsChanged() {
            call("settingsChanged", "");
            if (posterView != null && posterView.getVisibility() == View.VISIBLE && !pageUp) {
                posterView.setImageBitmap(poster());
            } else if (display == null) {
                paintPoster();
            }
        }

        // The page is up: its own poster takes over from this one, and samples may flow.
        private void pageReady() {
            if (web == null || !pageUp) {
                return;
            }
            main.removeCallbacks(fade);
            main.postDelayed(fade, POSTER_HOLD_MS);
            if (systemAudio) {
                link.want(wantsPcm());
            }
        }

        // The page's world draws its first frames: it is running, and touches may come soon.
        private void pageStarted() {
            if (web == null || !pageUp || started) {
                return;
            }
            started = true;
            startedAt = SystemClock.uptimeMillis();
            noteRunning();
            touchesChanged();
            world++;
            looked = false;
            blackLooks = 0;
            main.removeCallbacks(look);
            main.postDelayed(look, LOOK_MS);
        }

        // The page builds another world (other settings, or its WebGL context was lost): not
        // running until that one draws, and no touches meanwhile.
        private void pageBuilding() {
            if (!started) {
                return;
            }
            started = false;
            noteRunning();
            touchesChanged();
        }

        // ------------------------------------------------------------ what the phone plays

        private void listen(boolean on) {
            if (on == systemAudio) {
                return;
            }
            systemAudio = on;
            if (on) {
                link.open(wantsPcm());
            } else {
                link.close();
            }
        }

        // Samples only while the page can use them; otherwise the app only keeps sharing on.
        private boolean wantsPcm() {
            return shown && pageUp && web != null;
        }

        @Override
        public void onSharing(boolean on) {
            call("sharing", on ? "true" : "false");
        }

        @Override
        public void onPcm(int rate, byte[] pcm) {
            if (!shown || !pageUp || !systemAudio || web == null) {
                return;
            }
            JavaScriptReplyProxy reply = pcmReply;
            if (reply != null && WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_ARRAY_BUFFER)) {
                try {
                    reply.postMessage(pcm);
                    return;
                } catch (RuntimeException e) {
                    Log.w(TAG, "binary samples failed; script calls from here on", e);
                    pcmReply = null;
                }
            }
            // Each script stays on the page's heap (V8 keeps every distinct source it ran, 3-5 KB
            // each, 50 a second): only for a page that can't take the samples as binary.
            call("pcm", rate + ",'" + AudioCaptureService.base64(pcm, pcm.length) + "'");
        }

        // ------------------------------------------------------------ the system's colors

        @Override
        @Nullable
        public WallpaperColors onComputeColors() {
            int[] c = colors;
            if (c == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.O_MR1) {
                return null;
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                return new WallpaperColors(Color.valueOf(c[0]), Color.valueOf(c[1]), Color.valueOf(c[2]), WallpaperColors.HINT_SUPPORTS_DARK_THEME);
            }
            return new WallpaperColors(Color.valueOf(c[0]), Color.valueOf(c[1]), Color.valueOf(c[2]));
        }

        // ------------------------------------------------------------ the end

        @Override
        public void onSurfaceDestroyed(SurfaceHolder holder) {
            CrashLog.trail(this + " surface destroyed");
            // The virtual display goes dark until a new surface comes; the page stays loaded.
            if (display != null) {
                try {
                    display.setSurface(null);
                } catch (RuntimeException e) {
                    // The display went away under us. Not built again now, on a surface that is
                    // going: the next surface's onSurfaceChanged builds a new display and window.
                    CrashLog.trail(this + " display could not let go of the surface: " + e);
                    release();
                }
            }
            surfaceHeld = false; // the next surface is a new one
            main.removeCallbacks(paintAgain);
            super.onSurfaceDestroyed(holder);
        }

        @Override
        public void onDestroy() {
            alive = false;
            shown = false;
            main.removeCallbacksAndMessages(null);
            try {
                unregisterReceiver(settingsReceiver);
            } catch (IllegalArgumentException ignored) {
                // never registered
            }
            link.close();
            systemAudio = false;
            release();
            engineGone(this);
            worldsChanged();
            CrashLog.trail(this + " destroyed, " + counts());
            CrashLog.watchMain(anyShown());
            // The system keeps a destroyed preview engine in its list a while: not its picture.
            posterBitmap = null;
            posterKey = null;
            super.onDestroy();
        }

        // The page, gone; the window and display stay.
        private void dropPage() {
            pageUp = false;
            started = false;
            pcmReply = null;
            main.removeCallbacks(fade);
            main.removeCallbacks(idle);
            WebView old = web;
            web = null;
            if (old != null) {
                if (root != null) {
                    root.removeView(old);
                }
                old.destroy();
                CrashLog.trail(this + " page dropped, " + counts());
                pageEnded();
            }
        }

        // No page here any more: no touches to take, no samples to send, nothing running.
        private void pageEnded() {
            noteRunning();
            if (alive) {
                touchesChanged();
                if (systemAudio) {
                    link.want(false);
                }
                worldsChanged();
            }
        }

        private void release() {
            pageUp = false;
            started = false;
            pcmReply = null;
            main.removeCallbacks(fade);
            main.removeCallbacks(idle);
            Presentation p = presentation;
            presentation = null; // first: this dismissal is ours, not the system's
            if (p != null) {
                try {
                    p.dismiss();
                } catch (RuntimeException ignored) {
                    // its display is already gone
                }
            }
            if (web != null) {
                web.destroy();
                web = null;
                CrashLog.trail(this + " page closed, " + counts());
                pageEnded();
            }
            root = null;
            posterView = null;
            if (display != null) {
                try {
                    display.release();
                } catch (RuntimeException e) {
                    Log.w(TAG, "the virtual display could not be released", e); // the system's side is gone already
                }
                display = null;
            }
        }

        // ------------------------------------------------------------ for the page

        /** What wallpaper.html asks of Android. Called on the web view's own thread. */
        private class Host {

            // The page is up: its state now, and everything that changes from here on.
            @JavascriptInterface
            public String state() {
                pageUp = true;
                main.post(MachinaEngine.this::pageReady);
                JSONObject state = new JSONObject();
                try {
                    state.put("covered", !shown);
                    state.put("preview", preview);
                    state.put("microphone", microphoneAllowed());
                    state.put("sharing", link.sharing());
                    state.put("insets", new JSONObject(insets));
                    // The phone's panel, which the page's frames land on: its virtual display
                    // says a nominal 60 Hz whatever the panel runs at. Changes: display(hz).
                    state.put("displayHz", (double) displayHz());
                } catch (JSONException e) {
                    Log.w(TAG, "state", e);
                }
                return state.toString();
            }

            // The app's saved settings, as the app stored them (web/mobile/store.js cleans them).
            @JavascriptInterface
            public String settings() {
                return settingsJson();
            }

            @JavascriptInterface
            public boolean microphone() {
                return microphoneAllowed();
            }

            // On while the page listens to what the phone plays (the app's "This phone").
            @JavascriptInterface
            public void systemAudio(boolean on) {
                main.post(() -> {
                    if (alive) {
                        listen(on);
                    }
                });
            }

            // The world's palette: the system takes its colors from the wallpaper (Android 8.1+).
            @JavascriptInterface
            public void colors(String primary, String secondary, String accent) {
                try {
                    int[] next = { Color.parseColor(primary), Color.parseColor(secondary), Color.parseColor(accent) };
                    main.post(() -> {
                        if (colors != null && java.util.Arrays.equals(colors, next)) {
                            return;
                        }
                        colors = next;
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
                            notifyColorsChanged();
                        }
                    });
                } catch (IllegalArgumentException ignored) {
                    // not a color Android reads: the system keeps the colors it has
                }
            }

            @JavascriptInterface
            public void log(String message) {
                Log.i(TAG, message);
                // The page's own milestones and troubles, for the trail.
                if (message.contains("] started:") || message.contains("context lost") || message.contains("could not")
                    || message.contains("failed") || message.contains("restored")) {
                    CrashLog.trail(MachinaEngine.this + " page: " + ExitTrace.cut(message, 160));
                }
                if (message.contains("] started:")) {
                    main.post(MachinaEngine.this::pageStarted);
                } else if (message.contains("reloading")) {
                    main.post(MachinaEngine.this::pageBuilding);
                }
            }
        }

        // Only fields of its own: an engine is printed before it is attached and after it is
        // detached (onCreateEngine has why), when Engine's own methods fail on a null field.
        @NonNull
        @Override
        public String toString() {
            return "engine#" + id + (preview ? "(preview)" : "");
        }
    }
}
