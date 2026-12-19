# Server-Proxied Kraken Market Data with Synthesized Monthly Candles

> Electron amendment: The domain behavior below remains relevant; historical hosting and transport descriptions are superseded. See [ADR-0016](0016-electron-bun.md) and the [current architecture](../desktop-architecture.md).

We source all cryptocurrency market data exclusively from Kraken's public APIs, with all external connections originating from the SvelteKit server. The server proxies and caches REST `/0/public/OHLC` and `/0/public/AssetPairs` in SQLite, while a single shared server-side Kraken WebSocket v2 (`wss://ws.kraken.com/v2`) hub maintains reference-counted subscriptions and streams live **Forming Candle** updates to browsers over same-origin SSE (`GET /api/live`). Because Kraken does not offer a native monthly **Timeframe**, `1M` **Candles** are synthesized by aggregating `1D` **Candles** into UTC calendar months.

This supersedes ADR-0002's direct browser WebSocket decision, preserves the Market Data Session boundary in ADR-0007, and is extended to multi-provider **Instruments** (with Kraken-only sourcing superseded) in [ADR-0009](0009-multi-provider-instruments-and-alpaca-stocks.md).

## Considered Options

- **Direct browser-to-Kraken WebSocket (previous approach)**: We originally connected browsers directly to `wss://ws.kraken.com/v2` to avoid stateful server connection management, and dropped it because all connections to external systems should happen on the server rather than from the browser.
- **Inbound WebSocket server (browser ↔ SvelteKit server)**: Rejected because `@sveltejs/adapter-node` does not natively support WebSocket upgrade routes and would require a custom Node HTTP server, an extra WebSocket server dependency, and Vite dev/preview upgrade hooks; SSE works natively across `vite dev`, `vite preview`, and production Node builds with zero extra runtime dependencies.
- **Per-client upstream Kraken WebSocket**: Rejected to avoid multiplying upstream Kraken connections across open browser tabs.
- **Multi-provider backfill (e.g., Binance or CryptoCompare) or Kraken CSV archives**: Rejected to keep the data model single-source and zero-config (no API keys or bulk import pipeline).
- **Persisting live updates to SQLite or rolling up `1M` on the server**: Rejected so the live hub remains a pure, database-decoupled relay; REST `/api/candles` remains the sole writer of closed **Candles** to SQLite, and the browser continues to roll incoming `1D` live updates into the current UTC month's **Forming Candle** on top of the REST `1M` baseline.

## Consequences

- Initial historical depth per **Pair** remains bounded by Kraken's 720-candle REST cap (30 days on `1H`, 120 days on `4H`, ~2 years on `1D`, ~13.8 years on `1W`, and ~24 months on synthesized `1M`), growing forward as SQLite caches closed **Candles** over time.
- `GET /api/live` accepts canonical **Timeframes** (`1H`, `4H`, `1D`, `1W`, `1M`), maps `1M` to Kraken's `1D` (`1440`) channel server-side, validates `pair` and `tf` (HTTP 400 on invalid input), and sends periodic SSE comment keepalives with `X-Accel-Buffering: no`.
- The hub connects to Kraken lazily on the first subscriber, caches the latest live update per active `(pair, interval)` subscription to replay immediately to late-joining clients, waits a short grace period before unsubscribing after the last subscriber leaves, and closes the upstream socket once zero active subscriptions remain.
- During upstream Kraken outages, the server keeps SSE connections open and emits explicit `status` events (`live` | `reconnecting` | `stale`); the browser displays the worse of the browser↔server and server↔Kraken hops (`stale` > `reconnecting` > `live`, with `>= 3` failed reconnect attempts → `stale` on either hop). REST staleness continues to take precedence in Market Data Session. Per-subscription Kraken rejections (`success: false`) mark only that subscription's clients `stale` without disrupting other healthy **Pairs**.
- SSE emits named `status` events containing a JSON string (`live`, `reconnecting`, or `stale`) and `ohlc` events containing arrays of live OHLC updates. Keepalive comments and disabled proxy buffering preserve idle streams.
- The browser live adapter owns EventSource lifecycle and explicitly closes failed streams before exponential reconnect backoff (1s, doubling to 30s). Three consecutive failures mark the link stale; an open connection resets the failure count. Selection changes and disposal release listeners, streams, and pending retries.
- Kraken protocol parsing, outbound WebSocket types, and the Kraken WebSocket URL live under the server-only boundary. Client tests inject EventSource and timers; endpoint tests inject the outbound WebSocket and timers.

## Desktop port amendment

Rust replaces SvelteKit hosting and external connections; typed IPC/Channel replaces HTTP/SSE, headers and EventSource keepalives. Kraken historical caching and frontend monthly synthesis remain. Established upstream reconnect now requires historical repair before fresh-token resume. The [integrated port specification](../specs/tauri-port.md) and its linked resolution comments define the planned desktop requirements; the current web runtime is not changed by this amendment.

Kraken weekly sourcing and its history-depth estimate are superseded by [ADR-0014](0014-monday-utc-kraken-weekly-candles.md): Monday UTC weekly Candles now share the daily upstream channel with monthly Candles.
