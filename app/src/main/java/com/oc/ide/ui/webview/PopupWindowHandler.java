package com.oc.ide.ui.webview;

import android.content.Context;
import android.graphics.Bitmap;
import android.os.Message;
import android.util.Log;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import com.oc.ide.bridge.AndroidBridge;
import com.oc.ide.oauth.OAuthManager;
import com.oc.ide.util.LoopbackHost;

/**
 * Handles {@code window.open}: core-origin popups (e.g. OpenCode v2.4.4 pop-out Settings)
 * navigate inside the authenticated parent WebView, while external URLs are opened in
 * Chrome Custom Tabs / system browser for OAuth.
 */
public final class PopupWindowHandler {

    private static final String TAG = "WebViewHost";

    private final Context context;
    private final OAuthManager oauth;
    private final AndroidBridge bridge;

    public PopupWindowHandler(Context context, OAuthManager oauth, AndroidBridge bridge) {
        this.context = context;
        this.oauth = oauth;
        this.bridge = bridge;
    }

    private boolean routePopupUrl(final WebView parent, final String url) {
        if (url == null || url.isEmpty() || url.equals("about:blank")) {
            return false;
        }
        int port = bridge != null ? bridge.getEnginePort() : -1;
        if (LoopbackHost.isCoreOriginUrl(url, port)) {
            if (parent != null) {
                parent.post(() -> parent.loadUrl(url));
            }
            return true;
        }
        oauth.openInBrowser(context, url);
        return true;
    }

    public boolean handle(final WebView parent, boolean isDialog, boolean isUserGesture,
                          Message resultMsg) {
        Log.i(TAG, "onCreateWindow isDialog=" + isDialog + " isUserGesture=" + isUserGesture);
        WebView popup = new WebView(context);
        popup.getSettings().setJavaScriptEnabled(true);
        popup.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, android.webkit.WebResourceRequest request) {
                String url = request != null && request.getUrl() != null
                        ? request.getUrl().toString() : null;
                Log.i(TAG, "popup shouldOverrideUrlLoading url=" + com.oc.ide.util.CoreUrl.stripUrlSecrets(url));
                return routePopupUrl(parent, url);
            }

            @Override
            @SuppressWarnings("deprecation")
            public boolean shouldOverrideUrlLoading(WebView v, String url) {
                Log.i(TAG, "popup shouldOverrideUrlLoading(deprecated) url=" + com.oc.ide.util.CoreUrl.stripUrlSecrets(url));
                return routePopupUrl(parent, url);
            }

            @Override
            public void onPageStarted(WebView v, String url, Bitmap favicon) {
                if (url != null && !url.isEmpty() && !url.equals("about:blank")) {
                    Log.i(TAG, "popup onPageStarted routed url=" + com.oc.ide.util.CoreUrl.stripUrlSecrets(url));
                    v.stopLoading();
                    routePopupUrl(parent, url);
                }
            }
        });
        if (resultMsg != null && resultMsg.obj instanceof WebView.WebViewTransport) {
            ((WebView.WebViewTransport) resultMsg.obj).setWebView(popup);
            resultMsg.sendToTarget();
        }
        return true;
    }
}
