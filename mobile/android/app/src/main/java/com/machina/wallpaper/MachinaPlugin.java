package com.machina.wallpaper;

import android.Manifest;
import android.app.Activity;
import android.app.WallpaperInfo;
import android.app.WallpaperManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.hardware.display.DisplayManager;
import android.media.projection.MediaProjectionConfig;
import android.media.projection.MediaProjectionManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.provider.Settings;
import android.util.AtomicFile;
import android.util.Log;
import android.view.Display;
import android.view.PixelCopy;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.WebView;
import androidx.activity.result.ActivityResult;
import androidx.annotation.Nullable;
import androidx.annotation.RequiresApi;
import androidx.core.content.ContextCompat;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.WebViewListener;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.TreeSet;
import org.json.JSONObject;

/**
 * What the web app needs from Android that a web view cannot do itself: keep the screen on, hear
 * what other apps play (Android 10+ playback capture, the phone's counterpart of the desktop app's
 * WASAPI loopback helper), open the wallpaper picker on Machina's live wallpaper
 * (MachinaWallpaperService) or set a still picture of the world as the wallpaper, tell the live
 * wallpaper about new settings, pick the screen's refresh rate and say when it changes ("display"
 * events), say how the phone runs (heat, battery saver), and open the settings pages a phone may
 * need changed for the wallpaper to stay. getDiagnostics is the report of how Machina's processes
 * ended (CrashLog). Lock screen mode: its switches, "lock" events when the app shows over the
 * phone's lock screen and when that ends (LockScreen), and the phone's music player for the lock
 * screen's music pill (MediaRemote).
 *
 * PCM, 16-bit little-endian mono at 48 kHz, goes to the page as ArrayBuffers on "MachinaPcm" (a
 * WebMessageListener: the page posts "hello" on it to get them), or, where this WebView can't
 * send binary messages or the page never said hello, as "pcm" events with base64. Silence sends
 * nothing (AudioCaptureService).
 */
@CapacitorPlugin(
    name = "Machina",
    permissions = {
        @Permission(strings = { Manifest.permission.RECORD_AUDIO }, alias = "microphone"),
        @Permission(strings = { "android.permission.POST_NOTIFICATIONS" }, alias = "notifications")
    }
)
public class MachinaPlugin extends Plugin implements AudioCaptureService.Listener {

    private static final String TAG = "MachinaPlugin";
    private static final String NEEDS_ANDROID_10 = "Android 10 or newer is needed to hear what other apps play.";
    // What this side remembers: whether Machina was made the wallpaper (to notice it was lost).
    private static final String NATIVE_PREFERENCES = "machina.native";
    private static final String WALLPAPER_SET = "wallpaperSet";
    // Settings larger than this go by the saved file only (a broadcast has a size limit).
    private static final int MAX_SETTINGS_EXTRA = 100_000;
    private static final String LIVE_PICKER = "com.android.wallpaper.livepicker";
    private static final String GOOGLE_PICKER = "com.google.android.apps.wallpaper";

    private volatile boolean inFront = true;
    private PluginCall starting; // the startSystemAudio call waiting for the capture to begin
    private int pickerAttempt; // which picker the waiting setWallpaper call opened
    private String pickerOpened = "";
    private volatile double askedHz; // the display rate setFrameRate asked for; 0: the system's choice
    private float shownHz; // the display's rate as last told to the page ("display" events)
    @Nullable
    private DisplayManager.DisplayListener displayListener;
    // The page's end of "MachinaPcm", from its last "hello" (a new one replaces it: the page
    // reloaded). Set and used on the UI thread.
    @Nullable
    private volatile JavaScriptReplyProxy pcmReply;
    private volatile boolean binaryPcm; // this WebView takes ArrayBuffers on it
    private double headroom = -1; // the last thermal headroom, and when it was read
    private long headroomAt;

    @Override
    public void load() {
        AudioCaptureService.addListener(this);
        watchDisplay();
        openPcmChannel();
        LockScreen lock = lockScreen();
        if (lock != null) {
            lock.listen(this::lockChanged);
        }
    }

    // "MachinaPcm" for the page, with the origins Capacitor lets talk to its own bridge. Made
    // here, before the page loads: only pages loaded after this get it.
    private void openPcmChannel() {
        WebView view = bridge.getWebView();
        if (view == null || !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            return;
        }
        binaryPcm = WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_ARRAY_BUFFER);
        try {
            WebViewCompat.addWebMessageListener(view, "MachinaPcm", bridge.getAllowedOriginRules(), (v, message, origin, mainFrame, reply) -> {
                if (mainFrame && message.getType() == WebMessageCompat.TYPE_STRING && "hello".equals(message.getData())) {
                    pcmReply = reply;
                }
            });
        } catch (RuntimeException e) {
            Log.w(TAG, "no binary channel for the samples; they go as events", e);
            return;
        }
        // A new page says hello again; until it does, the samples go as events. Added once the
        // bridge is built: Capacitor's Bridge.Builder replaces the listeners added before that.
        WebViewListener reset = new WebViewListener() {
            @Override
            public void onPageStarted(WebView webView) {
                pcmReply = null;
            }
        };
        new Handler(Looper.getMainLooper()).post(() -> bridge.addWebViewListener(reset));
    }

    @PluginMethod
    public void getInfo(PluginCall call) {
        boolean capture = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q;
        JSObject info = new JSObject();
        info.put("sdk", Build.VERSION.SDK_INT);
        info.put("manufacturer", Build.MANUFACTURER == null ? "" : Build.MANUFACTURER.toLowerCase(Locale.ROOT));
        info.put("systemAudio", capture);
        info.put("systemAudioWhy", capture ? "" : NEEDS_ANDROID_10);
        info.put("keepAwake", true);
        info.put("sharing", AudioCaptureService.running);
        info.put("liveWallpaper", liveWallpapers());
        boolean home = homeIsOurs();
        Boolean lock = lockIsOurs(home);
        boolean ours = home || Boolean.TRUE.equals(lock);
        if (ours) {
            remembered().edit().putBoolean(WALLPAPER_SET, true).apply();
        }
        info.put("wallpaper", ours);
        info.put("home", home);
        info.put("lock", lock == null ? JSONObject.NULL : lock);
        // Told once: after that the user knows, and may have chosen another wallpaper on purpose.
        // Another live wallpaper is always a choice: a phone that stops Machina puts its default
        // picture back, never someone else's live wallpaper.
        boolean lost = !ours && remembered().getBoolean(WALLPAPER_SET, false) && !otherLiveWallpaper();
        if (lost) {
            remembered().edit().putBoolean(WALLPAPER_SET, false).apply();
        }
        info.put("wallpaperLost", lost);
        // The rate the panel runs at now (Android may keep another than the one asked for), the
        // rate of the mode it is in, the rates it has at this resolution, and what was asked.
        Display shown = display();
        info.put("refreshRate", shown == null ? 0 : (double) shown.getRefreshRate());
        info.put("modeHz", shown == null ? 0 : (double) shown.getMode().getRefreshRate());
        info.put("modes", modes(shown));
        info.put("askedHz", askedHz);
        // How hot the phone runs and whether it saves battery: both slow the GPU down.
        PowerManager power = getContext().getSystemService(PowerManager.class);
        info.put("thermal", thermal(power));
        info.put("headroom", headroom(power));
        info.put("powerSave", power != null && power.isPowerSaveMode());
        info.put("stillWallpaper", stillWallpapers());
        // In plain words: the app says "Your phone put its own wallpaper back (<lastExit>)". The
        // details are in getDiagnostics.
        CrashLog.Stop stop = CrashLog.lastWallpaperExit(getContext());
        info.put("lastExit", stop.words);
        info.put("lastExitAt", stop.at);
        // Whether the live world rests after a crash, a still picture in its place (WallpaperHealth).
        putRest(info);
        // Whether the phone lets Machina run without its battery saving getting in the way.
        info.put("batteryExempt", batteryExempt());
        // Lock screen mode: there at all (this screen can show over the lock screen), whether
        // Machina may come up by itself when the phone locks, whether this build can read song
        // titles at all (only one made with -PsongTitles), and whether the user let it.
        info.put("lockMode", lockScreen() != null);
        info.put("lockOverlay", Settings.canDrawOverlays(getContext()));
        info.put("lockNames", MediaRemote.offered(getContext()));
        info.put("lockTitles", MediaRemote.access(getContext()));
        call.resolve(info);
    }

    private void putRest(JSObject into) {
        try {
            JSONObject rest = WallpaperHealth.status(getContext());
            into.put("resting", rest.optBoolean("resting"));
            into.put("restUntil", rest.optLong("until"));
            into.put("restWhy", rest.optString("why"));
        } catch (RuntimeException e) {
            into.put("resting", false);
            into.put("restUntil", 0);
            into.put("restWhy", "");
        }
    }

    // The user asks for the live world again while it rests after a crash. Resolves the rest as
    // it is now: over, or (moments after a crash) a short one that stays.
    @PluginMethod
    public void retryWallpaper(PluginCall call) {
        JSObject res = new JSObject();
        try {
            WallpaperHealth.tryAgain(getContext());
        } catch (RuntimeException e) {
            Log.w(TAG, "the wallpaper could not be asked to try again", e);
        }
        putRest(res);
        call.resolve(res);
    }

    // The report of how Machina's processes ended, for "Copy report" (CrashLog.report). It reads
    // the system's exit records and traces: on the diagnostics thread.
    @PluginMethod
    public void getDiagnostics(PluginCall call) {
        Context context = getContext();
        CrashLog.later(() -> {
            String text;
            try {
                text = CrashLog.report(context);
            } catch (RuntimeException e) {
                Log.w(TAG, "diagnostics", e);
                text = "The report could not be made (" + e + ").";
            }
            JSObject res = new JSObject();
            res.put("text", text.length() <= CrashLog.REPORT_MAX ? text : text.substring(0, CrashLog.REPORT_MAX));
            call.resolve(res);
        });
    }

    // ------------------------------------------------------------------ how the phone runs

    private static final String[] THERMAL = { "none", "light", "moderate", "severe", "critical", "emergency", "shutdown" };

    private static String thermal(@Nullable PowerManager power) {
        if (power == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            return "";
        }
        int status = power.getCurrentThermalStatus();
        return status >= 0 && status < THERMAL.length ? THERMAL[status] : "";
    }

    // How far the phone is from throttling in 10 s (1 = throttling), -1 when it doesn't say.
    // Android answers NaN when asked more than about once a second: the last answer then.
    private synchronized double headroom(@Nullable PowerManager power) {
        if (power == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            return -1;
        }
        long now = SystemClock.elapsedRealtime();
        if (headroomAt != 0 && now - headroomAt < 1000) {
            return headroom;
        }
        float h = power.getThermalHeadroom(10);
        headroomAt = now;
        headroom = Float.isNaN(h) || Float.isInfinite(h) ? -1 : Math.round(h * 1000) / 1000.0;
        return headroom;
    }

    @PluginMethod
    public void setKeepAwake(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("on", true));
        getActivity().runOnUiThread(() -> {
            LockScreen lock = lockScreen();
            if (lock != null) {
                lock.setAppKeepAwake(on); // on the lock screen the mode's own switch decides
            } else if (on) {
                getActivity().getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            } else {
                getActivity().getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            }
            call.resolve();
        });
    }

    private SharedPreferences remembered() {
        return getContext().getSharedPreferences(NATIVE_PREFERENCES, Context.MODE_PRIVATE);
    }

    // ------------------------------------------------------------------ the live wallpaper

    private boolean otherLiveWallpaper() {
        try {
            WallpaperInfo info = WallpaperManager.getInstance(getContext()).getWallpaperInfo();
            return info != null && !ourWallpaper().equals(info.getComponent());
        } catch (RuntimeException e) {
            return false;
        }
    }

    private boolean liveWallpapers() {
        return getContext().getPackageManager().hasSystemFeature(PackageManager.FEATURE_LIVE_WALLPAPER);
    }

    private ComponentName ourWallpaper() {
        return new ComponentName(getContext(), MachinaWallpaperService.class);
    }

    // Whether Machina is the home screen's wallpaper now.
    private boolean homeIsOurs() {
        try {
            return isOurs(WallpaperManager.getInstance(getContext()).getWallpaperInfo());
        } catch (RuntimeException e) {
            return false;
        }
    }

    // Whether Machina is the lock screen's wallpaper now. Android 14+ only: before, a phone does
    // not say (null).
    @Nullable
    private Boolean lockIsOurs(boolean home) {
        if (Build.VERSION.SDK_INT < 34) {
            return null;
        }
        try {
            WallpaperManager manager = WallpaperManager.getInstance(getContext());
            WallpaperInfo lock = manager.getWallpaperInfo(WallpaperManager.FLAG_LOCK);
            if (lock != null) {
                return isOurs(lock);
            }
            // No live wallpaper of its own: the lock screen shows the home screen's, unless it has
            // a picture of its own.
            return manager.getWallpaperId(WallpaperManager.FLAG_LOCK) < 0 && home;
        } catch (RuntimeException e) {
            return false;
        }
    }

    private boolean isOurs(@Nullable WallpaperInfo info) {
        return info != null && ourWallpaper().equals(info.getComponent());
    }

    // The ways to Machina's live wallpaper, best first: phones differ in which they have. The
    // last is the system's own wallpaper chooser, where most phones list their live wallpapers.
    private List<Intent> pickers() {
        Intent change = new Intent(WallpaperManager.ACTION_CHANGE_LIVE_WALLPAPER)
            .putExtra(WallpaperManager.EXTRA_LIVE_WALLPAPER_COMPONENT, ourWallpaper());
        return Arrays.asList(
            change,
            new Intent(change).setPackage(LIVE_PICKER),
            new Intent(change).setPackage(GOOGLE_PICKER),
            new Intent(WallpaperManager.ACTION_LIVE_WALLPAPER_CHOOSER),
            Intent.createChooser(new Intent(Intent.ACTION_SET_WALLPAPER), "Wallpaper")
        );
    }

    // The package that opens the picker at that place in the chain, or null when none does here.
    @Nullable
    private String opens(List<Intent> chain, int index) {
        Intent intent = chain.get(index);
        if (Intent.ACTION_CHOOSER.equals(intent.getAction())) {
            intent = new Intent(Intent.ACTION_SET_WALLPAPER); // the chooser opens if anything handles this
        }
        ComponentName target = intent.resolveActivity(getContext().getPackageManager());
        return target == null ? null : target.flattenToShortString();
    }

    // The next way in the chain that opens something other than `skip` (the picker that was just
    // tried: on many phones several of the intents land on the same one).
    private int nextPicker(List<Intent> chain, int from, @Nullable String skip) {
        for (int i = Math.max(0, from); i < chain.size(); i++) {
            String opens = opens(chain, i);
            if (opens != null && !opens.equals(skip)) {
                return i;
            }
        }
        return -1;
    }

    // The system's preview of the live wallpaper, with its own "Set wallpaper" (home, lock or both).
    // attempt: where in the chain to start (afterWallpaper's "next", when that one did not work).
    @PluginMethod
    public void setWallpaper(PluginCall call) {
        Integer from = call.getInt("attempt", 0);
        List<Intent> chain = pickers();
        for (int i = Math.max(0, from == null ? 0 : from); i < chain.size(); i++) {
            String opened = opens(chain, i);
            if (opened == null) {
                continue;
            }
            pickerAttempt = i;
            pickerOpened = opened;
            try {
                startActivityForResult(call, chain.get(i), "afterWallpaper");
                return;
            } catch (RuntimeException e) {
                // Listed but would not open (not exported, or gone meanwhile): the next one.
                Log.w(TAG, "the wallpaper picker " + i + " (" + opened + ") did not open", e);
                bridge.releaseCall(call);
            }
        }
        call.reject("This phone has no wallpaper picker Machina can open.", "UNAVAILABLE");
    }

    @ActivityCallback
    private void afterWallpaper(PluginCall call, ActivityResult result) {
        if (call == null) {
            return;
        }
        boolean home = homeIsOurs();
        Boolean lock = lockIsOurs(home);
        boolean ours = home || Boolean.TRUE.equals(lock);
        if (ours) {
            remembered().edit().putBoolean(WALLPAPER_SET, true).apply();
        }
        JSObject res = new JSObject();
        res.put("wallpaper", ours);
        res.put("home", home);
        res.put("lock", lock == null ? JSONObject.NULL : lock);
        res.put("attempt", pickerAttempt);
        res.put("next", nextPicker(pickers(), pickerAttempt + 1, pickerOpened));
        res.put("opened", pickerOpened == null ? "" : pickerOpened);
        call.resolve(res);
    }

    // The app saved new settings: the live wallpaper, in its own process, hears it at once.
    @PluginMethod
    public void settingsSaved(PluginCall call) {
        String json = call.getString("json");
        Intent saved = new Intent(MachinaWallpaperService.ACTION_SETTINGS).setPackage(getContext().getPackageName());
        if (json != null && json.length() <= MAX_SETTINGS_EXTRA) {
            saved.putExtra(MachinaWallpaperService.EXTRA_JSON, json);
        }
        if (json != null) {
            writeSettings(json);
        }
        getContext().sendBroadcast(saved);
        call.resolve();
    }

    // The wallpaper's own copy of the settings, replaced in one step (write, then rename), so its
    // process never reads half a file. It never opens the app's preferences file, which the app's
    // process may be rewriting at that moment.
    private void writeSettings(String json) {
        AtomicFile file = new AtomicFile(new File(getContext().getFilesDir(), MachinaWallpaperService.SETTINGS_FILE));
        FileOutputStream out = null;
        try {
            out = file.startWrite();
            out.write(json.getBytes(StandardCharsets.UTF_8));
            file.finishWrite(out);
        } catch (IOException e) {
            if (out != null) {
                file.failWrite(out);
            }
            Log.w(TAG, "the wallpaper's settings could not be saved", e);
        }
    }

    // ------------------------------------------------------------------ a still picture

    // Android 8+, on phones that let apps set their wallpaper.
    private boolean stillWallpapers() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return false;
        }
        try {
            WallpaperManager manager = WallpaperManager.getInstance(getContext());
            return manager.isWallpaperSupported() && manager.isSetWallpaperAllowed();
        } catch (RuntimeException e) {
            return false;
        }
    }

    // The app's screen as it is now (the page hid its controls first), as the wallpaper of the
    // home screen, the lock screen or both. Works where live wallpapers don't stay.
    @PluginMethod
    public void setStillWallpaper(PluginCall call) {
        String which = call.getString("which", "both");
        int flags;
        if ("home".equals(which)) {
            flags = WallpaperManager.FLAG_SYSTEM;
        } else if ("lock".equals(which)) {
            flags = WallpaperManager.FLAG_LOCK;
        } else if ("both".equals(which)) {
            flags = WallpaperManager.FLAG_SYSTEM | WallpaperManager.FLAG_LOCK;
        } else {
            call.reject("Choose the home screen, the lock screen or both.");
            return;
        }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            call.reject("Android 8 or newer is needed to make this picture the wallpaper.");
            return;
        }
        if (!stillWallpapers()) {
            call.reject("This phone does not let apps change its wallpaper.");
            return;
        }
        getActivity().runOnUiThread(() -> takePicture(call, flags));
    }

    @RequiresApi(Build.VERSION_CODES.O)
    private void takePicture(PluginCall call, int flags) {
        Window window = getActivity().getWindow();
        View decor = window.getDecorView();
        int w = decor.getWidth();
        int h = decor.getHeight();
        if (w <= 0 || h <= 0) {
            call.reject("The screen could not be captured.");
            return;
        }
        Bitmap picture;
        try {
            picture = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
        } catch (OutOfMemoryError e) {
            call.reject("Not enough memory to capture the screen.");
            return;
        }
        try {
            PixelCopy.request(window, picture, (code) -> {
                if (code != PixelCopy.SUCCESS) {
                    picture.recycle();
                    call.reject("The screen could not be captured (" + code + ").");
                    return;
                }
                // Saving a wallpaper takes a moment (it is written and scaled): not on the UI thread.
                new Thread(() -> saveWallpaper(call, picture, flags), "machina-still-wallpaper").start();
            }, new Handler(Looper.getMainLooper()));
        } catch (RuntimeException e) {
            picture.recycle();
            call.reject("The screen could not be captured (" + e.getMessage() + ").");
        }
    }

    private void saveWallpaper(PluginCall call, Bitmap picture, int flags) {
        try {
            WallpaperManager.getInstance(getContext()).setBitmap(picture, null, true, flags);
            if ((flags & WallpaperManager.FLAG_SYSTEM) != 0) {
                // Chosen over the live wallpaper: not a wallpaper lost.
                remembered().edit().putBoolean(WALLPAPER_SET, false).apply();
            }
            bridge.executeOnMainThread(() -> call.resolve(new JSObject()));
        } catch (IOException | RuntimeException e) {
            Log.w(TAG, "still wallpaper", e);
            bridge.executeOnMainThread(() -> call.reject("The picture could not be made the wallpaper (" + e.getMessage() + ")."));
        } finally {
            picture.recycle();
        }
    }

    // ------------------------------------------------------------------ settings pages

    // The app's page in the phone's settings: battery use, background activity, permissions.
    @PluginMethod
    public void openAppSettings(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (open(appDetails())) {
                call.resolve();
            } else {
                call.reject("The app's settings could not be opened.");
            }
        });
    }

    // The phone's list of apps kept from saving battery, where Machina can be let run freely (the
    // app's own page when a phone has no such list). Resolves { opened: "battery" | "app" }.
    @PluginMethod
    public void openBatterySettings(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            JSObject res = new JSObject();
            if (open(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))) {
                res.put("opened", "battery");
                call.resolve(res);
            } else if (open(appDetails())) {
                res.put("opened", "app");
                call.resolve(res);
            } else {
                call.reject("The battery settings could not be opened.");
            }
        });
    }

    private Intent appDetails() {
        return new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", getContext().getPackageName(), null));
    }

    private boolean batteryExempt() {
        try {
            PowerManager power = getContext().getSystemService(PowerManager.class);
            return power != null && power.isIgnoringBatteryOptimizations(getContext().getPackageName());
        } catch (RuntimeException e) {
            return false;
        }
    }

    // Android's own question, "Let Machina always run in the background?": one tap instead of a
    // walk through the battery settings. A wallpaper is exactly what it is for: it has to stay
    // while the app is closed. Where a phone has no such question, its list of apps opens
    // instead. Resolves { exempt, opened: "ask" | "battery" | "app" | "" }.
    @PluginMethod
    public void requestKeepRunning(PluginCall call) {
        if (batteryExempt()) {
            JSObject res = new JSObject();
            res.put("exempt", true);
            res.put("opened", "");
            call.resolve(res);
            return;
        }
        Intent ask = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.fromParts("package", getContext().getPackageName(), null));
        if (ask.resolveActivity(getContext().getPackageManager()) != null) {
            try {
                startActivityForResult(call, ask, "afterKeepRunning");
                return;
            } catch (RuntimeException e) {
                Log.w(TAG, "the phone would not ask about running in the background", e);
                bridge.releaseCall(call);
            }
        }
        getActivity().runOnUiThread(() -> {
            JSObject res = new JSObject();
            res.put("exempt", false);
            res.put("opened", open(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)) ? "battery" : open(appDetails()) ? "app" : "");
            call.resolve(res);
        });
    }

    @ActivityCallback
    private void afterKeepRunning(PluginCall call, ActivityResult result) {
        if (call == null) {
            return;
        }
        JSObject res = new JSObject();
        res.put("exempt", batteryExempt());
        res.put("opened", "ask");
        call.resolve(res);
    }

    private boolean open(Intent intent) {
        try {
            getActivity().startActivity(intent);
            return true;
        } catch (RuntimeException e) { // ActivityNotFoundException, or a page this phone keeps to itself
            return false;
        }
    }

    // ------------------------------------------------------------------ lock screen mode

    @Nullable
    private LockScreen lockScreen() {
        Activity activity = getActivity();
        return activity instanceof MainActivity ? ((MainActivity) activity).lockScreen() : null;
    }

    // "lock" events: { locked } when the app comes to show over the phone's lock screen and when
    // that ends; leaving: the unlock also sends the app behind what was open before.
    private void lockChanged(boolean locked, boolean leaving) {
        JSObject state = new JSObject();
        state.put("locked", locked);
        state.put("leaving", leaving);
        notifyListeners("lock", state);
    }

    // { locked, overlay, titles }: in front of a locked phone now; may come up by itself when the
    // phone locks ("Display over other apps"); may read song titles (notification access).
    private JSObject lockInfo() {
        LockScreen lock = lockScreen();
        JSObject out = new JSObject();
        if (lock != null) {
            lock.check();
        }
        out.put("locked", lock != null && lock.isLocked());
        out.put("overlay", Settings.canDrawOverlays(getContext()));
        out.put("titles", MediaRemote.access(getContext()));
        return out;
    }

    // The mode's two switches as the page has them: saved for the phone locking while no page
    // runs (LockMode), and applied to this screen now. Resolves like lockState.
    @PluginMethod
    public void setLockMode(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("lockScreen", false));
        boolean keepOn = Boolean.TRUE.equals(call.getBoolean("lockKeepOn", true));
        LockMode.save(getContext(), on, keepOn);
        getActivity().runOnUiThread(() -> {
            LockScreen lock = lockScreen();
            if (lock != null) {
                lock.modeChanged();
            }
            call.resolve(lockInfo());
        });
    }

    @PluginMethod
    public void lockState(PluginCall call) {
        getActivity().runOnUiThread(() -> call.resolve(lockInfo()));
    }

    // The lock glyph: Android's own PIN pad, pattern or fingerprint prompt comes up.
    @PluginMethod
    public void unlock(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            LockScreen lock = lockScreen();
            if (lock != null) {
                lock.unlock();
            }
            call.resolve();
        });
    }

    // key: "toggle" (play or pause), "next" or "previous", for the phone's music player.
    @PluginMethod
    public void mediaKey(PluginCall call) {
        if (MediaRemote.press(getContext(), call.getString("key"))) {
            call.resolve();
        } else {
            call.reject("No such media key.");
        }
    }

    // { playing, title, artist, app, titles }: the names are empty without notification access.
    @PluginMethod
    public void mediaState(PluginCall call) {
        call.resolve(MediaRemote.state(getContext()));
    }

    // "Display over other apps", which lets Machina come up by itself when the phone locks.
    // Android 11+ opens the list of apps whatever is asked: Machina is in it.
    @PluginMethod
    public void openOverlaySettings(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            Intent own = new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.fromParts("package", getContext().getPackageName(), null));
            if (open(own) || open(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION)) || open(appDetails())) {
                call.resolve();
            } else {
                call.reject("The settings could not be opened.");
            }
        });
    }

    // Notification access, which lets the music pill name the song. Only a build with song titles
    // has the service that can be given it (MediaRemote.offered); the page asks in no other.
    @PluginMethod
    public void openNotificationAccess(PluginCall call) {
        if (!MediaRemote.offered(getContext())) {
            call.reject("This build cannot read song titles.");
            return;
        }
        getActivity().runOnUiThread(() -> {
            Intent own = null;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                own = new Intent(Settings.ACTION_NOTIFICATION_LISTENER_DETAIL_SETTINGS)
                    .putExtra(Settings.EXTRA_NOTIFICATION_LISTENER_COMPONENT_NAME, MediaRemote.listener(getContext()).flattenToString());
            }
            if ((own != null && open(own)) || open(new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)) || open(appDetails())) {
                call.resolve();
            } else {
                call.reject("The settings could not be opened.");
            }
        });
    }

    // ------------------------------------------------------------------ the screen's refresh rate

    // The display mode whose refresh rate is fps, or the lowest that is a whole multiple of it (60
    // runs evenly at 60 or 120 Hz, never 90), at the screen's current resolution; multiple: true
    // skips the exact one (120 Hz for 60 fps). 0 or no fps: the system's choice again. Resolves
    // { hz, current }: the rate chosen (else the current one) and the rate the panel runs at now.
    @PluginMethod
    public void setFrameRate(PluginCall call) {
        Double asked = call.getDouble("fps");
        double fps = asked == null ? 0 : asked;
        boolean multipleOnly = Boolean.TRUE.equals(call.getBoolean("multiple", false));
        getActivity().runOnUiThread(() -> {
            Window window = getActivity().getWindow();
            Display display = display();
            JSObject res = new JSObject();
            if (display == null) {
                res.put("hz", 0);
                res.put("current", 0);
                call.resolve(res);
                return;
            }
            WindowManager.LayoutParams attributes = window.getAttributes();
            if (fps <= 0) {
                askedHz = 0;
                attributes.preferredDisplayModeId = 0;
                attributes.preferredRefreshRate = 0;
                window.setAttributes(attributes);
                if (Build.VERSION.SDK_INT >= 35) {
                    requestViewRate(window, View.REQUESTED_FRAME_RATE_CATEGORY_DEFAULT, true);
                }
                res.put("hz", (double) display.getRefreshRate());
                res.put("current", (double) display.getRefreshRate());
                call.resolve(res);
                return;
            }
            Display.Mode mode = modeFor(display, fps, multipleOnly);
            if (mode == null) {
                res.put("hz", (double) display.getRefreshRate()); // nothing fits: left as it is
                res.put("current", (double) display.getRefreshRate());
                call.resolve(res);
                return;
            }
            float hz = mode.getRefreshRate();
            askedHz = hz;
            // The mode, and its rate too: some phones (ColorOS among them) weigh only the rate.
            if (attributes.preferredDisplayModeId != mode.getModeId() || attributes.preferredRefreshRate != hz) {
                attributes.preferredDisplayModeId = mode.getModeId();
                attributes.preferredRefreshRate = hz;
                window.setAttributes(attributes);
            }
            if (Build.VERSION.SDK_INT >= 35) {
                // Android 15+ also lets each view vote, and a touch raises the rate for a while:
                // the page's own vote, and no touch boost, keep the panel where it was put.
                requestViewRate(window, hz, false);
            }
            res.put("hz", (double) hz);
            res.put("current", (double) display.getRefreshRate());
            call.resolve(res);
        });
    }

    @RequiresApi(35)
    private void requestViewRate(Window window, float rate, boolean touchBoost) {
        WebView view = bridge.getWebView();
        if (view != null) {
            view.setRequestedFrameRate(rate);
        }
        window.setFrameRateBoostOnTouchEnabled(touchBoost);
    }

    // The supported refresh rates at the screen's current resolution, lowest first, to 0.1 Hz.
    private static JSArray modes(@Nullable Display display) {
        JSArray out = new JSArray();
        if (display == null) {
            return out;
        }
        Display.Mode current = display.getMode();
        TreeSet<Double> rates = new TreeSet<>();
        for (Display.Mode mode : display.getSupportedModes()) {
            if (mode.getPhysicalWidth() == current.getPhysicalWidth() && mode.getPhysicalHeight() == current.getPhysicalHeight()) {
                rates.add(Math.round(mode.getRefreshRate() * 10) / 10.0);
            }
        }
        for (Double rate : rates) {
            out.put(rate);
        }
        return out;
    }

    // "display" { hz, modeHz } when the panel's rate changes (by more than 0.5 Hz): the page plans
    // its frames on it. Android 16+ tells refresh rate changes only to those who ask for them.
    private void watchDisplay() {
        DisplayManager displays = getContext().getSystemService(DisplayManager.class);
        if (displays == null) {
            return;
        }
        Display shown = display();
        shownHz = shown == null ? 0 : shown.getRefreshRate();
        DisplayManager.DisplayListener listener = new DisplayManager.DisplayListener() {
            @Override
            public void onDisplayAdded(int displayId) {}

            @Override
            public void onDisplayRemoved(int displayId) {}

            @Override
            public void onDisplayChanged(int displayId) {
                displayChanged(displayId);
            }
        };
        try {
            if (Build.VERSION.SDK_INT >= 36) {
                displays.registerDisplayListener(ContextCompat.getMainExecutor(getContext()),
                    DisplayManager.EVENT_TYPE_DISPLAY_CHANGED | DisplayManager.EVENT_TYPE_DISPLAY_REFRESH_RATE, listener);
            } else {
                displays.registerDisplayListener(listener, new Handler(Looper.getMainLooper()));
            }
            displayListener = listener;
        } catch (RuntimeException e) {
            Log.w(TAG, "the display's rate can't be watched", e);
        }
    }

    private void displayChanged(int displayId) {
        if (getActivity() == null) {
            return;
        }
        Display shown = display();
        if (shown == null || shown.getDisplayId() != displayId) {
            return;
        }
        float hz = shown.getRefreshRate();
        if (Math.abs(hz - shownHz) <= 0.5) {
            return;
        }
        shownHz = hz;
        CrashLog.trail("display " + Math.round(hz * 10) / 10.0 + " Hz (asked " + Math.round(askedHz * 10) / 10.0 + ")");
        JSObject data = new JSObject();
        data.put("hz", (double) hz);
        data.put("modeHz", (double) shown.getMode().getRefreshRate());
        notifyListeners("display", data);
    }

    @SuppressWarnings("deprecation") // getDefaultDisplay: the way before Android 11
    @Nullable
    private Display display() {
        Activity activity = getActivity();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            return activity.getDisplay();
        }
        return activity.getWindowManager().getDefaultDisplay();
    }

    @Nullable
    private static Display.Mode modeFor(Display display, double fps, boolean multipleOnly) {
        Display.Mode current = display.getMode();
        Display.Mode exact = null;
        Display.Mode multiple = null;
        for (Display.Mode mode : display.getSupportedModes()) {
            if (mode.getPhysicalWidth() != current.getPhysicalWidth() || mode.getPhysicalHeight() != current.getPhysicalHeight()) {
                continue;
            }
            float hz = mode.getRefreshRate();
            if (Math.abs(hz - fps) < 0.5) {
                if (exact == null || mode.getModeId() == current.getModeId()) {
                    exact = mode;
                }
                continue;
            }
            long times = Math.round(hz / fps);
            if (times >= 2 && Math.abs(hz - times * fps) < 1.0 && (multiple == null || hz < multiple.getRefreshRate())) {
                multiple = mode;
            }
        }
        return exact != null && !multipleOnly ? exact : multiple;
    }

    // ------------------------------------------------------------------ the phone's own audio

    @PluginMethod
    public void startSystemAudio(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            call.reject(NEEDS_ANDROID_10, "UNAVAILABLE");
            return;
        }
        // Still sharing from before the app closed (the live wallpaper kept it on): no need to ask again.
        if (AudioCaptureService.running) {
            JSObject res = new JSObject();
            res.put("rate", AudioCaptureService.RATE);
            call.resolve(res);
            return;
        }
        // Playback capture records audio, so it needs the microphone permission like any recording.
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            requestPermissionForAlias("microphone", call, "afterMicrophone");
            return;
        }
        askNotifications(call);
    }

    @PermissionCallback
    private void afterMicrophone(PluginCall call) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            call.reject("Machina may not record audio. Allow the microphone in Settings > Apps > Machina > Permissions.", "DENIED");
            return;
        }
        askNotifications(call);
    }

    // Android 13+: permission for the notification that shows while Machina listens. Listening
    // works without it; the notification then only appears in the task manager.
    private void askNotifications(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED) {
            requestPermissionForAlias("notifications", call, "afterNotifications");
            return;
        }
        askToShare(call);
    }

    @PermissionCallback
    private void afterNotifications(PluginCall call) {
        askToShare(call);
    }

    private void askToShare(PluginCall call) {
        MediaProjectionManager manager = (MediaProjectionManager) getContext().getSystemService(Context.MEDIA_PROJECTION_SERVICE);
        // Android 14+: offer the whole screen only. The sound of every app comes with it; a single
        // app's share would leave the others out.
        Intent ask = Build.VERSION.SDK_INT >= 34
            ? manager.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay())
            : manager.createScreenCaptureIntent();
        startActivityForResult(call, ask, "afterShare");
    }

    @ActivityCallback
    private void afterShare(PluginCall call, ActivityResult result) {
        if (call == null) {
            return;
        }
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            call.reject("Sharing was cancelled.", "DENIED");
            return;
        }
        if (starting != null) {
            starting.reject("Started again.", "CANCELLED");
        }
        starting = call;
        Intent service = new Intent(getContext(), AudioCaptureService.class);
        service.putExtra(AudioCaptureService.EXTRA_CODE, result.getResultCode());
        service.putExtra(AudioCaptureService.EXTRA_DATA, result.getData());
        try {
            ContextCompat.startForegroundService(getContext(), service);
        } catch (RuntimeException e) {
            // Android 12+: ForegroundServiceStartNotAllowedException, when the phone counts the
            // app as in the background at this moment; or a SecurityException.
            Log.w(TAG, "the capture service could not start", e);
            CrashLog.trail("capture: the service could not start: " + e);
            starting = null;
            call.reject("Android did not let Machina start listening (" + e.getMessage() + "). Try again.", "ERROR");
        }
    }

    @PluginMethod
    public void stopSystemAudio(PluginCall call) {
        stopCapture();
        call.resolve();
    }

    // stopService, unlike startService, is allowed from the background too (the app being swiped away).
    private void stopCapture() {
        if (AudioCaptureService.running) {
            getContext().stopService(new Intent(getContext(), AudioCaptureService.class));
        }
    }

    // ------------------------------------------------------------------ from the capture thread

    @Override
    public void onCaptureStarted(int rate) {
        bridge.executeOnMainThread(() -> {
            if (starting != null) {
                JSObject res = new JSObject();
                res.put("rate", rate);
                starting.resolve(res);
                starting = null;
            }
        });
    }

    @Override
    public boolean wantsPcm() {
        return inFront; // nobody watches: the web view is asleep, the samples would only pile up
    }

    // pcm is the capture's own buffer, used again for the next chunk: copied before it leaves.
    @Override
    public void onCapturePcm(int rate, byte[] pcm, int length) {
        if (!inFront) {
            return;
        }
        if (pcmReply != null && binaryPcm) {
            // Binary, raw: no base64, and no script source per chunk for the page to keep.
            byte[] chunk = Arrays.copyOf(pcm, length);
            bridge.executeOnMainThread(() -> postPcm(rate, chunk));
            return;
        }
        JSObject data = new JSObject();
        data.put("rate", rate);
        data.put("data", AudioCaptureService.base64(pcm, length));
        bridge.executeOnMainThread(() -> notifyListeners("pcm", data));
    }

    // On the UI thread.
    private void postPcm(int rate, byte[] chunk) {
        JavaScriptReplyProxy reply = pcmReply;
        if (reply != null && WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_ARRAY_BUFFER)) {
            try {
                reply.postMessage(chunk);
                return;
            } catch (RuntimeException e) {
                Log.w(TAG, "binary samples failed; events from here on", e);
                pcmReply = null;
            }
        }
        JSObject data = new JSObject();
        data.put("rate", rate);
        data.put("data", AudioCaptureService.base64(chunk, chunk.length));
        notifyListeners("pcm", data);
    }

    @Override
    public void onCaptureStopped(String message, boolean error) {
        bridge.executeOnMainThread(() -> {
            if (starting != null) {
                starting.reject(message, error ? "ERROR" : "STOPPED");
                starting = null;
            }
            JSObject state = new JSObject();
            state.put("state", error ? "error" : "stopped");
            state.put("message", message);
            notifyListeners("systemAudioState", state);
        });
    }

    // ------------------------------------------------------------------ lifecycle

    @Override
    protected void handleOnPause() {
        super.handleOnPause();
        inFront = false;
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        inFront = true;
    }

    @Override
    protected void handleOnDestroy() {
        // Swiped away: nobody is left to listen for, unless the live wallpaper listens too (it
        // stays registered while covered, so sharing stays on for it). A screen made again after
        // its page's process ended (MainActivity) keeps sharing on as well.
        AudioCaptureService.removeListener(this);
        pcmReply = null;
        if (displayListener != null) {
            DisplayManager displays = getContext().getSystemService(DisplayManager.class);
            if (displays != null) {
                displays.unregisterDisplayListener(displayListener);
            }
            displayListener = null;
        }
        boolean remade = getActivity() != null && getActivity().isChangingConfigurations();
        if (!remade && !AudioCaptureService.hasRemoteListeners()) {
            stopCapture();
        }
        super.handleOnDestroy();
    }
}
