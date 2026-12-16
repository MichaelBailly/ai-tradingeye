# ai-tradingeye

A desktop single-chart price viewer for cryptocurrencies and US stocks built with **Tauri v2**, a **Rust** backend (`rusqlite` SQLite persistence, Tokio async market-data hubs), and a **SvelteKit + Svelte 5 + TypeScript + Tailwind CSS v4** static SPA frontend with a custom Canvas 2D renderer. It displays OHLCV candles from Kraken and optionally Alpaca across multiple timeframes with real-time updates, indicators (Bollinger Bands, RSI), interactive drawings and drawing templates, and chart appearance customization.

## Prerequisites

- **Node.js & npm**: Versions pinned in `.nvmrc` (`26.15.0`) and `package.json#packageManager` (`npm@11.21.3`; `.npmrc` sets `engine-strict=true`).
- **Rust**: Version pinned in `rust-toolchain.toml` (`1.100.1`, components `rustfmt` and `clippy`).
- **Native Tauri v2 OS libraries**: See [`docs/desktop-setup.md`](./docs/desktop-setup.md) for Linux, Windows, and macOS build and runtime prerequisites.

```sh
nvm use
npm run check:prerequisites
```

## Setup

Install locked frontend/tooling dependencies:

```sh
npm ci
```

> **Git worktrees**: Run `npm run worktree:setup` (cross-platform Node, no Bash required on Windows) or `bash scripts/worktree-setup.sh` to provision the pinned Rust toolchain (via `rustup` when installed), verify native prerequisites, install `node_modules`, and run `svelte-kit sync`. No `.env` files are copied or used.

## Configure Alpaca for US stocks (optional)

Kraken crypto charts work out of the box without API credentials.

1. Launch the desktop app (`npm run dev` or an installed package).
2. Open **Provider Settings** from the top bar and enter your [Alpaca](https://app.alpaca.markets/) API Key ID and Secret Key.
3. Choose your account environment (**Paper** or **Live**) and data feed (`delayed_sip`, `iex`, or `sip`), then click **Save**.
4. Open the instrument switcher, select **US Stocks**, and search for `AAPL` (e.g. **NASDAQ:AAPL**).

Credentials and provider configuration are stored locally in the desktop SQLite database managed by Rust (never in `.env` files). The default `delayed_sip` feed shows consolidated US market data delayed by 15 minutes (**Delayed 15m** during regular trading hours, **Market Closed** outside them).

## Development & Packaging

Run the desktop app in development mode (starts Vite frontend dev server on port 1420 + Tauri Rust shell):

```sh
npm run dev
```

Build the ordinary unsigned desktop application and native host installers (excludes all E2E/WDIO automation hooks):

```sh
npm run build
```

Target specific bundle formats (for example `.deb` on Linux):

```sh
npm run build -- --bundles deb
```

Frontend-only hooks (used by Tauri `beforeDevCommand` / `beforeBuildCommand` without recursion):

```sh
npm run dev:frontend
npm run build:frontend
```

## Runtime Prerequisites & Out-of-Scope Boundaries

- **Linux (Ubuntu 22.04+ x86_64)**: `.deb` and `.AppImage` packages target Ubuntu 22.04 compatibility with WebKitGTK 4.1 (`libwebkit2gtk-4.1-0`).
- **Windows (Windows 11 x86_64)**: NSIS `setup.exe` uses the Evergreen WebView2 download bootstrapper. **An internet connection is required during installation if the Evergreen WebView2 Runtime is not already installed on the machine.**
- **macOS (14+ arm64 & x86_64)**: Architecture-specific `.app` and `.dmg` packages (`minimumSystemVersion: 14.0`).
- **Hosted CI vs. OS baselines**: Hosted CI runners (`ubuntu-22.04`, `windows-2022`, `macos-15`, `macos-15-intel`) build and smoke-test native packages, but hosted CI alone does **not** prove compatibility on older OS baselines (such as macOS 14 or Windows 11). See [`docs/specs/desktop-release-verification.md`](./docs/specs/desktop-release-verification.md) for manual install/launch verification status.
- **Out of scope**: Code signing/notarization, auto-updater, automated release publishing, offline Windows/MSI installers, Linux/Windows ARM64 packages, and universal macOS binaries remain out of scope.

## Testing & Verification

Install Chromium once for Playwright UI E2E and Vitest browser component tests:

```sh
npm run test:e2e:install -- --with-deps chromium
```

> Embedded desktop E2E uses locked `@wdio/*` devDependencies and the optional Rust `e2e` Cargo feature (no external WebDriver binary needed; headless Linux requires `xvfb` and `xauth`).

Run full frontend + Rust verification (Prettier, ESLint, `svelte-check`, Vitest unit & client suites, `cargo fmt --check`, `cargo clippy -D warnings`, and `cargo test`):

```sh
npm run verify
```

Run targeted suites:

```sh
# Node unit tests (renamed from server)
npm run test:unit -- --run --project unit src/lib/...

# Browser/component tests (Chromium via Playwright)
npm run test:unit -- --run --project client src/lib/components/...

# Rust backend tests
npm run test:rust
```

Run end-to-end suites:

```sh
# Aggregate E2E (runs both UI and desktop suites; fails if either fails)
npm run test:e2e

# Focused mocked-IPC Playwright UI suite against static SPA (set PLAYWRIGHT_PORT for parallel worktrees)
PLAYWRIGHT_PORT=4180 npm run test:e2e:ui

# Focused native desktop embedded-WDIO suite (real Rust IPC + SQLite + local fake providers)
npm run test:e2e:desktop
```

Format code:

```sh
npm run format
```

## Ticket publishing

Use [`scripts/publish-tickets.mjs`](./scripts/README.md) to publish JSON/YAML ticket manifests as GitHub sub-issues with native dependencies. Start with `--dry-run`; see the script documentation for the manifest format and resumable publishing.

## Documentation

- Desktop setup & toolchain pins: [`docs/desktop-setup.md`](./docs/desktop-setup.md)
- Release & install verification log: [`docs/specs/desktop-release-verification.md`](./docs/specs/desktop-release-verification.md)
- Desktop port specification & IPC contract: [`docs/specs/tauri-port.md`](./docs/specs/tauri-port.md), [`docs/specs/tauri-ipc-contract.md`](./docs/specs/tauri-ipc-contract.md)
- Domain vocabulary: [`GLOSSARY.md`](./GLOSSARY.md)
- Architecture decisions: [`docs/adr/`](./docs/adr/)
- Agent instructions and repo conventions: [`AGENTS.md`](./AGENTS.md)
