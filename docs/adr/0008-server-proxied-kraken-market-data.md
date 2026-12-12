# Server-Proxied Kraken Market Data with Synthesized Monthly Candles

All external Kraken connections originate from the SvelteKit server. The server proxies REST market data and shares one lazy, reference-counted Kraken WebSocket v2 connection across active live subscriptions. Browsers receive live updates through same-origin `GET /api/live` Server-Sent Events (extended to multi-provider **Instruments** in [ADR-0009](0009-multi-provider-instruments-and-alpaca-stocks.md)). This supersedes ADR-0002's direct browser WebSocket decision and preserves the Market Data Session boundary in ADR-0007.

## Considered Options

- **Direct browser WebSockets**: multiply upstream connections across tabs and expose vendor connectivity to the browser.
- **Browser-to-server WebSockets**: require bidirectional infrastructure for a feed that only needs server-to-browser events.

## Consequences

- The server hub relays updates in memory, replays the latest snapshot to new subscribers, and releases unused channels after a grace period. It never writes live updates to SQLite; REST Candle loading remains the sole writer.
- SSE emits named `status` events containing a JSON string (`live`, `reconnecting`, or `stale`) and `ohlc` events containing arrays of live OHLC updates. Keepalive comments and disabled proxy buffering preserve idle streams.
- The browser live adapter owns EventSource lifecycle and explicitly closes failed streams before exponential reconnect backoff (1s, doubling to 30s). Three consecutive failures mark the link stale; an open connection resets the failure count. Selection changes and disposal release listeners, streams, and pending retries.
- Displayed connection health is the worse of browser-to-server and server-to-Kraken status (`stale` > `reconnecting` > `live`). REST staleness continues to take precedence in Market Data Session.
- `1M` maps to upstream daily updates. The existing browser Monthly Rollup Tracker merges those updates into UTC calendar months on top of the REST baseline; monthly storage and aggregation behavior stay unchanged.
- Kraken protocol parsing, outbound WebSocket types, and the Kraken WebSocket URL live under the server-only boundary. Client tests inject EventSource and timers; endpoint tests inject the outbound WebSocket and timers.
