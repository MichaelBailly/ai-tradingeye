# Desktop Development Setup & Toolchain Pins

## Pinned Toolchain

- **Node**: `26.15.0` (`.nvmrc`, `package.json#engines.node`) — development tooling and UI test harness only
- **npm**: `11.21.3` (`package.json#packageManager`, `package.json#engines.npm`, `.npmrc` `engine-strict=true`)
- **Rust**: `1.100.1` (`rust-toolchain.toml`, `profile = "minimal"`, components `rustfmt` and `clippy`; crate MSRV `rust-version = "1.100"`)
- **Tauri v2**:
  - Rust `tauri = "=2.12.7"`, `tauri-build = "=2.7.6"`
  - npm `@tauri-apps/cli = "2.12.6"`, `@tauri-apps/api = "2.12.5"`
- **Embedded WebdriverIO E2E**:
  - npm `webdriverio`, `@wdio/cli`, `@wdio/local-runner`, `@wdio/mocha-framework`, `@wdio/spec-reporter` = `9.33.1`
  - npm `@wdio/tauri-service`, `@wdio/tauri-plugin` = `1.5.1`
  - Rust `tauri-plugin-wdio`, `tauri-plugin-wdio-webdriver` = `=1.5.1` (optional, gated behind Cargo feature `e2e`)

### Coordinated Pin Adjustment Note (Stage 1)

The initial candidate pins (`tauri 2.13.1`, `tauri-build 2.8.1`, `@tauri-apps/cli 2.13.1`, `@tauri-apps/api 2.13.0`) failed Cargo dependency resolution against `tauri-plugin-wdio-webdriver 1.5.1`:

- `tauri 2.13.x` depends on `gtk ^0.19` (`gtk-sys 0.19.x`, `links = "gtk-3"`).
- `tauri-plugin-wdio-webdriver 1.5.1` (latest stable release) depends on `gtk ^0.18` (`gtk-sys 0.18.x`, `links = "gtk-3"`).
- Cargo forbids two crates in the same dependency graph from declaring the same native `links = "gtk-3"` attribute.

To keep stable `tauri-plugin-wdio-webdriver 1.5.1` and WebdriverIO 9 without adopting prerelease `2.0.0-next.1` plugins, the Tauri v2 suite is coordinated on the latest `gtk ^0.18` Tauri 2.x release line (`tauri 2.12.7`, `tauri-build 2.7.6`, `@tauri-apps/cli 2.12.6`, `@tauri-apps/api 2.12.5`).

## Build & Runtime Prerequisites

Run `npm run check:prerequisites` to verify your host build environment without modifying system packages.

- **Linux (Ubuntu 22.04+ x86_64)**:
  - **Build libraries**:
    ```bash
    sudo apt-get update && sudo apt-get install -y \
      libwebkit2gtk-4.1-dev build-essential curl wget file \
      libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev pkg-config
    # Optional for headless desktop E2E:
    sudo apt-get install -y xvfb xauth
    ```
  - **Runtime libraries**: End-user systems running the `.deb` or `.AppImage` package require GTK 3 and WebKitGTK 4.1 (`libwebkit2gtk-4.1-0`). For `.AppImage`, FUSE (`libfuse2`) or `--appimage-extract-and-run` is required.
- **Windows (Windows 11 x86_64 target)**:
  - **Build tools**: Visual Studio Build Tools with _Desktop development with C++_, Windows SDK, and Rust target `x86_64-pc-windows-msvc`.
  - **Runtime requirement**: The NSIS `setup.exe` installer uses the Evergreen WebView2 download bootstrapper (`webviewInstallMode.type = "downloadBootstrapper"`). **An active internet connection is required during installation if the Evergreen WebView2 Runtime is not already installed on the target Windows machine.**
- **macOS (14+ target, arm64 & x86_64)**:
  - **Build tools**: Xcode Command Line Tools (`xcode-select --install`).
  - **Runtime requirement**: macOS 14.0+ (`minimumSystemVersion: "14.0"`), architecture-specific `.app` / `.dmg` for Apple Silicon (`arm64`) or Intel (`x86_64`).

## Packaging, Automation Isolation & Compatibility Notes

- **Ordinary builds (`npm run build`)**: Produce unsigned native packages (`deb`, `appimage`, `nsis`, `app`, `dmg`) with `withGlobalTauri: false`, capability `["default"]`, and without the optional Cargo `e2e` feature or `VITE_TAURI_E2E=1`. Ordinary artifacts exclude the entire WDIO/E2E automation surface.
- **Automation provisioning**:
  - Browser UI E2E & Vitest component tests: `npm run test:e2e:install -- --with-deps chromium`
  - Embedded desktop E2E: Uses locked `@wdio/*` npm devDependencies and builds a dedicated `--debug --no-bundle --features e2e --config src-tauri/tauri.e2e.conf.json` binary (`npm run test:e2e:desktop`). No external WebDriver binary is required; headless Linux requires `xvfb` and `xauth`.
- **Hosted CI does not prove older OS baselines**: GitHub Actions native lanes (`ubuntu-22.04`, `windows-2022`, `macos-15`, `macos-15-intel`) build ordinary packages and execute embedded-WDIO smoke suites, but hosted CI alone does **not** prove compatibility on older or different product baselines (for example, `macos-15` does not prove macOS 14, and `windows-2022` does not prove Windows 11). See [`docs/specs/desktop-release-verification.md`](./specs/desktop-release-verification.md) for the recorded verification matrix.
- **Out of scope**: Code signing and notarization, auto-updater, automated release publishing, offline Windows/MSI installers, Linux/Windows ARM64 packages, and universal macOS binaries remain out of scope.

## Worktree Bootstrap

- **Cross-platform (including Windows without Bash)**: `node scripts/worktree-setup.mjs` (or `npm run worktree:setup`)
- **Bash / T3 Code entry point**: `bash scripts/worktree-setup.sh`

Each worktree gets independent `node_modules`, `.svelte-kit`, Cargo outputs, and test storage. No `.env` files or server credentials are copied automatically.
