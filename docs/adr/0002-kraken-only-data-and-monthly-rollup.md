# Kraken-Only Market Data with Synthesized Monthly Candles

The direct browser WebSocket transport decision below is superseded by [ADR-0008](0008-server-proxied-kraken-market-data.md), and Kraken-only sourcing is superseded by [ADR-0009](0009-multi-provider-instruments-and-alpaca-stocks.md). Monthly `1M` synthesis from `1D` candles remains in effect for Kraken crypto **Pairs**. [ADR-0014](0014-monday-utc-kraken-weekly-candles.md) supersedes native `1W` sourcing and its historical-depth estimate with Monday UTC weeks aggregated from daily Candles.

We will source all cryptocurrency market data exclusively from Kraken's public APIs: the SvelteKit server proxies and caches REST `/0/public/OHLC` and `/0/public/AssetPairs` in SQLite, while the browser connects directly to Kraken WebSocket v2 (`wss://ws.kraken.com/v2`) for real-time updates to the forming candle. Because Kraken does not offer a native monthly interval, `1M` candles are synthesized by aggregating `1D` candles into UTC calendar months.

## Considered Options

- **Multi-provider backfill (e.g., Binance or CryptoCompare) or Kraken CSV archives**: Rejected for v1 to keep the data model single-source and zero-config (no API keys or bulk import pipeline).
- **Server-proxied WebSocket / SSE fan-out**: Rejected to avoid stateful server connection management and minimize live tick latency.

## Consequences

- Initial historical depth per pair is bounded by Kraken's 720-candle REST cap (30 days on `1H`, 120 days on `4H`, ~2 years on `1D`, ~13.8 years on `1W`, and ~24 months on synthesized `1M`), and grows forward as SQLite caches new candles over time.
- Live updates on `1M` must subscribe to Kraken's `1D` (`1440`) WebSocket channel and roll the incoming daily bar into the current UTC month's forming candle.

[ADR-0015](0015-automatic-kraken-archive-history.md) reopens the archive-import exclusion for automatic daily history on displayed Kraken charts.
