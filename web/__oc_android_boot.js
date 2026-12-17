(function () {
  "use strict";
  if (window.__OC_ANDROID_BOOTED__) return;
  window.__OC_ANDROID_BOOTED__ = true;

  var bridgeToken = typeof window.__OC_BRIDGE_TOKEN__ === "string" ? window.__OC_BRIDGE_TOKEN__ : "";
  try {
    delete window.__OC_BRIDGE_TOKEN__;
  } catch (e) {
    window.__OC_BRIDGE_TOKEN__ = undefined;
  }

  var host = window.Android || window.AndroidBridge || null;
  if (host && !window.AndroidBridge) {
    window.AndroidBridge = host;
  }

  // Unregister & permanently neutralize any Workbox ServiceWorker so WebView always gets fresh local assets
  try {
    if (navigator.serviceWorker) {
      if (typeof navigator.serviceWorker.getRegistrations === "function") {
        navigator.serviceWorker.getRegistrations().then(function (regs) {
          regs.forEach(function (r) { r.unregister(); });
        }).catch(function () {});
      }
      navigator.serviceWorker.register = function () {
        return Promise.resolve({
          scope: "/",
          active: null,
          installing: null,
          waiting: null,
          unregister: function () { return Promise.resolve(true); },
          update: function () { return Promise.resolve(); },
          addEventListener: function () {},
          removeEventListener: function () {}
        });
      };
    }
    if (window.caches && typeof window.caches.keys === "function") {
      window.caches.keys().then(function (keys) {
        keys.forEach(function (k) { window.caches.delete(k); });
      }).catch(function () {});
    }
  } catch (e) {}

  // Remove any legacy floating widget if cached in DOM
  function cleanupLegacyFloatingNodes() {
    [
      "oc-android-pill",
      "oc-android-backdrop",
      "oc-android-hub-styles",
      "oc-agy-fab",
      "oc-rune-settings-bar",
      "oc-rune-plugins-backdrop"
    ].forEach(function (id) {
      var n = document.getElementById(id);
      if (n && n.parentNode) n.parentNode.removeChild(n);
    });
  }

  // Bidirectional RTL writing & LTR code/terminal isolation stylesheet
  function installBidiRtlStyles() {
    try {
      if (document.getElementById("oc-android-bidi-styles")) return;
      var style = document.createElement("style");
      style.id = "oc-android-bidi-styles";
      style.textContent = [
        'textarea, input, [contenteditable="true"], [role="textbox"] {',
        "  unicode-bidi: plaintext;",
        "  text-align: start;",
        "}",
        "pre, code {",
        "  direction: ltr;",
        "  unicode-bidi: isolate;",
        "}"
      ].join("\n");
      (document.head || document.documentElement).appendChild(style);
    } catch (e) {}
  }

  var RTL_LOCALES = { ar: 1, he: 1, ur: 1, pa: 1, fa: 1, dv: 1 };

  // Seed Android device language on very first launch before SolidJS hydrates opencode.global.dat:language
  function seedInitialHostLocaleOnce() {
    try {
      var stored = localStorage.getItem("opencode.global.dat:language");
      if (stored) {
        var parsed = JSON.parse(stored);
        if (parsed && typeof parsed.locale === "string" && parsed.locale) {
          if (RTL_LOCALES[parsed.locale]) {
            document.documentElement.lang = parsed.locale;
            document.documentElement.dir = "rtl";
          }
          return;
        }
      }
      var hostLoc = typeof window.__OC_HOST_LOCALE__ === "string" ? window.__OC_HOST_LOCALE__.trim() : "";
      if (!hostLoc) return;
      localStorage.setItem("opencode.global.dat:language", JSON.stringify({ locale: hostLoc }));
      document.cookie = "oc_locale=" + encodeURIComponent(hostLoc) + "; Path=/; Max-Age=31536000; SameSite=Lax";
      document.documentElement.lang = hostLoc;
      document.documentElement.dir = RTL_LOCALES[hostLoc] ? "rtl" : "ltr";
    } catch (e) {}
  }

  installBidiRtlStyles();
  seedInitialHostLocaleOnce();

  // Exact UTF-8 base64url decoder matching OpenCode's route directory segments
  function decodeBase64Url(encoded) {
    try {
      var b64 = encoded.replace(/-/g, "+").replace(/_/g, "/");
      var bin = atob(b64);
      var bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) {
        bytes[i] = bin.charCodeAt(i);
      }
      return new TextDecoder().decode(bytes);
    } catch (e) {
      return "";
    }
  }

  // 1. OpenCode v2.4+ route guard & one-time default workspace registration (/storage/emulated/0/Documents/OpenCode)
  var origReplaceState = history.replaceState;
  var origPushState = history.pushState;

  function isRecognizedOpenCodeV2Route(pathname) {
    var segs = String(pathname || "/").split("/").filter(Boolean);
    if (segs.length === 0) return true;
    var first = segs[0];
    if (
      first === "settings" ||
      first === "connect" ||
      first === "components" ||
      first === "new-session" ||
      first === "automations"
    ) {
      return true;
    }
    if (first === "server" && segs.length >= 4 && (segs[2] === "session" || segs[2] === "automations")) {
      return true;
    }
    return false;
  }

  function normalizeInvalidRouteBeforeMount() {
    try {
      var curPath = window.location.pathname || "/";
      if (!isRecognizedOpenCodeV2Route(curPath)) {
        var suffix = (window.location.search || "") + (window.location.hash || "");
        origReplaceState.call(history, null, "", "/" + suffix);
      }
    } catch (e) {}
  }

  function encodeBasicAuthUtf8(secret) {
    try {
      var bytes = new TextEncoder().encode("opencode:" + String(secret || "").trim());
      var bin = "";
      for (var i = 0; i < bytes.length; i++) {
        bin += String.fromCharCode(bytes[i]);
      }
      return "Basic " + btoa(bin);
    } catch (e) {
      return "";
    }
  }

  var hostConfigCache = null;
  function getHostConfig() {
    if (hostConfigCache) return hostConfigCache;
    if (!host || typeof host.getConfigAuth !== "function" || !bridgeToken) return null;
    try {
      var parsed = JSON.parse(host.getConfigAuth(bridgeToken) || "{}");
      if (parsed && typeof parsed === "object") {
        hostConfigCache = parsed;
        return hostConfigCache;
      }
    } catch (e) {}
    return null;
  }

  function buildCoreAuthHeaders() {
    try {
      var cfg = getHostConfig();
      if (cfg && cfg.csrfToken) {
        var hdr = encodeBasicAuthUtf8(cfg.csrfToken);
        if (hdr) return { Authorization: hdr };
      }
    } catch (e) {}
    try {
      var originKey = window.location.origin;
      var sessMap = JSON.parse(sessionStorage.getItem("opencode-rune.session-token") || "{}");
      var tok = sessMap[originKey] || sessMap[originKey + "/"];
      if (!tok) {
        var signMap = JSON.parse(localStorage.getItem("opencode-rune.signin") || "{}");
        tok = signMap[originKey] || signMap[originKey + "/"];
      }
      if (tok) {
        var hdr2 = encodeBasicAuthUtf8(tok);
        if (hdr2) return { Authorization: hdr2 };
      }
    } catch (e) {}
    return {};
  }

  function seedDefaultWorkspaceOnce() {
    try {
      if (localStorage.getItem("__oc_default_ws_seeded_v4") === "1") {
        return;
      }
      var cfg = getHostConfig();
      if (!cfg) return;
      var filesDir = cfg.home || "/data/user/0/com.oc.ide/files";
      var workspaceDir = cfg.workspaceDir || "/storage/emulated/0/Documents/OpenCode";
      if (!workspaceDir || workspaceDir === filesDir) return;
      localStorage.setItem("__oc_default_ws_seeded_v4", "1");
      var hdrs = buildCoreAuthHeaders();
      fetch("/api/project?directory=" + encodeURIComponent(workspaceDir), {
        headers: hdrs,
        credentials: "same-origin"
      }).catch(function () {});
    } catch (e) {}
  }

  var protoPush = History && History.prototype && History.prototype.pushState;
  var protoReplace = History && History.prototype && History.prototype.replaceState;
  if (typeof protoReplace === "function") {
    History.prototype.replaceState = function () {
      var r = protoReplace.apply(this, arguments);
      scheduleNativeUiSync();
      return r;
    };
  } else {
    history.replaceState = function () {
      var r = origReplaceState.apply(this, arguments);
      scheduleNativeUiSync();
      return r;
    };
  }
  if (typeof protoPush === "function") {
    History.prototype.pushState = function () {
      var r = protoPush.apply(this, arguments);
      scheduleNativeUiSync();
      return r;
    };
  } else {
    history.pushState = function () {
      var r = origPushState.apply(this, arguments);
      scheduleNativeUiSync();
      return r;
    };
  }
  window.addEventListener("popstate", function () {
    normalizeInvalidRouteBeforeMount();
    scheduleNativeUiSync();
  });

  normalizeInvalidRouteBeforeMount();
  seedDefaultWorkspaceOnce();

  // 2. Seed initial host theme before Rune Web / SolidJS mounts if user hasn't explicitly chosen one
  function readStoredOpenCodeScheme() {
    var keys = [
      "opencode.global.dat:rune.settings",
      "opencode.global.dat:theme",
      "opencode.global.dat:settings.v3",
      "opencode-color-scheme"
    ];
    for (var i = 0; i < keys.length; i++) {
      try {
        var raw = localStorage.getItem(keys[i]);
        if (!raw) continue;
        var norm = raw.trim().toLowerCase();
        if (norm === "dark" || norm === "light" || norm === "system") return norm;
        var parsed = JSON.parse(raw);
        if (typeof parsed === "string") {
          var s0 = parsed.trim().toLowerCase();
          if (s0 === "dark" || s0 === "light" || s0 === "system") return s0;
          continue;
        }
        if (parsed && typeof parsed === "object") {
          var cand =
            parsed.appearance ||
            parsed.colorScheme ||
            parsed.scheme ||
            parsed.mode ||
            (parsed.appearance && (parsed.appearance.colorScheme || parsed.appearance.scheme));
          if (typeof cand === "string") {
            var s1 = cand.trim().toLowerCase();
            if (s1 === "dark" || s1 === "light" || s1 === "system") return s1;
          }
        }
      } catch (e) {}
    }
    return "";
  }

  try {
    var existingScheme = readStoredOpenCodeScheme();
    var hostHint = window.__OC_HOST_THEME__;
    var seedScheme = existingScheme || (hostHint === "dark" || hostHint === "light" ? hostHint : "");
    var rawRuneCfg = localStorage.getItem("opencode.global.dat:rune.settings");
    var runeCfg = rawRuneCfg ? JSON.parse(rawRuneCfg) : {};
    if (!runeCfg || typeof runeCfg !== "object" || Array.isArray(runeCfg)) runeCfg = {};
    var runeCfgDirty = false;
    if ((seedScheme === "dark" || seedScheme === "light") && !existingScheme) {
      localStorage.setItem("opencode-color-scheme", seedScheme);
    }
    if (!runeCfg.appearance && (seedScheme === "dark" || seedScheme === "light")) {
      runeCfg.appearance = seedScheme;
      runeCfgDirty = true;
    }
    if (!localStorage.getItem("__oc_fast_canvas_v261")) {
      localStorage.setItem("__oc_fast_canvas_v261", "1");
      runeCfg.renderer = "cpu";
      runeCfgDirty = true;
    } else if (!runeCfg.renderer) {
      runeCfg.renderer = "cpu";
      runeCfgDirty = true;
    }
    if (runeCfgDirty) {
      localStorage.setItem("opencode.global.dat:rune.settings", JSON.stringify(runeCfg));
    }
    if (runeCfg.renderer !== "gpu") {
      window.RUNE_CPU_FIRST = "only";
    }
    if (seedScheme === "dark" || seedScheme === "light") {
      document.documentElement.dataset.scheme =
        runeCfg.appearance === "light" ? "light" : (runeCfg.appearance === "dark" ? "dark" : seedScheme);
      document.documentElement.dataset.colorScheme = document.documentElement.dataset.scheme;
      document.documentElement.style.backgroundColor =
        document.documentElement.dataset.scheme === "dark" ? "#080808" : "#fafafa";
    }
  } catch (e) {
    window.RUNE_CPU_FIRST = "only";
  }

  try {
    console.info("[OC_ANDROID] boot initialized (RUNE_CPU_FIRST=" + String(window.RUNE_CPU_FIRST || "") + ")");
  } catch (e) {}

  // 3. Dismiss native splash once OpenCode v2.6 Rune Web presents Frame 1 (`runepresent`) or #root mounts
  var uiSignaled = false;
  var safetyReadyTimer = null;
  function signalUiReady(reason) {
    if (uiSignaled) return;
    uiSignaled = true;
    if (safetyReadyTimer !== null) {
      clearTimeout(safetyReadyTimer);
      safetyReadyTimer = null;
    }
    try {
      console.info("[OC_ANDROID] signalUiReady (" + String(reason || "ready") + ")");
    } catch (e) {}
    try {
      if (host && typeof host.onUiReady === "function") {
        host.onUiReady();
      }
    } catch (e) {}
  }

  document.addEventListener("runepresent", function () {
    requestAnimationFrame(function () {
      signalUiReady("runepresent");
      scheduleNativeUiSync();
    });
  }, { once: true });

  try {
    if (typeof PerformanceObserver === "function") {
      var gpuPerfObs = new PerformanceObserver(function (list) {
        var entries = list.getEntries();
        for (var i = 0; i < entries.length; i++) {
          var nm = entries[i] && entries[i].name;
          if (nm === "web.handover.done") {
            console.info("[OC_ANDROID] WebGPU handover complete (hardware GPU active)");
            gpuPerfObs.disconnect();
            break;
          } else if (nm === "web.gpu.failed" || nm === "web.handover.failed") {
            console.warn("[OC_ANDROID] WebGPU fallback to CPU (" + nm + ")");
            gpuPerfObs.disconnect();
            break;
          }
        }
      });
      gpuPerfObs.observe({ type: "mark", buffered: true });
    }
  } catch (e) {}

  window.addEventListener("runepanic", function (ev) {
    try {
      var d = (ev && ev.detail) || {};
      console.error("[OC_ANDROID] runepanic: " + (d.message || "unknown") + " @ " + (d.location || "") + " [" + (d.phase || "") + "]");
    } catch (e) {}
  });

  function checkRootReady() {
    var runeCanvas = document.querySelector("canvas[data-rune-canvas]");
    var skeleton = document.getElementById("shell-skeleton");
    var runeReady = !!(runeCanvas && (!skeleton || skeleton.hidden));
    var root = document.getElementById("root");
    var solidReady = !!(root && root.childNodes && root.childNodes.length > 0);
    if (runeReady || solidReady) {
      if (safetyReadyTimer !== null) {
        clearTimeout(safetyReadyTimer);
        safetyReadyTimer = null;
      }
      requestAnimationFrame(function () {
        requestAnimationFrame(signalUiReady);
      });
      return true;
    }
    return false;
  }

  // 4. Bi-directional theme & language sync (OpenCode <-> Android status/nav bars & injected surfaces)
  var lastSyncedVisual = "";
  var lastSyncedPref = "";
  var lastDocLang = "";
  var lastDocDir = "";
  function syncHostTheme() {
    if (!host) return;
    try {
      var visual = document.documentElement.dataset.scheme || document.documentElement.dataset.colorScheme;
      if (visual !== "dark" && visual !== "light") {
        visual = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
      }
      if (visual !== lastSyncedVisual && typeof host.onVisualThemeChanged === "function") {
        lastSyncedVisual = visual;
        host.onVisualThemeChanged(visual);
      }
      var pref = readStoredOpenCodeScheme() || "system";
      if (pref !== lastSyncedPref && typeof host.setTheme === "function") {
        lastSyncedPref = pref;
        host.setTheme(pref);
      }
      var curLang = document.documentElement.lang || "";
      var curDir = document.documentElement.dir || "";
      if (curLang !== lastDocLang || curDir !== lastDocDir) {
        lastDocLang = curLang;
        lastDocDir = curDir;
        renderPluginsCatalogIfMounted(true);
        updateAboutLinkLabel();
        syncRuneNativeSettingsPanels(true);
      }
    } catch (e) {}
  }

  try {
    var themeObs = new MutationObserver(syncHostTheme);
    themeObs.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-scheme", "data-color-scheme", "data-theme", "class", "lang", "dir"]
    });
    window.addEventListener("storage", syncHostTheme);
  } catch (e) {}

  // 5. SSE & WebSocket Background Resume Guard (reconnects /event & /pty after Android Doze)
  function onHostResume() {
    try {
      window.dispatchEvent(new Event("online"));
      window.dispatchEvent(new Event("focus"));
      syncHostTheme();
    } catch (e) {}
  }
  window.addEventListener("oc:host-resume", onHostResume);
  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "visible") {
      onHostResume();
    }
  });

  // 6. Trilingual UI helper matching OpenCode's active UI language ("es" | "ar" | "en")
  function detectUiLang() {
    try {
      var docLang = (document.documentElement.lang || "").toLowerCase();
      if (docLang.indexOf("ar") === 0) return "ar";
      if (docLang.indexOf("es") === 0) return "es";
      if (docLang.indexOf("en") === 0) return "en";

      var rawStored = localStorage.getItem("opencode.global.dat:language");
      if (rawStored) {
        var stObj = JSON.parse(rawStored);
        var loc = stObj && stObj.locale ? String(stObj.locale).toLowerCase() : "";
        if (loc === "ar") return "ar";
        if (loc === "es") return "es";
        if (loc) return "en";
      }

      var navLang = (navigator.language || "").toLowerCase();
      if (navLang.indexOf("ar") === 0) return "ar";
      if (navLang.indexOf("es") === 0) return "es";
      return "en";
    } catch (e) {
      return "en";
    }
  }

  function tr(esText, enText, arText) {
    var lang = detectUiLang();
    if (lang === "ar" && arText) return arText;
    if (lang === "es") return esText;
    return enText;
  }

  function parseSemverParts(v) {
    var clean = String(v || "0.0.0").replace(/^[vV]+/, "").split("-")[0];
    var parts = clean.split(".");
    return [
      parseInt(parts[0], 10) || 0,
      parseInt(parts[1], 10) || 0,
      parseInt(parts[2], 10) || 0
    ];
  }

  function compareSemver(candidate, baseline) {
    var a = parseSemverParts(candidate);
    var b = parseSemverParts(baseline);
    for (var i = 0; i < 3; i++) {
      if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
    }
    return 0;
  }

  function isVersionAtLeast(candidate, baseline) {
    return compareSemver(candidate, baseline) >= 0;
  }

  function isVersionStrictlyNewer(candidate, baseline) {
    return compareSemver(candidate, baseline) > 0;
  }

  // 7. Native OpenCode Integrations (zero foreign floating buttons):
  //    (A) Settings -> Extensions -> Plugins (#oc-rune-native-plugins catalog)
  //    (B) Settings -> About (#oc-rune-native-about-updates GitHub Releases OTA updater)
  var REMOTE_CATALOG_URL =
    "https://raw.githubusercontent.com/Yhoanes/antigravity-android-plugins/main/catalog.json";
  var REMOTE_CACHE_KEY = "__oc_plugins_remote_overlay_v1";
  var REMOTE_REFRESH_TTL_MS = 5 * 60 * 1000;
  var catalogCache = null;
  var catalogFetching = false;
  var remoteRefreshing = false;
  var lastRemoteRefreshOkTs = 0;
  var busyPlugins = {};
  var pluginErrors = {};
  var currentSearchQuery = "";
  var latestUpdateState = { type: "idle" };
  var pluginCallbacks = {};
  var pluginOpSeq = 0;

  function publishRuneWebUpdateProtocol(st) {
    try {
      if (!st || typeof st !== "object") return;
      window.opencodeApplyWebUpdate = function () {
        if (host && typeof host.applyAppUpdateAuth === "function" && bridgeToken) {
          host.applyAppUpdateAuth(bridgeToken);
          return true;
        }
        return false;
      };
      var nextWebState = st.type === "ready" ? "ready" : "idle";
      if (window.opencodeWebUpdateState !== nextWebState) {
        window.opencodeWebUpdateState = nextWebState;
        window.dispatchEvent(new CustomEvent("opencodewebupdate", { detail: { state: nextWebState } }));
      }
    } catch (e) {}
  }

  function handleNativeUpdaterState(st) {
    if (!st) return;
    if (typeof st === "string") {
      try { st = JSON.parse(st); } catch (e) { return; }
    }
    if (st && typeof st === "object") {
      latestUpdateState = st;
      publishRuneWebUpdateProtocol(st);
      updateAboutLinkLabel();
    }
  }
  window.__ocOnUpdaterStateChanged = handleNativeUpdaterState;
  window.__onNativeUpdaterState = handleNativeUpdaterState;

  window.__ocOnPluginOpDone = function (cbId, rawJson) {
    var fn = cbId && pluginCallbacks[cbId];
    if (cbId) delete pluginCallbacks[cbId];
    if (typeof fn === "function") {
      var parsed = {};
      try {
        parsed = typeof rawJson === "string" ? JSON.parse(rawJson || "{}") : (rawJson || {});
      } catch (e) {
        parsed = { ok: false, error: String(rawJson || e.message) };
      }
      fn(parsed);
    }
  };

  function parseInstalledMap() {
    if (!host || typeof host.listAndroidPluginsAuth !== "function" || !bridgeToken) return {};
    try {
      return JSON.parse(host.listAndroidPluginsAuth(bridgeToken) || "{}") || {};
    } catch (e) {
      return {};
    }
  }

  function applyRemoteCustomizations(list, customizations) {
    if (!Array.isArray(list) || !Array.isArray(customizations)) return false;
    var changed = false;
    var byName = {};
    list.forEach(function (p) {
      if (p && p.name) byName[p.name] = p;
    });
    customizations.forEach(function (c) {
      if (!c || !c.id) return;
      var slug = String(c.id).split("/").pop();
      var url = (c.source && c.source.archive && c.source.archive.url) || c.archiveUrl;
      if (!slug || !isAllowedPluginArchiveUrl(url)) return;
      var existing = byName[slug];
      if (!existing) {
        var item = {
          name: slug,
          displayName: c.displayName || slug,
          version: c.version || "1.0.0",
          description: c.description || "",
          descriptionEs: c.descriptionEs || c.description || "",
          descriptionAr: c.descriptionAr || c.description || "",
          archiveUrl: url
        };
        list.push(item);
        byName[slug] = item;
        changed = true;
      } else {
        var cmp = c.version ? compareSemver(c.version, existing.version) : 0;
        if (cmp >= 0) {
          if (existing.archiveUrl !== url) {
            existing.archiveUrl = url;
            changed = true;
          }
          if (c.version && existing.version !== c.version) {
            existing.version = c.version;
            changed = true;
          }
          if (cmp > 0) {
            if (c.displayName && existing.displayName !== c.displayName) {
              existing.displayName = c.displayName;
              changed = true;
            }
            if (c.description && existing.description !== c.description) {
              existing.description = c.description;
              existing.descriptionEs = c.descriptionEs || c.description;
              existing.descriptionAr = c.descriptionAr || c.description;
              changed = true;
            }
          } else {
            if (c.descriptionEs && existing.descriptionEs !== c.descriptionEs) {
              existing.descriptionEs = c.descriptionEs;
              changed = true;
            }
            if (c.descriptionAr && existing.descriptionAr !== c.descriptionAr) {
              existing.descriptionAr = c.descriptionAr;
              changed = true;
            }
          }
        }
      }
    });
    return changed;
  }

  function applyCachedRemoteOverlay(list) {
    try {
      var raw = localStorage.getItem(REMOTE_CACHE_KEY);
      if (!raw) return;
      var cached = JSON.parse(raw);
      if (cached && Array.isArray(cached.customizations)) {
        applyRemoteCustomizations(list, cached.customizations);
      }
    } catch (e) {}
  }

  function loadCatalog(cb) {
    if (catalogCache) {
      cb(catalogCache);
      refreshRemoteCatalogInBackground(catalogCache, false);
      return;
    }
    if (host && typeof host.getPluginsCatalogJson === "function") {
      try {
        var rawCat = host.getPluginsCatalogJson();
        var parsedCat = JSON.parse(rawCat || "{}");
        if (parsedCat && Array.isArray(parsedCat.plugins) && parsedCat.plugins.length > 0) {
          applyCachedRemoteOverlay(parsedCat.plugins);
          catalogCache = parsedCat.plugins;
          cb(catalogCache);
          refreshRemoteCatalogInBackground(catalogCache, false);
          return;
        }
      } catch (e) {}
    }
    if (catalogFetching) return;
    catalogFetching = true;

    fetch("/__oc_plugins_catalog.json", { cache: "no-store" })
      .then(function (r) { return r.json(); })
      .then(function (localData) {
        var list = (localData && localData.plugins) || [];
        applyCachedRemoteOverlay(list);
        catalogCache = list;
        catalogFetching = false;
        cb(list);
        refreshRemoteCatalogInBackground(list, false);
      })
      .catch(function () {
        catalogFetching = false;
        cb([]);
      });
  }

  function isAllowedPluginArchiveUrl(url) {
    if (typeof url !== "string") return false;
    return (
      url.indexOf("https://raw.githubusercontent.com/Yhoanes/") === 0 ||
      url.indexOf("https://github.com/Yhoanes/") === 0
    );
  }

  function refreshRemoteCatalogInBackground(list, force) {
    if (!Array.isArray(list)) return;
    if (remoteRefreshing) return;
    var now = Date.now();
    if (!force && lastRemoteRefreshOkTs > 0 && now - lastRemoteRefreshOkTs < REMOTE_REFRESH_TTL_MS) {
      return;
    }
    remoteRefreshing = true;
    var sep = REMOTE_CATALOG_URL.indexOf("?") === -1 ? "?" : "&";
    var bustUrl = REMOTE_CATALOG_URL + sep + "_t=" + Math.floor(now / 60000);
    fetch(bustUrl, { cache: "no-store" })
      .then(function (r) {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.json();
      })
      .then(function (remote) {
        remoteRefreshing = false;
        if (!remote || !remote.search || !Array.isArray(remote.search.customizations)) return;
        lastRemoteRefreshOkTs = Date.now();
        try {
          localStorage.setItem(
            REMOTE_CACHE_KEY,
            JSON.stringify({ ts: lastRemoteRefreshOkTs, customizations: remote.search.customizations })
          );
        } catch (e) {}
        var changed = applyRemoteCustomizations(list, remote.search.customizations);
        catalogCache = list;
        if (changed) {
          renderPluginsCatalogIfMounted(true);
        }
      })
      .catch(function () {
        remoteRefreshing = false;
      });
  }

  window.addEventListener("online", function () {
    if (catalogCache) {
      refreshRemoteCatalogInBackground(catalogCache, true);
    }
  });

  // Trigger OpenCode's in-memory /api/location/reload so MCP & Skills tabs refresh immediately over SSE
  function triggerOpenCodeHotReload() {
    try {
      var hdrs = buildCoreAuthHeaders();
      fetch("/api/location/reload", { method: "POST", headers: hdrs, credentials: "same-origin" }).catch(function () {});
      var seg = (window.location.pathname || "").split("/").filter(Boolean)[0];
      if (seg && seg !== "settings" && seg !== "session") {
        var decoded = decodeBase64Url(seg);
        if (decoded && decoded.charAt(0) === "/") {
          fetch("/api/location/reload?directory=" + encodeURIComponent(decoded), {
            method: "POST",
            headers: hdrs,
            credentials: "same-origin"
          }).catch(function () {});
        }
      }
    } catch (e) {}
  }

  function createCubeIconSvg() {
    var ns = "http://www.w3.org/2000/svg";
    var svg = document.createElementNS(ns, "svg");
    svg.setAttribute("data-slot", "icon-svg");
    svg.setAttribute("width", "16");
    svg.setAttribute("height", "16");
    svg.setAttribute("viewBox", "0 0 20 20");
    svg.setAttribute("fill", "none");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("class", "text-v2-icon-icon-muted shrink-0");

    var p1 = document.createElementNS(ns, "path");
    p1.setAttribute("d", "M10 2.5L16.5 6.25V13.75L10 17.5L3.5 13.75V6.25L10 2.5Z");
    p1.setAttribute("stroke", "currentColor");
    var p2 = document.createElementNS(ns, "path");
    p2.setAttribute("d", "M10 10L16.5 6.25M10 10V17.5M10 10L3.5 6.25");
    p2.setAttribute("stroke", "currentColor");

    svg.appendChild(p1);
    svg.appendChild(p2);
    return svg;
  }

  function createNativeButton(label, variant, size, disabled, onClick) {
    var btn = document.createElement("button");
    btn.type = "button";
    btn.setAttribute("data-component", "button-v2");
    btn.setAttribute("data-size", size || "small");
    btn.setAttribute("data-variant", variant);
    if (disabled) {
      btn.disabled = true;
      btn.setAttribute("aria-busy", "true");
    }
    var span = document.createElement("span");
    span.textContent = label;
    btn.appendChild(span);
    btn.addEventListener("click", onClick);
    return btn;
  }

  function createNativeSwitch(checked, disabled, ariaLabel, onToggle) {
    var root = document.createElement("div");
    root.setAttribute("data-component", "switch");
    root.setAttribute("role", "group");
    if (checked) root.setAttribute("data-checked", "");
    if (disabled) root.setAttribute("data-disabled", "");

    var input = document.createElement("input");
    input.setAttribute("data-slot", "switch-input");
    input.type = "checkbox";
    input.setAttribute("role", "switch");
    input.checked = !!checked;
    input.disabled = !!disabled;
    input.setAttribute("aria-checked", checked ? "true" : "false");
    input.setAttribute("aria-label", ariaLabel);

    var control = document.createElement("div");
    control.setAttribute("data-slot", "switch-control");
    var thumb = document.createElement("div");
    thumb.setAttribute("data-slot", "switch-thumb");
    control.appendChild(thumb);

    root.appendChild(input);
    root.appendChild(control);

    if (!disabled) {
      root.style.cursor = "pointer";
      root.addEventListener("click", function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        onToggle(!checked);
      });
    }
    return root;
  }

  function handleInstallPlugin(p, isUpdate) {
    if (!host || !bridgeToken || typeof host.installMarketplacePluginAsync !== "function" || busyPlugins[p.name]) {
      return;
    }
    busyPlugins[p.name] = isUpdate ? "updating" : "installing";
    delete pluginErrors[p.name];
    renderPluginsCatalogIfMounted(true);

    var cbId = "pl_inst_" + (++pluginOpSeq) + "_" + Date.now();
    pluginCallbacks[cbId] = function (res) {
      delete busyPlugins[p.name];
      if (!res || !res.ok) {
        pluginErrors[p.name] =
          (res && res.error) ||
          (isUpdate
            ? tr("Error al actualizar el plugin", "Plugin update failed", "فشل تحديث الإضافة")
            : tr("Error al instalar el plugin", "Plugin installation failed", "فشل تثبيت الإضافة"));
      } else {
        triggerOpenCodeHotReload();
      }
      renderPluginsCatalogIfMounted(true);
    };
    try {
      host.installMarketplacePluginAsync(
        bridgeToken,
        cbId,
        p.name,
        p.archiveUrl || "",
        "antigravity-plugins-official/plugin/" + p.name,
        "antigravity-plugins-official",
        p.version || "1.0.0"
      );
    } catch (e) {
      delete pluginCallbacks[cbId];
      delete busyPlugins[p.name];
      pluginErrors[p.name] = e.message || String(e);
      renderPluginsCatalogIfMounted(true);
    }
  }

  function handleTogglePlugin(p, nextEnabled) {
    if (!host || !bridgeToken || typeof host.toggleAndroidPluginAsync !== "function" || busyPlugins[p.name]) {
      return;
    }
    busyPlugins[p.name] = "toggling";
    delete pluginErrors[p.name];
    renderPluginsCatalogIfMounted(true);

    var cbId = "pl_tog_" + (++pluginOpSeq) + "_" + Date.now();
    pluginCallbacks[cbId] = function (res) {
      delete busyPlugins[p.name];
      if (res && res.ok === false && res.error) {
        pluginErrors[p.name] = res.error;
      } else {
        triggerOpenCodeHotReload();
      }
      renderPluginsCatalogIfMounted(true);
    };
    try {
      host.toggleAndroidPluginAsync(bridgeToken, cbId, p.name, nextEnabled);
    } catch (e) {
      delete pluginCallbacks[cbId];
      delete busyPlugins[p.name];
      pluginErrors[p.name] = e.message || String(e);
      renderPluginsCatalogIfMounted(true);
    }
  }

  function handleUninstallPlugin(p) {
    if (!host || !bridgeToken || typeof host.uninstallMarketplacePluginAsync !== "function" || busyPlugins[p.name]) {
      return;
    }
    busyPlugins[p.name] = "removing";
    delete pluginErrors[p.name];
    renderPluginsCatalogIfMounted(true);

    var cbId = "pl_rm_" + (++pluginOpSeq) + "_" + Date.now();
    pluginCallbacks[cbId] = function (res) {
      delete busyPlugins[p.name];
      if (res && res.ok === false && res.error) {
        pluginErrors[p.name] = res.error;
      } else {
        triggerOpenCodeHotReload();
      }
      renderPluginsCatalogIfMounted(true);
    };
    try {
      host.uninstallMarketplacePluginAsync(bridgeToken, cbId, p.name);
    } catch (e) {
      delete pluginCallbacks[cbId];
      delete busyPlugins[p.name];
      pluginErrors[p.name] = e.message || String(e);
      renderPluginsCatalogIfMounted(true);
    }
  }

  function findPluginsSectionElement() {
    return document.getElementById("oc-rune-native-plugins-list");
  }

  // Bind input listener ONLY to Settings search input (never global document input)
  function findAndBindSettingsSearchInput() {
    var runeInp = document.getElementById("oc-rune-native-plugins-search");
    if (runeInp && !runeInp.hasAttribute("data-oc-search-bound")) {
      runeInp.setAttribute("data-oc-search-bound", "1");
      runeInp.addEventListener("input", function () {
        renderPluginsCatalogIfMounted(false);
      });
    }
    return runeInp;
  }

  function readSettingsSearchQuery() {
    var inp = findAndBindSettingsSearchInput();
    return inp && inp.value ? String(inp.value).trim().toLowerCase() : "";
  }

  function renderPluginsCatalogIfMounted(forceRebuild) {
    var section = findPluginsSectionElement();
    if (!section) return;

    var container = section.querySelector('[data-oc-native-plugins="1"]');
    if (!container) {
      container = document.createElement("div");
      container.setAttribute("data-component", "settings-list");
      container.setAttribute("data-variant", "catalog");
      container.setAttribute("data-oc-native-plugins", "1");
      section.appendChild(container);
      forceRebuild = true;
    }

    var q = readSettingsSearchQuery();
    if (q !== currentSearchQuery) {
      currentSearchQuery = q;
      forceRebuild = true;
    }
    var uiLang = detectUiLang();
    var sig =
      uiLang +
      "|" +
      q +
      "|" +
      Object.keys(busyPlugins).join(",") +
      "|" +
      Object.keys(pluginErrors).join(",");
    if (!forceRebuild && container.getAttribute("data-rendered-sig") === sig) {
      return;
    }
    container.setAttribute("data-rendered-sig", sig);

    loadCatalog(function (plugins) {
      var installedMap = parseInstalledMap();
      var lang = detectUiLang();
      var filtered = plugins.filter(function (p) {
        if (!currentSearchQuery) return true;
        var hay = (
          (p.name || "") + " " +
          (p.displayName || "") + " " +
          (p.description || "") + " " +
          (p.descriptionEs || "") + " " +
          (p.descriptionAr || "")
        ).toLowerCase();
        return hay.indexOf(currentSearchQuery) !== -1;
      });

      container.innerHTML = "";
      container.style.display = filtered.length === 0 ? "none" : "";

      filtered.forEach(function (p) {
        var st = installedMap[p.name];
        var isInstalled = !!(st && st.installed);
        var isEnabled = isInstalled ? st.enabled !== false : false;
        var busyState = busyPlugins[p.name];
        var errText = pluginErrors[p.name];
        var installedVer = (st && st.version) || "";
        var catalogVer = p.version || "1.0.0";
        var hasUpdate = isInstalled && installedVer && isVersionStrictlyNewer(catalogVer, installedVer);
        var ver = isInstalled ? (installedVer || catalogVer) : catalogVer;
        var desc =
          lang === "ar"
            ? (p.descriptionAr || p.description || "")
            : lang === "es"
              ? (p.descriptionEs || p.description || "")
              : (p.description || "");

        var row = document.createElement("div");
        row.className = "settings-extension-row";
        row.setAttribute("data-plugin-id", p.name);

        var lead = document.createElement("div");
        lead.className = "settings-extension-lead";
        lead.style.alignItems = "flex-start";

        var iconWrap = createCubeIconSvg();
        iconWrap.style.marginTop = "2px";
        lead.appendChild(iconWrap);

        var textCol = document.createElement("div");
        textCol.className = "flex min-w-0 flex-col gap-0.5";

        var titleLine = document.createElement("div");
        titleLine.className = "settings-provider-main";

        var nameEl = document.createElement("bdi");
        nameEl.setAttribute("dir", "ltr");
        nameEl.className = "settings-extension-name truncate";
        nameEl.textContent = p.displayName || p.name;
        titleLine.appendChild(nameEl);

        var verEl = document.createElement("span");
        verEl.setAttribute("dir", "ltr");
        verEl.className = "text-11-regular text-v2-text-text-muted shrink-0";
        if (hasUpdate) {
          verEl.textContent = "v" + installedVer + " \u2192 v" + catalogVer;
          verEl.style.color = "var(--v2-text-text-interactive-base, #3b82f6)";
          verEl.style.fontWeight = "600";
        } else {
          verEl.textContent = "v" + ver;
        }
        titleLine.appendChild(verEl);

        textCol.appendChild(titleLine);

        if (desc) {
          var descEl = document.createElement("span");
          descEl.setAttribute("dir", "auto");
          descEl.className = "text-11-regular text-v2-text-text-muted";
          descEl.style.display = "-webkit-box";
          descEl.style.webkitLineClamp = "2";
          descEl.style.webkitBoxOrient = "vertical";
          descEl.style.overflow = "hidden";
          descEl.style.whiteSpace = "normal";
          descEl.textContent = desc;
          textCol.appendChild(descEl);
        }

        if (errText) {
          var errEl = document.createElement("span");
          errEl.setAttribute("dir", "auto");
          errEl.className = "settings-server-dialog-error";
          errEl.textContent = errText;
          textCol.appendChild(errEl);
        }

        lead.appendChild(textCol);
        row.appendChild(lead);

        var trailing = document.createElement("div");
        trailing.className = "settings-extension-trailing";

        if (!isInstalled) {
          var instLabel = busyState === "installing"
            ? tr("Instalando…", "Installing…", "جارٍ التثبيت…")
            : tr("Instalar", "Install", "تثبيت");
          trailing.appendChild(
            createNativeButton(instLabel, "submit", "small", !!busyState, function () {
              handleInstallPlugin(p, false);
            })
          );
        } else {
          if (hasUpdate || busyState === "updating") {
            var updLabel = busyState === "updating"
              ? tr("Actualizando…", "Updating…", "جارٍ التحديث…")
              : tr("Actualizar", "Update", "تحديث");
            trailing.appendChild(
              createNativeButton(updLabel, "submit", "small", !!busyState, function () {
                handleInstallPlugin(p, true);
              })
            );
          }
          var uninstLabel = busyState === "removing"
            ? tr("Quitando…", "Removing…", "جارٍ الإزالة…")
            : tr("Desinstalar", "Uninstall", "إزالة");
          trailing.appendChild(
            createNativeButton(uninstLabel, "ghost-muted", "small", !!busyState, function () {
              handleUninstallPlugin(p);
            })
          );
          trailing.appendChild(
            createNativeSwitch(isEnabled, !!busyState, p.displayName || p.name, function (next) {
              handleTogglePlugin(p, next);
            })
          );
        }

        row.appendChild(trailing);
        container.appendChild(row);
      });
    });
  }

  // (B) Native About Page OTA Update Card (Rune About section)
  function updateAboutLinkLabel() {
    var runeAboutSection = document.getElementById("oc-rune-about-upd-section-title");
    var runeAboutTitle = document.getElementById("oc-rune-about-upd-title");
    var runeAboutDesc = document.getElementById("oc-rune-about-upd-desc");
    var runeAboutBtn = document.getElementById("oc-rune-about-upd-btn");
    if (!runeAboutBtn) return;

    var st = latestUpdateState || { type: "idle" };
    var t = st.type || "idle";
    var ver = (st.update && st.update.version) || st.version || "";
    var installedVer = st.installedVersion || (host && host.getAppVersion ? host.getAppVersion() : "");
    var actionBtnLabel;
    var statusDesc;
    var busy = false;
    var isPrimary = false;

    if (t === "checking" || t === "checking for updates") {
      actionBtnLabel = tr("Buscando…", "Checking…", "جارٍ البحث…");
      statusDesc = tr(
        "Comprobando versiones disponibles" + (installedVer ? " · v" + installedVer : ""),
        "Checking available releases" + (installedVer ? " · v" + installedVer : ""),
        "جارٍ التحقق من الإصدارات المتاحة" + (installedVer ? " · v" + installedVer : "")
      );
      busy = true;
    } else if (t === "available for download" || t === "downloading") {
      var pct = typeof st.progress === "number" && st.progress >= 0
        ? " (" + Math.round(st.progress) + "%)"
        : "";
      statusDesc = tr(
        "Descargando actualización" + (ver ? " v" + ver : "") + pct + "…",
        "Downloading update" + (ver ? " v" + ver : "") + pct + "…",
        "جارٍ تنزيل التحديث" + (ver ? " v" + ver : "") + pct + "…"
      );
      actionBtnLabel = tr("Descargando…" + pct, "Downloading…" + pct, "جارٍ التنزيل…" + pct);
      busy = true;
    } else if (t === "ready") {
      actionBtnLabel = tr("Instalar", "Install", "تثبيت");
      statusDesc = tr(
        "La actualización" + (ver ? " v" + ver : "") + " está lista para instalar.",
        "Update" + (ver ? " v" + ver : "") + " is ready to install.",
        "التحديث" + (ver ? " v" + ver : "") + " جاهز للتثبيت."
      );
      isPrimary = true;
    } else if (st.result === "up-to-date") {
      actionBtnLabel = tr("Buscar ahora", "Check now", "تحقق الآن");
      statusDesc = tr(
        "Estás usando la última versión de OpenCode" + (installedVer ? " (v" + installedVer + ")" : "") + ".",
        "You are using the latest version of OpenCode" + (installedVer ? " (v" + installedVer + ")" : "") + ".",
        "أنت تستخدم أحدث إصدار من OpenCode" + (installedVer ? " (v" + installedVer + ")" : "") + "."
      );
    } else if (st.result === "error") {
      actionBtnLabel = tr("Reintentar", "Retry", "إعادة المحاولة");
      statusDesc = tr(
        "No se pudieron buscar actualizaciones. Inténtalo de nuevo.",
        "Could not check for updates. Try again.",
        "تعذر التحقق من التحديثات. حاول مرة أخرى."
      );
    } else {
      actionBtnLabel = tr("Buscar ahora", "Check now", "تحقق الآن");
      statusDesc = tr(
        "Buscar actualizaciones manualmente e instalarlas si hay alguna" + (installedVer ? " (v" + installedVer + ")" : ""),
        "Manually check for updates and install if available" + (installedVer ? " (v" + installedVer + ")" : ""),
        "البحث عن التحديثات يدوياً وتثبيتها إن وجدت" + (installedVer ? " (v" + installedVer + ")" : "")
      );
    }

    if (runeAboutSection) {
      runeAboutSection.textContent = tr("Actualizaciones", "Updates", "التحديثات");
    }
    if (runeAboutTitle) {
      runeAboutTitle.textContent = tr("Buscar actualizaciones", "Check for updates", "البحث عن التحديثات");
    }
    if (runeAboutDesc) {
      runeAboutDesc.textContent = statusDesc;
    }
    runeAboutBtn.textContent = actionBtnLabel;
    runeAboutBtn.disabled = busy;
    if (isPrimary) {
      runeAboutBtn.setAttribute("data-primary", "1");
    } else {
      runeAboutBtn.removeAttribute("data-primary");
    }
  }

  // (C) 100% Native In-Page Settings Integration for OpenCode v2.6+ Rust/Rune WebAssembly UI:
  //     ZERO floating bars or buttons anywhere.
  //     1. `Ajustes -> Extensiones -> Plugins`: In-flow native Settings card list inside `section#settings`.
  //     2. `Ajustes -> Acerca de`: In-flow native `Actualizaciones` card inside `section#settings`.
  //     3. Zero DOM observers outside `?settings` so 144 Hz chat/editor frame times stay ~7 ms.
  function ensureRuneNativeSettingsStyles() {
    if (document.getElementById("oc-rune-native-settings-styles")) return;
    var st = document.createElement("style");
    st.id = "oc-rune-native-settings-styles";
    st.textContent = [
      ":root {",
      "  --oc-ns-card-bg: #ffffff;",
      "  --oc-ns-card-border: #e5e5e5;",
      "  --oc-ns-row-divider: #eeeeee;",
      "  --oc-ns-input-bg: #f5f5f5;",
      "  --oc-ns-input-border: #e0e0e0;",
      "  --oc-ns-fg: #171717;",
      "  --oc-ns-fg-muted: #6f6f6f;",
      "  --oc-ns-btn-bg: #f4f4f5;",
      "  --oc-ns-btn-border: #d4d4d8;",
      "  --oc-ns-btn-hover: #e4e4e7;",
      "  --oc-ns-sw-off: #d4d4d8;",
      "  --oc-ns-sw-on: #2563eb;",
      "}",
      "@media (prefers-color-scheme: dark) {",
      "  :root:not([data-scheme='light']) {",
      "    --oc-ns-card-bg: #141414;",
      "    --oc-ns-card-border: #222222;",
      "    --oc-ns-row-divider: #202020;",
      "    --oc-ns-input-bg: #181818;",
      "    --oc-ns-input-border: #262626;",
      "    --oc-ns-fg: #ededed;",
      "    --oc-ns-fg-muted: #969696;",
      "    --oc-ns-btn-bg: #1f1f1f;",
      "    --oc-ns-btn-border: #2e2e2e;",
      "    --oc-ns-btn-hover: #27272a;",
      "    --oc-ns-sw-off: #3f3f46;",
      "    --oc-ns-sw-on: #3b82f6;",
      "  }",
      "}",
      ":root[data-scheme='dark'] {",
      "  --oc-ns-card-bg: #141414;",
      "  --oc-ns-card-border: #222222;",
      "  --oc-ns-row-divider: #202020;",
      "  --oc-ns-input-bg: #181818;",
      "  --oc-ns-input-border: #262626;",
      "  --oc-ns-fg: #ededed;",
      "  --oc-ns-fg-muted: #969696;",
      "  --oc-ns-btn-bg: #1f1f1f;",
      "  --oc-ns-btn-border: #2e2e2e;",
      "  --oc-ns-btn-hover: #27272a;",
      "  --oc-ns-sw-off: #3f3f46;",
      "  --oc-ns-sw-on: #3b82f6;",
      "}",
      "#oc-rune-native-plugins {",
      "  position: fixed;",
      "  z-index: 3;",
      "  display: flex;",
      "  flex-direction: column;",
      "  gap: 10px;",
      "  box-sizing: border-box;",
      "  color: var(--oc-ns-fg);",
      "  font-family: Inter, system-ui, -apple-system, sans-serif;",
      "  pointer-events: auto;",
      "  touch-action: pan-y;",
      "}",
      "#oc-rune-native-plugins-search-wrap {",
      "  position: relative;",
      "  flex-shrink: 0;",
      "  display: flex;",
      "  align-items: center;",
      "}",
      "#oc-rune-native-plugins-search-icon {",
      "  position: absolute;",
      "  inset-inline-start: 11px;",
      "  width: 14px;",
      "  height: 14px;",
      "  color: var(--oc-ns-fg-muted);",
      "  pointer-events: none;",
      "}",
      "#oc-rune-native-plugins-search {",
      "  width: 100%;",
      "  height: 34px;",
      "  box-sizing: border-box;",
      "  padding: 0 12px 0 32px;",
      "  border-radius: 8px;",
      "  border: 1px solid var(--oc-ns-input-border);",
      "  background: var(--oc-ns-input-bg);",
      "  color: var(--oc-ns-fg);",
      "  font: 440 13px/18px Inter, system-ui, -apple-system, sans-serif;",
      "  outline: none;",
      "}",
      "[dir='rtl'] #oc-rune-native-plugins-search {",
      "  padding: 0 32px 0 12px;",
      "}",
      "#oc-rune-native-plugins-search::placeholder {",
      "  color: var(--oc-ns-fg-muted);",
      "}",
      "#oc-rune-native-plugins-scroll {",
      "  flex: 1;",
      "  min-height: 0;",
      "  overflow-y: auto;",
      "  overscroll-behavior: contain;",
      "  -webkit-overflow-scrolling: touch;",
      "  touch-action: pan-y;",
      "  padding-bottom: 12px;",
      "  scrollbar-width: none;",
      "}",
      "#oc-rune-native-plugins-scroll::-webkit-scrollbar {",
      "  width: 0;",
      "  height: 0;",
      "  display: none;",
      "}",
      "#oc-rune-native-plugins-list [data-component='settings-list'] {",
      "  border-radius: 10px;",
      "  border: 1px solid var(--oc-ns-card-border);",
      "  background: var(--oc-ns-card-bg);",
      "  overflow: hidden;",
      "}",
      "#oc-rune-native-plugins-list .settings-extension-row {",
      "  display: flex;",
      "  align-items: center;",
      "  justify-content: space-between;",
      "  gap: 14px;",
      "  padding: 13px 16px;",
      "  border-bottom: 1px solid var(--oc-ns-row-divider);",
      "}",
      "#oc-rune-native-plugins-list .settings-extension-row:last-child {",
      "  border-bottom: 0;",
      "}",
      "#oc-rune-native-plugins-list .settings-extension-lead {",
      "  display: flex;",
      "  gap: 11px;",
      "  min-width: 0;",
      "  flex: 1;",
      "}",
      "#oc-rune-native-plugins-list svg[data-slot='icon-svg'] {",
      "  width: 16px;",
      "  height: 16px;",
      "  flex-shrink: 0;",
      "  color: var(--oc-ns-fg-muted);",
      "}",
      "#oc-rune-native-plugins-list .settings-provider-main {",
      "  display: flex;",
      "  align-items: baseline;",
      "  flex-wrap: wrap;",
      "  gap: 7px;",
      "  font-weight: 560;",
      "  font-size: 13.5px;",
      "  line-height: 19px;",
      "  color: var(--oc-ns-fg);",
      "}",
      "#oc-rune-native-plugins-list .text-11-regular {",
      "  font-size: 12.2px;",
      "  line-height: 17.5px;",
      "  color: var(--oc-ns-fg-muted);",
      "}",
      "#oc-rune-native-plugins-list .settings-server-dialog-error {",
      "  font-size: 11.5px;",
      "  line-height: 16px;",
      "  color: #ef4444;",
      "  margin-top: 2px;",
      "}",
      "#oc-rune-native-plugins-list .settings-extension-trailing {",
      "  display: flex;",
      "  align-items: center;",
      "  gap: 8px;",
      "  flex-shrink: 0;",
      "}",
      "#oc-rune-native-plugins-list button[data-component='button-v2'], #oc-rune-about-upd-btn {",
      "  appearance: none;",
      "  height: 28px;",
      "  padding: 0 11px;",
      "  border-radius: 6px;",
      "  border: 1px solid var(--oc-ns-btn-border);",
      "  background: var(--oc-ns-btn-bg);",
      "  color: var(--oc-ns-fg);",
      "  font: 520 12.5px/16px Inter, system-ui, -apple-system, sans-serif;",
      "  white-space: nowrap;",
      "  cursor: pointer;",
      "  touch-action: manipulation;",
      "}",
      "#oc-rune-native-plugins-list button[data-variant='ghost-muted'] {",
      "  background: transparent;",
      "  border-color: transparent;",
      "  color: var(--oc-ns-fg-muted);",
      "  padding: 0 8px;",
      "}",
      "#oc-rune-about-upd-btn[data-primary='1'] {",
      "  background: var(--oc-ns-sw-on);",
      "  border-color: var(--oc-ns-sw-on);",
      "  color: #ffffff;",
      "}",
      "#oc-rune-native-plugins-list button:disabled, #oc-rune-about-upd-btn:disabled {",
      "  opacity: 0.6;",
      "  cursor: default;",
      "}",
      /* Exact OpenCode v2.6.1 rounded-rectangle blue switch matching Settings toggles */
      "#oc-rune-native-plugins-list [data-component='switch'] {",
      "  position: relative;",
      "  width: 32px;",
      "  height: 18px;",
      "  display: inline-flex;",
      "  align-items: center;",
      "  touch-action: manipulation;",
      "}",
      "#oc-rune-native-plugins-list [data-slot='switch-input'] {",
      "  position: absolute;",
      "  opacity: 0;",
      "  width: 0;",
      "  height: 0;",
      "}",
      "#oc-rune-native-plugins-list [data-slot='switch-control'] {",
      "  width: 32px;",
      "  height: 18px;",
      "  border-radius: 5px;",
      "  background: var(--oc-ns-sw-off);",
      "  padding: 2px;",
      "  box-sizing: border-box;",
      "  display: flex;",
      "  align-items: center;",
      "}",
      "#oc-rune-native-plugins-list [data-checked] [data-slot='switch-control'] {",
      "  background: var(--oc-ns-sw-on);",
      "  justify-content: flex-end;",
      "}",
      "#oc-rune-native-plugins-list [data-slot='switch-thumb'] {",
      "  width: 14px;",
      "  height: 14px;",
      "  border-radius: 3.5px;",
      "  background: #ffffff;",
      "}",
      "#oc-rune-native-about-updates {",
      "  position: fixed;",
      "  z-index: 3;",
      "  display: flex;",
      "  flex-direction: column;",
      "  gap: 7px;",
      "  box-sizing: border-box;",
      "  color: var(--oc-ns-fg);",
      "  font-family: Inter, system-ui, -apple-system, sans-serif;",
      "  pointer-events: auto;",
      "}",
      "#oc-rune-about-upd-section-title {",
      "  font-size: 12.5px;",
      "  font-weight: 580;",
      "  line-height: 18px;",
      "  color: var(--oc-ns-fg);",
      "  padding: 0 2px;",
      "}",
      "#oc-rune-about-upd-card {",
      "  display: flex;",
      "  align-items: center;",
      "  justify-content: space-between;",
      "  gap: 14px;",
      "  padding: 13px 16px;",
      "  border-radius: 10px;",
      "  border: 1px solid var(--oc-ns-card-border);",
      "  background: var(--oc-ns-card-bg);",
      "}",
      "#oc-rune-about-upd-text {",
      "  display: flex;",
      "  flex-direction: column;",
      "  gap: 2px;",
      "  min-width: 0;",
      "  flex: 1;",
      "}",
      "#oc-rune-about-upd-title {",
      "  font-size: 13.5px;",
      "  font-weight: 560;",
      "  line-height: 19px;",
      "  color: var(--oc-ns-fg);",
      "}",
      "#oc-rune-about-upd-desc {",
      "  font-size: 12.2px;",
      "  line-height: 17px;",
      "  color: var(--oc-ns-fg-muted);",
      "}",
      "#oc-rune-native-about-updates[data-compact='1'] {",
      "  gap: 0;",
      "}",
      "#oc-rune-native-about-updates[data-compact='1'] #oc-rune-about-upd-section-title {",
      "  display: none;",
      "}",
      "#oc-rune-native-about-updates[data-compact='1'] #oc-rune-about-upd-card {",
      "  padding: 8px 11px;",
      "  gap: 10px;",
      "}",
      "#oc-rune-native-about-updates[data-compact='1'] #oc-rune-about-upd-title {",
      "  font-size: 12.5px;",
      "  line-height: 16px;",
      "}",
      "#oc-rune-native-about-updates[data-compact='1'] #oc-rune-about-upd-desc {",
      "  font-size: 11.2px;",
      "  line-height: 15px;",
      "}"
    ].join("\n");
    (document.head || document.documentElement).appendChild(st);
  }

  function isRuneSettingsOpen() {
    try {
      if (!document.querySelector("canvas[data-rune-canvas]")) return false;
      var sp = new URLSearchParams(window.location.search || "");
      return sp.has("settings");
    } catch (e) {
      return false;
    }
  }

  var runeSettingsA11yObs = null;
  var runeSettingsObservedEl = null;
  var runeSettingsResizeBound = false;

  function unmountRuneNativeSettingsPanels() {
    var p = document.getElementById("oc-rune-native-plugins");
    if (p && p.parentNode) p.parentNode.removeChild(p);
    var a = document.getElementById("oc-rune-native-about-updates");
    if (a && a.parentNode) a.parentNode.removeChild(a);
  }

  function disconnectRuneSettingsObserver() {
    if (runeSettingsA11yObs) {
      runeSettingsA11yObs.disconnect();
      runeSettingsA11yObs = null;
      runeSettingsObservedEl = null;
    }
  }

  function ensureRuneSettingsObserver() {
    var a11y = document.querySelector("[data-rune-a11y]");
    if (!a11y) return null;
    if (!runeSettingsResizeBound) {
      runeSettingsResizeBound = true;
      window.addEventListener(
        "resize",
        function () {
          if (isRuneSettingsOpen()) scheduleNativeUiSync();
        },
        { passive: true }
      );
    }
    if (runeSettingsA11yObs && runeSettingsObservedEl === a11y) {
      return a11y;
    }
    disconnectRuneSettingsObserver();
    runeSettingsObservedEl = a11y;
    runeSettingsA11yObs = new MutationObserver(function () {
      if (!isRuneSettingsOpen()) {
        disconnectRuneSettingsObserver();
        unmountRuneNativeSettingsPanels();
        return;
      }
      scheduleNativeUiSync();
    });
    runeSettingsA11yObs.observe(a11y, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["style", "aria-selected", "aria-expanded"]
    });
    return a11y;
  }

  function hasOpenRunePopupOrDialog(a11y) {
    if (!a11y) return false;
    return !!a11y.querySelector(
      '#popup-menu, [role="menu"], [role="listbox"], [role="dialog"], [role="alertdialog"]'
    );
  }

  function mountOrUpdateRunePluginsPanel(settingsSec, tabsEl, forceRebuild) {
    ensureRuneNativeSettingsStyles();
    var panel = document.getElementById("oc-rune-native-plugins");
    if (!panel) {
      panel = document.createElement("div");
      panel.id = "oc-rune-native-plugins";
      panel.setAttribute("data-oc-native-plugins-root", "1");

      var searchWrap = document.createElement("div");
      searchWrap.id = "oc-rune-native-plugins-search-wrap";

      var ns = "http://www.w3.org/2000/svg";
      var sIcon = document.createElementNS(ns, "svg");
      sIcon.id = "oc-rune-native-plugins-search-icon";
      sIcon.setAttribute("viewBox", "0 0 16 16");
      sIcon.setAttribute("fill", "none");
      sIcon.setAttribute("aria-hidden", "true");
      var cir = document.createElementNS(ns, "circle");
      cir.setAttribute("cx", "7");
      cir.setAttribute("cy", "7");
      cir.setAttribute("r", "4.75");
      cir.setAttribute("stroke", "currentColor");
      cir.setAttribute("stroke-width", "1.4");
      var ln = document.createElementNS(ns, "path");
      ln.setAttribute("d", "M10.6 10.6L13.8 13.8");
      ln.setAttribute("stroke", "currentColor");
      ln.setAttribute("stroke-width", "1.4");
      ln.setAttribute("stroke-linecap", "round");
      sIcon.appendChild(cir);
      sIcon.appendChild(ln);

      var search = document.createElement("input");
      search.id = "oc-rune-native-plugins-search";
      search.type = "search";

      searchWrap.appendChild(sIcon);
      searchWrap.appendChild(search);

      var scrollWrap = document.createElement("div");
      scrollWrap.id = "oc-rune-native-plugins-scroll";
      scrollWrap.addEventListener(
        "wheel",
        function (ev) {
          ev.stopPropagation();
        },
        { passive: true }
      );

      var listHost = document.createElement("div");
      listHost.id = "oc-rune-native-plugins-list";
      scrollWrap.appendChild(listHost);

      panel.appendChild(searchWrap);
      panel.appendChild(scrollWrap);
      document.body.appendChild(panel);
      forceRebuild = true;
    }

    var searchEl = document.getElementById("oc-rune-native-plugins-search");
    if (searchEl) {
      var ph = tr("Buscar plugins…", "Search plugins…", "البحث في الإضافات…");
      if (searchEl.placeholder !== ph) searchEl.placeholder = ph;
    }

    var sRect = settingsSec.getBoundingClientRect();
    var tRect = tabsEl.getBoundingClientRect();
    var anchorBottom = tRect.bottom + 36;
    var maxHeaderRight = 0;
    var paras = settingsSec.querySelectorAll("p");
    for (var i = 0; i < paras.length; i++) {
      var pr = paras[i].getBoundingClientRect();
      if (pr.height > 0 && pr.right > maxHeaderRight && pr.right <= sRect.right) {
        maxHeaderRight = pr.right;
      }
      if (pr.top >= tRect.bottom - 2 && pr.top < tRect.bottom + 72 && pr.height > 0) {
        if (pr.bottom > anchorBottom) anchorBottom = pr.bottom;
      }
    }

    var leftPx = Math.round(Math.max(sRect.left + 12, tRect.left));
    var rightEdge = Math.round(maxHeaderRight > leftPx + 240 ? maxHeaderRight : sRect.right - 12);
    var widthPx = Math.max(240, rightEdge - leftPx);
    var topPx = Math.round(Math.max(sRect.top + 8, anchorBottom + 12));
    var heightPx = Math.max(120, Math.round(sRect.bottom - topPx - 10));

    panel.style.display = "flex";
    panel.style.left = leftPx + "px";
    panel.style.top = topPx + "px";
    panel.style.width = widthPx + "px";
    panel.style.height = heightPx + "px";

    renderPluginsCatalogIfMounted(!!forceRebuild);
  }

  function mountOrUpdateRuneAboutCard(settingsSec) {
    ensureRuneNativeSettingsStyles();
    var wrap = document.getElementById("oc-rune-native-about-updates");
    if (!wrap) {
      try {
        if (typeof host.getUpdateStateJson === "function") {
          var initSt = JSON.parse(host.getUpdateStateJson() || '{"type":"idle"}');
          if (initSt && typeof initSt === "object") {
            latestUpdateState = initSt;
            publishRuneWebUpdateProtocol(initSt);
          }
        }
      } catch (e) {}

      wrap = document.createElement("div");
      wrap.id = "oc-rune-native-about-updates";
      wrap.setAttribute("data-oc-about-update", "1");

      var secTitle = document.createElement("div");
      secTitle.id = "oc-rune-about-upd-section-title";

      var card = document.createElement("div");
      card.id = "oc-rune-about-upd-card";

      var textCol = document.createElement("div");
      textCol.id = "oc-rune-about-upd-text";

      var titleEl = document.createElement("div");
      titleEl.id = "oc-rune-about-upd-title";

      var descEl = document.createElement("div");
      descEl.id = "oc-rune-about-upd-desc";

      textCol.appendChild(titleEl);
      textCol.appendChild(descEl);

      var btn = document.createElement("button");
      btn.type = "button";
      btn.id = "oc-rune-about-upd-btn";
      btn.addEventListener("click", function () {
        if (latestUpdateState && latestUpdateState.type === "ready") {
          if (typeof host.applyAppUpdateAuth === "function" && bridgeToken) {
            host.applyAppUpdateAuth(bridgeToken);
          }
        } else {
          latestUpdateState = {
            type: "checking for updates",
            installedVersion: host && host.getAppVersion ? host.getAppVersion() : ""
          };
          updateAboutLinkLabel();
          if (typeof host.checkForAppUpdates === "function") host.checkForAppUpdates(true);
        }
      });

      card.appendChild(textCol);
      card.appendChild(btn);
      wrap.appendChild(secTitle);
      wrap.appendChild(card);
      document.body.appendChild(wrap);
    }

    updateAboutLinkLabel();

    var sRect = settingsSec.getBoundingClientRect();
    var paras = settingsSec.querySelectorAll("p");
    var lowestBottom = sRect.top + 320;
    var centerSum = 0;
    var centerCount = 0;
    for (var i = 0; i < paras.length; i++) {
      var pr = paras[i].getBoundingClientRect();
      if (pr.height > 0 && pr.width > 40) {
        if (pr.bottom > lowestBottom) {
          lowestBottom = pr.bottom;
        }
        centerSum += pr.left + pr.width / 2;
        centerCount++;
      }
    }

    var contentCenterX = centerCount > 0 ? centerSum / centerCount : sRect.left + sRect.width / 2;
    var paneLeft = Math.max(sRect.left, contentCenterX - 420);
    var paneRight = Math.min(window.innerWidth - 12, sRect.right);

    wrap.removeAttribute("data-compact");
    var cardWidth = Math.min(460, Math.max(260, Math.round(paneRight - paneLeft - 24)));
    var leftPx = Math.round(Math.max(sRect.left + 12, Math.min(paneRight - cardWidth - 12, contentCenterX - cardWidth / 2)));

    wrap.style.display = "flex";
    wrap.style.width = cardWidth + "px";
    wrap.style.left = leftPx + "px";

    var measuredH = wrap.offsetHeight || 86;
    var idealTop = Math.round(lowestBottom + 66);

    if (idealTop + measuredH <= sRect.bottom - 10) {
      wrap.style.top = Math.max(Math.round(sRect.top + 12), idealTop) + "px";
    } else {
      // Short landscape viewport where ANOMALY extends past the fold: place compact card in the empty top-right corner of About
      wrap.setAttribute("data-compact", "1");
      var compactW = Math.min(290, Math.max(220, Math.round((paneRight - contentCenterX) + 120)));
      wrap.style.width = compactW + "px";
      wrap.style.left = Math.round(Math.max(sRect.left + 12, paneRight - compactW - 16)) + "px";
      wrap.style.top = Math.round(sRect.top + 14) + "px";
    }
  }

  function syncRuneNativeSettingsPanels(forceRebuild) {
    if (!host || !document.body) return;
    if (!isRuneSettingsOpen()) {
      disconnectRuneSettingsObserver();
      unmountRuneNativeSettingsPanels();
      return;
    }

    var a11y = ensureRuneSettingsObserver();
    if (!a11y) {
      unmountRuneNativeSettingsPanels();
      return;
    }

    if (hasOpenRunePopupOrDialog(a11y)) {
      var pOpen = document.getElementById("oc-rune-native-plugins");
      if (pOpen) pOpen.style.display = "none";
      var aOpen = document.getElementById("oc-rune-native-about-updates");
      if (aOpen) aOpen.style.display = "none";
      return;
    }

    var settingsSec = a11y.querySelector("section#settings") || a11y.querySelector('[id^="settings-page"]');
    if (!settingsSec) {
      unmountRuneNativeSettingsPanels();
      return;
    }

    var extTabs = settingsSec.querySelector("#settings-extensions-tabs");
    var tabBtns = extTabs ? extTabs.querySelectorAll('button[role="tab"]') : null;
    var isPluginsTabActive = !!(
      tabBtns &&
      tabBtns.length >= 2 &&
      tabBtns[1].getAttribute("aria-selected") === "true"
    );

    if (isPluginsTabActive) {
      var oldAbout = document.getElementById("oc-rune-native-about-updates");
      if (oldAbout && oldAbout.parentNode) oldAbout.parentNode.removeChild(oldAbout);
      mountOrUpdateRunePluginsPanel(settingsSec, extTabs, !!forceRebuild);
      return;
    }

    var oldPlugins = document.getElementById("oc-rune-native-plugins");
    if (oldPlugins && oldPlugins.parentNode) oldPlugins.parentNode.removeChild(oldPlugins);

    var isAboutPageActive = !!settingsSec.querySelector('a[href="https://github.com/thdxr"]');
    if (isAboutPageActive) {
      mountOrUpdateRuneAboutCard(settingsSec);
      return;
    }

    var oldAbout2 = document.getElementById("oc-rune-native-about-updates");
    if (oldAbout2 && oldAbout2.parentNode) oldAbout2.parentNode.removeChild(oldAbout2);
  }

  var syncScheduled = false;
  function scheduleNativeUiSync() {
    if (syncScheduled) return;
    syncScheduled = true;
    requestAnimationFrame(function () {
      syncScheduled = false;
      cleanupLegacyFloatingNodes();
      installBidiRtlStyles();
      syncRuneNativeSettingsPanels(false);
    });
  }

  function initOnDomReady() {
    cleanupLegacyFloatingNodes();
    installBidiRtlStyles();
    try {
      if (host && typeof host.getUpdateStateJson === "function") {
        var st0 = JSON.parse(host.getUpdateStateJson() || '{"type":"idle"}');
        if (st0 && typeof st0 === "object") {
          latestUpdateState = st0;
          publishRuneWebUpdateProtocol(st0);
        }
      }
    } catch (e) {}
    if (!checkRootReady()) {
      var readyObs = new MutationObserver(function () {
        if (checkRootReady()) {
          readyObs.disconnect();
          scheduleNativeUiSync();
        }
      });
      readyObs.observe(document.documentElement, { childList: true, subtree: true });
    }
    syncHostTheme();
    scheduleNativeUiSync();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initOnDomReady);
  } else {
    initOnDomReady();
  }

  safetyReadyTimer = setTimeout(signalUiReady, 6000);
})();
