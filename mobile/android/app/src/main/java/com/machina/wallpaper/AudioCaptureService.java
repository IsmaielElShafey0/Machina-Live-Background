package com.machina.wallpaper;

import android.annotation.SuppressLint;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioPlaybackCaptureConfiguration;
import android.media.AudioRecord;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.util.Base64;
import android.util.Log;
import androidx.annotation.RequiresApi;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;
import androidx.core.content.IntentCompat;
import java.util.Set;
import java.util.concurrent.CopyOnWriteArraySet;

/**
 * Hears what the phone plays while the user shares it (Android 10+ playback capture). Android only
 * hands that sound to a foreground service of the media projection type, with a notification
 * showing the whole time; its Stop button, the system's own stop, or the app ending all stop it
 * (unless the live wallpaper still listens, MachinaWallpaperService). Audio of apps that opt out of
 * capture (some video and banking apps) never arrives.
 */
public class AudioCaptureService extends Service {

    interface Listener {
        void onCaptureStarted(int rate);

        void onCapturePcm(int rate, String base64);

        void onCaptureStopped(String message, boolean error);

        // False while the listener would only drop the samples: they are not encoded for it.
        default boolean wantsPcm() {
            return true;
        }
    }

    static final String EXTRA_CODE = "code";
    static final String EXTRA_DATA = "data";
    static final String ACTION_STOP = "com.machina.wallpaper.STOP_LISTENING";
    // The app's page (MachinaPlugin) and the live wallpaper's (MachinaWallpaperService).
    private static final Set<Listener> listeners = new CopyOnWriteArraySet<>();
    static volatile boolean running;

    static void addListener(Listener l) {
        listeners.add(l);
    }

    static void removeListener(Listener l) {
        listeners.remove(l);
    }

    private static final String TAG = "MachinaCapture";
    private static final String CHANNEL = "listening";
    private static final int NOTIFICATION = 7;
    static final int RATE = 48000;
    private static final int BATCH = 960; // 20 ms per message to the page

    private MediaProjection projection;
    private MediaProjection.Callback projectionCallback;
    private AudioRecord record;
    private Thread pump;
    private volatile boolean pumping;
    private boolean ended = true;

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            end("Stopped listening to this phone.", false);
            return START_NOT_STICKY;
        }
        // The service must be in the foreground, with its type, before the projection is made.
        goForeground();
        running = true;
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || intent == null) {
            end("Android 10 or newer is needed to hear what other apps play.", true);
            return START_NOT_STICKY;
        }
        release(); // a new share replaces the one before
        ended = false;
        try {
            int code = intent.getIntExtra(EXTRA_CODE, 0);
            Intent data = IntentCompat.getParcelableExtra(intent, EXTRA_DATA, Intent.class);
            MediaProjectionManager manager = getSystemService(MediaProjectionManager.class);
            if (data == null || manager == null) {
                throw new IllegalStateException("the share was not handed over");
            }
            projection = manager.getMediaProjection(code, data);
            if (projection == null) {
                throw new IllegalStateException("the share was not handed over");
            }
            projectionCallback = new MediaProjection.Callback() {
                @Override
                public void onStop() {
                    end("Sharing stopped. Tap Start to listen to this phone again.", false);
                }
            };
            projection.registerCallback(projectionCallback, new Handler(Looper.getMainLooper()));
            capture();
        } catch (Exception e) {
            Log.w(TAG, "capture failed", e);
            end("Machina could not listen to this phone (" + e.getMessage() + ").", true);
        }
        return START_NOT_STICKY;
    }

    private void goForeground() {
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && manager != null) {
            NotificationChannel channel = new NotificationChannel(CHANNEL, "Listening to this phone", NotificationManager.IMPORTANCE_LOW);
            channel.setDescription("Shows while Machina hears what this phone plays.");
            channel.setShowBadge(false);
            manager.createNotificationChannel(channel);
        }
        PendingIntent open = PendingIntent.getActivity(
            this,
            0,
            new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT),
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
        );
        PendingIntent stop = PendingIntent.getService(
            this,
            1,
            new Intent(this, AudioCaptureService.class).setAction(ACTION_STOP),
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
        );
        Notification notification = new NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_listening)
            .setContentTitle("Machina is listening")
            .setContentText("Your singer hears what this phone plays.")
            .setContentIntent(open)
            .addAction(0, "Stop", stop)
            .setOngoing(true)
            .setSilent(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .build();
        int type = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q ? ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION : 0;
        ServiceCompat.startForeground(this, NOTIFICATION, notification, type);
    }

    // The microphone permission was checked by MachinaPlugin before the share was asked for.
    @SuppressLint("MissingPermission")
    @RequiresApi(Build.VERSION_CODES.Q)
    private void capture() {
        AudioPlaybackCaptureConfiguration config = new AudioPlaybackCaptureConfiguration.Builder(projection)
            .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
            .addMatchingUsage(AudioAttributes.USAGE_GAME)
            .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
            .build();
        AudioFormat format = new AudioFormat.Builder()
            .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
            .setSampleRate(RATE)
            .setChannelMask(AudioFormat.CHANNEL_IN_MONO)
            .build();
        int min = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
        record = new AudioRecord.Builder()
            .setAudioFormat(format)
            .setBufferSizeInBytes(Math.max(min * 2, BATCH * 2 * 8))
            .setAudioPlaybackCaptureConfig(config)
            .build();
        if (record.getState() != AudioRecord.STATE_INITIALIZED) {
            throw new IllegalStateException("the recorder did not start");
        }
        record.startRecording();
        pumping = true;
        final AudioRecord source = record;
        pump = new Thread(() -> pump(source), "machina-capture");
        pump.start();
        for (Listener l : listeners) {
            l.onCaptureStarted(RATE);
        }
    }

    private void pump(AudioRecord source) {
        short[] samples = new short[BATCH];
        byte[] bytes = new byte[BATCH * 2];
        while (pumping) {
            int n = source.read(samples, 0, BATCH);
            if (n < 0) {
                if (pumping) {
                    new Handler(Looper.getMainLooper()).post(() -> end("Listening stopped (error " + n + ").", true));
                }
                return;
            }
            if (n == 0) {
                continue;
            }
            for (int i = 0; i < n; i++) {
                bytes[2 * i] = (byte) samples[i];
                bytes[2 * i + 1] = (byte) (samples[i] >> 8);
            }
            String base64 = null;
            for (Listener l : listeners) {
                if (!l.wantsPcm()) {
                    continue;
                }
                if (base64 == null) {
                    base64 = Base64.encodeToString(bytes, 0, n * 2, Base64.NO_WRAP);
                }
                l.onCapturePcm(RATE, base64);
            }
        }
    }

    private void release() {
        pumping = false;
        if (record != null) {
            try {
                record.stop();
            } catch (IllegalStateException ignored) {
                // never started
            }
        }
        if (pump != null) {
            try {
                pump.join(500);
            } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
            }
            pump = null;
        }
        if (record != null) {
            record.release();
            record = null;
        }
        if (projection != null) {
            if (projectionCallback != null) {
                projection.unregisterCallback(projectionCallback);
            }
            projection.stop();
            projection = null;
            projectionCallback = null;
        }
    }

    private void end(String message, boolean error) {
        boolean wasRunning = !ended;
        ended = true;
        release();
        running = false;
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
        stopSelf();
        if (wasRunning || error) {
            for (Listener l : listeners) {
                l.onCaptureStopped(message, error);
            }
        }
    }

    @Override
    public void onDestroy() {
        if (!ended) {
            end("Stopped listening to this phone.", false);
        }
        running = false;
        super.onDestroy();
    }
}
