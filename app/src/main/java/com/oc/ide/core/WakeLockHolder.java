package com.oc.ide.core;

import android.content.Context;
import android.os.PowerManager;
import android.util.Log;

/**
 * Manages the partial wake lock for the OpenCode core server:
 * holds it while the UI is active in the foreground, and switches to a bounded
 * 10-minute grace window when backgrounded so active agent turns finish cleanly
 * without holding an infinite 24/7 CPU wake lock when idle.
 */
public final class WakeLockHolder {

    private static final String TAG = "WakeLockHolder";
    private static final long BACKGROUND_GRACE_MS = 10L * 60L * 1000L;

    private static volatile WakeLockHolder activeInstance;
    private PowerManager.WakeLock wakeLock;

    public synchronized void acquire(Context context) {
        activeInstance = this;
        try {
            PowerManager pm = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                if (wakeLock == null) {
                    wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "opencode::core");
                    wakeLock.setReferenceCounted(false);
                }
                if (wakeLock.isHeld()) {
                    wakeLock.release();
                }
                wakeLock.acquire(BACKGROUND_GRACE_MS);
            }
        } catch (Exception e) {
            Log.w(TAG, "wakelock failed", e);
        }
    }

    public static void onUiForegrounded() {
        WakeLockHolder inst = activeInstance;
        if (inst != null) {
            inst.holdForForeground();
        }
    }

    public static void onUiBackgrounded() {
        WakeLockHolder inst = activeInstance;
        if (inst != null) {
            inst.holdBackgroundGrace();
        }
    }

    private synchronized void holdForForeground() {
        try {
            if (wakeLock != null) {
                if (wakeLock.isHeld()) {
                    wakeLock.release();
                }
                wakeLock.acquire();
            }
        } catch (Exception ignored) {
        }
    }

    private synchronized void holdBackgroundGrace() {
        try {
            if (wakeLock != null) {
                if (wakeLock.isHeld()) {
                    wakeLock.release();
                }
                wakeLock.acquire(BACKGROUND_GRACE_MS);
            }
        } catch (Exception ignored) {
        }
    }

    public synchronized void release() {
        if (activeInstance == this) {
            activeInstance = null;
        }
        try {
            if (wakeLock != null && wakeLock.isHeld()) {
                wakeLock.release();
            }
        } catch (Exception ignored) {
        }
    }
}
