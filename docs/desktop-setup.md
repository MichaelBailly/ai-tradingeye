# Desktop Development Setup & Toolchain Pins

## Pinned Toolchain

- **Node**: `26.15.0` (`.nvmrc`, `package.json#engines.node`)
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

## Native Prerequisites

Run `npm run check:prerequisites` to verify your host environment without modifying system packages.

- **Linux (Ubuntu 22.04+ x86_64)**:
  ```bash
  sudo apt-get update && sudo apt-get install -y \
    libwebkit2gtk-4.1-dev build-essential curl wget file \
    libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev pkg-config
  # Optional for headless desktop E2E:
  sudo apt-get install -y xvfb xauth
  ```
- **Windows (x86_64, Windows 11 target)**:
  - Visual Studio Build Tools with _Desktop development with C++_ and Windows SDK
  - Rust target `x86_64-pc-windows-msvc`
  - Evergreen WebView2 runtime (installer uses standard download bootstrapper)
- **macOS (14+ target, arm64 & x86_64)**:
  - Xcode Command Line Tools (`xcode-select --install`)

## Worktree Bootstrap

- **Cross-platform (including Windows without Bash)**: `node scripts/worktree-setup.mjs` (or `npm run worktree:setup`)
- **Bash / T3 Code entry point**: `bash scripts/worktree-setup.sh`

Each worktree gets independent `node_modules`, `.svelte-kit`, Cargo outputs, and test storage. No `.env` files or server credentials are copied automatically.
