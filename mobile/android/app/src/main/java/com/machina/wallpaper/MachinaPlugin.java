package com.machina.wallpaper;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.media.projection.MediaProjectionConfig;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.view.WindowManager;
import androidx.activity.result.ActivityResult;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/**
 * What the web app needs from Android that a web view cannot do itself: keep the screen on, and
 * hear what other apps play (Android 10+ playback capture, the phone's counterpart of the desktop
 * app's WASAPI loopback helper). PCM goes to the page as "pcm" events: 16-bit mono, base64.
 */
@CapacitorPlugin(
    name = "Machina",
    permissions = {
        @Permission(strings = { Manifest.permission.RECORD_AUDIO }, alias = "microphone"),
        @Permission(strings = { "android.permission.POST_NOTIFICATIONS" }, alias = "notifications")
    }
)
public class MachinaPlugin extends Plugin implements AudioCaptureService.Listener {

    private static final String NEEDS_ANDROID_10 = "Android 10 or newer is needed to hear what other apps play.";

    private volatile boolean inFront = true;
    private PluginCall starting; // the startSystemAudio call waiting for the capture to begin

    @Override
    public void load() {
        AudioCaptureService.listener = this;
    }

    @PluginMethod
    public void getInfo(PluginCall call) {
        boolean capture = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q;
        JSObject info = new JSObject();
        info.put("sdk", Build.VERSION.SDK_INT);
        info.put("systemAudio", capture);
        info.put("systemAudioWhy", capture ? "" : NEEDS_ANDROID_10);
        info.put("keepAwake", true);
        call.resolve(info);
    }

    @PluginMethod
    public void setKeepAwake(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("on", true));
        getActivity().runOnUiThread(() -> {
            if (on) {
                getActivity().getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            } else {
                getActivity().getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            }
            call.resolve();
        });
    }

    // ------------------------------------------------------------------ the phone's own audio

    @PluginMethod
    public void startSystemAudio(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            call.reject(NEEDS_ANDROID_10, "UNAVAILABLE");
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
        AudioCaptureService.listener = this;
        Intent service = new Intent(getContext(), AudioCaptureService.class);
        service.putExtra(AudioCaptureService.EXTRA_CODE, result.getResultCode());
        service.putExtra(AudioCaptureService.EXTRA_DATA, result.getData());
        ContextCompat.startForegroundService(getContext(), service);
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
    public void onCapturePcm(int rate, String base64) {
        if (!inFront) {
            return; // nobody watches: the web view is asleep, the samples would only pile up
        }
        JSObject data = new JSObject();
        data.put("rate", rate);
        data.put("data", base64);
        bridge.executeOnMainThread(() -> notifyListeners("pcm", data));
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
        // Swiped away: nobody is left to listen for.
        stopCapture();
        if (AudioCaptureService.listener == this) {
            AudioCaptureService.listener = null;
        }
        super.handleOnDestroy();
    }
}
