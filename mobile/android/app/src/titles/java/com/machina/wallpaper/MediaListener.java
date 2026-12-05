package com.machina.wallpaper;

import android.service.notification.NotificationListenerService;

/**
 * Android tells an app what another player plays only when the user gave that app notification
 * access, and the access is given to a service like this one. With it, MediaRemote reads the
 * song's title and artist for the lock screen's music pill and drives the player itself.
 *
 * It reads no notification. As soon as Android connects it, it asks to be let go again (the
 * access stays), so nothing of Machina keeps running for it. It has a process of its own
 * (AndroidManifest), with no page and no world in it.
 */
public class MediaListener extends NotificationListenerService {

    @Override
    public void onListenerConnected() {
        super.onListenerConnected();
        try {
            requestUnbind();
        } catch (RuntimeException ignored) {
            // it stays connected: nothing is lost but a little memory
        }
    }
}
