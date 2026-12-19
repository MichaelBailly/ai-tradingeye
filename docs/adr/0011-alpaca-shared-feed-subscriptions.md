# Shared Alpaca Feed Subscriptions with Confirmed Readiness

> Electron amendment: The domain behavior below remains relevant; historical hosting and transport descriptions are superseded. See [ADR-0016](0016-electron-bun.md) and the [current architecture](../desktop-architecture.md).

Alpaca subscription state belongs to a Ticker and upstream feed, while each Instrument/Timeframe channel retains its own Candle aggregation and replay. A dedicated Alpaca subscription module owns shared channel membership, acknowledgement, rejection, and request deadlines so every dependent chart, including later subscribers, observes the same feed state. This extends ADR-0009 without changing Kraken or the browser/SSE interfaces.

[Alpaca returns the full subscription state](https://docs.alpaca.markets/us/docs/streaming-market-data#subscription) without request identifiers. We serialize subscribe and unsubscribe operations per Ticker/feed across the socket, accepting intraday readiness only when both `bars` and `updatedBars` are confirmed, and daily readiness when `dailyBars` is confirmed. Queued and pending feeds report Reconnecting, acknowledged feeds report Live or Delayed, and rejected feeds report Stale without disrupting other acknowledged feeds.

## Considered Options

- Collecting affected channels before clearing shared pending state fixes registration-order dependence but leaves rejection and later-subscriber behavior spread across channels.
- Concurrent subscription requests are faster during initial setup but cannot attribute an unqualified subscription error to one request. Serialization accepts that latency to isolate rejections.
- Advancing the queue after an acknowledgement timeout risks applying a late response to the next request. Instead, a 10-second deadline or contradictory subscription state closes the shared socket and recovers through reconnect backoff, temporarily interrupting otherwise healthy feeds.

## Consequences

- Subscription timeouts and uncertain-state recovery count as consecutive connection failures, with Stale after three failures and exponential backoff capped at 30 seconds. Authentication alone does not reset the failure streak; confirmed subscription progress does.
- Rejected feeds retry on a new authenticated connection. They do not retry merely because a sibling Timeframe joins or capacity becomes available. Removing their final channel discards rejection so a later subscription can try again.
- Channel teardown keeps its five-second grace period and Candle replay. An in-flight operation must resolve before sending a necessary unsubscribe. When all channels are gone, closing the socket cancels outstanding work.
- Capacity counts distinct Tickers across both feeds. The oldest fully idle Ticker can be evicted early, and its removals must be acknowledged before a replacement subscribes. Alpaca remains the final authority when all existing Tickers are active.
- A subscription response must preserve other acknowledged feeds. Incomplete or unrelated responses cannot advance the queue; contradictory state or a subscription error without an in-flight request requires connection recovery.
- Market closure cancels queued/in-flight work and acknowledgement timers, displays Market Closed for all channels, and permits fresh subscriptions at the next opening. Market-clock failure displays Stale.
- Hub-interface tests with fake sockets and timers cover shared rejection, request attribution, readiness, lifecycle, capacity, and recovery.

## Desktop port amendment

Preserve the shared-feed readiness/state-machine rules. A single-owner Rust task with bounded messaging replaces the Node hub; IPC replaces SSE. Coordinated historical replacement invalidates affected aggregation/replay without introducing database access in the hub. The [integrated port specification](../specs/tauri-port.md) and its linked resolution comments define the planned desktop requirements; the current web runtime is not changed by this amendment.
