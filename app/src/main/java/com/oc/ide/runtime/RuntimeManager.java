package com.oc.ide.runtime;

import android.content.Context;

import com.oc.ide.core.CoreEnvironment;

import java.io.File;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Unpacks the bundled native Bionic OpenCode runtime (assets/runtime) and Android web bridge
 * (assets/web) into getFilesDir(), verifies the runtime manifest hashes (fail-closed), and
 * launches OpenCode v2 directly on Bionic (/system/bin/linker64).
 */
public final class RuntimeManager {

    public static final String CORE_VERSION = RuntimeConfig.CORE_VERSION;

    private static final String PREFS_NAME = "oc_runtime";
    private static final String KEY_SERVER_PASSWORD = "server_password";

    private final Context appContext;
    private final String csrfToken;
    private final RuntimePaths paths;
    private final NetworkMonitorHolder network;
    private final AtomicBoolean envInstallStarted = new AtomicBoolean(false);

    public RuntimeManager(Context context) {
        this.appContext = context.getApplicationContext();
        this.paths = new RuntimePaths(context);
        this.csrfToken = loadOrCreateServerPassword(this.appContext, this.paths.getOcConfigDir());
        this.network = new NetworkMonitorHolder(context);
    }

    private static String loadOrCreateServerPassword(Context ctx, File ocConfigDir) {
        android.content.SharedPreferences prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        try {
            File svcFile = new File(ocConfigDir, "service-stable.json");
            if (svcFile.isFile() && svcFile.length() > 0) {
                try (java.io.FileInputStream fis = new java.io.FileInputStream(svcFile)) {
                    String raw = com.oc.ide.util.IoUtil.readAll(fis, "UTF-8").trim();
                    if (!raw.isEmpty()) {
                        String existing = new org.json.JSONObject(raw).optString("password", "").trim();
                        if (!existing.isEmpty()) {
                            prefs.edit().putString(KEY_SERVER_PASSWORD, existing).apply();
                            return existing;
                        }
                    }
                }
            }
        } catch (Exception ignored) {
        }
        String saved = prefs.getString(KEY_SERVER_PASSWORD, "");
        if (saved != null && !saved.isEmpty()) {
            return saved;
        }
        String created = UUID.randomUUID().toString();
        prefs.edit().putString(KEY_SERVER_PASSWORD, created).apply();
        return created;
    }

    public Context appContext() {
        return appContext;
    }

    public int getHttpsPort() {
        return RuntimeConfig.httpsPort(appContext);
    }

    public String getCsrfToken() {
        return csrfToken;
    }

    public File getRuntimeDir() {
        return paths.getRuntimeDir();
    }

    public File getWebDir() {
        return paths.getWebDir();
    }

    public File getBinDir() {
        return paths.getBinDir();
    }

    public File getLibDir() {
        return paths.getLibDir();
    }

    public File getCertFile() {
        return paths.getCertFile();
    }

    public File getOcConfigDir() {
        return paths.getOcConfigDir();
    }

    public File getOcDataDir() {
        return paths.getOcDataDir();
    }

    public File getGeminiDir() {
        return paths.getGeminiDir();
    }

    public File getAppDataDir() {
        return paths.getAppDataDir();
    }

    public File getProjectsDir() {
        return paths.getProjectsDir();
    }

    public File getDefaultWorkspaceDir() {
        return paths.getDefaultWorkspaceDir();
    }

    public synchronized void installCore() {
        CoreInstaller.installCore(this);
    }

    public void installEnvInBackground() {
        EnvInstallScheduler.schedule(this, envInstallStarted);
    }

    /** Direct native Bionic command to boot OpenCode v2.7.0 server + daemon. */
    public String[] coreCommand() {
        File core = new File(getBinDir(), RuntimePaths.CORE_NAME);
        if (!core.isFile()) {
            throw new IllegalStateException("OpenCode core binary missing: " + core);
        }
        List<String> cmd = new ArrayList<>();
        cmd.add(core.getAbsolutePath());
        cmd.add("serve");
        cmd.add("--service");
        cmd.add("--hostname");
        cmd.add(resolveServiceHostname());
        cmd.add("--port");
        cmd.add(String.valueOf(getHttpsPort()));
        return cmd.toArray(new String[0]);
    }

    private String resolveServiceHostname() {
        File svcFile = new File(getOcConfigDir(), "service-stable.json");
        if (svcFile.isFile() && svcFile.length() > 0) {
            try (java.io.FileInputStream fis = new java.io.FileInputStream(svcFile)) {
                String raw = com.oc.ide.util.IoUtil.readAll(fis, "UTF-8").trim();
                if (!raw.isEmpty()) {
                    org.json.JSONObject svc = new org.json.JSONObject(raw);
                    String host = svc.optString("hostname", "").trim();
                    if (!host.isEmpty()) {
                        if ("127.0.0.1".equals(host) || "localhost".equals(host)
                                || "0.0.0.0".equals(host) || "::".equals(host) || "::1".equals(host)) {
                            return host;
                        }
                        // Bind wildcard so both Android loopback WebView (127.0.0.1) and LAN/Tailscale stay reachable.
                        return "0.0.0.0";
                    }
                }
            } catch (Exception ignored) {
            }
        }
        return "127.0.0.1";
    }

    public void applyEnvironment(ProcessBuilder pb) {
        CoreEnvironment.apply(this, pb);
    }

    public void startNetworkMonitor() {
        network.start();
    }

    public synchronized void writeNetworkConfig() {
        NetworkConfigWriter.write(appContext);
    }
}
