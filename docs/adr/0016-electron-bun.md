# Electron desktop with Bun 1.5

The Electron implementation replaces the Tauri and Rust implementation in ADRs 0012 and 0013. The aim is to shorten the edit and test loop and let desktop and renderer code share TypeScript validation. Bun manages dependencies and bundles the main process and preload. Electron supplies Chromium and Node at runtime. Vite serves the Svelte renderer during development.

The main process owns provider connections, credentials, the versioned preferences file and a single synchronous SQLite connection. Transactions contain local work only. This avoids native addon compilation. Large database operations can delay main process events, so measure UI responsiveness during large imports before deciding whether to move persistence into a worker.

The isolated preload exposes desktop commands, live frames and window close handling. The renderer retains the Market Data Session, token checks and acknowledgements. Packaged resources load from a local custom protocol. Playwright launches a separate test entry with isolated storage, fixture routing and a write gate.

The previous SQLite migrations and data locations remain in use. Archive imports revalidate multipart sources and persist manifest coverage. ZIP directory reads are buffered in memory per attempt. A different Pair may require reading the directory again. Credentials remain unencrypted in SQLite.

Bun 1.5 also supplies formatting, typed lint, Svelte-aware TypeScript checking, and non-browser unit tests. Vitest runs Chromium component tests, Playwright runs UI and Electron E2E, and electron-builder produces packages. See [desktop setup](../desktop-setup.md) for commands and [Electron architecture](../desktop-architecture.md) for module ownership. ADRs 0012 and 0013 remain historical records.
