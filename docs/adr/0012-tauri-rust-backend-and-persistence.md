# Tauri Rust Backend and Local SQLite Persistence

> Electron amendment: Superseded: Rust modules, worker ownership, Tauri commands, and Channels below describe the retired desktop implementation. See [ADR-0016](0016-electron-bun.md) and the [current architecture](../desktop-architecture.md).

For the planned desktop-only Tauri v2 port, use one Rust crate under `src-tauri/` with focused modules and Rust-owned persistence. This is a planning decision, not an implemented port: the current SvelteKit application remains unchanged until implementation. The decision was agreed in [Decide Rust backend module boundaries, SQLite layer, and data directory layout](https://github.com/MichaelBailly/ai-tradingeye/issues/109), within [Port ai-tradingeye to a Tauri v2 desktop application](https://github.com/MichaelBailly/ai-tradingeye/issues/105).

## Module Responsibilities

- Desktop startup composes dependencies and exposes thin IPC commands. Commands delegate to application modules rather than containing provider protocols, cache policy, or SQL.
- Instrument and Candle orchestration own catalog/cache policy, stale fallback, and consistency, coordinating Data Providers and persistence. Drawing and Drawing Template modules enforce their existing domain rules.
- Kraken and Alpaca modules privately own their provider-specific REST/WebSocket protocols and shared live hubs. Live hubs remain database-decoupled; historical fetching remains the writer of closed Candles.
- Persistence owns SQL and transactions behind narrow operation-oriented interfaces. Introduce interfaces where implementations actually vary; do not build a generic repository framework.
- The frontend retains the framework-independent Market Data Session, Drawing Editing, and Canvas renderer. Its transport adapters change to IPC; chart orchestration does not move wholesale into Rust.

## SQLite Ownership and Migrations

Use `rusqlite` with bundled SQLite and `rusqlite_migration`. One dedicated database worker owns the connection, and async callers submit operations to it. This serializes database access and keeps blocking SQL off the async runtime. Submit each transaction as a single operation; do not perform provider networking inside database transactions.

Ordered migrations are the sole schema authority, replacing the duplicated Drizzle schema and raw initialization SQL during the port. The initial migration preserves the existing Candle, Instrument, Drawing, and Drawing Template persistence semantics, including indexes, normalized template-name uniqueness, and revision-checked template mutations. Subsequent upgrades use transactional migrations rather than deleting and recreating tables. Enable WAL and a five-second busy timeout.

Complete database initialization and migrations before enabling chart functionality. Reject a database whose schema version is newer than the app supports without modifying it. Directory, database-open, or migration failure produces a startup error and preserves existing files; there is no automatic reset or destructive fallback.

## Local Storage

Resolve the database directory with Tauri's `app_local_data_dir()` on Linux, macOS, and Windows, creating the directory on startup and keeping the SQLite database and WAL files together. Resolve non-secret configuration separately with `app_config_dir()`. The first desktop version starts with a fresh database; importing the web application's database is out of scope. Credential storage and configuration UX are separate decisions.

## Considered Options

- **Retain the Node backend:** rejected by the full Rust rewrite and desktop-only scope.
- **`sqlx` with native async SQL:** viable, but explicit SQL with a single blocking worker provides a simpler ownership model for this local SQLite workload.
- **Frontend SQL access:** rejected because cache consistency and Drawing/Template rules belong in Rust-owned modules.
- **Keep parallel initialization SQL and ORM schema definitions:** rejected to remove schema drift; the migration sequence is authoritative.

## Relationship to Existing Decisions

For the desktop port, this selectively supersedes the SvelteKit server/HTTP/SSE hosting assumptions in [ADR-0008](0008-server-proxied-kraken-market-data.md) and [ADR-0009](0009-multi-provider-instruments-and-alpaca-stocks.md): external Data Provider connections originate in Rust, and frontend communication uses IPC. Their Instrument identities, cache policies, aggregation placement, and provider behavior remain parity requirements. The exact IPC contract and replacement for environment-based credentials are left to their own decision tickets.

The subsequent IPC decision is recorded in [ADR-0013](0013-tauri-ipc-and-live-delivery.md), with the full [command and live-delivery contract](../specs/tauri-ipc-contract.md).

[ADR-0001](0001-custom-canvas-2d-renderer.md)'s renderer and [ADR-0007](0007-market-data-session-boundary.md)'s Market Data Session separation remain. [ADR-0005](0005-independent-database-backed-drawing-templates.md)'s Drawing Template semantics remain, with persistence now belonging to the local desktop installation rather than a server shared by browsers. [ADR-0011](0011-alpaca-shared-feed-subscriptions.md)'s shared Alpaca subscription behavior remains required. Detailed live-hub concurrency and app shutdown behavior are settled in follow-up decisions, not by the database ownership choice alone.

## Desktop port amendment

The later provider-settings decision places credentials and feed/account settings in SQLite, explicitly unencrypted at rest; versioned JSON under app_config_dir() holds other preferences. Historical orchestration coordinates affected Alpaca replay/aggregation invalidation through a provider control operation; live hubs remain database-decoupled. The [integrated port specification](../specs/tauri-port.md) and its linked resolution comments define the planned desktop requirements; the current web runtime is not changed by this amendment.
