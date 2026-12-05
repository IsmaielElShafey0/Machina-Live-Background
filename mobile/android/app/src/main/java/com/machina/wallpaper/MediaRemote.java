package com.machina.wallpaper;

import android.content.ComponentName;
import android.content.Context;
import android.content.pm.PackageManager;
import android.media.AudioManager;
import android.media.MediaMetadata;
import android.media.session.MediaController;
import android.media.session.MediaSessionManager;
import android.media.session.PlaybackState;
import android.os.SystemClock;
import android.view.KeyEvent;
import androidx.annotation.Nullable;
import androidx.core.app.NotificationManagerCompat;
import com.getcapacitor.JSObject;
import java.util.List;

/**
 * The phone's music player (YouTube Music, Spotify, whichever played last), for the lock screen's
 * music pill: play or pause, the next song, the one before, and what is playing.
 *
 * Without notification access the buttons press the phone's media keys, which Android hands to
 * the player that played last, and all that is known is whether music plays. With it the player's
 * own session answers: the song's title and artist, the app's name, and its controls.
 *
 * Only a build made with -PsongTitles can be given that access (app/build.gradle). Android gives
 * it to a notification listener service, and Google Play Protect refuses to install an APK from a
 * file that declares one, so the normal build has no such service and always presses the keys.
 */
final class MediaRemote {

    // The service of a build with song titles (src/titles). By name: the normal build has no such
    // class.
    private static final String LISTENER = "com.machina.wallpaper.MediaListener";

    // Whether this build has it. The manifest never changes while a process lives.
    @Nullable
    private static Boolean offered;

    private MediaRemote() {}

    static ComponentName listener(Context context) {
        return new ComponentName(context, LISTENER);
    }

    /** Whether this build can be given notification access at all: only one with song titles. */
    static boolean offered(Context context) {
        Boolean known = offered;
        if (known == null) {
            try {
                context.getPackageManager().getServiceInfo(listener(context), 0);
                known = true;
            } catch (PackageManager.NameNotFoundException | RuntimeException e) {
                known = false;
            }
            offered = known;
        }
        return known;
    }

    /** Whether the user gave Machina notification access. Never in a build without the service. */
    static boolean access(Context context) {
        if (!offered(context)) {
            return false;
        }
        try {
            return NotificationManagerCompat.getEnabledListenerPackages(context).contains(context.getPackageName());
        } catch (RuntimeException e) {
            return false;
        }
    }

    // The player to show and drive: the one that plays, else the first Android lists (the one its
    // media keys would reach). Never Machina's own page.
    @Nullable
    private static MediaController player(Context context) {
        if (!access(context)) {
            return null;
        }
        MediaSessionManager sessions = context.getSystemService(MediaSessionManager.class);
        if (sessions == null) {
            return null;
        }
        List<MediaController> active;
        try {
            active = sessions.getActiveSessions(listener(context));
        } catch (RuntimeException e) { // SecurityException: the access was taken away just now
            return null;
        }
        MediaController first = null;
        for (MediaController candidate : active) {
            if (context.getPackageName().equals(candidate.getPackageName())) {
                continue;
            }
            if (playing(candidate)) {
                return candidate;
            }
            if (first == null) {
                first = candidate;
            }
        }
        return first;
    }

    private static boolean playing(MediaController player) {
        PlaybackState state = player.getPlaybackState();
        int now = state == null ? PlaybackState.STATE_NONE : state.getState();
        return now == PlaybackState.STATE_PLAYING || now == PlaybackState.STATE_BUFFERING;
    }

    /** key: "toggle", "next" or "previous". False for anything else. */
    static boolean press(Context context, @Nullable String key) {
        int code;
        if ("toggle".equals(key)) {
            code = KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE;
        } else if ("next".equals(key)) {
            code = KeyEvent.KEYCODE_MEDIA_NEXT;
        } else if ("previous".equals(key)) {
            code = KeyEvent.KEYCODE_MEDIA_PREVIOUS;
        } else {
            return false;
        }
        MediaController player = player(context);
        if (player != null) {
            MediaController.TransportControls controls = player.getTransportControls();
            if (code == KeyEvent.KEYCODE_MEDIA_NEXT) {
                controls.skipToNext();
            } else if (code == KeyEvent.KEYCODE_MEDIA_PREVIOUS) {
                controls.skipToPrevious();
            } else if (playing(player)) {
                controls.pause();
            } else {
                controls.play();
            }
            return true;
        }
        AudioManager audio = context.getSystemService(AudioManager.class);
        if (audio != null) {
            long now = SystemClock.uptimeMillis();
            audio.dispatchMediaKeyEvent(new KeyEvent(now, now, KeyEvent.ACTION_DOWN, code, 0));
            audio.dispatchMediaKeyEvent(new KeyEvent(now, now, KeyEvent.ACTION_UP, code, 0));
        }
        return true;
    }

    /** { playing, title, artist, app, titles }: the last one says whether names can be read at all. */
    static JSObject state(Context context) {
        JSObject out = new JSObject();
        String title = "";
        String artist = "";
        String app = "";
        boolean playing;
        MediaController player = player(context);
        if (player != null) {
            playing = playing(player);
            MediaMetadata song = player.getMetadata();
            if (song != null) {
                title = first(song, MediaMetadata.METADATA_KEY_TITLE, MediaMetadata.METADATA_KEY_DISPLAY_TITLE);
                artist = first(song, MediaMetadata.METADATA_KEY_ARTIST, MediaMetadata.METADATA_KEY_ALBUM_ARTIST, MediaMetadata.METADATA_KEY_DISPLAY_SUBTITLE);
            }
            app = label(context, player.getPackageName());
        } else {
            AudioManager audio = context.getSystemService(AudioManager.class);
            playing = audio != null && audio.isMusicActive();
        }
        out.put("playing", playing);
        out.put("title", title);
        out.put("artist", artist);
        out.put("app", app);
        out.put("titles", access(context));
        return out;
    }

    private static String first(MediaMetadata song, String... keys) {
        for (String key : keys) {
            CharSequence text = song.getText(key);
            if (text != null && text.length() > 0) {
                return text.toString();
            }
        }
        return "";
    }

    // The player's name as its icon says it. Android shows an app only the apps it asked to see
    // (src/titles/AndroidManifest, <queries>: the ones that play media); for another the name stays
    // empty.
    private static String label(Context context, @Nullable String packageName) {
        if (packageName == null) {
            return "";
        }
        try {
            PackageManager packages = context.getPackageManager();
            return String.valueOf(packages.getApplicationLabel(packages.getApplicationInfo(packageName, 0)));
        } catch (PackageManager.NameNotFoundException | RuntimeException e) {
            return "";
        }
    }
}
