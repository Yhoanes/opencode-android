package com.oc.ide.ui.webview;

import android.content.Context;
import android.os.Build;
import android.util.Log;
import android.webkit.CookieManager;
import android.webkit.WebView;

import com.oc.ide.bridge.AndroidBridge;
import com.oc.ide.core.CoreRuntimeState;
import com.oc.ide.runtime.RuntimePaths;
import com.oc.ide.theme.ThemeColors;
import com.oc.ide.theme.ThemeManager;

import java.io.File;

/**
 * Injects the pre-minted OpenCode session cookie into WebView's CookieManager
 * and loads the real loopback origin (http://127.0.0.1:<port>/) so SolidJS,
 * SSE (/event), and WebSocket (/pty) run with zero password prompt.
 */
public final class AppLoader {

    private static final String TAG = "WebViewHost";

    private AppLoader() {
    }

    public static void load(Context context, WebView webView, ThemeManager theme,
                            AndroidBridge bridge) {
        load(context, webView, theme, bridge, false);
    }

    public static void load(Context context, WebView webView, ThemeManager theme,
                            AndroidBridge bridge, boolean cpuFallback) {
        int port = bridge.getEnginePort();
        if (theme != null) {
            theme.applyToWebView(webView);
        }

        String sessionToken = CoreRuntimeState.sessionToken;
        try {
            CookieManager cm = CookieManager.getInstance();
            cm.setAcceptCookie(true);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                cm.setAcceptThirdPartyCookies(webView, true);
            }
            if (sessionToken != null && !sessionToken.isEmpty()) {
                String cookie = "opencode_session_" + port + "=" + sessionToken
                        + "; Path=/; Max-Age=2592000; HttpOnly; SameSite=Lax";
                cm.setCookie("http://127.0.0.1:" + port, cookie);
                cm.setCookie("http://localhost:" + port, cookie);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                    cm.flush();
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "cookie injection warning: " + e.getMessage());
        }

        String hostTheme;
        if (theme != null && theme.mode() == ThemeColors.MODE_DARK) {
            hostTheme = "dark";
        } else if (theme != null && theme.mode() == ThemeColors.MODE_LIGHT) {
            hostTheme = "light";
        } else {
            hostTheme = "system";
        }

        LocalAssetServer.setHostThemeHint(hostTheme);
        LocalAssetServer.setHostLocaleHint(resolveOpenCodeLocale());
        bridge.setCoreOriginActive(true);
        try {
            File defaultWs = new RuntimePaths(context).getDefaultWorkspaceDir();
            if (defaultWs != null && !defaultWs.isDirectory()) {
                // Ensure default /storage/emulated/0/Documents/OpenCode folder exists on disk
                defaultWs.mkdirs();
            }
        } catch (Exception e) {
            Log.w(TAG, "default workspace mkdirs warning: " + e.getMessage());
        }
        String authToken = (sessionToken != null && !sessionToken.isEmpty())
                ? sessionToken
                : CoreRuntimeState.csrfToken;
        String startUrl = "http://127.0.0.1:" + port + "/" + (cpuFallback ? "?oc_cpu_fallback=1" : "");
        if (authToken != null && !authToken.isEmpty()) {
            startUrl = startUrl + "#token=" + android.net.Uri.encode(authToken);
        }
        webView.loadUrl(startUrl);
    }

    private static String resolveOpenCodeLocale() {
        try {
            java.util.Locale loc = java.util.Locale.getDefault();
            if (loc == null) return "en";
            String lang = loc.getLanguage() != null ? loc.getLanguage().toLowerCase(java.util.Locale.ROOT) : "";
            String country = loc.getCountry() != null ? loc.getCountry().toUpperCase(java.util.Locale.ROOT) : "";
            String script = Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP && loc.getScript() != null
                    ? loc.getScript() : "";
            if ("iw".equals(lang)) return "he";
            if ("in".equals(lang)) return "id";
            if ("nb".equals(lang) || "nn".equals(lang)) return "no";
            if ("pt".equals(lang)) return "br";
            if ("zh".equals(lang)) {
                if ("Hant".equalsIgnoreCase(script) || "TW".equals(country) || "HK".equals(country) || "MO".equals(country)) {
                    return "zht";
                }
                return "zh";
            }
            String[] supported = {
                    "en", "zh", "zht", "ko", "de", "es", "fr", "da", "ja", "pl", "ru", "uk",
                    "bs", "ar", "he", "no", "br", "th", "tr", "hi", "nl", "id", "vi", "it",
                    "ur", "pa", "az", "fi", "sv", "am", "bg", "bn", "ca", "cs", "dv", "dz",
                    "el", "et", "fa", "fo", "hr", "hu", "hy", "is", "ka", "km", "lo", "lt",
                    "lv", "mk", "mn", "ms", "my", "ne", "ro", "si", "sk", "sl", "sq", "sr",
                    "tg", "tk", "uz"
            };
            for (String s : supported) {
                if (s.equals(lang)) return s;
            }
        } catch (Throwable ignored) {
        }
        return "en";
    }
}
