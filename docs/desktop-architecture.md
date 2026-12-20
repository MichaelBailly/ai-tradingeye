# Electron desktop architecture

Electron runs the static SvelteKit SPA in a sandboxed Chromium renderer. Svelte 5 and Canvas 2D own chart presentation and interaction. Bun manages dependencies and development checks and bundles TypeScript; Electron supplies the production Node runtime, including `node:sqlite`. There is no separate application server.

## Process and module ownership

| Boundary                 | Source                                                 | Responsibility                                                                                    |
| ------------------------ | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| Main entry and shell     | `desktop/main.ts`, `desktop/shell.ts`                  | Window, local protocol, trusted IPC forwarding, close guard and service lifetime                  |
| Desktop Backend          | `desktop/backend.ts`                                   | Typed command dispatch, injected storage/network/frame sink, write draining and service lifecycle |
| Persistence              | `desktop/database.ts`                                  | Single synchronous SQLite connection, ordered migrations, local transactions                      |
| Settings                 | `desktop/settings.ts`                                  | Versioned JSON preferences, validation, atomic replacement, SQLite provider credentials           |
| Drawings                 | `desktop/drawings.ts`                                  | Drawing and Drawing Template validation, CRUD and transactional conflicts                         |
| Market data              | `desktop/market/index.ts`, `desktop/market/providers/` | Provider routing, catalog, historical Candles, subscription ownership and recovery                |
| Provider implementations | `desktop/market/kraken/`, `desktop/market/alpaca/`     | REST, WebSocket hubs, shared subscriptions, aggregation and market clock                          |
| Live delivery            | `desktop/market/delivery.ts`                           | Ordered frames, acknowledgements, queue budgets and lease                                         |
| Archive history          | `desktop/archive.ts`, `desktop/zip.ts`                 | Cancellable Kraken range reads, ZIP/CSV validation and manifest coverage                          |
| Preload                  | `desktop/preload.ts`                                   | Narrow `window.desktop` bridge through context isolation                                          |
| Renderer transport       | `src/lib/ipc/`                                         | Shared command contract, consolidated Desktop Client, direct live-frame protocol                  |
| Renderer orchestration   | `src/lib/market/`, `src/lib/lifecycle/`                | Market Data Session, selection/recovery, preference and close coordination                        |

The main process owns external provider connections and local files. The renderer retains the Market Data Session and Drawing Editing boundaries. Main-process code shares TypeScript domain validators with the renderer through `#lib/*` imports. Synchronous database work can delay main-process events; transactions contain local work only.

## Window and lifecycle

Development loads Vite at `http://127.0.0.1:1420/`. Production serves `build-desktop/` through `chart://app/` with a content security policy. The window disables Node integration, enables sandboxing and context isolation, denies new windows and permission requests, and blocks navigation. Command dispatch checks the sending main frame and expected page URL.

Navigation resets archive jobs and live subscriptions. Closing the window asks the renderer to flush pending work through the existing guarded shutdown flow. The renderer offers Retry, Cancel Close, and Quit Anyway when draining fails or times out. Window destruction disposes market resources and closes SQLite. Forced termination cannot guarantee pending writes finish.

## Storage and archive behavior

See [desktop setup](desktop-setup.md#data) for paths, schema version and backups. Credentials remain plaintext in SQLite; preferences use a separate versioned JSON file. No credential import from environment files is required.

Archive work uses selection-owned jobs, cancellation and source validation. ZIP directories are read into memory per attempt; another Pair may require reading them again. SQLite retains manifest coverage. [ADR-0015](adr/0015-automatic-kraken-archive-history.md) records the original design and its Electron amendment.

## Verification boundaries

Bun runs non-browser unit tests. Vitest runs Svelte component tests in Chromium. UI E2E runs the static SPA with mocked IPC; desktop E2E launches Electron with real SQLite and local fake providers. Only `e2e/desktop/main.mjs` installs test hooks. Packaging includes `dist/`, `build-desktop/`, and the app icon; test bundles stay outside those directories.

See the [IPC reference](specs/electron-ipc-contract.md), [release checklist](specs/electron-release-verification.md), and [setup guide](desktop-setup.md). The Tauri port specification and acceptance maps are retained as historical records. Architecture decisions for chart geometry and Indicator semantics remain applicable.
