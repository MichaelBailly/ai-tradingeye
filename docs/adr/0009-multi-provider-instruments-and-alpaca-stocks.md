# Multi-Provider Instruments and Server-Proxied Alpaca US Stocks

> Electron amendment: The domain behavior below remains relevant; historical hosting and transport descriptions are superseded. See [ADR-0016](0016-electron-bun.md) and the [current architecture](../desktop-architecture.md).

We are expanding the chart viewer from Kraken-only cryptocurrencies to a multi-asset viewer supporting Kraken crypto **Pairs** and Alpaca US **Stocks** (and future crypto **Exchanges**). Every chartable asset is modeled as an **Instrument** keyed as `<EXCHANGE>:<SYMBOL>` (e.g., `KRAKEN:BTC/USD`, `NASDAQ:AAPL`, `NYSE:BRK.B`, `ARCA:SPY`), separating the trading or listing **Exchange** from the upstream **Data Provider** (`Kraken`, `Alpaca`). All Alpaca REST and WebSocket traffic stays server-side behind a provider-agnostic server transport boundary, extending [ADR-0008](0008-server-proxied-kraken-market-data.md) and superseding the Kraken-only scope of [ADR-0002](0002-kraken-only-data-and-monthly-rollup.md).

## Considered Options

- **Keep `Pair` unprefixed or key stocks by `US:<TICKER>`**: Rejected so multi-exchange crypto (`KRAKEN:BTC/USD` vs. future `BINANCE:BTC/USD`) and exchange-qualified US equities (`NASDAQ:AAPL`, `NYSE:IBM`, `ARCA:SPY`) share one uniform identity across URLs (`?instrument=<EXCHANGE>:<SYMBOL>&tf=<TF>`), SQLite, and **Drawings**. Legacy `?pair=` URLs are removed rather than maintained, and local SQLite takes a clean schema reset.
- **Default to Alpaca `iex` feed**: Rejected because IEX covers only ~2–4% of US market volume. Defaulting `ALPACA_DATA_FEED` to `delayed_sip` gives 100% consolidated volume on a free Basic account (accepting the 15-minute delay), while keeping `sip` and `iex` configurable via environment variables.
- **Resample `30Min` bars into `09:30 ET`-anchored `1H`/`4H` candles**: Rejected for v1 to keep intraday ingestion simple; Alpaca's native `1Hour` and `4Hour` bars are filtered to Regular Trading Hours (`09:30–16:00 ET`) directly, accepting that the opening `09:00` clock-hour bar may include pre-market activity.
- **Browser-side aggregation of raw Alpaca WebSocket bars**: Rejected so `/api/live` SSE and the browser Market Data Session remain provider-agnostic, and switching the server-to-Alpaca transport (e.g., from WebSocket to REST polling) requires zero client changes.

## Consequences

- **Zero-config crypto preserved**: `ALPACA_API_KEY_ID` and `ALPACA_API_SECRET_KEY` are optional; without them, Kraken crypto continues working normally and US **Stocks** are gracefully disabled. Trading API calls (`/v2/assets`, `/v2/clock`) default to the paper endpoint (`ALPACA_PAPER=true`) with `ALPACA_PAPER=false` selecting live.
- **Delayed SIP & split consistency**: In `delayed_sip` mode, REST `/v2/stocks/bars` requests clamp `end` behind the 15-minute delay window to avoid Alpaca `403` errors. Stock **Candles** use `adjustment=split` with bounded initial lookback per **Timeframe** (~90 trading days `1H`, ~1 year `4H`, ~5 years `1D`, ~10 years `1W`/`1M`), native `1M` bars, and automatic overlap-check invalidation on incremental refresh to clear stale pre-split cache rows.
- **Server-side live aggregation & status**: The Alpaca live hub subscribes to `bars`/`updatedBars` and `dailyBars` on `wss://stream.data.alpaca.markets/v2/<feed>`, rolls them up server-side into timeframe-ready **Forming Candles**, evicts idle grace-period channels near the 30-symbol free-tier cap, and surfaces upstream limit errors as `stale`. Connection status distinguishes `Delayed 15m` (during US RTH on `delayed_sip`) and `Market Closed` (via cached `/v2/clock`, pausing the candle close countdown) alongside `Live`, `Reconnecting`, and `Stale`.
- **Listing-exchange transfers**: Because US **Stocks** are keyed by `<EXCHANGE>:<TICKER>`, a rare primary-listing transfer (e.g., `NYSE` → `NASDAQ`) changes the canonical **Instrument** key.

## Desktop port amendment

Instrument identity and provider behavior remain. Rust replaces server hosting; in-app SQLite provider settings replace environment credentials. Credentials are unencrypted at rest and never returned to the frontend. The exact delayed-SIP historical cutoff is now minus sixteen minutes, mapped to sip with split adjustment, as settled by the live-hub resolution. The [integrated port specification](../specs/tauri-port.md) and its linked resolution comments define the planned desktop requirements; the current web runtime is not changed by this amendment.
