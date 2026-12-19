# Separate Market Data Session from Route Coordination

> Electron amendment: The domain behavior below remains relevant; historical hosting and transport descriptions are superseded. See [ADR-0016](0016-electron-bun.md) and the [current architecture](../desktop-architecture.md).

Market-data orchestration currently lives in `+page.svelte`, coupling request races, live subscriptions, and monthly aggregation state to route rendering. We will extract a framework-independent Market Data Session owning selected and loaded Pair/Timeframe, Candles, precision, Pair catalog loading, and market loading/error/stale state behind a readable snapshot and commands, with injected HTTP and live-client adapters. This boundary makes asynchronous transitions directly testable without mounting a page; it retains the Kraken-only sourcing and monthly synthesis established in ADR-0002.

The route retains URL replacement and coordination with Drawing Editing, including resetting the active Drawing tool on Pair changes. Candle and Drawing loads start together but finish independently, so a slow Drawing request no longer delays available Candles; Drawing Editing remains responsible for its own loading, errors, and Pair isolation. URL replacement follows the requested selection immediately, while live subscriptions follow the loaded Pair/Timeframe.

## Considered Options

- **A Svelte-bound extraction:** would shorten the route but retain a framework dependency for orchestration tests.
- **A session that also owns Drawings and navigation:** would centralize coordination but couple independent owners and browser routing to market-data behavior.
- **Waiting for Drawings before publishing Candles:** preserves current timing but lets an unrelated request delay market data.

## Consequences

- Construction seeds the snapshot from server-loaded data without I/O; explicit start begins live activity. Disposal is permanent, aborts requests, disconnects, and prevents late publication. Repeated start/dispose calls are harmless; later server data does not silently replace an active session.
- Request validity must be checked after asynchronous response parsing as well as network completion. Superseded requests and callbacks after disposal cannot publish, including Pair catalog requests.
- Failed selections retain previous Candles only when the requested Pair matches the displayed Pair. A failure targeting another Pair yields an empty chart for the requested selection with its error; the requested URL remains available for retry.
- Clearing a client error must not fall back to an initial server error. Existing REST staleness precedence and monthly merge behavior remain; reconnect gap repair and inbound browser navigation are outside this extraction.
- HTTP, network, and response-parsing failures while loading the Pair catalog consistently retain available Pairs, mark the catalog stale, and clear loading. Loading remains lazy: reopening an empty switcher retries, while refreshing a populated catalog is outside this extraction.
- Repeating the selected Pair/Timeframe retries after a Candle load error or when selected and loaded identities differ. Duplicate selection of an already pending request and repetition of a successfully loaded selection are no-ops.
- Orchestration assertions move to Node tests with controlled HTTP promises and fake live callbacks. Browser tests retain route wiring, visible loading/errors, URL replacement, and Drawing coordination; Candle-merge tests retain their responsibilities, while live adapter tests follow the SSE transport established in ADR-0008.

## Desktop port amendment

The framework-independent session and Drawing separation remain. Typed IPC and client startup replace HTTP/SSE and server seeding; remembered requested selection replaces URL navigation. Historical recovery after resume/network/established upstream reconnect supersedes the earlier gap-repair exclusion. The [integrated port specification](../specs/tauri-port.md) and its linked resolution comments define the planned desktop requirements; the current web runtime is not changed by this amendment.
