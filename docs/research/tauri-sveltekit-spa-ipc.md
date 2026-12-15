# Tauri v2 + SvelteKit 3 Static SPA Integration & IPC Streaming

Research for Wayfinder map [#105](https://github.com/MichaelBailly/ai-tradingeye/issues/105) / ticket [#106](https://github.com/MichaelBailly/ai-tradingeye/issues/106).

Grounded in `ai-tradingeye`'s current stack:
- `@sveltejs/kit` `^3.2.0` (config in `vite.config.ts`, no `svelte.config.js`)
- `svelte` `^5.57.3` (forced runes mode in `vite.config.ts`)
- `vite` `^8.3.8` (Rolldown + Oxc)
- `typescript` `^6.0.3`
- Existing boundaries: [ADR-0007](../adr/0007-market-data-session-boundary.md) (framework-independent Market Data Session with injected HTTP + live-client adapters) and [ADR-0008](../adr/0008-server-proxied-kraken-market-data.md) (live **Forming Candle** + connection-status relay).

---

## 1. Tauri v2 + SvelteKit 3 + Vite 8 Static SPA Integration

Tauri does not bundle a Node.js runtime; it serves static frontend assets from a custom protocol in production and proxies to a local dev server during development ([Tauri v2 SvelteKit Guide](https://v2.tauri.app/start/frontend/sveltekit/)).

### 1.1 `@sveltejs/adapter-static` for SvelteKit 3

- **Version requirement**: SvelteKit 3 (`@sveltejs/kit@^3.0.0`) requires **`@sveltejs/adapter-static@^4.0.0`** ([`@sveltejs/adapter-static` on npm](https://www.npmjs.com/package/@sveltejs/adapter-static)).
- **Configuration location**: SvelteKit 3 removed `svelte.config.js`; adapter and kit options are passed directly to `sveltekit({ ... })` in `vite.config.ts` ([SvelteKit 3 Migration Guide](https://svelte.dev/docs/kit/migrating-to-sveltekit-3)).
- **SPA mode setup**:
  1. Set `fallback: 'index.html'` in `adapter(...)` so unmatched client-side routes resolve to the SPA shell ([SvelteKit Single-Page Apps](https://svelte.dev/docs/kit/single-page-apps), [SvelteKit `adapter-static`](https://svelte.dev/docs/kit/adapter-static)).
  2. Disable SSR via `export const ssr = false;` in a root `src/routes/+layout.ts` (not `+layout.server.ts`, and **not** a global config flag) so Tauri APIs and browser globals never execute on a server ([SvelteKit Single-Page Apps](https://svelte.dev/docs/kit/single-page-apps), [Tauri v2 SvelteKit Guide](https://v2.tauri.app/start/frontend/sveltekit/)).
  3. **Remove server-only route files**: `adapter-static` cannot build `+server.ts` or `+page.server.ts` routes because there is no server runtime ([SvelteKit `adapter-static`](https://svelte.dev/docs/kit/adapter-static)). In `ai-tradingeye`, `src/routes/+page.server.ts` and `src/routes/api/**/+server.ts` must either be removed (replacing `+page.server.ts` with client-side `+page.ts` or `onMount` loading via Tauri `invoke`) or excluded if a dual web/desktop target is kept.

### 1.2 `vite.config.ts` for Tauri v2 + Vite 8

Official Tauri v2 Vite settings ([Tauri v2 Vite Guide](https://v2.tauri.app/start/frontend/vite/)), adapted for **Vite 8** and `ai-tradingeye`:

```ts
import adapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vitest/config';

const host = process.env.TAURI_DEV_HOST;

export default defineConfig({
	clearScreen: false,
	server: {
		port: 5173, // or 1420; must match tauri.conf.json build.devUrl
		strictPort: true,
		host: host || false,
		hmr: host ? { protocol: 'ws', host, port: 5174 } : undefined,
		watch: {
			ignored: ['**/src-tauri/**']
		}
	},
	envPrefix: ['VITE_', 'TAURI_ENV_*'],
	build: {
		target: process.env.TAURI_ENV_PLATFORM === 'windows' ? 'chrome105' : 'safari13',
		// Vite 8 gotcha: 'esbuild' is deprecated in Vite 8 (Rolldown + Oxc); use 'oxc' or true
		minify: !process.env.TAURI_ENV_DEBUG ? 'oxc' : false,
		sourcemap: !!process.env.TAURI_ENV_DEBUG
	},
	plugins: [
		tailwindcss(),
		sveltekit({
			compilerOptions: {
				runes: ({ filename }) =>
					filename.split(/[/\\]/).includes('node_modules') ? undefined : true
			},
			adapter: adapter({
				pages: 'build',
				assets: 'build',
				fallback: 'index.html',
				precompress: false,
				strict: true
			})
		})
	]
});
```

Key requirements:
- `clearScreen: false`: prevents Vite from wiping Rust/Cargo compiler output in the terminal ([Tauri v2 Vite Guide](https://v2.tauri.app/start/frontend/vite/)).
- `server.strictPort: true`: fails fast instead of silently shifting ports when the configured `devUrl` port is occupied ([Tauri v2 Vite Guide](https://v2.tauri.app/start/frontend/vite/)).
- `server.watch.ignored: ['**/src-tauri/**']`: prevents Vite from watching `src-tauri/target/` during Cargo builds ([Tauri v2 Vite Guide](https://v2.tauri.app/start/frontend/vite/)).
- `envPrefix: ['VITE_', 'TAURI_ENV_*']`: exposes Tauri CLI build context variables (`TAURI_ENV_PLATFORM`, `TAURI_ENV_DEBUG`, etc.) to frontend code via `import.meta.env` ([Tauri v2 Vite Guide](https://v2.tauri.app/start/frontend/vite/)).
- **Vite 8 minifier gotcha**: Tauri's standard Vite template uses `minify: !process.env.TAURI_ENV_DEBUG ? 'esbuild' : false`, but Vite 8 replaces esbuild with Rolldown + Oxc and deprecates `'esbuild'` in favor of `'oxc'` (the default when `minify: true`) ([Vite 8 Migration Guide](https://vite.dev/guide/migration)).

### 1.3 `tauri.conf.json` Build & Dev Wiring

In `src-tauri/tauri.conf.json` ([Tauri v2 Configuration Reference](https://v2.tauri.app/reference/config/), [Tauri v2 SvelteKit Guide](https://v2.tauri.app/start/frontend/sveltekit/)):

```json
{
	"build": {
		"beforeDevCommand": "npm run dev",
		"devUrl": "http://localhost:5173",
		"beforeBuildCommand": "npm run build",
		"frontendDist": "../build"
	}
}
```

- `frontendDist` points to `../build` (matching `adapter-static`'s default `pages`/`assets` output directory).
- `devUrl` must match `server.port` in `vite.config.ts`.

---

## 2. SvelteKit 3 / Vite 8 / WebView Gotchas

### 2.1 URL Routing, `goto`, and Query Parameters (`?instrument=...&tf=...`)

- `ai-tradingeye`'s `+page.svelte` currently calls `goto(resolve('/?' + query), { shallow: true, replace: true })` via `syncChartUrlInBrowser` (`src/lib/url/chartQuery.ts`).
- In Tauri v2, production assets are served from a stable custom-protocol origin (`tauri://localhost` on macOS/Linux, `http://tauri.localhost` on Windows) where standard History API `replaceState` and SvelteKit client-side `goto(..., { shallow: true, replace: true })` work within a running session ([Tauri v2 Configuration Reference](https://v2.tauri.app/reference/config/)).
- **Desktop restart caveat**: Unlike a browser tab with an address bar, reopening a Tauri desktop window always loads the initial `WebviewUrl::App("index.html".into())` (path `/`, **no query string**). Query parameters updated via `goto` do not persist across app restarts. If the desktop app should reopen on the last viewed **Instrument** and **Timeframe**, that selection must be persisted in app state (SQLite or `tauri-plugin-store` / `localStorage`), not relied on from the URL.

### 2.2 `localStorage` Persistence Across Restarts

- `ai-tradingeye` currently stores **Chart Appearance**, **Indicator Preferences**, and **RSI Pane Height** in `localStorage`.
- Because Tauri serves production builds from a consistent custom-protocol origin backed by an OS-specific WebView data directory keyed to `tauri.conf.json`'s `identifier` (WebView2 on Windows, WebKit on macOS, WebKitGTK on Linux), `window.localStorage` persists across restarts by default ([Tauri v2 `WebviewWindowBuilder::data_directory`](https://docs.rs/tauri/latest/tauri/webview/struct.WebviewWindowBuilder.html#method.data_directory)).
- **Gotchas**:
  - **Dev vs. Prod origin split**: `tauri dev` runs on `http://localhost:5173` while `tauri build` runs on `tauri://localhost` / `http://tauri.localhost`, so `localStorage` is not shared between dev and production builds.
  - **OS cache purging**: WebView storage directories can be cleared by OS cleanup tools or WebView resets; Tauri docs and ecosystem recommend native persistence (SQLite or [`tauri-plugin-store`](https://v2.tauri.app/plugin/store/)) for data that must survive cache clears, while `localStorage` remains viable for non-critical UI preferences.
  - **Multi-window / custom data directories**: On Windows (WebView2), windows with differing WebView configurations require separate `dataDirectory` paths; on macOS, `profileIdentifier` is preferred over custom `data_directory` ([Tauri v2 Configuration Reference](https://v2.tauri.app/reference/config/)).

### 2.3 Svelte 5 Runes & Client-Only Initialization

- With `export const ssr = false;` in `+layout.ts`, component initialization and `load` functions execute strictly in the WebView.
- Note that `src/routes/+page.svelte` currently passes server-loaded `data` synchronously into `createMarketDataSession(initialMarketData(), ...)`. In SPA mode, either `+page.ts` performs the initial `invoke(...)` calls before mounting `+page.svelte`, or `+page.svelte` boots with an explicit loading state and triggers initial loads inside `onMount`.

---

## 3. Official Tauri v2 IPC Primitives

### 3.1 Typed Request/Response Commands (`#[tauri::command]` + `invoke`)

- **Registration & invocation**: Annotate Rust functions with `#[tauri::command]`, register them in `.invoke_handler(tauri::generate_handler![...])`, and call them from TypeScript via `invoke<T>('command_name', { argName })` from `@tauri-apps/api/core` ([Tauri v2 Calling Rust](https://v2.tauri.app/develop/calling-rust/)).
- **Argument naming**: Tauri automatically converts Rust `snake_case` parameter names to JS `camelCase` by default (configurable via `#[tauri::command(rename_all = "snake_case")]`) ([Tauri v2 Calling Rust](https://v2.tauri.app/develop/calling-rust/)).
- **Async commands**: Declare `async fn` commands so I/O-bound work (SQLite queries, Kraken/Alpaca HTTP fetches) runs off the main UI thread on Tauri's async runtime (Tokio). Async commands cannot take borrowed arguments like `&str` unless returning a `Result` or using owned `String` ([Tauri v2 Calling Rust](https://v2.tauri.app/develop/calling-rust/)).
- **Managed state**: Inject shared services (e.g., SQLite pool, Market Data provider registry, Live stream hub) via `tauri::State<'_, AppState>` ([Tauri v2 Calling Rust](https://v2.tauri.app/develop/calling-rust/)).
- **Structured error serialization**: Any return type `Result<T, E>` where `T: serde::Serialize` and `E: serde::Serialize` is supported; `Err(e)` serializes `e` to JSON and rejects the frontend `invoke()` Promise ([Tauri v2 Calling Rust](https://v2.tauri.app/develop/calling-rust/)). Using a tagged enum (e.g., `#[derive(Debug, thiserror::Error, serde::Serialize)] #[serde(tag = "kind", content = "message")]`) lets the frontend distinguish validation errors, upstream provider errors, and database errors cleanly without string parsing.

### 3.2 Continuous Rust-to-Frontend Streaming: `tauri::ipc::Channel` vs. `Emitter`

Tauri v2 provides two primitives for pushing data from Rust to the frontend ([Tauri v2 Calling the Frontend](https://v2.tauri.app/develop/calling-frontend/)):

| Dimension | `tauri::ipc::Channel<T>` | `Emitter` (`app.emit` / `window.emit` / `app.emit_to`) |
| :--- | :--- | :--- |
| **Delivery model** | Unicast, bound to one `invoke()` caller | Pub/sub broadcast (global via `app.emit`, targeted via `window.emit` / `app.emit_to`) |
| **Ordering & throughput** | Explicitly designed for fast, ordered, high-frequency streaming; supports raw binary (`InvokeResponseBody::Raw`) | Designed for low-frequency notifications/state broadcasts; JSON-only |
| **Type & capability scoping** | Scoped to the command's capability/permission and typed via `Channel<T>` | Event names are untyped strings; coarser capability control |
| **Lifecycle / cleanup** | Automatic JS callback cleanup when the last Rust `Channel` clone is dropped ([`tauri::ipc::Channel`](https://docs.rs/tauri/latest/tauri/ipc/struct.Channel.html)) | Frontend must call `unlisten()` returned by `listen()` ([`@tauri-apps/api/event`](https://v2.tauri.app/reference/javascript/api/namespaceevent/)) |
| **Frontend API** | `const ch = new Channel<T>(); ch.onmessage = ...;` passed as an `invoke` arg | `const unlisten = await listen<T>('event-name', (e) => ...)` |

#### Recommendation for `ai-tradingeye` Live **Forming Candle** + Status Streams

- **`tauri::ipc::Channel<LiveStreamEvent>` is the better fit** for `ai-tradingeye`'s live **Forming Candle** and connection-status stream (replacing SSE `GET /api/live` behind the existing `LiveClient` adapter in ADR-0007 / ADR-0008):
  - **Ordered delivery**: Guarantees live OHLC updates and `status` transitions (`live` | `reconnecting` | `stale` | `market_closed`) arrive in exact emission order.
  - **Tagged union payload**: Model a single Rust enum (`#[serde(tag = "type", content = "payload")] enum LiveStreamEvent { Status(ConnectionStatus), Ohlc(Vec<LiveOhlcUpdate>) }`) mirroring the current SSE `status` and `ohlc` events.
  - **No listener leak**: Dropping the active subscription on the Rust side automatically unregisters the JS callback without requiring a separate `unlisten()` coordination step.
- **`Emitter` (`app.emit` / `window.emit`)** should be reserved for low-frequency, app-wide or menu-driven events (e.g., native menu actions, settings changed from a secondary window, or app update notifications).

### 3.3 Stream Teardown & Cancellation on **Instrument** / **Timeframe** Switch

A crucial detail of `@tauri-apps/api/core`'s `Channel<T>` is that **the frontend `Channel` class only exposes `id`, `onmessage`, and `toJSON()` — it has no `.close()` method** ([`@tauri-apps/api/core` Reference](https://v2.tauri.app/reference/javascript/api/namespacecore/)). Teardown is driven from the Rust side ([`tauri::ipc::Channel`](https://docs.rs/tauri/latest/tauri/ipc/struct.Channel.html)):

1. **Rust-owned subscription lifecycle**: Store the active live subscription handle (e.g., a `tokio_util::sync::CancellationToken` or `tokio::sync::watch` / `JoinHandle` plus a monotonic `subscription_id`) in `tauri::State`.
2. **Switch / replace**: When the frontend invokes `subscribe_live({ instrument, timeframe, onEvent: channel })`, Rust atomically cancels and drops the previous subscription (which drops the old `Channel` clone, triggering automatic JS callback cleanup) before starting/attaching the new upstream subscription.
3. **Explicit disconnect**: Provide an `unsubscribe_live` command (called by `LiveClient.disconnect()` / `market.dispose()`) that cancels and drops the active subscription and triggers the upstream grace-period disconnect (preserving ADR-0008's reference-counted hub behavior).
4. **Defensive send handling**: Always check `if channel.send(event).is_err() { break; }` inside the Rust relay task so a closed/navigated WebView terminates the task cleanly instead of panicking ([`tauri::ipc::Channel::send`](https://docs.rs/tauri/latest/tauri/ipc/struct.Channel.html#method.send)).
5. **Frontend generation guard**: Retain the local `generation` guard pattern from `src/lib/live/sse.ts` in the Tauri `LiveClient` adapter so any in-flight `onmessage` callback delivered while `subscribe_live` / `unsubscribe_live` is in flight is ignored.

---

## 4. Window & App Lifecycle Hooks

Tauri v2 exposes window-level and application-level lifecycle hooks for cleaning up upstream WebSocket connections, cancelling live streams, and flushing SQLite WAL checkpoints on exit:

- **Per-window events (`Builder::on_window_event`)**:
  - Signature in Tauri v2: `pub fn on_window_event<F>(self, handler: F) -> Self where F: Fn(&Window<R>, &WindowEvent) + Send + Sync + 'static` ([`tauri::Builder::on_window_event`](https://docs.rs/tauri/latest/tauri/struct.Builder.html#method.on_window_event)).
  - `WindowEvent::CloseRequested { api, .. }`: Fires when the user or OS requests closing a window; allows `api.prevent_close()` if custom shutdown/hide behavior is needed ([`tauri::WindowEvent`](https://docs.rs/tauri/latest/tauri/enum.WindowEvent.html)).
  - `WindowEvent::Destroyed`: Fires after the window is closed and cleaned up; ideal for tearing down any per-window live subscriptions ([`tauri::WindowEvent`](https://docs.rs/tauri/latest/tauri/enum.WindowEvent.html)).
- **Application event loop (`App::run`)**:
  - Call `.build(tauri::generate_context!())?.run(|app_handle, event| { ... })` instead of `.run(tauri::generate_context!())` to intercept `RunEvent` ([`tauri::App::run`](https://docs.rs/tauri/latest/tauri/struct.App.html#method.run), [`tauri::RunEvent`](https://docs.rs/tauri/latest/tauri/enum.RunEvent.html)).
  - `RunEvent::ExitRequested { api, code, .. }`: Fires when all windows are closed or `app.exit()` is called; can call `api.prevent_exit()` or trigger async graceful shutdown before exiting.
  - `RunEvent::Exit`: Fires right as the event loop terminates; suitable for synchronous final teardown (cancelling global `CancellationToken`, closing upstream sockets, checkpointing/closing SQLite).
- **Caveat**: Forced process termination (`SIGKILL`, Task Manager) bypasses all window/run events, so SQLite should remain in WAL mode with normal durability rather than relying on exit hooks for data integrity.

---

## 5. Primary Sources

- Tauri v2 SvelteKit Guide: https://v2.tauri.app/start/frontend/sveltekit/
- Tauri v2 Vite Guide: https://v2.tauri.app/start/frontend/vite/
- Tauri v2 Configuration Reference: https://v2.tauri.app/reference/config/
- Tauri v2 Calling Rust from the Frontend: https://v2.tauri.app/develop/calling-rust/
- Tauri v2 Calling the Frontend from Rust: https://v2.tauri.app/develop/calling-frontend/
- Tauri v2 JS API (`@tauri-apps/api/core`): https://v2.tauri.app/reference/javascript/api/namespacecore/
- Tauri v2 JS API (`@tauri-apps/api/event`): https://v2.tauri.app/reference/javascript/api/namespaceevent/
- Tauri v2 Store Plugin: https://v2.tauri.app/plugin/store/
- Rust Docs — `tauri::ipc::Channel`: https://docs.rs/tauri/latest/tauri/ipc/struct.Channel.html
- Rust Docs — `tauri::Emitter`: https://docs.rs/tauri/latest/tauri/trait.Emitter.html
- Rust Docs — `tauri::Builder::on_window_event`: https://docs.rs/tauri/latest/tauri/struct.Builder.html#method.on_window_event
- Rust Docs — `tauri::WindowEvent`: https://docs.rs/tauri/latest/tauri/enum.WindowEvent.html
- Rust Docs — `tauri::RunEvent`: https://docs.rs/tauri/latest/tauri/enum.RunEvent.html
- Rust Docs — `tauri::App::run`: https://docs.rs/tauri/latest/tauri/struct.App.html#method.run
- Rust Docs — `tauri::webview::WebviewWindowBuilder::data_directory`: https://docs.rs/tauri/latest/tauri/webview/struct.WebviewWindowBuilder.html#method.data_directory
- SvelteKit `adapter-static`: https://svelte.dev/docs/kit/adapter-static
- SvelteKit Single-Page Apps: https://svelte.dev/docs/kit/single-page-apps
- SvelteKit 3 Migration Guide: https://svelte.dev/docs/kit/migrating-to-sveltekit-3
- `@sveltejs/adapter-static` on npm: https://www.npmjs.com/package/@sveltejs/adapter-static
- Vite 8 Migration Guide: https://vite.dev/guide/migration
