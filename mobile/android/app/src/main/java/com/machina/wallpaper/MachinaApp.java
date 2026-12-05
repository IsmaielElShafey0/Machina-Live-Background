package com.machina.wallpaper;

import android.app.ActivityManager;
import android.app.Application;
import android.content.ComponentCallbacks2;
import android.os.Build;
import android.os.Process;
import android.webkit.WebView;

/**
 * The Application of every process (AndroidManifest: <application android:name=".MachinaApp">): the
 * app's, the wallpaper's, and in a build with song titles (app/build.gradle) the small one that
 * only holds MediaListener. It runs before any
 * activity or service of its process, so it is the one place that sees every crash of that
 * process, and the earliest place to give the wallpaper's web views their own data folder.
 */
public class MachinaApp extends Application {

    @Override
    public void onCreate() {
        super.onCreate();
        String name = processName();
        if (name != null && name.endsWith(":media")) {
            return; // MediaListener's process: no page, no crash log and no lock screen to watch for
        }
        boolean wallpaper = name != null && name.endsWith(":wallpaper");
        if (wallpaper && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            // Before any web view exists in this process (MachinaWallpaperService.onCreate used to
            // do it; calling it again there is harmless while no web view exists yet).
            try {
                WebView.setDataDirectorySuffix("wallpaper");
            } catch (IllegalStateException ignored) {
                // a web view was already made here
            }
        }
        CrashLog.install(this, wallpaper ? "wallpaper" : "app");
        // Lock screen mode: the app's screen comes up when the phone locks (both processes watch).
        LockMode.install(this, wallpaper);
    }

    @Override
    public void onTrimMemory(int level) {
        super.onTrimMemory(level);
        if (level != ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN) {
            CrashLog.trail("trim memory " + level);
        }
    }

    private String processName() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            return Application.getProcessName();
        }
        ActivityManager am = getSystemService(ActivityManager.class);
        if (am != null && am.getRunningAppProcesses() != null) {
            for (ActivityManager.RunningAppProcessInfo p : am.getRunningAppProcesses()) {
                if (p.pid == Process.myPid()) {
                    return p.processName;
                }
            }
        }
        return null;
    }
}
