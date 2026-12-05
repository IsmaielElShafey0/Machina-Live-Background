package com.machina.wallpaper;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.ServiceConnection;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.Message;
import android.os.Messenger;
import android.os.RemoteException;
import android.util.Log;

/**
 * The live wallpaper's line to AudioCaptureService, which runs in the app's process while the user
 * shares what the phone plays ("This phone"). The wallpaper runs in a process of its own, so the
 * two talk through Messengers. The binding has no flags: it never creates or starts the service,
 * it only finds it while it runs. It tells the service whether to send samples now (the wallpaper
 * can be seen) or only to keep sharing on for the wallpaper when the app closes.
 *
 * Everything here runs on the main thread.
 */
final class SystemAudioLink {

    interface Client {
        void onSharing(boolean on);

        // 16-bit little-endian mono at rate, raw: the page takes it as it is where it can.
        void onPcm(int rate, byte[] pcm);
    }

    private static final String TAG = MachinaWallpaperService.TAG;

    private final Context context;
    private final Client client;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Messenger inbox = new Messenger(new Handler(Looper.getMainLooper(), this::onMessage));
    private Messenger service; // while the capture service runs
    private boolean open; // the wallpaper's page listens to what the phone plays
    private boolean bound;
    private boolean wants; // the samples, now
    private volatile boolean sharing;

    private final ServiceConnection connection = new ServiceConnection() {
        @Override
        public void onServiceConnected(ComponentName name, IBinder binder) {
            service = new Messenger(binder);
            hello();
        }

        @Override
        public void onServiceDisconnected(ComponentName name) {
            service = null;
            setSharing(false);
        }

        // Android 8+: the service ended (sharing stopped) and this binding with it. A new one
        // waits for the next share.
        @Override
        public void onBindingDied(ComponentName name) {
            service = null;
            setSharing(false);
            unbind();
            main.post(() -> {
                if (open && !bound) {
                    bind();
                }
            });
        }
    };

    SystemAudioLink(Context context, Client client) {
        this.context = context;
        this.client = client;
    }

    /** Whether this phone is being heard, as the service last said. */
    boolean sharing() {
        return sharing;
    }

    /** The page listens to what the phone plays: find the service, now or when it starts. */
    void open(boolean wantsPcm) {
        wants = wantsPcm;
        if (open) {
            hello();
            return;
        }
        open = true;
        bind();
    }

    /** Samples now (the wallpaper can be seen), or only sharing kept on for the wallpaper. */
    void want(boolean wantsPcm) {
        if (!open || wants == wantsPcm) {
            return;
        }
        wants = wantsPcm;
        hello();
    }

    /** The page stopped listening, or the wallpaper is going away. */
    void close() {
        if (!open) {
            return;
        }
        open = false;
        if (service != null) {
            Message bye = Message.obtain(null, AudioCaptureService.MSG_BYE);
            bye.replyTo = inbox;
            send(bye);
        }
        service = null;
        sharing = false;
        unbind();
    }

    private void bind() {
        // (The result says whether the service exists; the binding is undone in unbind either way.)
        bound = true;
        try {
            context.bindService(new Intent(context, AudioCaptureService.class), connection, 0);
        } catch (SecurityException e) {
            Log.w(TAG, "the capture service could not be bound", e);
        }
    }

    private void unbind() {
        if (!bound) {
            return;
        }
        bound = false;
        try {
            context.unbindService(connection);
        } catch (IllegalArgumentException ignored) {
            // never registered
        }
    }

    private void hello() {
        if (service == null) {
            return;
        }
        Message hello = Message.obtain(null, AudioCaptureService.MSG_HELLO, wants ? 1 : 0, 0);
        hello.replyTo = inbox;
        send(hello);
    }

    private void send(Message msg) {
        try {
            service.send(msg);
        } catch (RemoteException e) {
            // The app's process ended: the connection reports it.
            service = null;
        }
    }

    private boolean onMessage(Message msg) {
        switch (msg.what) {
            case AudioCaptureService.MSG_STATE:
                setSharing(msg.arg1 == 1);
                return true;
            case AudioCaptureService.MSG_PCM:
                if (!open || !wants) {
                    return true;
                }
                byte[] pcm = msg.getData().getByteArray(AudioCaptureService.KEY_PCM);
                if (pcm != null && pcm.length > 0) {
                    client.onPcm(msg.arg1, pcm);
                }
                return true;
            default:
                return false;
        }
    }

    private void setSharing(boolean on) {
        if (!open || sharing == on) {
            return;
        }
        sharing = on;
        client.onSharing(on);
    }
}
