# Tauri v2 Testing, E2E Automation, and Cross-Platform Bundling

Research notes for Wayfinder ticket [#108](https://github.com/MichaelBailly/ai-tradingeye/issues/108) (parent map [#105](https://github.com/MichaelBailly/ai-tradingeye/issues/105)), grounded in `ai-tradingeye`'s current verification setup (`package.json`, `vite.config.ts`, `playwright.config.ts`).

---

## Current `ai-tradingeye` Verification Baseline

Today, `ai-tradingeye` verifies the SvelteKit + Svelte 5 + TypeScript + SQLite codebase with three layers:

- **`npm run verify`**: `npm run lint` (`prettier --check . && eslint --cache .`) → `npm run check` (`svelte-kit sync && svelte-check`) → `npm run test:unit -- --run` (`package.json`).
- **Vitest two-project split** (`vite.config.ts`):
  - `client`: Vitest browser mode (`@vitest/browser-playwright` with headless Chromium) running `src/**/*.svelte.{test,spec}.{js,ts}` (excluding `src/lib/server/**`), with `expect.requireAssertions: true`.
  - `server`: Node environment running `src/**/*.{test,spec}.{js,ts}` (excluding `*.svelte.{test,spec}.*`).
- **Playwright E2E** (`playwright.config.ts`): runs `**/*.e2e.{ts,js}` against `npm run build && npm run preview -- --host 127.0.0.1 --port <port> --strictPort` with `DATABASE_URL=:memory:` in headless Chromium.

Porting to Tauri v2 adds a Rust backend (`src-tauri/`) and replaces the SvelteKit Node server with a static SPA (`adapter-static`) communicating over Tauri IPC (`invoke`, `Channel`, and events). Below is how Tauri v2's officially supported testing and bundling primitives map onto this architecture.

---

## 1. Unit & Integration Testing in Tauri v2

Tauri v2 separates automated unit/integration testing into two fast, headless tracks: Rust backend tests using `cargo test` with Tauri's `MockRuntime`, and frontend tests using `@tauri-apps/api/mocks` in Vitest. ([Tauri v2 Tests Overview](https://v2.tauri.app/develop/tests/), [Tauri v2 Mocking APIs](https://v2.tauri.app/develop/tests/mocking/))

### 1.1 Rust Backend Testing (`cargo test` & `tauri::test` Mock Runtime)

Tauri ships a headless `MockRuntime` in `tauri::test` so Rust backend logic, managed state, plugins, and `#[tauri::command]` IPC handlers can be tested with `cargo test` without spawning a native OS webview (WebKitGTK / WKWebView / WebView2). ([`tauri::test` docs.rs](https://docs.rs/tauri/latest/tauri/test/index.html), [Tauri v2 Tests Overview](https://v2.tauri.app/develop/tests/))

- **Cargo feature gate**: Enable the `test` feature on `tauri` (typically under `[dev-dependencies]` or an opt-in feature so production binaries do not carry test helpers):
  ```toml
  [dev-dependencies]
  tauri = { version = "2", features = ["test"] }
  ```
  ([`tauri::test` docs.rs](https://docs.rs/tauri/latest/tauri/test/index.html))
- **Core `tauri::test` primitives**:
  - `tauri::test::MockRuntime`: in-memory `tauri::Runtime` implementation with no native windowing or webview dependency.
  - `tauri::test::mock_builder()`: returns `tauri::Builder<MockRuntime>` so a shared `create_app<R: tauri::Runtime>(builder: tauri::Builder<R>)` helper can construct either the real app or a test app.
  - `tauri::test::mock_app()` / `tauri::test::mock_context(tauri::test::noop_assets())`: builds a `tauri::App<MockRuntime>` without requiring compiled frontend assets (`dist/`).
  - `tauri::test::get_ipc_response(&webview, InvokeRequest { ..., invoke_key: tauri::test::INVOKE_KEY.to_string() })` and `tauri::test::assert_ipc_response(...)`: exercise the full command dispatcher, argument deserialization, managed state extraction, and return serialization. ([`tauri::test` docs.rs](https://docs.rs/tauri/latest/tauri/test/index.html))
- **Practical layering for `ai-tradingeye`**:
  1. **Pure Rust unit tests (`cargo test`)**: Test Kraken/Alpaca REST & WebSocket parsers, candle aggregation, SQLite repositories (using in-memory SQLite `:memory:`), and indicator/session logic directly as plain Rust modules with zero Tauri dependency.
  2. **Command/IPC integration tests (`tauri::test::MockRuntime`)**: Keep `#[tauri::command]` functions thin and test command wiring, managed state, and serialization via `mock_builder()` + `get_ipc_response` / `assert_ipc_response`.

### 1.2 Frontend Testing with `@tauri-apps/api/mocks` in Vitest

Importing `@tauri-apps/api/*` in a non-Tauri browser or Node test runner fails unless `window.__TAURI_INTERNALS__` is populated. Tauri v2 provides `@tauri-apps/api/mocks` specifically for this. ([Tauri v2 Mocking APIs](https://v2.tauri.app/develop/tests/mocking/), [`@tauri-apps/api/mocks` API Reference](https://v2.tauri.app/reference/javascript/api/namespacemocks/), [`packages/api/src/mocks.ts`](https://github.com/tauri-apps/tauri/blob/dev/packages/api/src/mocks.ts))

#### Core Mock Helpers

| Helper | Purpose | Notes from primary source |
| --- | --- | --- |
| `mockIPC(cb, options?)` | Intercepts `invoke(cmd, args)` and installs `transformCallback`, `unregisterCallback`, `runCallback`, `callbacks` on `window.__TAURI_INTERNALS__`. | Accepts `{ shouldMockEvents?: boolean }` (since `@tauri-apps/api` v2.7.0) to mock `plugin:event\|listen`, `plugin:event\|emit`, and `plugin:event\|unlisten`. **`emitTo` is not supported** by the built-in mock. ([`mocks.ts`](https://github.com/tauri-apps/tauri/blob/dev/packages/api/src/mocks.ts)) |
| `mockWindows(current, ...additional)` | Sets `window.__TAURI_INTERNALS__.metadata` (`currentWindow`, `currentWebview`) so `@tauri-apps/api/window` calls know the active window label. | Must be called *before* using `@tauri-apps/api/window`. Individual window properties (e.g., size) are still mocked via `mockIPC`. ([`mocks.ts`](https://github.com/tauri-apps/tauri/blob/dev/packages/api/src/mocks.ts)) |
| `mockConvertFileSrc(osName)` | Mocks `convertFileSrc` for `'linux'`, `'macos'`, or `'windows'` asset URL shapes. | Returns `http://<protocol>.localhost/<path>` on Windows and `<protocol>://localhost/<path>` elsewhere. ([`mocks.ts`](https://github.com/tauri-apps/tauri/blob/dev/packages/api/src/mocks.ts)) |
| `clearMocks()` | Deletes all mocked properties from `window.__TAURI_INTERNALS__` and `window.__TAURI_EVENT_PLUGIN_INTERNALS__`. | Call in `afterEach(() => clearMocks())` whenever tests share a `window` object. ([`mocks.ts`](https://github.com/tauri-apps/tauri/blob/dev/packages/api/src/mocks.ts)) |

#### Vitest Browser Mode vs. Node/jsdom Compatibility

- `mockIPC` registers callbacks using `window.crypto.getRandomValues(new Uint32Array(1))[0]`. ([`mocks.ts`](https://github.com/tauri-apps/tauri/blob/dev/packages/api/src/mocks.ts))
- In **Node / jsdom** environments, `window.crypto` may need to be polyfilled (e.g., via `node:crypto` `randomFillSync`), as documented in Tauri's mocking guide. ([Tauri v2 Mocking APIs](https://v2.tauri.app/develop/tests/mocking/))
- In `ai-tradingeye`'s existing **Vitest `client` project** (`@vitest/browser-playwright` with headless Chromium in `vite.config.ts`), both `window` and `window.crypto` exist natively—so `@tauri-apps/api/mocks` works directly in Svelte 5 component and store tests without jsdom polyfills.

#### Mocking Events (`listen` / `emit`) and Streaming `Channel<T>`

- **Events**: Pass `{ shouldMockEvents: true }` to `mockIPC` (available since `@tauri-apps/api` v2.7.0). Tests can then call `emit('event-name', payload)` to trigger `listen('event-name', handler)` subscribers inside Svelte 5 `$effect` blocks. Because `shouldMockEvents` intercepts all `plugin:event|*` invokes (and does not support `emitTo`), any custom `emitTo` usage must be handled in the `mockIPC` callback itself. ([`mocks.ts`](https://github.com/tauri-apps/tauri/blob/dev/packages/api/src/mocks.ts))
- **Streaming `Channel<T>`** (e.g., live market data candle/tick streams from Rust):
  - In `@tauri-apps/api/core`, `new Channel(onmessage)` immediately calls `transformCallback(...)` in its constructor to register an ordered message dispatcher (`{ message, index }` / `{ end: true, index }`). ([Tauri v2 Calling Rust](https://v2.tauri.app/develop/calling-rust/), [`packages/api/src/core.ts`](https://github.com/tauri-apps/tauri/blob/dev/packages/api/src/core.ts))
  - Therefore, **`mockIPC(...)` must be called before `new Channel(...)` is instantiated** (otherwise `transformCallback` is undefined).
  - Because `mockIPC` invokes `cb(cmd, args)` directly in JS without JSON serialization, `args` contains the live `Channel<T>` instance. Tests can push mocked stream frames either by calling `args.onEvent.onmessage(frame)` directly, or—when testing ordered delivery and cleanup—by invoking `window.__TAURI_INTERNALS__.runCallback(channel.id, { message: frame, index })` followed by `{ end: true, index }`. ([`mocks.ts`](https://github.com/tauri-apps/tauri/blob/dev/packages/api/src/mocks.ts), [`core.ts`](https://github.com/tauri-apps/tauri/blob/dev/packages/api/src/core.ts))

---

## 2. End-to-End Testing Across Linux, macOS, and Windows

Tauri v2 officially documents WebDriver-based E2E testing and highlights a major OS-specific constraint on macOS. ([Tauri v2 WebDriver](https://v2.tauri.app/develop/tests/webdriver/), [Tauri v2 WebdriverIO](https://v2.tauri.app/develop/tests/webdriver/example/webdriverio/), [Tauri v2 Selenium](https://v2.tauri.app/develop/tests/webdriver/example/selenium/), [Tauri v2 WebDriver CI](https://v2.tauri.app/develop/tests/webdriver/ci/))

### 2.1 Official Tauri v2 WebDriver Approaches & the macOS Limitation

| Approach | Supported OSes | Mechanism | Trade-offs |
| --- | --- | --- | --- |
| **`tauri-driver` + WebdriverIO or Selenium** | **Linux, Windows only** (NOT macOS) | `tauri-driver` bridges W3C WebDriver commands to the OS native webview driver: `WebKitWebDriver` (`webkit2gtk-driver`) on Linux and `msedgedriver` on Windows. ([Tauri v2 WebDriver](https://v2.tauri.app/develop/tests/webdriver/)) | **Official macOS limitation**: Apple does not provide a native WebDriver server for `WKWebView`, so `tauri-driver` cannot drive Tauri apps on macOS. ([Tauri v2 WebDriver](https://v2.tauri.app/develop/tests/webdriver/)) |
| **WebdriverIO + `@wdio/tauri-service` (embedded provider)** | **Linux, macOS, Windows** | Recommended by Tauri v2's WebdriverIO guide. By default uses an embedded in-app WebDriver server via the Rust plugin `tauri-plugin-wdio-webdriver` (compiled into debug/test builds), requiring no external OS WebDriver binary and unlocking macOS E2E. Also exposes `browser.tauri.execute()` and IPC mocking. ([Tauri v2 WebdriverIO](https://v2.tauri.app/develop/tests/webdriver/example/webdriverio/)) | Adds a Rust test/debug plugin (`tauri-plugin-wdio-webdriver`) and a second E2E runner (WebdriverIO) alongside Playwright if Playwright is kept. |
| **Playwright against Vite static SPA + mocked IPC** | **Linux, macOS, Windows** (Chromium) | Runs `ai-tradingeye`'s existing `playwright.config.ts` (`vite build` + `vite preview`) with a Playwright `page.addInitScript(...)` or test transport stubbing `window.__TAURI_INTERNALS__` / app IPC adapter. | Zero Rust build time; fast, deterministic, works identically on all OSes and CI; reuses existing `*.e2e.ts` tests. **Does not exercise the real Rust binary, SQLite, or native WebKitGTK/WKWebView/WebView2 rendering.** |
| **Hybrid (Playwright SPA E2E + targeted WebDriver desktop smoke suite)** | **All OSes** (SPA on all; desktop smoke on Linux/Windows via `tauri-driver`, or all 3 via `@wdio/tauri-service`) | Keeps full UI/canvas/interaction E2E coverage in Playwright against the SPA with mocked IPC, and runs a small real-binary WebDriver smoke suite verifying app boot, SQLite persistence, and real Rust IPC commands. | Best speed-to-confidence ratio: avoids slow full-Rust rebuilds for every UI spec while still testing the compiled desktop binary end-to-end. |

### 2.2 Linux Headless CI Requirements (`xvfb`)

On headless Linux CI runners (e.g., GitHub Actions `ubuntu-latest`), WebKitGTK and `WebKitWebDriver` require an X11 display server to spawn the Tauri window. ([Tauri v2 WebDriver CI](https://v2.tauri.app/develop/tests/webdriver/ci/))

- **Required Linux packages for `tauri-driver` CI**: `libwebkit2gtk-4.1-dev`, `webkit2gtk-driver` (provides `WebKitWebDriver`), and `xvfb` (plus standard Tauri Linux build deps). ([Tauri v2 WebDriver CI](https://v2.tauri.app/develop/tests/webdriver/ci/))
- **Execution wrapper**: Run the test suite under `xvfb-run` (e.g., `xvfb-run --auto-servernum ...` or `xvfb-run` action) so the Linux webview has a virtual framebuffer. ([Tauri v2 WebDriver CI](https://v2.tauri.app/develop/tests/webdriver/ci/))
- **Windows CI**: Match `msedgedriver` to the installed Edge/WebView2 version (Tauri's CI guide uses `msedgedriver-tool`). ([Tauri v2 WebDriver CI](https://v2.tauri.app/develop/tests/webdriver/ci/))

---

## 3. Cross-Platform Local Bundling (`tauri build`)

Tauri v2 builds platform-native installers via `tauri build` (or `tauri bundle` for packaging an already-compiled binary), configured under `bundle` in `tauri.conf.json`. ([Tauri v2 Distribute](https://v2.tauri.app/distribute/), [`bundle` Config Reference](https://v2.tauri.app/reference/config/#bundleconfig))

### 3.1 Bundle Targets Configuration

By default, `bundle.targets` is `"all"`, which builds all supported desktop formats for the current host OS. It can be restricted in `tauri.conf.json` or overridden per invocation via `--bundles`: ([`bundle` Config Reference](https://v2.tauri.app/reference/config/#bundleconfig), [Tauri v2 DMG](https://v2.tauri.app/distribute/dmg/))

```json
{
  "bundle": {
    "active": true,
    "targets": "all"
  }
}
```

CLI override example:
```bash
npm run tauri build -- --bundles deb,appimage
```

#### Desktop Target Formats by OS

| OS | Target string(s) | Output artifact | Key platform details |
| --- | --- | --- | --- |
| **Linux** | `"deb"` | `.deb` | Debian/Ubuntu package; supports `amd64`, `arm64`, `armhf`. ([Tauri v2 Debian](https://v2.tauri.app/distribute/debian/)) |
| **Linux** | `"appimage"` | `.AppImage` | Portable single-file bundle. **glibc caveat**: build on an older LTS base (e.g., Ubuntu 22.04 or Debian 12) so the bundled binary remains compatible with older Linux distros. ([Tauri v2 AppImage](https://v2.tauri.app/distribute/appimage/)) |
| **Linux** | `"rpm"` | `.rpm` | Fedora / RHEL / openSUSE package. ([Tauri v2 RPM](https://v2.tauri.app/distribute/rpm/)) |
| **Linux** | `"pacman"` | `.tar.gz` / `PKGBUILD` | Arch Linux package format (also included in `"all"` on Arch). ([`bundle` Config Reference](https://v2.tauri.app/reference/config/#bundleconfig)) |
| **macOS** | `"app"` | `.app` | macOS application bundle; supports `--target universal-apple-darwin` (Intel `x86_64` + Apple Silicon `aarch64`) for universal builds and Mac App Store. ([Tauri v2 macOS App Bundle](https://v2.tauri.app/distribute/macos-application-bundle/)) |
| **macOS** | `"dmg"` | `.dmg` | Disk image for direct distribution outside the App Store; customizable via `bundle.macOS.dmg`. Distribution to other users requires Apple Developer ID signing and notarization. ([Tauri v2 DMG](https://v2.tauri.app/distribute/dmg/)) |
| **Windows** | `"msi"` | `.msi` | Built via WiX Toolset v3; **can only be built natively on Windows**. ([Tauri v2 Windows Installer](https://v2.tauri.app/distribute/windows-installer/)) |
| **Windows** | `"nsis"` | `-setup.exe` | Built via NSIS; supports per-user or per-machine install modes and WebView2 embed/bootstrapper configuration. ([Tauri v2 Windows Installer](https://v2.tauri.app/distribute/windows-installer/)) |

### 3.2 OS Build Prerequisites

All platforms require **Node.js** and **Rust** (`rustup` / `cargo`). Platform-specific prerequisites from Tauri v2's official guide: ([Tauri v2 Prerequisites](https://v2.tauri.app/start/prerequisites/))

- **Linux** (WebKitGTK 4.1):
  - **Debian / Ubuntu**: `libwebkit2gtk-4.1-dev`, `build-essential`, `curl`, `wget`, `file`, `libxdo-dev`, `libssl-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`.
  - **Fedora**: `webkit2gtk4.1-devel`, `openssl-devel`, `curl`, `wget`, `file`, `libappindicator-gtk3-devel`, `librsvg2-devel`, `libxdo-devel`, plus `dnf group install "c-development"`.
  - **Arch**: `webkit2gtk-4.1`, `base-devel`, `curl`, `wget`, `file`, `openssl`, `appmenu-gtk-module`, `libappindicator-gtk3`, `librsvg`, `xdotool`.
- **macOS** (`WKWebView` is built into macOS):
  - **Xcode Command Line Tools**: `xcode-select --install` (full Xcode is only required for iOS targets or App Store workflows).
- **Windows** (`WebView2` + MSVC):
  - **Microsoft C++ Build Tools** (Visual Studio Build Tools with the *"Desktop development with C++"* workload: MSVC v14x build tools + Windows 10/11 SDK) and Rust `stable-msvc` toolchain.
  - **Microsoft Edge WebView2**: pre-installed on Windows 11 and modern Windows 10; otherwise install via the Evergreen Bootstrapper.

### 3.3 Cross-Compilation Limitations

Because Tauri links against native OS webview and UI libraries (`WebKitGTK`, `WKWebView`, `WebView2`) and platform-specific packagers, **full cross-OS compilation from a single developer machine is not generally supported**: ([Tauri v2 Distribute](https://v2.tauri.app/distribute/), [Tauri v2 Windows Installer](https://v2.tauri.app/distribute/windows-installer/))

- **Native OS builds are the standard path**: Build Linux bundles on Linux (or a Linux container), macOS `.app`/`.dmg` on macOS, and Windows `.msi`/`.nsis` on Windows—locally on the matching OS or via a CI matrix (e.g., GitHub Actions with `ubuntu-latest`, `macos-latest`, `windows-latest` using `tauri-apps/tauri-action`).
- **Narrow cross-compilation exception (Windows NSIS from Linux/macOS)**: Tauri v2 documents cross-compiling Windows **NSIS** (`-setup.exe`) installers from Linux or macOS using `cargo-xwin` (`npm run tauri build -- --runner cargo-xwin --target x86_64-pc-windows-msvc`) with `nsis` installed locally (e.g., `apt install nsis`). **WiX `.msi` installers cannot be cross-compiled** and still require Windows, and code signing requires external tooling. ([Tauri v2 Windows Installer](https://v2.tauri.app/distribute/windows-installer/))
- **macOS architecture cross-compilation (same OS)**: On macOS, a single Apple Silicon or Intel host can build `universal-apple-darwin` binaries once both Rust targets (`aarch64-apple-darwin`, `x86_64-apple-darwin`) are installed via `rustup target add`. ([Tauri v2 macOS App Bundle](https://v2.tauri.app/distribute/macos-application-bundle/))

---

## Summary & Implications for Decision #113

1. **Unit & component verification**: Keep `npm run verify` fast by running `cargo test` (pure Rust + `tauri::test::MockRuntime`) alongside existing Vitest tests; `ai-tradingeye`'s existing Vitest browser mode (`@vitest/browser-playwright` + Chromium) natively supports `@tauri-apps/api/mocks` (`mockIPC`, `mockWindows`, `clearMocks`, `{ shouldMockEvents: true }`, and `Channel<T>` mocking) without jsdom `window.crypto` polyfills.
2. **E2E strategy**: A **hybrid** strategy fits best—keep fast Playwright E2E tests against the Vite static SPA with mocked IPC for broad UI/canvas coverage on all OSes, and add a focused real-binary WebDriver smoke suite (either `tauri-driver` on Linux+`xvfb` and Windows, or `@wdio/tauri-service` with `tauri-plugin-wdio-webdriver` if macOS real-binary E2E is required).
3. **Bundling**: Configure `bundle.targets` per OS (`.deb`/`.AppImage`/`.rpm` on Linux, `.dmg`/`.app` on macOS, `.nsis`/`.msi` on Windows) and plan for **native OS builds** (local host or GitHub Actions matrix) rather than cross-compiling from one OS.

---

## Primary Sources

- [Tauri v2 — Tests Overview](https://v2.tauri.app/develop/tests/)
- [Tauri v2 — Mock Tauri APIs](https://v2.tauri.app/develop/tests/mocking/)
- [Tauri v2 — `@tauri-apps/api/mocks` Reference](https://v2.tauri.app/reference/javascript/api/namespacemocks/)
- [Tauri v2 — `packages/api/src/mocks.ts` (source)](https://github.com/tauri-apps/tauri/blob/dev/packages/api/src/mocks.ts)
- [Tauri v2 — Calling Rust from the Frontend (`Channel`)](https://v2.tauri.app/develop/calling-rust/)
- [Tauri v2 — `tauri::test` Rust API (`docs.rs`)](https://docs.rs/tauri/latest/tauri/test/index.html)
- [Tauri v2 — WebDriver Testing](https://v2.tauri.app/develop/tests/webdriver/)
- [Tauri v2 — WebdriverIO Example (`@wdio/tauri-service`)](https://v2.tauri.app/develop/tests/webdriver/example/webdriverio/)
- [Tauri v2 — Selenium Example](https://v2.tauri.app/develop/tests/webdriver/example/selenium/)
- [Tauri v2 — WebDriver Continuous Integration (`xvfb`, `msedgedriver`)](https://v2.tauri.app/develop/tests/webdriver/ci/)
- [Tauri v2 — Prerequisites](https://v2.tauri.app/start/prerequisites/)
- [Tauri v2 — Distribute Overview](https://v2.tauri.app/distribute/)
- [Tauri v2 — `bundle` Configuration Reference](https://v2.tauri.app/reference/config/#bundleconfig)
- [Tauri v2 — AppImage](https://v2.tauri.app/distribute/appimage/)
- [Tauri v2 — Debian (`.deb`)](https://v2.tauri.app/distribute/debian/)
- [Tauri v2 — RPM (`.rpm`)](https://v2.tauri.app/distribute/rpm/)
- [Tauri v2 — macOS Application Bundle (`.app` / universal)](https://v2.tauri.app/distribute/macos-application-bundle/)
- [Tauri v2 — macOS DMG (`.dmg`)](https://v2.tauri.app/distribute/dmg/)
- [Tauri v2 — Windows Installer (`.msi` / `.nsis` / `cargo-xwin`)](https://v2.tauri.app/distribute/windows-installer/)
