package com.oc.ide.ui.splash;

import android.app.Activity;
import android.content.Context;
import android.graphics.Color;
import android.view.View;
import android.webkit.WebView;
import android.widget.FrameLayout;

import com.oc.ide.theme.ThemeManager;

/**
 * Owns the 3-dot splash WebView: shows the loading animation, transient
 * restart status, and fail-closed errors; destroys & detaches the secondary
 * WebView once the main UI paints so zero extra AwContents stays in RAM.
 */
public final class SplashController {

    public static final int MODE_LOADING = 0;
    public static final int MODE_TRANSIENT = 1;
    public static final int MODE_ERROR = 2;

    private final Context context;
    private final ThemeManager theme;
    private final FrameLayout root;
    private WebView view;

    private SplashRetryListener retryListener;
    private boolean dismissed = false;
    private boolean blanked = false;
    private boolean fatalShown = false;
    private int mode = MODE_LOADING;

    public SplashController(Context context, ThemeManager theme, FrameLayout root) {
        this.context = context;
        this.theme = theme;
        this.root = root;
        this.view = createSplashWebView();
    }

    private WebView createSplashWebView() {
        WebView wv = new WebView(context);
        wv.setBackgroundColor(Color.TRANSPARENT);
        android.webkit.WebSettings settings = wv.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(false);
        return wv;
    }

    private WebView ensureView() {
        if (view == null) {
            view = createSplashWebView();
            if (retryListener != null) {
                SplashRetryBridge.bind(view, context, retryListener);
            }
            if (root != null) {
                root.addView(view, com.oc.ide.util.ViewParams.full());
            }
        }
        return view;
    }

    public WebView view() {
        return ensureView();
    }

    public int mode() {
        return mode;
    }

    public boolean isFatalShown() {
        return fatalShown;
    }

    public void setRetryListener(SplashRetryListener listener) {
        this.retryListener = listener;
        if (view != null) {
            SplashRetryBridge.bind(view, context, listener);
        }
    }

    /** First render of the loading splash (before any show* call). */
    public void loadInitial() {
        mode = MODE_LOADING;
        SplashLoadingHtml.load(ensureView(), foreground(), background());
    }

    /** Show the animated loading splash again (startup or post-restart ready). */
    public void showLoading() {
        WebView wv = ensureView();
        setVisible();
        if (mode != MODE_LOADING || blanked) {
            mode = MODE_LOADING;
            blanked = false;
            SplashLoadingHtml.load(wv, foreground(), background());
        }
    }

    /** Non-fatal status (auto-restart running): overlay without a Retry button. */
    public void showTransient(String message) {
        if (fatalShown) {
            return;
        }
        WebView wv = ensureView();
        setVisible();
        if (mode != MODE_TRANSIENT) {
            mode = MODE_TRANSIENT;
            SplashOverlayHtml.show(wv, "Restarting OpenCode", message,
                    foreground(), background(), false);
        }
    }

    /** Fail-closed startup failure: readable message with a Retry action. */
    public void showFatalError(String message) {
        if (fatalShown) {
            return;
        }
        fatalShown = true;
        mode = MODE_ERROR;
        WebView wv = ensureView();
        setVisible();
        SplashRetryBridge.bind(wv, context, retryListener);
        SplashOverlayHtml.show(wv, "OpenCode failed to start", message,
                foreground(), background(), retryListener != null);
    }

    /** Called when a fresh ready generation begins; errors can be shown again. */
    public void clearFatal() {
        fatalShown = false;
    }

    public void setVisible() {
        dismissed = false;
        WebView wv = ensureView();
        try {
            wv.onResume();
        } catch (Throwable ignored) {
        }
        wv.setAlpha(1f);
        if (wv.getVisibility() != View.VISIBLE) {
            wv.setVisibility(View.VISIBLE);
        }
        if (root != null) {
            root.bringChildToFront(wv);
        }
    }

    /** Idempotent; called by AndroidBridge.onUiReady() on the main thread. */
    public void dismiss() {
        if (dismissed) {
            return;
        }
        dismissed = true;
        final WebView wv = view;
        if (wv == null) {
            return;
        }
        wv.animate()
                .alpha(0f)
                .setDuration(280)
                .withEndAction(new Runnable() {
                    @Override
                    public void run() {
                        if (!dismissed || view != wv) {
                            return;
                        }
                        view = null;
                        blanked = true;
                        try {
                            wv.setVisibility(View.GONE);
                            if (root != null) {
                                root.removeView(wv);
                            }
                            wv.stopLoading();
                            wv.removeAllViews();
                            wv.destroy();
                        } catch (Throwable ignored) {
                        }
                    }
                })
                .start();
    }

    /** Re-render the splash after a theme/configuration change. */
    public void refresh() {
        if (view == null) {
            return;
        }
        view.setBackgroundColor(Color.TRANSPARENT);
        if (mode == MODE_LOADING && !dismissed) {
            SplashLoadingHtml.load(view, foreground(), background());
        }
    }

    /** API31+: cross-fade the system splash into this overlay. */
    public void installExitAnimation(Activity activity) {
        if (view != null) {
            SplashExitInstaller.install(activity, view);
        }
    }

    private String foreground() {
        return theme.getForegroundHex();
    }

    private String background() {
        return theme.getBackgroundHex();
    }
}
