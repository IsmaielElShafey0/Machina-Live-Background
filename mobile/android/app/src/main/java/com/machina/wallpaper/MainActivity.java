package com.machina.wallpaper;

import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.util.Log;
import android.view.WindowManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.lifecycle.Lifecycle;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;

/**
 * The app's one screen: Capacitor's web view showing the worlds edge to edge, under the notch and
 * with the system bars tucked away (a swipe from the edge brings them back for a moment). With
 * lock screen mode on it also shows over the phone's lock screen (LockScreen).
 */
public class MainActivity extends BridgeActivity {

    private static final String TAG = "Machina";
    // A page whose process keeps ending gets this many new screens a minute, then the app closes.
    private static final int REMAKES_PER_MINUTE = 3;
    private static final long[] remakes = new long[REMAKES_PER_MINUTE];
    private static int remakeCount;

    // Made before the bridge: MachinaPlugin asks for it as it loads.
    private final LockScreen lockScreen = new LockScreen(this);
    private boolean creating; // inside onCreate, where Capacitor hands the first start to onNewIntent
    private boolean restored; // this screen replaces an earlier one (remake, or Android's own)

    LockScreen lockScreen() {
        return lockScreen;
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(MachinaPlugin.class);
        creating = true;
        restored = savedInstanceState != null;
        super.onCreate(savedInstanceState);
        creating = false;
        // Capacitor ends the whole app when the page's process ends (low memory, a crash in the
        // page). A new screen with a new page instead: the app comes back where it was, and a live
        // wallpaper or sharing that runs meanwhile is left alone.
        // (No bridge: the phone has no usable web view right now, and Capacitor shows its own note.)
        if (getBridge() != null) {
            getBridge().addWebViewListener(new WebViewListener() {
                @Override
                public boolean onRenderProcessGone(WebView webView, RenderProcessGoneDetail detail) {
                    Log.w(TAG, "the page's process ended; a new screen takes over");
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) { // (only ever called there)
                        CrashLog.trail("page process gone, crashed " + detail.didCrash() + ", priority " + detail.rendererPriorityAtExit());
                    }
                    runOnUiThread(MainActivity.this::remake);
                    return true;
                }
            });
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            WindowManager.LayoutParams attributes = getWindow().getAttributes();
            attributes.layoutInDisplayCutoutMode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
                ? WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
                : WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            getWindow().setAttributes(attributes);
        }
        immersive();
        lockScreen.onCreate();
    }

    // Every start comes through here: the first one too (BridgeActivity.load), and again when a
    // screen is made anew, which is no new start.
    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (intent == null) {
            return;
        }
        boolean marked = intent.getBooleanExtra(LockMode.EXTRA_FROM_LOCK, false);
        intent.removeExtra(LockMode.EXTRA_FROM_LOCK); // counted once
        if (!(creating && restored)) {
            lockScreen.arrived(marked, creating);
        }
    }

    // Not while out of sight (the wallpaper picker on top, say, which is when memory runs short):
    // the new screen is made when the app is seen again.
    private boolean remakeWhenSeen;

    @Override
    public void onStart() {
        super.onStart();
        lockScreen.onStart();
        if (remakeWhenSeen) {
            remakeWhenSeen = false;
            remake();
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        lockScreen.onResume();
    }

    @Override
    public void onPause() {
        lockScreen.onPause();
        super.onPause();
    }

    @Override
    public void onStop() {
        lockScreen.onStop();
        super.onStop();
    }

    @Override
    public void onDestroy() {
        lockScreen.onDestroy();
        super.onDestroy();
    }

    private void remake() {
        if (isFinishing() || isDestroyed()) {
            return;
        }
        if (!getLifecycle().getCurrentState().isAtLeast(Lifecycle.State.STARTED)) {
            remakeWhenSeen = true;
            return;
        }
        long now = SystemClock.elapsedRealtime();
        long oldest = remakes[remakeCount % REMAKES_PER_MINUTE];
        if (remakeCount >= REMAKES_PER_MINUTE && now - oldest < 60_000) {
            Log.w(TAG, "the page's process keeps ending; closing");
            finish();
            return;
        }
        remakes[remakeCount % REMAKES_PER_MINUTE] = now;
        remakeCount++;
        recreate();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            immersive();
            lockScreen.check(); // the PIN pad came and went, or the lock screen did
        }
    }

    private void immersive() {
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        bars.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
        bars.hide(WindowInsetsCompat.Type.systemBars());
    }
}
