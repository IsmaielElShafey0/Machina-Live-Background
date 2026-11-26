package com.machina.wallpaper;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Presentation;
import android.app.WallpaperColors;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Insets;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.service.wallpaper.WallpaperService;
import android.util.Log;
import android.view.MotionEvent;
import android.view.SurfaceHolder;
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
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.webkit.WebViewAssetLoader;
import java.util.Collections;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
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
 */
public class MachinaWallpaperService extends WallpaperService {

    static final String TAG = "MachinaWallpaper";
    private static final String HOST = "appassets.androidplatform.net";
    private static final String PAGE = "https://" + HOST + "/wallpaper.html";
    // Where @capacitor/preferences keeps the app's settings (web/mobile/store.js).
    private static final String PREFERENCES = "CapacitorStorage";
    private static final String SETTINGS_KEY = "machina.settings.v1";
    private static final long TAP_MS = 350;
    private static final long MOVE_MS = 33; // cursor updates at the wallpaper's 30 fps

    // Engines that hear what the phone plays: the app leaves sharing on for them when it closes.
    private static final Set<MachinaEngine> systemListeners = Collections.newSetFromMap(new ConcurrentHashMap<>());

    static boolean wantsSystemAudio() {
        return !systemListeners.isEmpty();
    }

    @Override
    public Engine onCreateEngine() {
        return new MachinaEngine();
    }

    private class MachinaEngine extends Engine implements AudioCaptureService.Listener, SharedPreferences.OnSharedPreferenceChangeListener {

        private final Handler main = new Handler(Looper.getMainLooper());
        private SharedPreferences preferences;
        private VirtualDisplay display;
        private Presentation presentation;
        private WebView web;
        private int width;
        private int height;
        private volatile boolean shown; // the wallpaper can be seen
        private volatile boolean pageUp; // the page has asked for its state
        private volatile boolean systemAudio; // the page listens to what the phone plays
        private int[] colors; // the world's palette, for the system's colors (Android 8.1+)
        private volatile String insets = "{}";

        // The finger: tap or drag.
        private float downX;
        private float downY;
        private long downAt;
        private boolean moved;
        private long lastMove;

        @Override
        public void onCreate(SurfaceHolder holder) {
            super.onCreate(holder);
            setTouchEventsEnabled(true);
            setOffsetNotificationsEnabled(false);
            preferences = getSharedPreferences(PREFERENCES, MODE_PRIVATE);
            preferences.registerOnSharedPreferenceChangeListener(this);
        }

        @Override
        public void onSurfaceChanged(SurfaceHolder holder, int format, int w, int h) {
            super.onSurfaceChanged(holder, format, w, h);
            width = w;
            height = h;
            int dpi = getResources().getDisplayMetrics().densityDpi;
            insets = measureInsets();
            if (display != null) {
                display.resize(w, h, dpi);
                display.setSurface(holder.getSurface());
                call("insets", insets);
                return;
            }
            try {
                show(holder, dpi);
            } catch (RuntimeException e) {
                // No usable web view on this phone (missing, or being updated): a black wallpaper.
                Log.e(TAG, "the wallpaper could not start", e);
                release();
                blank(holder);
            }
        }

        private void show(SurfaceHolder holder, int dpi) {
            DisplayManager displays = getSystemService(DisplayManager.class);
            // A private display (no flags): only this engine's own window shows on it.
            display = displays.createVirtualDisplay("Machina wallpaper", width, height, dpi, holder.getSurface(), 0);
            presentation = new Presentation(MachinaWallpaperService.this, display.getDisplay());
            presentation.getWindow().setType(WindowManager.LayoutParams.TYPE_PRIVATE_PRESENTATION);
            presentation.getWindow().setFlags(
                WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED | WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
                WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED | WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
            );
            presentation.getWindow().setBackgroundDrawableResource(android.R.color.black);
            web = createWebView(presentation.getContext());
            presentation.setContentView(web, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            presentation.show();
            shown = isVisible();
            web.loadUrl(PAGE);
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
                    // The page's process ended (low memory): a new web view takes over.
                    Log.w(TAG, "the page's process ended; starting it again");
                    main.post(MachinaEngine.this::restart);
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

        // A new web view for one whose page process ended.
        private void restart() {
            if (presentation == null) {
                return;
            }
            pageUp = false;
            WebView old = web;
            web = createWebView(presentation.getContext());
            presentation.setContentView(web, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            if (old != null) {
                old.destroy();
            }
            web.loadUrl(PAGE);
        }

        @Override
        public void onVisibilityChanged(boolean visible) {
            super.onVisibilityChanged(visible);
            if (web == null || visible == shown) {
                return;
            }
            shown = visible;
            Log.d(TAG, visible ? "visible" : "covered");
            // Covered by an app, or the screen is off: the page stops drawing and listening, as on
            // Windows, and then costs nothing. The web view itself is never paused: a paused page's
            // timers wait up to ~10 s, so a world picked in the app would only start to build once
            // the home screen is back in view.
            call("covered", visible ? "false" : "true");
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
                    touch("cursor", event);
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
                    break;
                default:
                    break;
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
            if (visual != null) {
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

        @Override
        public void onSharedPreferenceChanged(SharedPreferences prefs, @Nullable String key) {
            if (SETTINGS_KEY.equals(key)) {
                call("settingsChanged", "");
            }
        }

        // ------------------------------------------------------------ what the phone plays

        private void listen(boolean on) {
            if (on == systemAudio) {
                return;
            }
            systemAudio = on;
            if (on) {
                systemListeners.add(this);
                AudioCaptureService.addListener(this);
            } else {
                systemListeners.remove(this);
                AudioCaptureService.removeListener(this);
            }
        }

        @Override
        public boolean wantsPcm() {
            return shown && pageUp && systemAudio;
        }

        @Override
        public void onCaptureStarted(int rate) {
            main.post(() -> call("sharing", "true"));
        }

        @Override
        public void onCapturePcm(int rate, String base64) {
            if (!wantsPcm()) {
                return;
            }
            main.post(() -> call("pcm", rate + ",'" + base64 + "'"));
        }

        @Override
        public void onCaptureStopped(String message, boolean error) {
            main.post(() -> call("sharing", "false"));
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
            // The virtual display goes dark until a new surface comes; the page stays loaded.
            if (display != null) {
                display.setSurface(null);
            }
            super.onSurfaceDestroyed(holder);
        }

        @Override
        public void onDestroy() {
            preferences.unregisterOnSharedPreferenceChangeListener(this);
            listen(false);
            release();
            super.onDestroy();
        }

        private void release() {
            pageUp = false;
            if (presentation != null) {
                presentation.dismiss();
                presentation = null;
            }
            if (web != null) {
                web.destroy();
                web = null;
            }
            if (display != null) {
                display.release();
                display = null;
            }
        }

        private void blank(SurfaceHolder holder) {
            Canvas canvas = null;
            try {
                canvas = holder.lockCanvas();
                if (canvas != null) {
                    canvas.drawColor(Color.BLACK);
                }
            } catch (RuntimeException ignored) {
                // the surface is going away
            } finally {
                if (canvas != null) {
                    holder.unlockCanvasAndPost(canvas);
                }
            }
        }

        // ------------------------------------------------------------ for the page

        /** What wallpaper.html asks of Android. Called on the web view's own thread. */
        private class Host {

            // The page is up: its state now, and everything that changes from here on.
            @JavascriptInterface
            public String state() {
                pageUp = true;
                JSONObject state = new JSONObject();
                try {
                    state.put("covered", !shown);
                    state.put("preview", isPreview());
                    state.put("microphone", microphoneAllowed());
                    state.put("sharing", AudioCaptureService.running);
                    state.put("insets", new JSONObject(insets));
                } catch (JSONException e) {
                    Log.w(TAG, "state", e);
                }
                return state.toString();
            }

            // The app's saved settings, as the app stored them (web/mobile/store.js cleans them).
            @JavascriptInterface
            public String settings() {
                return preferences.getString(SETTINGS_KEY, "");
            }

            @JavascriptInterface
            public boolean microphone() {
                return microphoneAllowed();
            }

            // On while the page listens to what the phone plays (the app's "This phone").
            @JavascriptInterface
            public void systemAudio(boolean on) {
                main.post(() -> listen(on));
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
            }
        }

        @NonNull
        @Override
        public String toString() {
            return "MachinaEngine(" + (isPreview() ? "preview" : "wallpaper") + ")";
        }
    }
}
