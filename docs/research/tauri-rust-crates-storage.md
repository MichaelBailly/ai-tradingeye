# Rust Crates & Tauri v2 Storage, Networking, and Secrets Research

**Ticket:** [#107](https://github.com/MichaelBailly/ai-tradingeye/issues/107) (Map [#105](https://github.com/MichaelBailly/ai-tradingeye/issues/105))  
**Unblocks:** [#109](https://github.com/MichaelBailly/ai-tradingeye/issues/109) (Rust backend module boundaries, SQLite layer, data directory layout) and [#111](https://github.com/MichaelBailly/ai-tradingeye/issues/111) (Data Provider credential storage and in-app configuration UX)

---

## Grounding in `ai-tradingeye` Requirements

Before evaluating crates, the desktop Rust backend must preserve the current server capabilities established in [`src/lib/server/db/factory.ts`](../../src/lib/server/db/factory.ts), [`src/lib/server/db/schema.ts`](../../src/lib/server/db/schema.ts), [`src/env.ts`](../../src/env.ts), [ADR-0008](../adr/0008-server-proxied-kraken-market-data.md), and [ADR-0009](../adr/0009-multi-provider-instruments-and-alpaca-stocks.md):

- **Embedded SQLite persistence**: 4 tables (`candles` with composite PK `(instrument, timeframe, open_time)`, `instruments`, `drawings` with `idx_drawings_instrument_created`, and `drawing_templates` with unique `idx_drawing_templates_type_name`), WAL journal mode (`journal_mode = WAL`), `busy_timeout = 5000`, high-volume candle upserts/range queries, and deterministic schema initialization/migrations.
- **Backend-owned market data transport**: All external HTTP/WebSocket traffic originates in the Rust backend (never the WebView) for Kraken REST (`/0/public/OHLC`, `/0/public/AssetPairs`), Kraken WebSocket v2 (`wss://ws.kraken.com/v2`), Alpaca REST (`/v2/stocks/bars`, `/v2/assets`, `/v2/clock`), and Alpaca WebSocket (`wss://stream.data.alpaca.markets/v2/<feed>`), with reference-counted live hubs, ping/pong keepalives, exponential backoff reconnection, and explicit connection status (`live` / `reconnecting` / `stale`).
- **Provider credentials & configuration**: Optional `ALPACA_API_KEY_ID` and `ALPACA_API_SECRET_KEY` (preserving zero-config Kraken crypto when unset), plus non-secret settings `ALPACA_DATA_FEED` (`delayed_sip` | `sip` | `iex`) and `ALPACA_PAPER` (`true` | `false`), and optional dev/test base URL overrides.
- **Cross-platform desktop targets**: Linux, macOS, and Windows running inside Tauri v2's Tokio runtime (`tauri::async_runtime`).

---

## Summary Recommendations

| Area | Recommended Choice | Why |
| :--- | :--- | :--- |
| **Embedded SQLite** | **`rusqlite` (`features = ["bundled"]`) + `rusqlite_migration`** (via a dedicated blocking actor / `tokio-rusqlite` or `r2d2_sqlite` + `tauri::async_runtime::spawn_blocking`) — *or* **`sqlx` (`features = ["sqlite", "runtime-tokio"]`)** if async SQL & compile-time checked queries are preferred | Zero system `libsqlite3` dependency across Linux/macOS/Windows; keeps SQLite strictly behind the Rust backend boundary (unlike `tauri-plugin-sql`). `rusqlite` gives minimal binary/compile overhead and direct WAL/transaction control; `sqlx` gives native async ergonomics and `.sql` file migrations. |
| **Async HTTP + WebSocket** | **`reqwest` (`rustls`) + `tokio-tungstenite` (`rustls-tls-webpki-roots` or `rustls-tls-native-roots`)** | Runs natively on Tauri v2's Tokio runtime, avoids Linux OpenSSL linking issues, keeps API keys and market-data hubs out of the WebView, and supports full `SplitSink`/`SplitStream` + automatic protocol-level Pong handling for Kraken WS v2 and Alpaca WS. |
| **Secrets & App Config** | **`keyring` crate** (OS native credential stores) for Alpaca API keys + **JSON file in `app_config_dir()`** (or `tauri-plugin-store`) for non-secret settings | `tauri-plugin-stronghold` is **officially deprecated** (upstream unmaintained) and requires a master-password UX. `keyring` uses macOS Keychain, Windows Credential Manager, and Linux Secret Service, with explicit UX handling required when Linux Secret Service is unavailable or locked. |
| **OS Paths** | **`app.path().app_local_data_dir()`** for SQLite DB/cache + **`app.path().app_config_dir()`** for non-secret config | Follows XDG on Linux, `Library/Application Support` on macOS, and avoids putting large SQLite WAL candle caches into Windows Roaming AppData (`app_data_dir()` maps to `Roaming` on Windows). |

---

## 1. Embedded SQLite in Rust (`rusqlite` vs. `sqlx` vs. `tauri-plugin-sql`)

### Comparison Matrix

| Dimension | `rusqlite` (`bundled`) | `sqlx` (`sqlite`) | `tauri-plugin-sql` (`sqlite`) |
| :--- | :--- | :--- | :--- |
| **Primary Sources** | [docs.rs/rusqlite](https://docs.rs/rusqlite/latest/rusqlite/), [crates.io/crates/rusqlite](https://crates.io/crates/rusqlite), [docs.rs/libsqlite3-sys](https://docs.rs/libsqlite3-sys/latest/libsqlite3_sys/) | [docs.rs/sqlx](https://docs.rs/sqlx/latest/sqlx/), [docs.rs/sqlx::sqlite::SqliteConnectOptions](https://docs.rs/sqlx/latest/sqlx/sqlite/struct.SqliteConnectOptions.html) | [v2.tauri.app/plugin/sql](https://v2.tauri.app/plugin/sql/), [github.com/tauri-apps/plugins-workspace](https://github.com/tauri-apps/plugins-workspace/tree/v2/plugins/sql) |
| **Cross-platform bundling (no system `libsqlite3`)** | **`bundled` feature** enables `libsqlite3-sys/bundled`, compiling SQLite C source and statically linking it into the binary. Zero host `libsqlite3` required; respects `LIBSQLITE3_FLAGS` / `SQLITE_MAX_VARIABLE_NUMBER`. | Default **`sqlite` feature** statically compiles and links a modern bundled SQLite via `libsqlite3-sys` (`sqlite-unbundled` opts into dynamic system linking). | Internally uses `sqlx` with bundled SQLite. |
| **Schema init & migrations** | Raw `execute_batch(INIT_SQL)` or **`rusqlite_migration`** ([crates.io/crates/rusqlite_migration](https://crates.io/crates/rusqlite_migration)), which tracks versions via SQLite's built-in `PRAGMA user_version` with no extra metadata table. | Built-in **`sqlx::migrate!("./migrations")`** embeds `.sql` files at compile time and tracks applied versions in `_sqlx_migrations`. | `tauri_plugin_sql::Builder::default().add_migrations("sqlite:...", vec![Migration { ... }])` runs migrations on first frontend `Database.load(...)`. |
| **WAL mode & `busy_timeout`** | Direct synchronous `conn.pragma_update(None, "journal_mode", "WAL")` and `conn.busy_timeout(Duration::from_secs(5))`. | First-class builder methods: `SqliteConnectOptions::new().create_if_missing(true).journal_mode(SqliteJournalMode::Wal).busy_timeout(Duration::from_secs(5))`. Note: SQLx does not enable WAL by default to avoid mutating legacy DBs. | Not cleanly configurable per-connection from Rust; primarily oriented around frontend SQL calls. |
| **Async ergonomics with Tauri's Tokio runtime** | **Synchronous API** (`Connection` is `!Sync`). Must not be called directly on Tokio async worker threads. Pair with **`tauri::async_runtime::spawn_blocking`** ([docs.rs/tauri::async_runtime](https://docs.rs/tauri/latest/tauri/async_runtime/fn.spawn_blocking.html)), **`r2d2_sqlite`** ([docs.rs/r2d2_sqlite](https://docs.rs/r2d2_sqlite/latest/r2d2_sqlite/)), or a dedicated actor thread (**`tokio-rusqlite`**, [crates.io/crates/tokio-rusqlite](https://crates.io/crates/tokio-rusqlite)). | **Async API** (`SqlitePool`). Internally runs SQLite calls on a background worker thread per pooled connection so Tokio worker threads are never blocked. | Async JS/TS guest bindings (`@tauri-apps/plugin-sql`); **does not expose a clean Rust API to borrow its internal `sqlx::Pool`** for Rust-side repositories. |
| **Rust backend boundary** | Excellent — SQLite stays 100% inside Rust repositories behind typed Tauri commands. | Excellent — `SqlitePool` is registered via `app.manage(pool)` and injected into `#[tauri::command]` via `tauri::State`. | **Poor fit for `ai-tradingeye`** — designed to let the WebView execute raw SQL over IPC (`db.select` / `db.execute`), breaking the Rust-owned data layer and preventing Rust market-data services from sharing the same pool cleanly. |
| **Compile-time & binary footprint** | Smallest dependency tree and fastest incremental builds; no macro/proc-macro DB connection needed at build time. | Heavier dependency tree; optional `sqlx::query!` compile-time checking requires either a live `DATABASE_URL` during `cargo build` or maintaining offline `.sqlx/` query cache files (`cargo sqlx prepare`). Plain `sqlx::query` / `sqlx::query_as` avoids this. | Pulls in `sqlx` + Tauri plugin IPC glue + capability permissions. |

### Key Tradeoffs for `ai-tradingeye` (#109)

1. **Reject `tauri-plugin-sql`**: In `ai-tradingeye`, the Rust backend must write cached REST `candles` and `instruments` directly from Kraken/Alpaca services as well as persist `drawings` and `drawing_templates`. Because `tauri-plugin-sql` is a frontend-to-SQLite bridge and does not expose its internal `sqlx::Pool` to Rust backend code ([tauri-apps/plugins-workspace](https://github.com/tauri-apps/plugins-workspace/tree/v2/plugins/sql)), using it would force either duplicating DB connections or routing market-data writes through the WebView.
2. **`rusqlite` (`bundled`) vs. `sqlx` (`sqlite`)**:
   - **`rusqlite` + `rusqlite_migration` + dedicated single-writer / `tokio-rusqlite` (or `r2d2_sqlite` + `spawn_blocking`)** closely mirrors the current `better-sqlite3` synchronous model: explicit transactions for batch candle upserts, zero compile-time macro friction, fast builds, and deterministic single-writer serialization that avoids `SQLITE_BUSY` write contention under WAL.
   - **`sqlx` (`sqlite`, `runtime-tokio`)** is a strong alternative if the team prefers native `async/await` repository methods and standard `.sql` migration files via `sqlx::migrate!("./migrations")`. If chosen, use `sqlx::query` / `sqlx::query_as` (runtime-checked) or commit offline `.sqlx/` metadata so CI builds across Linux/macOS/Windows do not require a pre-seeded DB, and constrain pool writer concurrency (e.g., `max_connections` + `busy_timeout`) to prevent WAL write lock contention.
3. **Cross-platform build note**: Both `rusqlite` (`bundled`) and `sqlx` (`sqlite`) compile SQLite's amalgamation C source via `libsqlite3-sys` (`cc` crate). This requires a standard C compiler on the build host (GCC/Clang on Linux, Xcode CLT on macOS, MSVC on Windows), which Tauri v2 desktop builds already require. End users need **zero** runtime `libsqlite3` installed on any OS.

---

## 2. Async HTTP & WebSocket Clients in Tauri v2's Tokio Runtime

Tauri v2 runs an embedded Tokio runtime exposed via [`tauri::async_runtime`](https://docs.rs/tauri/latest/tauri/async_runtime/index.html), supporting `async fn` commands, `tauri::async_runtime::spawn` for background tasks (such as the Kraken/Alpaca WebSocket hubs), and `tauri::async_runtime::spawn_blocking` for blocking work.

### Direct Rust Crates (`reqwest` + `tokio-tungstenite`) vs. Tauri Plugins (`tauri-plugin-http` / `tauri-plugin-websocket`)

- **`tauri-plugin-http`** ([v2.tauri.app/plugin/http-client](https://v2.tauri.app/plugin/http-client/)) and **`tauri-plugin-websocket`** ([v2.tauri.app/plugin/websocket](https://v2.tauri.app/plugin/websocket/)) wrap `reqwest` and `tokio-tungstenite` to expose CORS-free `fetch` and `WebSocket` APIs **to the JavaScript frontend** gated by capability URL scopes.
- **Why not the Tauri plugins for `ai-tradingeye`?** ADR-0008 and ADR-0009 mandate that all Kraken and Alpaca HTTP/WebSocket connections, API keys, subscription reference-counting, bar aggregation, and SQLite caching remain strictly on the backend. Using the frontend plugins would move protocol logic and Alpaca API credentials back into the WebView. Use **`reqwest` + `tokio-tungstenite` directly in Rust** instead.

### TLS & CA Certificate Behavior Across Linux, macOS, and Windows

#### `reqwest` ([docs.rs/reqwest](https://docs.rs/reqwest/latest/reqwest/), [crates.io/crates/reqwest](https://crates.io/crates/reqwest))
- **Backend shift in `reqwest` 0.12 vs. 0.13**:
  - In `reqwest` **0.12**, `default-tls` maps to `native-tls` (Schannel on Windows, SecureTransport on macOS, OpenSSL on Linux). Enabling `rustls` requires `default-features = false` + `rustls-tls` (which defaults to `rustls-tls-webpki-roots`) or `rustls-tls-native-roots`.
  - In `reqwest` **0.13**, `default-tls` switched to **`rustls`** (using `aws-lc-rs` as the default crypto provider; `rustls-no-provider` allows selecting `ring` manually).
- **Important Cargo caveat**: Cargo features are additive — if any dependency pulls in `reqwest` with default features, `default-tls` is enabled. Explicitly set `default-features = false` and list needed features (e.g., `rustls` / `rustls-tls-webpki-roots`, `json`, `http2`, `charset`, `system-proxy`) to avoid accidentally linking system OpenSSL on Linux.

#### `tokio-tungstenite` ([docs.rs/tokio-tungstenite](https://docs.rs/tokio-tungstenite/latest/tokio_tungstenite/), [crates.io/crates/tokio-tungstenite](https://crates.io/crates/tokio-tungstenite))
- **No TLS feature is enabled by default.** For `wss://` connections to Kraken and Alpaca, you **must** enable one of:
  - `rustls-tls-webpki-roots` — pure-Rust `rustls` + Mozilla CA bundle compiled into the binary (`webpki-roots`).
  - `rustls-tls-native-roots` — pure-Rust `rustls` + OS certificate store (`rustls-native-certs`).
  - `native-tls` — OS TLS stack (Schannel / SecureTransport / OpenSSL on Linux).

#### `rustls` vs. `native-tls` & `webpki-roots` vs. `native-roots`
- **Prefer `rustls` over `native-tls`**: Eliminates Linux `libssl` / OpenSSL version mismatches (`libssl.so.1.1` vs `libssl.so.3`) across distros (AppImage, `.deb`, `.rpm`, Flatpak) and simplifies cross-compilation.
- **`webpki-roots` vs. `native-roots`**:
  - `webpki-roots` bundles Mozilla's root CAs directly in the binary — identical, zero-surprise TLS validation across Linux, macOS, and Windows for public endpoints like `api.kraken.com`, `ws.kraken.com`, `data.alpaca.markets`, and `stream.data.alpaca.markets`.
  - `native-roots` loads the host OS trust store, which is only necessary if users sit behind TLS-intercepting corporate proxies with custom enterprise root CAs. (Combining or choosing `native-roots` with a fallback, or using `rustls-platform-verifier` if enterprise proxy support becomes a requirement, can be evaluated later.)

### Reconnection & Ping/Pong Ergonomics for Kraken WS v2 and Alpaca WS

- **Concurrent Read/Write via `.split()`**: `tokio_tungstenite::connect_async(url)` returns a `WebSocketStream`, which splits via `futures_util::StreamExt::split()` into independent `SplitSink` (writer) and `SplitStream` (reader) halves ([docs.rs/tokio-tungstenite](https://docs.rs/tokio-tungstenite/latest/tokio_tungstenite/fn.connect_async.html)). This pairs cleanly with a `tokio::select!` hub loop that multiplexes:
  1. Incoming WebSocket frames (`read.next()`),
  2. Internal command channel messages (`subscribe` / `unsubscribe` / `shutdown` from Tauri commands),
  3. Heartbeat / liveness timeout timers (`tokio::time::interval`).
- **Automatic Protocol-Level Pong**: The underlying `tungstenite` engine **automatically queues a `Message::Pong` reply** when it receives a WebSocket protocol `Message::Ping` frame, provided the application keeps polling the read stream ([snapview/tungstenite-rs](https://github.com/snapview/tungstenite-rs)). Do **not** manually send a second `Message::Pong` in response to `Message::Ping`.
- **Application-Level Heartbeats & Reconnect**:
  - **Kraken WS v2** emits periodic `heartbeat` JSON messages and supports client-initiated JSON `{"method": "ping"}` / `pong` messages alongside protocol pings.
  - **Alpaca WS** sends protocol pings and requires a JSON `auth` frame followed by `subscribe` frames upon every reconnect.
  - Because `tokio-tungstenite` does not include built-in auto-reconnect, the Rust live hub task (`tauri::async_runtime::spawn`) owns the reconnect loop (exponential backoff matching ADR-0008's 1s → 30s curve, tracking consecutive failures `>= 3` → `stale`, re-authenticating Alpaca, and replaying active subscriptions on reconnect) and pushes `status` / `ohlc` updates to the frontend via Tauri v2 Events or `tauri::ipc::Channel`.

---

## 3. Cross-Platform OS Secret / Credential Storage in Tauri v2

### Comparison Matrix

| Option | Primary Sources | Platforms & Storage Mechanism | Security & UX Assessment for `ai-tradingeye` |
| :--- | :--- | :--- | :--- |
| **`keyring` crate** (`hwchen/keyring-rs`) | [crates.io/crates/keyring](https://crates.io/crates/keyring), [docs.rs/keyring](https://docs.rs/keyring/latest/keyring/), [github.com/hwchen/keyring-rs](https://github.com/hwchen/keyring-rs) | **macOS**: Keychain (`apple-native`)<br>**Windows**: Credential Manager (`windows-native`)<br>**Linux**: Freedesktop Secret Service over D-Bus (`sync-secret-service` / `async-secret-service`) and optional kernel `keyutils` (`linux-native`) | **Best fit for Alpaca API secrets.** OS-managed encryption unlocked with the user's OS login session — no app-specific master password prompt. Use `crypto-rust` with Secret Service on Linux to avoid OpenSSL. *(Note: `keyring` v3 uses `apple-native`/`windows-native`/`sync-secret-service`; v4 transitions to modular store crate/feature names like `keychain`/`windows`/`zsecret`/`dsecret`.)* |
| **`tauri-plugin-stronghold`** | [v2.tauri.app/plugin/stronghold](https://v2.tauri.app/plugin/stronghold/), [github.com/tauri-apps/plugins-workspace](https://github.com/tauri-apps/plugins-workspace/tree/v2/plugins/stronghold) | Encrypted local snapshot file (`vault.hold`) derived from a password via Argon2 / BLAKE2b | **Do NOT use.** Officially **deprecated** in `tauri-apps/plugins-workspace` because the upstream IOTA `stronghold` Rust crate is unmaintained. Furthermore, it requires either prompting the user for a master password on every launch or hardcoding/storing a vault password (which defeats encryption at rest). |
| **Local app-data config file / `tauri-plugin-store`** | [v2.tauri.app/plugin/store](https://v2.tauri.app/plugin/store/), [crates.io/crates/tauri-plugin-store](https://crates.io/crates/tauri-plugin-store) | Plaintext JSON file in app config/data directory (e.g., `settings.json`) | **Best fit for non-secret settings** (`ALPACA_DATA_FEED`, `ALPACA_PAPER`, UI preferences). **Not encrypted at rest** — should not be the primary store for `ALPACA_API_SECRET_KEY`, though can serve as an explicit, user-acknowledged fallback (with `0600` file permissions on Unix) if a Linux user has no Secret Service daemon. |

### Linux Desktop Keyring Caveats (Critical for #111)

When using `keyring` on Linux, `#111` must explicitly design for these documented behaviors ([hwchen/keyring-rs](https://github.com/hwchen/keyring-rs)):

1. **Secret Service requires a running D-Bus session daemon**: The `sync-secret-service` / `async-secret-service` backends talk to `org.freedesktop.secrets` over the D-Bus session bus, provided by `gnome-keyring-daemon` (GNOME), `ksecretd` / KWallet's Secret Service interface (KDE Plasma), or KeePassXC. On minimal window managers (i3, Sway, Hyprland), headless sessions, SSH, or containers where no Secret Service daemon is running, calls fail immediately with a platform/no-storage error.
2. **Do NOT rely on Linux `keyutils` (`linux-native`) for persistent API keys**: The kernel `keyutils` backend stores secrets in kernel session memory (`keyctl`). Entries **vanish on logout or reboot** ([docs.rs/keyring](https://docs.rs/keyring/latest/keyring/)). It is an ephemeral session cache, not a persistent vault.
3. **Locked keyrings and blocking prompts**: If the user's login keyring is not auto-unlocked by PAM (common with autologin, fingerprint unlock, or KWallet configurations), `get_password()` / `set_password()` may return `Error::Locked` or block while waiting on a D-Bus unlock dialog. Always run synchronous `keyring` calls on `tauri::async_runtime::spawn_blocking` so they never stall Tokio or the UI thread, and surface clear actionable errors.
4. **Pure-Rust D-Bus crypto**: Enable `crypto-rust` (not OpenSSL) alongside `sync-secret-service` / `async-secret-service` so Linux builds remain free of OpenSSL linking dependencies.
5. **Recommended UX strategy for #111**:
   - Store `ALPACA_API_KEY_ID` and `ALPACA_API_SECRET_KEY` in the OS keyring via `keyring` (macOS Keychain, Windows Credential Manager, Linux Secret Service).
   - Store non-secret provider config (`ALPACA_DATA_FEED`, `ALPACA_PAPER`) in a plain JSON config file inside `app_config_dir()` (or `tauri-plugin-store`).
   - On Linux, if the Secret Service daemon is unavailable or locked, keep Kraken crypto fully functional, report the keyring status clearly in the Settings UI, and optionally support either environment-variable injection (`ALPACA_API_KEY_ID` / `ALPACA_API_SECRET_KEY`) or an explicit opt-in `0600` local config fallback.

---

## 4. Tauri v2 Path Resolver APIs (`app.path()`)

In Tauri v2, [`tauri::path::PathResolver`](https://docs.rs/tauri/latest/tauri/path/struct.PathResolver.html) (accessed via `app.path()` through `use tauri::Manager;`) resolves OS-standard directories by appending `tauri.bundle.identifier` (e.g., `com.tradingeye.app`) from `tauri.conf.json`:

| Method | Formula | Linux | macOS | Windows |
| :--- | :--- | :--- | :--- | :--- |
| **`app.path().app_config_dir()`** | `${config_dir}/${bundle_identifier}` | `$XDG_CONFIG_HOME/<id>` or `~/.config/<id>` | `~/Library/Application Support/<id>` | `C:\Users\<User>\AppData\Roaming\<id>` |
| **`app.path().app_data_dir()`** | `${data_dir}/${bundle_identifier}` | `$XDG_DATA_HOME/<id>` or `~/.local/share/<id>` | `~/Library/Application Support/<id>` | `C:\Users\<User>\AppData\Roaming\<id>` |
| **`app.path().app_local_data_dir()`** | `${data_local_dir}/${bundle_identifier}` | `$XDG_DATA_HOME/<id>` or `~/.local/share/<id>` | `~/Library/Application Support/<id>` | `C:\Users\<User>\AppData\Local\<id>` |

### Practical Implications for `ai-tradingeye` (#109)

1. **Directories are not created automatically**: `PathResolver` only computes the `PathBuf`. Startup code must call `std::fs::create_dir_all(&dir)?` before opening SQLite or writing config files.
2. **Use `app_local_data_dir()` for the SQLite database (`tradingeye.db` + `-wal`/`-shm` sidecars)**: On Linux and macOS, `app_local_data_dir()` and `app_data_dir()` resolve to the exact same path. On Windows, `app_data_dir()` maps to `AppData\Roaming`, whereas `app_local_data_dir()` maps to `AppData\Local` — avoiding syncing large SQLite WAL files and candle caches across Windows Roaming Profiles.
3. **Use `app_config_dir()` for non-secret settings** (e.g., `config.json` holding `alpaca_data_feed`, `alpaca_paper`), keeping user configuration cleanly separated from cache/database files on Linux (XDG compliant).

---

## Primary Sources

- `rusqlite`: [docs.rs/rusqlite](https://docs.rs/rusqlite/latest/rusqlite/), [crates.io/crates/rusqlite](https://crates.io/crates/rusqlite), [docs.rs/libsqlite3-sys](https://docs.rs/libsqlite3-sys/latest/libsqlite3_sys/)
- `rusqlite` ecosystem: [docs.rs/r2d2_sqlite](https://docs.rs/r2d2_sqlite/latest/r2d2_sqlite/), [crates.io/crates/tokio-rusqlite](https://crates.io/crates/tokio-rusqlite), [crates.io/crates/rusqlite_migration](https://crates.io/crates/rusqlite_migration)
- `sqlx`: [docs.rs/sqlx](https://docs.rs/sqlx/latest/sqlx/), [docs.rs/sqlx::sqlite::SqliteConnectOptions](https://docs.rs/sqlx/latest/sqlx/sqlite/struct.SqliteConnectOptions.html)
- Tauri v2 core & runtime: [docs.rs/tauri::path::PathResolver](https://docs.rs/tauri/latest/tauri/path/struct.PathResolver.html), [docs.rs/tauri::async_runtime](https://docs.rs/tauri/latest/tauri/async_runtime/index.html)
- Tauri v2 plugins: [v2.tauri.app/plugin/sql](https://v2.tauri.app/plugin/sql/), [v2.tauri.app/plugin/http-client](https://v2.tauri.app/plugin/http-client/), [v2.tauri.app/plugin/websocket](https://v2.tauri.app/plugin/websocket/), [v2.tauri.app/plugin/stronghold](https://v2.tauri.app/plugin/stronghold/), [v2.tauri.app/plugin/store](https://v2.tauri.app/plugin/store/), [github.com/tauri-apps/plugins-workspace](https://github.com/tauri-apps/plugins-workspace)
- `reqwest`: [docs.rs/reqwest](https://docs.rs/reqwest/latest/reqwest/), [crates.io/crates/reqwest](https://crates.io/crates/reqwest)
- `tokio-tungstenite` / `tungstenite`: [docs.rs/tokio-tungstenite](https://docs.rs/tokio-tungstenite/latest/tokio_tungstenite/), [github.com/snapview/tungstenite-rs](https://github.com/snapview/tungstenite-rs)
- `keyring`: [crates.io/crates/keyring](https://crates.io/crates/keyring), [docs.rs/keyring](https://docs.rs/keyring/latest/keyring/), [github.com/hwchen/keyring-rs](https://github.com/hwchen/keyring-rs)
