package com.oc.ide.ui;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.Window;
import android.view.WindowManager;
import android.content.ClipData;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebView;
import android.widget.FrameLayout;

import java.util.ArrayList;
import java.util.List;

import com.oc.ide.bridge.AndroidBridge;
import com.oc.ide.core.CoreRuntimeState;
import com.oc.ide.core.CoreServiceLauncher;
import com.oc.ide.oauth.OAuthManager;
import com.oc.ide.runtime.RuntimeManager;
import com.oc.ide.shell.ShizukuBridge;
import com.oc.ide.theme.ThemeManager;
import com.oc.ide.ui.lifecycle.AppLifecycle;
import com.oc.ide.ui.lifecycle.BackNavigator;
import com.oc.ide.ui.lifecycle.ThemeRefresher;
import com.oc.ide.ui.splash.SplashController;
import com.oc.ide.ui.webview.AgyWebChromeClient;
import com.oc.ide.ui.webview.DesktopModePrefs;
import com.oc.ide.ui.webview.WebViewHost;
import com.oc.ide.util.ViewParams;

/**
 * Activity host: builds the WebView, starts CoreServerService, shows the
 * three-dot splash until the core UI has rendered, and wires theming/OAuth.
 * All logic lives in the helper classes; this only wires them and polls.
 */
public class MainActivity extends Activity
        implements WebViewHost.Listener, AgyWebChromeClient.FileChooserCallback {

    private static final String TAG = "MainActivity";
    public static final String EXTRA_APPLY_OTA_UPDATE = "com.oc.ide.extra.APPLY_OTA_UPDATE";
    private static final int REQUEST_STORAGE = 100;
    private static final int REQUEST_FILE_CHOOSER = 1002;
    private static final int REQUEST_AUDIO_PERMISSION = 1003;
    private static final int REQUEST_DIRECTORY_PICKER = 1004;
    private static final long SPLASH_TIMEOUT_MS = 45000;
    private static final long POLL_INTERVAL_MS = 50;

    public static volatile MainActivity activeActivity;

    private ValueCallback<Uri[]> filePathCallback;
    private android.webkit.PermissionRequest pendingWebPermissionRequest;
    private String pendingMicJsCallbackId;
    private String pendingDirectoryJsCallbackId;
    private boolean startupAudioPermissionRequested = false;

    private ThemeManager themeManager;
    private OAuthManager oauthManager;
    private RuntimeManager runtimeManager;
    private ShizukuBridge shizukuBridge;
    private AndroidBridge androidBridge;
    private WebViewHost webViewHost;
    private SplashController splash;
    private FrameLayout rootLayout;

    private boolean appLoaded = false;
    private volatile boolean uiReadySignaled = false;
    private boolean activityResumed = false;
    private boolean startupStoragePermissionsChecked = false;
    private int loadedGeneration = -1;
    private int mainFrameRetryCount = 0;
    private static final int MAX_MAIN_FRAME_RETRIES = 4;
    private static final long IDLE_POLL_INTERVAL_MS = 2500;
    private long lastReauthAtMs = 0L;
    private long reauthWindowStartMs = 0L;
    private int reauthAttemptsInWindow = 0;
    private volatile boolean reauthInFlight = false;
    private long splashDeadline;

    private final Handler handler = new Handler(Looper.getMainLooper());

    /**
     * Runs for the whole activity life: it drives the splash, loads the app on
     * ready, and keeps watching for a post-ready core death.
     */
    private final Runnable pollServer = new Runnable() {
        @Override
        public void run() {
            watchCore();
            long nextDelay = (appLoaded && uiReadySignaled && CoreRuntimeState.lastError == null)
                    ? IDLE_POLL_INTERVAL_MS
                    : POLL_INTERVAL_MS;
            handler.postDelayed(this, nextDelay);
        }
    };

    private void watchCore() {
        String error = CoreRuntimeState.lastError;
        if (error != null) {
            if (CoreRuntimeState.restarting) {
                splash.showTransient(error);
            } else {
                splash.showFatalError(error);
            }
            return;
        }
        if (CoreRuntimeState.serverUrl != null && webViewHost != null) {
            int generation = CoreRuntimeState.readyGeneration;
            if (!appLoaded || (loadedGeneration > 0 && generation != loadedGeneration)) {
                appLoaded = true;
                uiReadySignaled = false;
                loadedGeneration = generation;
                splash.clearFatal();
                if (generation > 1) {
                    splash.showLoading();
                }
                webViewHost.loadApp();
                handler.postDelayed(new Runnable() {
                    @Override
                    public void run() {
                        if (!appLoaded || splash.isFatalShown() || mainFrameRetryCount != 0 || uiReadySignaled) {
                            return;
                        }
                        if (!activityResumed) {
                            handler.postDelayed(this, 3000);
                            return;
                        }
                        Log.w(TAG, "watchdog: auto-dismissing splash after timeout");
                        dismissSplash();
                    }
                }, 12000);
            }
            return;
        }
        if (CoreRuntimeState.serverUrl == null && !splash.isFatalShown()
                && System.currentTimeMillis() > splashDeadline) {
            splash.showFatalError("core did not start within " + (SPLASH_TIMEOUT_MS / 1000) + "s");
        }
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        com.oc.ide.ui.webview.WebViewServiceWorkerSanitizer.sanitizeBeforeWebViewInit(this);
        activeActivity = this;
        requestWindowFeature(Window.FEATURE_NO_TITLE);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
        applyHighRefreshRate();

        themeManager = new ThemeManager(this);
        themeManager.applyToActivity(this);


        oauthManager = new OAuthManager();
        runtimeManager = new RuntimeManager(this);
        shizukuBridge = new ShizukuBridge(this);
        androidBridge = new AndroidBridge(this, runtimeManager, shizukuBridge, oauthManager, themeManager);
        androidBridge.setActivity(this);
        webViewHost = new WebViewHost(this, themeManager, oauthManager, androidBridge, this);
        webViewHost.setListener(this);
        com.oc.ide.update.AppUpdateManager.getInstance(this).attachWebView(webViewHost.getWebView());

        rootLayout = new FrameLayout(this);
        rootLayout.setBackgroundColor(themeManager.getBackgroundColor());
        setContentView(rootLayout);

        rootLayout.addView(webViewHost.getWebView(), ViewParams.full());

        splash = new SplashController(this, themeManager, rootLayout);
        splash.setRetryListener(this::retryCore);
        rootLayout.addView(splash.view(), ViewParams.full());
        splash.loadInitial();

        splash.installExitAnimation(this);

        splashDeadline = System.currentTimeMillis() + SPLASH_TIMEOUT_MS;
        startCoreService();

        handler.postDelayed(pollServer, 30);
        handleUpdateNotificationIntent(getIntent());
    }

    private void startCoreService() {
        try {
            CoreServiceLauncher.start(this);
        } catch (Exception e) {
            showFatalError("cannot start core service: "
                    + (e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage()));
        }
    }

    /** Keep the splash visible and replace it with a readable failure message. */
    public void showFatalError(String message) {
        splash.showFatalError(message);
    }

    /** Retry re-runs install + start: stop the service, then start it again. */
    private void retryCore() {
        splash.clearFatal();
        appLoaded = false;
        uiReadySignaled = false;
        loadedGeneration = -1;
        mainFrameRetryCount = 0;
        splashDeadline = System.currentTimeMillis() + SPLASH_TIMEOUT_MS;
        splash.showLoading();
        CoreServiceLauncher.stop(this);
        try {
            java.io.File marker = new java.io.File(runtimeManager.getRuntimeDir(), com.oc.ide.runtime.RuntimePaths.RUNTIME_MARKER);
            if (marker.exists()) {
                marker.delete();
            }
        } catch (Exception ignored) {
        }
        handler.postDelayed(this::startCoreService, 400);
    }

    /**
     * Re-mints a fresh session cookie, clears all stale opencode_session* entries and
     * cached HTTP auth credentials, and reloads the local OpenCode origin. Rate-limited
     * so transient errors can never trigger a reload loop.
     */
    public void reauthAndReload() {
        if (reauthInFlight || webViewHost == null || runtimeManager == null) {
            return;
        }
        long now = System.currentTimeMillis();
        if (now - lastReauthAtMs < 5000L) {
            return;
        }
        if (now - reauthWindowStartMs > 60000L) {
            reauthWindowStartMs = now;
            reauthAttemptsInWindow = 0;
        }
        if (reauthAttemptsInWindow >= 4) {
            Log.w(TAG, "reauthAndReload: max attempts reached in current window");
            return;
        }
        lastReauthAtMs = now;
        reauthAttemptsInWindow++;
        reauthInFlight = true;
        final int port = com.oc.ide.core.CoreRuntimeState.httpsPort;
        new Thread(() -> {
            try {
                String password = com.oc.ide.core.CoreRuntimeState.csrfToken;
                String token = com.oc.ide.core.CoreReadyProbe.mintSessionToken(port, password);
                if (token == null || token.isEmpty()) {
                    // Fallback: re-read password from service-stable.json in case it was rotated via CLI.
                    String diskPwd = readServicePassword(runtimeManager.getOcConfigDir());
                    if (diskPwd != null && !diskPwd.isEmpty() && !diskPwd.equals(password)) {
                        com.oc.ide.core.CoreRuntimeState.csrfToken = diskPwd;
                        token = com.oc.ide.core.CoreReadyProbe.mintSessionToken(port, diskPwd);
                    }
                }
                final String finalToken = token;
                handler.post(() -> {
                    try {
                        if (finalToken != null && !finalToken.isEmpty() && webViewHost != null) {
                            com.oc.ide.core.CoreRuntimeState.sessionToken = finalToken;
                            Log.i(TAG, "reauthAndReload: minted fresh session token; reloading WebView");
                            webViewHost.loadApp();
                        } else if (com.oc.ide.core.CoreRuntimeState.serverUrl != null) {
                            Log.w(TAG, "reauthAndReload: mint failed; restarting core service");
                            CoreServiceLauncher.stop(MainActivity.this);
                            appLoaded = false;
                            loadedGeneration = -1;
                            handler.postDelayed(MainActivity.this::startCoreService, 400);
                        }
                    } finally {
                        reauthInFlight = false;
                    }
                });
            } catch (Exception e) {
                Log.w(TAG, "reauthAndReload warning: " + e.getMessage());
                reauthInFlight = false;
            }
        }, "OcReauthThread").start();
    }

    private static String readServicePassword(java.io.File ocConfigDir) {
        try {
            java.io.File f = new java.io.File(ocConfigDir, "service-stable.json");
            if (!f.isFile() || f.length() == 0) {
                return null;
            }
            try (java.io.FileInputStream fis = new java.io.FileInputStream(f)) {
                String raw = com.oc.ide.util.IoUtil.readAll(fis, "UTF-8").trim();
                if (!raw.isEmpty()) {
                    String p = new org.json.JSONObject(raw).optString("password", "").trim();
                    return p.isEmpty() ? null : p;
                }
            }
        } catch (Exception ignored) {
        }
        return null;
    }

    /**
     * Page load finished, but the Web UI has NOT necessarily painted yet (the
     * app bundle is large), so the splash is NOT dismissed here. Dismissal is
     * driven by web/patches/startup_ready.js -> AndroidBridge.onUiReady().
     */
    @Override
    public void onPageFinished(String url) {
        Log.i(TAG, "onPageFinished " + url);
        WebView wv = getWebView();
        int port = androidBridge != null ? androidBridge.getEnginePort() : -1;
        if (wv != null && com.oc.ide.util.LoopbackHost.isCoreOriginUrl(url, port)) {
            mainFrameRetryCount = 0;
            try {
                java.io.File bootFile = new java.io.File(runtimeManager.getWebDir(), "__oc_android_boot.js");
                if (bootFile.isFile()) {
                    try (java.io.FileInputStream fis = new java.io.FileInputStream(bootFile)) {
                        String bootJs = com.oc.ide.util.IoUtil.readAll(fis, "UTF-8");
                        String facadeInit = com.oc.ide.ui.webview.LocalAssetServer.buildBridgeFacadeInitJs(
                                androidBridge.getBridgeAuthToken(), androidBridge.getRawInterfaceName());
                        String fallbackInit = "if(!window.__OC_ANDROID_BOOTED__){\n"
                                + facadeInit + "\n"
                                + bootJs + "\n}";
                        wv.evaluateJavascript(fallbackInit, null);
                    }
                }
            } catch (Exception e) {
                Log.w(TAG, "bootJs eval fallback warning: " + e.getMessage());
            }
        }
        com.oc.ide.update.AppUpdateManager.getInstance(this).onWebViewPageFinished(wv);
    }

    @Override
    public void onMainFrameLoadError(String url, String description) {
        if (mainFrameRetryCount < MAX_MAIN_FRAME_RETRIES) {
            mainFrameRetryCount++;
            long delayMs = 350L * mainFrameRetryCount;
            Log.w(TAG, "Main-frame load error (" + description + "), scheduling self-heal retry "
                    + mainFrameRetryCount + "/" + MAX_MAIN_FRAME_RETRIES + " in " + delayMs + "ms");
            if (splash != null && !splash.isFatalShown()) {
                splash.showLoading();
            }
            handler.postDelayed(() -> {
                if (webViewHost != null && CoreRuntimeState.serverUrl != null) {
                    webViewHost.loadApp();
                } else {
                    appLoaded = false;
                }
            }, delayMs);
            return;
        }
        Log.e(TAG, "Main-frame load failed after " + MAX_MAIN_FRAME_RETRIES + " retries: " + description);
        if (splash != null) {
            splash.showFatalError("Cannot open local OpenCode UI (" + description + ")");
        }
    }

    public WebView getWebView() {
        return webViewHost != null ? webViewHost.getWebView() : null;
    }

    private void handleUpdateNotificationIntent(Intent intent) {
        if (intent != null && intent.getBooleanExtra(EXTRA_APPLY_OTA_UPDATE, false)) {
            intent.removeExtra(EXTRA_APPLY_OTA_UPDATE);
            handler.postDelayed(() -> com.oc.ide.update.AppUpdateManager.getInstance(this).applyUpdate(), 250);
        }
    }

    /** Called by UiBridge.onUiReady() on the main thread when Frame 1 presents. */
    public void onJsUiReady() {
        uiReadySignaled = true;
        dismissSplash();
        if (!startupStoragePermissionsChecked) {
            startupStoragePermissionsChecked = true;
            handler.postDelayed(() -> {
                requestStoragePermissions();
                handler.postDelayed(this::requestStartupRuntimePermissionsIfNeeded, 500);
            }, 450);
        }
    }

    /** Idempotent; fades out and unloads the startup splash overlay. */
    public void dismissSplash() {
        Log.i(TAG, "dismissSplash: fading out splashView (280ms)");
        splash.dismiss();
    }

    public boolean isDesktopMode() {
        return webViewHost != null ? webViewHost.isDesktopMode() : DesktopModePrefs.isDesktopMode(this);
    }

    public void setDesktopMode(boolean enabled) {
        if (webViewHost != null) {
            webViewHost.setDesktopMode(enabled);
        } else {
            DesktopModePrefs.setDesktopMode(this, enabled);
        }
    }

    @Override
    protected void onDestroy() {
        if (activeActivity == this) {
            activeActivity = null;
        }
        if (pendingWebPermissionRequest != null) {
            try {
                pendingWebPermissionRequest.deny();
            } catch (Throwable ignored) {
            }
            pendingWebPermissionRequest = null;
        }
        if (filePathCallback != null) {
            try {
                filePathCallback.onReceiveValue(null);
            } catch (Throwable ignored) {
            }
            filePathCallback = null;
        }
        WebView wv = getWebView();
        com.oc.ide.update.AppUpdateManager.getInstance(this).detachWebView(wv);
        if (androidBridge != null) {
            androidBridge.setCoreOriginActive(false);
            androidBridge.setActivity(null);
        }
        AppLifecycle.destroy(handler);
        if (webViewHost != null) {
            webViewHost.destroy();
            webViewHost = null;
        }
        super.onDestroy();
    }

    @Override
    public void onTrimMemory(int level) {
        super.onTrimMemory(level);
        AppLifecycle.trimMemory(level, handler, webViewHost);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleUpdateNotificationIntent(intent);
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        refreshTheme();
    }

    @Override
    protected void onPause() {
        super.onPause();
        activityResumed = false;
        // Do NOT call pauseTimers() in onPause(): system permission dialogs, MIUI battery popups,
        // and split-screen/floating windows pause the Activity while keeping the WebView alive.
        // Timers are paused in onStop() only after initial UI boot completes.
    }

    @Override
    protected void onStop() {
        super.onStop();
        activityResumed = false;
        handler.removeCallbacks(pollServer);
        com.oc.ide.core.WakeLockHolder.onUiBackgrounded();
        com.oc.ide.theme.LauncherIconSwitcher.onAppBackgrounded(this);
        if (webViewHost != null && uiReadySignaled) {
            AppLifecycle.onBackground(webViewHost.getWebView());
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        activeActivity = this;
        activityResumed = true;
        com.oc.ide.core.WakeLockHolder.onUiForegrounded();
        handler.removeCallbacks(pollServer);
        handler.post(pollServer);
        applyHighRefreshRate();
        if (webViewHost != null) {
            if (appLoaded && CoreRuntimeState.sessionToken != null
                    && !CoreRuntimeState.sessionToken.isEmpty() && androidBridge != null) {
                com.oc.ide.ui.webview.AppLoader.syncSessionCookie(
                        webViewHost.getWebView(),
                        androidBridge.getEnginePort(),
                        CoreRuntimeState.sessionToken);
            }
            AppLifecycle.resume(webViewHost.getWebView());
            com.oc.ide.update.AppUpdateManager.getInstance(this)
                    .onActivityResumed(this, webViewHost.getWebView());
        }
        refreshTheme();
        if (uiReadySignaled) {
            handler.postDelayed(this::requestStartupRuntimePermissionsIfNeeded, 700);
        }
    }

    private void requestStartupRuntimePermissionsIfNeeded() {
        if (startupAudioPermissionRequested || Build.VERSION.SDK_INT < 33) {
            return;
        }
        if (!hasWindowFocus()) {
            return;
        }
        // Microphone permission (RECORD_AUDIO) is requested strictly on-demand in
        // AgyWebChromeClient.onPermissionRequest / requestMicAccessFromJs, never on cold boot.
        if (checkSelfPermission("android.permission.POST_NOTIFICATIONS")
                != PackageManager.PERMISSION_GRANTED) {
            startupAudioPermissionRequested = true;
            try {
                requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"},
                        REQUEST_AUDIO_PERMISSION);
            } catch (Throwable ignored) {
            }
        }
    }

    private void applyHighRefreshRate() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
            return;
        }
        try {
            Window win = getWindow();
            if (win == null) {
                return;
            }
            android.view.Display display = getWindowManager().getDefaultDisplay();
            if (display == null) {
                return;
            }
            android.view.Display.Mode current = display.getMode();
            android.view.Display.Mode[] modes = display.getSupportedModes();
            if (current == null || modes == null || modes.length == 0) {
                return;
            }
            android.view.Display.Mode best = current;
            for (android.view.Display.Mode m : modes) {
                if (m != null
                        && m.getPhysicalWidth() == current.getPhysicalWidth()
                        && m.getPhysicalHeight() == current.getPhysicalHeight()
                        && m.getRefreshRate() > best.getRefreshRate()) {
                    best = m;
                }
            }
            WindowManager.LayoutParams lp = win.getAttributes();
            if (lp != null && lp.preferredDisplayModeId != best.getModeId()) {
                lp.preferredDisplayModeId = best.getModeId();
                lp.preferredRefreshRate = best.getRefreshRate();
                win.setAttributes(lp);
                Log.i(TAG, "Requested high refresh rate display mode id=" + best.getModeId()
                        + " (" + best.getRefreshRate() + " Hz)");
            }
        } catch (Throwable t) {
            Log.w(TAG, "applyHighRefreshRate notice: " + t.getMessage());
        }
    }

    private void refreshTheme() {
        ThemeRefresher.refresh(this, themeManager, rootLayout, splash, webViewHost);
    }

    @Override
    public void onBackPressed() {
        if (!BackNavigator.handle(webViewHost != null ? webViewHost.getWebView() : null)) {
            super.onBackPressed();
        }
    }

    private void requestStoragePermissions() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            try {
                if (!android.os.Environment.isExternalStorageManager()) {
                    Intent intent = new Intent(
                            android.provider.Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION);
                    intent.setData(Uri.parse("package:" + getPackageName()));
                    startActivity(intent);
                }
            } catch (Exception e) {
                try {
                    startActivity(new Intent(
                            android.provider.Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION));
                } catch (Exception ignored) {
                }
            }
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            if (checkSelfPermission(android.Manifest.permission.READ_EXTERNAL_STORAGE)
                    != PackageManager.PERMISSION_GRANTED
                    || checkSelfPermission(android.Manifest.permission.WRITE_EXTERNAL_STORAGE)
                    != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(new String[]{
                        android.Manifest.permission.READ_EXTERNAL_STORAGE,
                        android.Manifest.permission.WRITE_EXTERNAL_STORAGE
                }, REQUEST_STORAGE);
            }
        }
        requestBatteryOptimizationExemption();
    }

    private void requestBatteryOptimizationExemption() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            try {
                android.os.PowerManager pm =
                        (android.os.PowerManager) getSystemService(POWER_SERVICE);
                String pkg = getPackageName();
                if (pm != null && !pm.isIgnoringBatteryOptimizations(pkg)) {
                    Intent intent = new Intent(
                            android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
                    intent.setData(Uri.parse("package:" + pkg));
                    startActivity(intent);
                }
            } catch (Exception e) {
                Log.w(TAG, "cannot request battery optimization exemption: " + e.getMessage());
            }
        }
    }

    private static String tr(String es, String en, String ar) {
        try {
            String lang = java.util.Locale.getDefault().getLanguage();
            if (lang != null) {
                String low = lang.toLowerCase(java.util.Locale.ROOT);
                if (low.startsWith("es")) return es;
                if (low.startsWith("ar")) return ar;
            }
        } catch (Throwable ignored) {
        }
        return en;
    }

    @Override
    public boolean onShowFileChooser(WebView webView, ValueCallback<Uri[]> callback,
                                      WebChromeClient.FileChooserParams fileChooserParams) {
        if (filePathCallback != null) {
            filePathCallback.onReceiveValue(null);
            filePathCallback = null;
        }
        this.filePathCallback = callback;

        Intent chooserIntent = null;
        String chooserTitle = tr("Seleccionar archivos", "Select Media / Files", "اختر الملفات أو الوسائط");

        // 1. Try standard intent built by Chromium WebChromeClient
        if (fileChooserParams != null) {
            try {
                Intent defaultIntent = fileChooserParams.createIntent();
                if (defaultIntent != null) {
                    chooserIntent = Intent.createChooser(defaultIntent, chooserTitle);
                }
            } catch (Throwable t) {
                Log.w(TAG, "fileChooserParams.createIntent failed: " + t.getMessage());
            }
        }

        // 2. Fallback to universal ACTION_GET_CONTENT chooser (supports Gallery, Photos, Files)
        if (chooserIntent == null) {
            Intent contentIntent = new Intent(Intent.ACTION_GET_CONTENT);
            contentIntent.addCategory(Intent.CATEGORY_OPENABLE);
            contentIntent.setType("*/*");
            if (fileChooserParams != null) {
                String[] acceptTypes = fileChooserParams.getAcceptTypes();
                if (acceptTypes != null && acceptTypes.length > 0) {
                    List<String> validMimes = new ArrayList<>();
                    for (String type : acceptTypes) {
                        if (type != null && type.contains("/")) {
                            validMimes.add(type.trim());
                        }
                    }
                    if (!validMimes.isEmpty()) {
                        contentIntent.putExtra(Intent.EXTRA_MIME_TYPES, validMimes.toArray(new String[0]));
                    }
                }
                if (fileChooserParams.getMode() == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE) {
                    contentIntent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                }
            }
            chooserIntent = Intent.createChooser(contentIntent, chooserTitle);
        }

        try {
            startActivityForResult(chooserIntent, REQUEST_FILE_CHOOSER);
            return true;
        } catch (Throwable e) {
            Log.w(TAG, "Chooser failed, fallback to plain GET_CONTENT: " + e.getMessage());
            try {
                Intent fallback = new Intent(Intent.ACTION_GET_CONTENT);
                fallback.addCategory(Intent.CATEGORY_OPENABLE);
                fallback.setType("*/*");
                if (fileChooserParams != null
                        && fileChooserParams.getMode() == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE) {
                    fallback.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                }
                startActivityForResult(fallback, REQUEST_FILE_CHOOSER);
                return true;
            } catch (Throwable ex) {
                Log.e(TAG, "Cannot launch file chooser: " + ex.getMessage());
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                    filePathCallback = null;
                }
                return false;
            }
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQUEST_FILE_CHOOSER) {
            if (filePathCallback != null) {
                Uri[] results = null;
                try {
                    results = WebChromeClient.FileChooserParams.parseResult(resultCode, data);
                } catch (Throwable t) {
                    Log.w(TAG, "parseResult error: " + t.getMessage());
                }
                if (results == null && resultCode == RESULT_OK && data != null) {
                    ClipData clipData = data.getClipData();
                    if (clipData != null && clipData.getItemCount() > 0) {
                        results = new Uri[clipData.getItemCount()];
                        for (int i = 0; i < clipData.getItemCount(); i++) {
                            results[i] = clipData.getItemAt(i).getUri();
                        }
                    } else if (data.getData() != null) {
                        results = new Uri[]{data.getData()};
                    } else if (data.getDataString() != null) {
                        results = new Uri[]{Uri.parse(data.getDataString())};
                    }
                }
                if (results != null) {
                    for (Uri uri : results) {
                        if (uri != null) {
                            try {
                                grantUriPermission(getPackageName(), uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
                            } catch (Throwable ignored) {}
                            try {
                                getContentResolver().takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
                            } catch (Throwable ignored) {}
                        }
                    }
                }
                filePathCallback.onReceiveValue(results);
                filePathCallback = null;
            }
            return;
        }
        if (requestCode == REQUEST_DIRECTORY_PICKER) {
            String cbId = this.pendingDirectoryJsCallbackId;
            this.pendingDirectoryJsCallbackId = null;
            String resolvedPath = "";
            if (resultCode == RESULT_OK && data != null && data.getData() != null) {
                Uri treeUri = data.getData();
                try {
                    int takeFlags = data.getFlags()
                            & (Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
                    if (takeFlags == 0) {
                        takeFlags = Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
                    }
                    getContentResolver().takePersistableUriPermission(treeUri, takeFlags);
                } catch (Throwable ignored) {
                }
                resolvedPath = resolveDocumentTreeUriToPath(treeUri);
                if (resolvedPath != null && !resolvedPath.isEmpty()) {
                    try {
                        java.io.File dir = new java.io.File(resolvedPath);
                        if (!dir.exists()) {
                            dir.mkdirs();
                        }
                    } catch (Throwable ignored) {
                    }
                }
            }
            resolveDirectoryJsCallback(cbId, resolvedPath != null ? resolvedPath : "");
        }
    }

    public void pickProjectDirectoryFromJs(final String callbackId) {
        handler.post(() -> {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
                    && !android.os.Environment.isExternalStorageManager()) {
                android.widget.Toast.makeText(
                        this,
                        tr(
                                "Activa acceso a archivos para abrir carpetas del dispositivo",
                                "Enable All Files Access to open device folders",
                                "فعّل إذن الوصول إلى الملفات لفتح مجلدات الجهاز"),
                        android.widget.Toast.LENGTH_LONG).show();
                requestStoragePermissions();
                resolveDirectoryJsCallback(callbackId, "");
                return;
            }
            this.pendingDirectoryJsCallbackId = callbackId;
            try {
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
                intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
                        | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                        | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
                        | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    try {
                        Uri initialUri = android.provider.DocumentsContract.buildDocumentUri(
                                "com.android.externalstorage.documents", "primary:Documents");
                        intent.putExtra(android.provider.DocumentsContract.EXTRA_INITIAL_URI, initialUri);
                    } catch (Throwable ignored) {
                    }
                }
                startActivityForResult(intent, REQUEST_DIRECTORY_PICKER);
            } catch (Throwable t) {
                Log.e(TAG, "Cannot launch ACTION_OPEN_DOCUMENT_TREE: " + t.getMessage());
                this.pendingDirectoryJsCallbackId = null;
                resolveDirectoryJsCallback(callbackId, "");
            }
        });
    }

    private void resolveDirectoryJsCallback(final String callbackId, final String path) {
        if (webViewHost == null || webViewHost.getWebView() == null) {
            return;
        }
        final String safeId = callbackId == null ? "" : callbackId;
        final String safePath = path == null ? "" : path;
        handler.post(() -> {
            try {
                webViewHost.getWebView().evaluateJavascript(
                        "window.__ocOnDirectoryPicked&&window.__ocOnDirectoryPicked("
                                + org.json.JSONObject.quote(safeId) + ","
                                + org.json.JSONObject.quote(safePath) + ");",
                        null);
            } catch (Throwable ignored) {
            }
        });
    }

    private String resolveDocumentTreeUriToPath(Uri treeUri) {
        if (treeUri == null) {
            return "";
        }
        try {
            if ("file".equalsIgnoreCase(treeUri.getScheme())) {
                return treeUri.getPath() != null ? treeUri.getPath() : "";
            }
            String docId = android.provider.DocumentsContract.getTreeDocumentId(treeUri);
            if (docId == null || docId.isEmpty()) {
                return "";
            }
            if (docId.startsWith("raw:")) {
                return docId.substring(4);
            }
            if (docId.startsWith("/")) {
                return docId;
            }
            String extRoot = android.os.Environment.getExternalStorageDirectory().getAbsolutePath();
            int colon = docId.indexOf(':');
            String volume = colon >= 0 ? docId.substring(0, colon) : docId;
            String rel = colon >= 0 ? docId.substring(colon + 1) : "";
            while (rel.startsWith("/")) {
                rel = rel.substring(1);
            }
            if ("primary".equalsIgnoreCase(volume) || "0".equals(volume)) {
                return rel.isEmpty() ? extRoot : (extRoot + "/" + rel);
            }
            if ("home".equalsIgnoreCase(volume)) {
                String docsRoot = extRoot + "/Documents";
                return rel.isEmpty() ? docsRoot : (docsRoot + "/" + rel);
            }
            java.io.File storageVol = new java.io.File("/storage", volume);
            if (storageVol.exists()) {
                String volPath = storageVol.getAbsolutePath();
                return rel.isEmpty() ? volPath : (volPath + "/" + rel);
            }
            return rel.isEmpty() ? extRoot : (extRoot + "/" + rel);
        } catch (Throwable t) {
            Log.w(TAG, "resolveDocumentTreeUriToPath fallback: " + t.getMessage());
            return "";
        }
    }

    public void requestWebViewAudioPermission(android.webkit.PermissionRequest request) {
        if (this.pendingWebPermissionRequest != null && this.pendingWebPermissionRequest != request) {
            try {
                this.pendingWebPermissionRequest.deny();
            } catch (Throwable ignored) {
            }
        }
        this.pendingWebPermissionRequest = request;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            requestPermissions(new String[]{android.Manifest.permission.RECORD_AUDIO}, REQUEST_AUDIO_PERMISSION);
        } else if (request != null) {
            request.grant(new String[]{android.webkit.PermissionRequest.RESOURCE_AUDIO_CAPTURE});
            this.pendingWebPermissionRequest = null;
        }
    }

    public void requestMicAccessFromJs(final String callbackId) {
        handler.post(() -> {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
                    && checkSelfPermission(android.Manifest.permission.RECORD_AUDIO)
                    != PackageManager.PERMISSION_GRANTED) {
                this.pendingMicJsCallbackId = callbackId;
                requestPermissions(new String[]{android.Manifest.permission.RECORD_AUDIO}, REQUEST_AUDIO_PERMISSION);
            } else {
                resolveMicJsCallback(callbackId, "granted");
            }
        });
    }

    private void resolveMicJsCallback(final String callbackId, final String status) {
        if (callbackId == null || webViewHost == null || webViewHost.getWebView() == null) {
            return;
        }
        handler.post(() -> {
            try {
                webViewHost.getWebView().evaluateJavascript(
                        "window.__agResolveMicAccess&&window.__agResolveMicAccess("
                                + org.json.JSONObject.quote(callbackId) + ","
                                + org.json.JSONObject.quote(status) + ");",
                        null);
            } catch (Throwable ignored) {
            }
        });
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (Build.VERSION.SDK_INT >= 33) {
            if (checkSelfPermission("android.permission.POST_NOTIFICATIONS")
                    == PackageManager.PERMISSION_GRANTED) {
                com.oc.ide.core.CoreServiceLauncher.start(this);
            }
        }
        if (requestCode == REQUEST_AUDIO_PERMISSION) {
            boolean granted = false;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                granted = checkSelfPermission(android.Manifest.permission.RECORD_AUDIO)
                        == PackageManager.PERMISSION_GRANTED;
            } else if (grantResults != null && grantResults.length > 0) {
                granted = grantResults[0] == PackageManager.PERMISSION_GRANTED;
            }
            android.webkit.PermissionRequest req = this.pendingWebPermissionRequest;
            this.pendingWebPermissionRequest = null;
            if (req != null) {
                try {
                    if (granted) {
                        req.grant(new String[]{android.webkit.PermissionRequest.RESOURCE_AUDIO_CAPTURE});
                    } else {
                        req.deny();
                    }
                } catch (Throwable ignored) {
                }
            }
            String cbId = this.pendingMicJsCallbackId;
            this.pendingMicJsCallbackId = null;
            if (cbId != null) {
                resolveMicJsCallback(cbId, granted ? "granted" : "denied");
            }
            return;
        }
        if (requestCode == com.oc.ide.ui.download.FileDownloader.REQUEST_STORAGE_DOWNLOAD) {
            WebView wv = (webViewHost != null) ? webViewHost.getWebView() : null;
            com.oc.ide.ui.download.FileDownloader.onPermissionResult(this, wv, requestCode, grantResults);
        }
    }
}
