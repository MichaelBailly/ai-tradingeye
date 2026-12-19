# Typed Tauri Commands and Acknowledged Live Delivery

> Electron amendment: Superseded: Rust modules, worker ownership, Tauri commands, and Channels below describe the retired desktop implementation. See [ADR-0016](0016-electron-bun.md) and the [current architecture](../desktop-architecture.md).

For the planned desktop port, replace HTTP request/response transport with explicit typed Tauri commands and SSE with one ordered, subscription-scoped `Channel` per chart window. Keep Market Data Session and Drawing Editing in the frontend, with Rust owning Data Provider networking, repositories, and shared live hubs, as established in [ADR-0012](0012-tauri-rust-backend-and-persistence.md). This is a planning decision agreed in [Decide Tauri IPC command contract and live Forming Candle streaming boundary](https://github.com/MichaelBailly/ai-tradingeye/issues/110); the port is not implemented.

Use application-level acknowledgements to bound both queued records and outstanding Channel delivery. An overflow or delivery timeout invalidates the subscription and requires historical refresh before replacement; silently coalescing updates could corrupt monthly volume or lose Candle transitions. Subscription tokens, generation checks, explicit teardown, page-load cleanup, and a lease protect against asynchronous cancellation races and abandoned renderers. The implementation contract is [Tauri IPC Contract](../specs/tauri-ipc-contract.md).

## Considered Options

- **Retain HTTP-shaped frontend adapters:** rejected because typed results remove response parsing and HTTP status handling from the desktop Market Data Session interface.
- **Tauri Events for live delivery:** rejected in favor of a dedicated ordered Channel carrying both connection status and Forming Candle records for one subscription.
- **Unacknowledged Channel sends or an unbounded queue:** rejected because successful send does not establish that the frontend has applied the data, and a paused renderer must not accumulate unlimited pending delivery.
- **Coalesce all updates to the latest value:** rejected because the existing daily/monthly and partial-volume merge rules require preserving semantic ordering.
- **Cancel every superseded read in Rust:** deferred; frontend generation checks suppress obsolete results while bounded historical/catalog requests may finish. Live subscriptions have explicit cancellation. Writes finish and are never automatically retried after uncertain completion.

## Consequences

This selectively supersedes the HTTP/SSE transport assumptions in [ADR-0007](0007-market-data-session-boundary.md), [ADR-0008](0008-server-proxied-kraken-market-data.md), and [ADR-0009](0009-multi-provider-instruments-and-alpaca-stocks.md), preserving their domain, cache, aggregation, and stale-state behavior. Kraken monthly aggregation remains in the frontend; Alpaca aggregation and the shared subscription readiness rules in [ADR-0011](0011-alpaca-shared-feed-subscriptions.md) remain in Rust. The later [lifecycle resolution](https://github.com/MichaelBailly/ai-tradingeye/issues/112#issuecomment-7754293756) explicitly supersedes the original ordinary-upstream-reconnect exception: established connection recovery now requires historical gap repair and fresh-token resume after a non-stale baseline. IPC continuity loss retains the same stricter safeguards. See the [integrated port specification](../specs/tauri-port.md).

Drawing refresh failures become visible errors instead of successful empty lists; known Drawings remain available. Drawing Template rename still increments revision without requiring an expected revision, while overwrite and delete retain revision predicates. No new glossary terms are needed: subscription tokens and delivery frames describe transport implementation, not Chart Viewer domain concepts.
