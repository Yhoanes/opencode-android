# OpenCode for Android — Architecture Specification (`v2.7.0-r2`)

## 1. Execution Model: Pure Bionic (`Zero PRoot`, `Zero Glibc`)

```mermaid
flowchart LR
    UI["Android WebView (144 Hz)<br/>Native SolidJS HTML/DOM UI"]
    J["Java Host (com.oc.ide)<br/>CoreServerService + EngineBridge"]
    OC["Pure Bionic ARM64 Engine<br/>files/runtime/bin/opencode + opencode-pty<br/>(127.0.0.1:45167)"]
    USR["Bionic Linux Userspace<br/>files/usr/bin (pkg, bash, rg, oc-box, git)"]
    MCP["Native ARM64 MCP Servers<br/>Craft Anything, GitHub, ADB Bridge, Studio"]

    UI <-->|"HTTP + Cookie Auth + SSE/WS"| OC
    UI <-->|"@JavascriptInterface Android"| J
    J -->|"ProcessBuilder + WakeLock"| OC
    OC -->|"opencode-pty v9 / tool execve"| USR
    OC <-->|"stdio JSON-RPC"| MCP
    J -->|"Install + opencode reload"| MCP
```

1. **`targetSdkVersion="28"` & `minSdkVersion="28"`:** Android 10–16+ enforces `W^X` SELinux restrictions on `app_data_file` executables only for apps targeting API >= 29. Keeping `targetSdkVersion="28"` allows direct kernel `execve()` of `/data/user/0/com.oc.ide/files/runtime/bin/opencode` and `/data/user/0/com.oc.ide/files/usr/bin/*` at native hardware speed.
2. **10-Byte Package Identifier (`com.oc.ide` / `com.oc.dev`):** Matches `com.termux` (`10` ASCII bytes) so precompiled Termux Bionic `.deb` packages run natively after `oc-box` / `pkg` in-RAM prefix rewriting without `PRoot`.

---

## 2. Startup, Pairing & Cookie Handshake

1. **`CoreInstaller` + `ManifestVerifier`:** Extracts `assets/runtime` into `files/runtime/`, verifies every file against `assets/runtime/manifest.json` (`SHA-256`), and extracts `assets/web` into `files/web/`.
2. **`EnvInstaller`:** Unpacks `assets/env/bootstrap/bootstrap.tar.gz` into `files/usr/`, overlays `oc-box`, `rg`, `pkg`, and profile scripts, and fixes shebangs/symlinks.
3. **`OnboardingSeeder`:** Writes/merges `$HOME/.config/opencode/service-stable.json` (`hostname`, `port`, `password` while preserving user `remote`, `cors`, `env`, `disabled`), seeds `$HOME/.config/opencode/AGENTS.md`, writes/merges `$HOME/.config/opencode/opencode.json` (`$schema`, `instructions`, `skills.paths` — parsed safely via `JsoncUtil` so comments/trailing commas are accepted and malformed files are never overwritten), and creates the default workspace directory `/storage/emulated/0/Documents/OpenCode/` (it does not write `Documents/OpenCode/AGENTS.md`).
4. **`CoreProcessSupervisor` + `CoreReadyProbe`:** Launches `opencode serve --service --hostname <host> --port 45167`, polls `GET /api/info` with HTTP Basic Auth (`opencode:<csrfToken>`), warms and registers the default workspace (`/storage/emulated/0/Documents/OpenCode`) via `GET /api/location?location[directory]=...`, then calls `POST /api/pair` (`{"name":"OpenCode Android"}`) + `GET /auth/connect/:code` to mint a 30-day `opencode_session_45167` cookie token.
5. **`AppLoader` + `LocalAssetServer`:** Writes `opencode_session_45167` into Android `CookieManager`, loads `http://127.0.0.1:45167/` at 100% native device DPR, intercepts HTML root document responses in `AgyWebViewClient.shouldInterceptRequest()` to inject `<script src="/__oc_android_boot.js"></script>` (seeding the initial `/new-session` chat draft tab on fresh installs and enabling standalone PWA route persistence), and dismisses & destroys the native splash overlay once SolidJS mounts `#root`.

---

## 3. Configuration (`opencode.json`) & Precedence on Android

- **Global config path:** `$HOME/.config/opencode/opencode.json` (`/data/user/0/com.oc.ide/files/.config/opencode/opencode.json` for release; `com.oc.dev` for `--dev`), exported via `OPENCODE_CONFIG_DIR`.
- **Example template:** See [`docs/opencode.example.json`](opencode.example.json). No `opencode.json` is shipped at the repository root so it does not act as a project-local override.
- **Hot-reload:** Because `OPENCODE_FILEWATCHER_DISABLE=1` is set on Android to reduce battery and `inotify` usage, apply manual edits without restarting via `opencode reload` (or `POST /api/location/reload`).
- **OpenCode v2 precedence (lowest → highest):**
  1. Global config: `$HOME/.config/opencode/opencode.json` / `opencode.jsonc`
  2. Explicit file: `OPENCODE_CONFIG` env var
  3. Project-local root: `<project>/opencode.json` / `opencode.jsonc`
  4. Project-local directory: `<project>/.opencode/opencode.json` / `opencode.jsonc`
  5. Optional per-project overlay: `$HOME/.config/opencode/project/<project-id>/`
  6. Inline override: `OPENCODE_CONFIG_CONTENT` env var

---

## 4. Native Extensions (`Plugins` / `MCP` / `Skills`) & Hot-Reload

When a user installs or toggles a plugin inside OpenCode's native **`Settings → Extensions → Plugins`** tab:
1. `EngineBridge.installMarketplacePlugin()` downloads `plugins/<name>/<name>.zip` from `Yhoanes/antigravity-android-plugins`.
2. Unpacks into `$HOME/.config/opencode/plugins-hub/<name>/`, sets `0755` permissions on native ARM64 binaries, and rewrites `/data/user/0/com.agy/files` paths to `/data/user/0/com.oc.ide/files`.
3. Syncs `SKILL.md` directories into `$HOME/.config/opencode/skills/`, `rules/*.md` into `$HOME/.config/opencode/rules/`, and `mcp.servers.<serverName>` + `skills.paths` into `$HOME/.config/opencode/opencode.json` (parsed via `JsoncUtil`).
4. Invokes `POST /api/location/reload` so the running OpenCode v2 server hot-reloads MCP servers and Skills in `<100 ms` over SSE without restarting the server or dropping active terminals.
