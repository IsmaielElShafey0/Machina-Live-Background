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
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.Message;
import android.os.Messenger;
import android.os.RemoteException;
import android.util.Log;
import androidx.annotation.RequiresApi;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;
import androidx.core.content.IntentCompat;
import java.util.Arrays;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArraySet;

/**
 * Hears what the phone plays while the user shares it (Android 10+ playback capture). Android only
 * hands that sound to a foreground service of the media projection type, with a notification
 * showing the whole time; its Stop button, the system's own stop, or the app ending all stop it
 * (unless the live wallpaper still listens). Audio of apps that opt out of capture (some video and
 * banking apps) never arrives.
 *
 * The app's page hears it in this process (Listener). The live wallpaper runs in a process of its
 * own (":wallpaper"), so it binds to this service and talks to it through Messengers
 * (SystemAudioLink): HELLO says it is there and whether it wants the samples now, BYE that it is
 * gone; STATE and PCM come back.
 */
public class AudioCaptureService extends Service {

    interface Listener {
        void onCaptureStarted(int rate);

        // The first length bytes of pcm: 16-bit little-endian mono at rate. The array is the
        // capture's own and is filled again for the next chunk. Never digital silence.
        void onCapturePcm(int rate, byte[] pcm, int length);

        void onCaptureStopped(String message, boolean error);

        // False while the listener would only drop the samples: they are not handed to it.
        default boolean wantsPcm() {
            return true;
        }
    }

    // For the pages that take the samples as text ("pcm" events, a script call).
    static String base64(byte[] pcm, int length) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            return java.util.Base64.getEncoder().encodeToString(length == pcm.length ? pcm : Arrays.copyOf(pcm, length));
        }
        return android.util.Base64.encodeToString(pcm, 0, length, android.util.Base64.NO_WRAP);
    }

    static final String EXTRA_CODE = "code";
    static final String EXTRA_DATA = "data";
    static final String ACTION_STOP = "com.machina.wallpaper.STOP_LISTENING";
    // The app's page (MachinaPlugin), in this process.
    private static final Set<Listener> listeners = new CopyOnWriteArraySet<>();
    static volatile boolean running;

    static void addListener(Listener l) {
        listeners.add(l);
    }

    static void removeListener(Listener l) {
        listeners.remove(l);
    }

    // From the live wallpaper (SystemAudioLink): replyTo is its Messenger; arg1 is 1 when it wants
    // the samples now (it can be seen), 0 when it only wants sharing kept on for it.
    static final int MSG_HELLO = 1;
    static final int MSG_BYE = 2; // replyTo
    // To the live wallpaper: arg1 is 1 while this phone is heard, 0 once it is not.
    static final int MSG_STATE = 3;
    // To the live wallpaper: arg1 is the sample rate; KEY_PCM holds 16-bit little-endian mono.
    static final int MSG_PCM = 4;
    static final String KEY_PCM = "pcm";

    // The live wallpaper's engines, each with whether it wants the samples now.
    private static final Map<Messenger, Boolean> remotes = new ConcurrentHashMap<>();
    private static final Map<Messenger, IBinder.DeathRecipient> deaths = new ConcurrentHashMap<>();

    // True while a live wallpaper listens too: the app leaves sharing on for it when it closes.
    static boolean hasRemoteListeners() {
        return !remotes.isEmpty();
    }

    private static final String TAG = "MachinaCapture";
    private static final String CHANNEL = "listening";
    private static final int NOTIFICATION = 7;
    static final int RATE = 48000;
    private static final int BATCH = 960; // 20 ms per message to the page

    private final Messenger inbox = new Messenger(new Handler(Looper.getMainLooper(), this::onMessage));
    private MediaProjection projection;
    private MediaProjection.Callback projectionCallback;
    private AudioRecord record;
    private Thread pump;
    private volatile boolean pumping;
    private boolean ended = true;

    // Only the live wallpaper binds, and never to start this service (it binds with no flags).
    @Override
    public IBinder onBind(Intent intent) {
        return inbox.getBinder();
    }

    private boolean onMessage(Message msg) {
        Messenger client = msg.replyTo;
        if (client == null) {
            return false;
        }
        switch (msg.what) {
            case MSG_HELLO:
                boolean known = remotes.containsKey(client);
                remotes.put(client, msg.arg1 == 1);
                if (!known) {
                    watch(client);
                }
                send(client, Message.obtain(null, MSG_STATE, running ? 1 : 0, 0));
                return true;
            case MSG_BYE:
                forget(client);
                return true;
            default:
                return false;
        }
    }

    // A wallpaper process that ends without saying goodbye is forgotten too.
    private static void watch(Messenger client) {
        IBinder.DeathRecipient death = () -> forget(client);
        try {
            client.getBinder().linkToDeath(death, 0);
            deaths.put(client, death);
        } catch (RemoteException e) {
            remotes.remove(client); // already gone
        }
    }

    private static void forget(Messenger client) {
        remotes.remove(client);
        IBinder.DeathRecipient death = deaths.remove(client);
        if (death != null) {
            try {
                client.getBinder().unlinkToDeath(death, 0);
            } catch (java.util.NoSuchElementException ignored) {
                // its process already ended
            }
        }
    }

    private static void send(Messenger client, Message msg) {
        try {
            client.send(msg);
        } catch (RemoteException e) { // DeadObjectException too: the wallpaper's process ended
            forget(client);
        }
    }

    private static void tellRemotes(boolean on) {
        for (Messenger client : remotes.keySet()) {
            send(client, Message.obtain(null, MSG_STATE, on ? 1 : 0, 0));
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            end("Stopped listening to this phone.", false);
            return START_NOT_STICKY;
        }
        // The service must be in the foreground, with its type, before the projection is made.
        try {
            goForeground();
        } catch (RuntimeException e) {
            // Android 12+: ForegroundServiceStartNotAllowedException; 14+: SecurityException when
            // the share's consent is no longer valid for a mediaProjection service.
            Log.w(TAG, "could not go to the foreground", e);
            CrashLog.trail("capture: foreground refused: " + e);
            // Not running from here on (a share from before ends too), everyone told, and the
            // service stops.
            end("Android did not let Machina listen (" + e.getMessage() + ").", true);
            return START_NOT_STICKY;
        }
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
        tellRemotes(true);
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
            int any = 0;
            for (int i = 0; i < n; i++) {
                any |= samples[i];
                bytes[2 * i] = (byte) samples[i];
                bytes[2 * i + 1] = (byte) (samples[i] >> 8);
            }
            // Digital silence (nothing plays, or only apps that keep their sound private) goes
            // nowhere: the pages feed silence themselves while no samples come, so what they hear
            // is the same, without 50 messages a second for nothing. Only exact zeros: quiet
            // music still goes.
            if (any == 0) {
                continue;
            }
            for (Listener l : listeners) {
                if (l.wantsPcm()) {
                    l.onCapturePcm(RATE, bytes, n * 2);
                }
            }
            // The live wallpaper gets the bytes, raw, in its own process. One copy serves every
            // engine: each message is written out as it is sent.
            Bundle pcm = null;
            for (Map.Entry<Messenger, Boolean> remote : remotes.entrySet()) {
                if (!remote.getValue()) {
                    continue;
                }
                if (pcm == null) {
                    pcm = new Bundle();
                    pcm.putByteArray(KEY_PCM, Arrays.copyOf(bytes, n * 2));
                }
                Message msg = Message.obtain(null, MSG_PCM, RATE, 0);
                msg.setData(pcm);
                send(remote.getKey(), msg);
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
            tellRemotes(false);
        }
    }

    @Override
    public void onDestroy() {
        if (!ended) {
            end("Stopped listening to this phone.", false);
        }
        running = false;
        // Bound wallpapers lose this service with it, and say hello again to the next one.
        for (Messenger client : remotes.keySet()) {
            forget(client);
        }
        super.onDestroy();
    }
}
