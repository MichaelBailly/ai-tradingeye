# ai-tradingeye

A desktop chart viewer for Kraken cryptocurrency pairs and Alpaca US stocks. Electron hosts a Svelte 5 and Canvas 2D chart with live Candles, Indicators, Drawings, and Drawing Templates.

## Quick start

Install Bun 1.5.0 and use Node 26.15.0 for the Vite and Playwright tools.

```sh
nvm use
bun install --frozen-lockfile
bun run dev
```

Vite hot-reloads renderer edits. When you edit the main process, preload, or a shared dependency in either bundle, Bun rebuilds both bundles and Electron restarts automatically. Vite stays running. Electron provides Node and SQLite at runtime.

## Configure Alpaca for US stocks (optional)

Kraken crypto charts work out of the box without API credentials.

1. Launch the desktop app (`bun run dev` or an installed package).
2. Open **Provider Settings** from the top bar and enter your [Alpaca](https://app.alpaca.markets/) API Key ID and Secret Key.
3. Choose your account environment (**Paper** or **Live**) and data feed (`delayed_sip`, `iex`, or `sip`), then click **Save**.
4. Open the instrument switcher, select **US Stocks**, and search for `AAPL` (e.g. **NASDAQ:AAPL**).

Credentials and provider configuration are stored locally in the desktop SQLite database in plaintext (never in `.env` files). The default `delayed_sip` feed shows consolidated US market data delayed by 15 minutes (**Delayed 15m** during regular trading hours, **Market Closed** outside them).

## Build and verification

- `bun run build` creates an unpacked application under `release/`.
- `bun run build:appimage` creates a Linux AppImage.
- `bun run test:e2e:install chromium` installs the browser for UI tests.
- `bun run test:unit` runs the Bun suite. Append a path such as `./desktop` to focus the run.
- `bun run test:client` runs Svelte component tests in Chromium through Vitest.
- `bun fmt`, `bun run lint`, and `bun run check` format code, lint, and check types respectively.
- `bun run verify` checks formatting, lint, types, unit tests, and component tests.
- `bun run test:e2e` exercises both the static SPA with mocked IPC and Electron with SQLite and local provider fixtures.

## Ticket publishing

Use [`scripts/publish-tickets.mjs`](./scripts/README.md) to publish JSON/YAML ticket manifests as GitHub sub-issues with native dependencies. Start with `--dry-run`; see the script documentation for the manifest format and resumable publishing.

## Documentation

- Desktop setup & toolchain pins: [`docs/desktop-setup.md`](./docs/desktop-setup.md)
- Desktop architecture & module ownership: [`docs/desktop-architecture.md`](./docs/desktop-architecture.md)
- IPC reference: [`docs/specs/electron-ipc-contract.md`](./docs/specs/electron-ipc-contract.md)
- Release verification: [`docs/specs/electron-release-verification.md`](./docs/specs/electron-release-verification.md)
- Domain vocabulary: [`GLOSSARY.md`](./GLOSSARY.md)
- Architecture decisions: [`docs/adr/`](./docs/adr/)
- Agent instructions and repo conventions: [`AGENTS.md`](./AGENTS.md)
- UI & component coding standards: [`CODING_STANDARDS.md`](./CODING_STANDARDS.md)
