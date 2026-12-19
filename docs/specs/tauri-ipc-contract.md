# Tauri IPC Contract

> Historical Tauri migration record. Commands, source paths, test counts, platform prerequisites, and release evidence below describe the retired implementation. For the current application, use [desktop setup](../desktop-setup.md), [Electron architecture](../desktop-architecture.md), [Electron IPC](electron-ipc-contract.md), and [Electron release verification](electron-release-verification.md). This record does not establish Electron release acceptance.

Status: agreed planning specification for the desktop-only port, not implemented. Decision: [Decide Tauri IPC command contract and live Forming Candle streaming boundary](https://github.com/MichaelBailly/ai-tradingeye/issues/110). Rationale: [ADR-0013](../adr/0013-tauri-ipc-and-live-delivery.md). This specifies frontend/Rust communication; the integrated [desktop port specification](tauri-port.md) supplies credential UX, SPA startup, lifecycle and provider-hub requirements.

## Ownership and serialization

The framework-independent Market Data Session retains selection, loaded identity, historical Candles, precision, catalog loading, live merging, and loading/error/stale state. Drawing Editing retains optimistic editing, queued writes, and Instrument isolation. The route retains desktop selection remembering and coordination; browser navigation is replaced by Rust-managed startup preferences. Rust commands delegate to the modules defined by [ADR-0012](../adr/0012-tauri-rust-backend-and-persistence.md); provider protocols and SQLite never enter the frontend.

Frontend transport adapters encapsulate `invoke` and `Channel`. Replace the session's HTTP `Response` interface with typed async results, preserving race checks after completion and validation. Tests inject these same operation-oriented interfaces. Do not retain a fake HTTP response layer or move session state into Rust.

Command names use snake_case; argument and serialized DTO fields use camelCase. Invoke arguments use the named fields in the table below. Rust commands return `Result<T, IpcError>`: successful values resolve, serialized errors reject. Delete/unit success resolves `null`. Business errors carry no HTTP status. Rust validates all arguments; TypeScript types do not replace runtime validation.

## Request/response commands

Types named below retain the current domain fields from `src/lib/types/market.ts`, `src/lib/types/drawings.ts`, `src/lib/types/drawingTemplates.ts`, and `src/lib/live/formingCandle.ts`. Drawing and Drawing Template inputs remain discriminated by type and matching style.

| Command                      | Arguments                                                   | Successful result                        |
| ---------------------------- | ----------------------------------------------------------- | ---------------------------------------- |
| `list_instruments`           | `query?: string`                                            | `InstrumentsResponse`                    |
| `load_candles`               | `instrument: string, timeframe: Timeframe`                  | `CandlesResponse`                        |
| `list_drawings`              | `instrument: string`                                        | `{ instrument, drawings: Drawing[] }`    |
| `create_drawing`             | `input: CreateDrawingInput`                                 | `Drawing`                                |
| `update_drawing`             | `id: string, input: UpdateDrawingInput`                     | `Drawing`                                |
| `delete_drawing`             | `id: string`                                                | `null`                                   |
| `list_drawing_templates`     | `type: DrawingType`                                         | `{ type, templates: DrawingTemplate[] }` |
| `create_drawing_template`    | `input: CreateDrawingTemplateInput`                         | `DrawingTemplate`                        |
| `rename_drawing_template`    | `id: string, name: string`                                  | `DrawingTemplate`                        |
| `overwrite_drawing_template` | `id: string, revision: number, style: DrawingTemplateStyle` | `DrawingTemplate`                        |
| `delete_drawing_template`    | `id: string, revision: number`                              | `null`                                   |

`DrawingTemplateStyle` here denotes the existing complete type-specific style union. Rust validates it against the stored template's Drawing type. Rename is name-only and increments revision without an expected-revision predicate. Overwrite and delete compare the supplied revision atomically. Name conflicts are explicit errors, never implicit overwrite. Preserve trimmed, case-insensitive name uniqueness within Drawing type and normalized-name/ID list order.

Instrument/Timeframe are explicit and nonempty at the IPC seam. The frontend applies the current startup defaults (`KRAKEN:BTC/USD`, `1D`); IPC does not silently default missing arguments. Preserve canonical Instrument normalization and Exchange/Data Provider separation. `list_instruments.query` uses current catalog search/ranking. Supported Timeframes are `1H`, `4H`, `1D`, `1W`, `1M`; Drawing types include Rectangle, Fibonacci Retracement, and Ray.

`InstrumentsResponse` retains `instruments`, `stale`, `syncedAt`, optional provider availability/reasons, and optional `error`. `CandlesResponse` retains `instrument`, `timeframe`, `candles`, `stale`, and optional `error`. A successful stale fallback with an error message remains usable data, not a rejected command. Throw only when no service result can be produced; preserve current empty/stale service outcomes rather than inferring failure from array length.

Candles retain `openTime, open, high, low, close, volume, isClosed`. Candle and Drawing anchor times are Unix seconds; Drawing/Template `createdAt`/`updatedAt` and catalog `syncedAt` retain current millisecond units. Values crossing JSON are finite numbers; identifiers remain strings and revisions positive JavaScript-safe integers. No BigInt or serialized NaN/Infinity.

Port existing validators and their normalization/default behavior, including partial Drawing styles filled from defaults/existing style, complete Template styles, anchor-time rounding, positive prices, distinct Ray anchors, and existing Fibonacci level/style limits. Do not add a new template-name length limit or silently tighten existing domain ranges as part of this transport change.

## Errors and frontend publication

```ts
type IpcError = {
	code:
		| 'invalid_input'
		| 'not_found'
		| 'template_name_conflict'
		| 'template_revision_conflict'
		| 'provider_unavailable'
		| 'provider_failure'
		| 'provider_authentication_failed'
		| 'provider_feed_access_denied'
		| 'storage_failure'
		| 'subscription_superseded'
		| 'internal';
	message: string;
};
```

Messages are readable and exclude credentials, raw provider bodies containing secrets, and SQL/internal traces. Stable codes control behavior; messages are not parsed. Provider availability in catalog responses remains available independently of command failure. Unexpected invoke/serialization errors become local transport failures rather than being misreported as provider failures.

Known Drawing refresh failures preserve the loaded collection and expose the error; a failed first load exposes an error rather than claiming a successful empty collection. Missing Drawing deletion succeeds idempotently; missing Template deletion reports `not_found`. Missing Drawing update reports `not_found`. Distinguish stale revision from name collision.

Superseded reads may finish in Rust but cannot publish. Preserve pending-selection deduplication, explicit retries after errors, same-Instrument history retention, and empty history on failed different-Instrument selections. Catalog loading stays lazy, retaining existing entries on failure. Disposal remains permanent and idempotent. There is no general `cancel_request` command. Writes finish even if a dialog closes; do not retry an uncertain create/update/delete automatically. Existing Drawing Editing queues and ownership checks still apply.

## Live commands and records

The calling window is derived from Tauri invocation context, never a caller-supplied label. Each chart window owns at most one current live subscription, including pending attachment. The single-window desktop scope is unchanged.

```ts
type LiveToken = { id: string; generation: number };
type LiveRecord =
	{ kind: 'status'; status: ConnectionStatus } | { kind: 'ohlc'; update: LiveOhlcUpdate };
type LiveFrame = {
	subscription: LiveToken;
	sequence: number;
	records: LiveRecord[];
};
type LiveHealth =
	| { state: 'active' }
	| {
			state: 'resync_required';
			reason: 'overflow' | 'ack_timeout' | 'delivery_failure';
	  }
	| { state: 'expired' };
```

| Command            | Arguments                                                                                        | Successful result             |
| ------------------ | ------------------------------------------------------------------------------------------------ | ----------------------------- |
| `subscribe_live`   | `subscription: LiveToken, instrument: string, timeframe: Timeframe, onEvent: Channel<LiveFrame>` | `{ subscription: LiveToken }` |
| `ack_live`         | `subscription: LiveToken, sequence: number`                                                      | `LiveHealth`                  |
| `unsubscribe_live` | `subscription: LiveToken`                                                                        | `null`                        |

The frontend creates a fresh UUID `id` for every subscription and a monotonically increasing safe-integer `generation` within one loaded document. Install `onmessage` and record the token before invoking subscribe: Rust may replay status/data before its command resolves. Subscribe success means local registration, not upstream readiness. Connection status indicates provider readiness.

`ConnectionStatus` remains `live | delayed | market_closed | reconnecting | stale`. `LiveOhlcUpdate` retains `instrument, timeframe, volumeMode, openTime, open, high, low, close, volume, partialVolume?`; it is not a historical Candle and has no `isClosed`. Preserve finite-number checks and existing `total`/`daily` volume modes. Daily mode is only valid for monthly updates without `partialVolume`; partial-volume totals must not replace a larger historical baseline. Frames contain only the registered Instrument and Timeframe's normalized updates.

Both record kinds share one ordered Channel and one sender task. Preserve hub callback order, including latest-value replay for joining subscriptions; do not infer `live` merely from successful IPC registration. Kraken monthly subscriptions still relay daily contributions for frontend monthly merging. Alpaca updates remain timeframe-ready from Rust. Rust live hubs remain database-decoupled.

## Replacement and cleanup

The frontend serializes subscribe/unsubscribe operations, while immediately advancing its local generation to suppress old callbacks. Rust validates arguments and reserves the current token under a short registry lock before asynchronous attachment. Reject older/equal generations as superseded; tokens are never reused. Retain the document's highest generation after unsubscribe, failure, or expiry so delayed registration cannot recreate an abandoned subscription. Capture an internal document epoch and recheck epoch/token after every asynchronous attachment step. Pending work must release an acquired hub handle if cancellation wins. Never hold a registry lock while doing networking, waiting for acknowledgement, or sending IPC.

A valid newer subscribe releases the prior pending/active subscription before attaching its replacement. A failed replacement leaves no phantom active subscription. Unsubscribe is idempotent and only affects the matching token in the calling window; late cleanup for an older token cannot cancel the replacement. Token-mismatched acknowledgements return `expired` without changing the current subscription.

Frontend selection/disposal clears callbacks, timers, recovery work, and local queues immediately, then requests teardown. Live follows the **loaded** selection, not merely the requested selection. A history refresh for transport recovery is an explicit session operation that bypasses successful-selection deduplication while retaining normal request ownership checks.

Rust releases hub handles, sender work, pending records, Channel clones, and timers on explicit unsubscribe, replacement, Channel send failure, delivery timeout, lease expiry, WebView top-level page-load start, window destruction, and app exit. Page-load start invalidates the internal document epoch, clears generation tracking for the next document, and cancels pending attachment; Svelte client-side query changes do not constitute a full page load. Teardown must also handle immediate synchronous replay callbacks racing with cancellation. Use the same idempotent cleanup path everywhere. Releasing a hub handle preserves provider grace-period behavior; it need not immediately close the shared upstream socket.

Frontend `Channel` has no explicit close operation; drop every Rust clone and remove frontend references/handlers. Do not assume a successful `send` proves renderer liveness. A periodic acknowledgement renews the lease even when the market is idle or closed.

## Bounded delivery and recovery

Initial implementation constants below are transport budgets, tunable through tests without changing domain semantics:

| Budget                                     | Initial value                                            |
| ------------------------------------------ | -------------------------------------------------------- |
| Records in one frame                       | at most 32                                               |
| Serialized frame size, including envelope  | at most 64 KiB UTF-8                                     |
| Unacknowledged frames                      | at most one                                              |
| Pending unsent records                     | at most 256                                              |
| Pending serialized record bytes            | at most 256 KiB UTF-8                                    |
| Frame acknowledgement deadline             | 30 seconds from send                                     |
| Idle frontend health/lease acknowledgement | every 15 seconds                                         |
| Subscription lease                         | 60 seconds since registration/last valid acknowledgement |
| Frontend live-command observation deadline | 10 seconds                                               |

All staging, provider-to-delivery queues, and Channel delivery for a subscription must fit these bounds; an unbounded intermediary would defeat the contract. Batching may split provider update arrays into ordered individual records. A single record too large for a frame triggers overflow. Keep only one small terminal health entry per window, replacing it on a newer registration or clearing it on teardown. No append-only terminal history or separate unbounded control queue.

Sequence starts at 1 per token. Rust sends at most one frame, then awaits application acknowledgement before sending another. The frontend validates and applies every record in order to the live/session callback before acknowledging; canvas rendering is outside this acknowledgement. Initial idle `ack_live` uses sequence 0, and later idle calls repeat the last applied sequence. Duplicate/already acknowledged sequences are harmless; an acknowledgement ahead of the sent sequence is `invalid_input` and does not renew the lease. Poll/ack calls are serialized, with at most one outstanding health invocation.

On count/byte overflow or the acknowledgement deadline, stop delivery and release the hub subscription immediately. Discard unsent records and retain `resync_required` for the matching token, discoverable through `ack_live`; do not attempt to send a control message behind a stalled Channel. A send failure uses the same path with `delivery_failure`. At most the single already-sent frame can still arrive. The frontend can observe health after applying that frame, or through its idle poll. A missing/lease-expired token returns `expired`, also requiring refresh before replacement. Terminal health does not retain Channel/hub resources and its reason is checked before sequence handling.

The frontend transitions to stale, invalidates the token and late callbacks, unsubscribes, explicitly reloads historical Candles for the still-current Instrument/Timeframe, and subscribes with a new token only after a non-stale refresh succeeds. A stale historical fallback is displayed but is not sufficient to resume after transport loss. Failed refresh preserves same-Instrument history as stale with a retry action. Recovery is single-flight, cancelled by selection/disposal, and uses the existing historical/monthly baseline-reset logic. Never mix the invalid old monthly accumulator with a refreshed baseline.

Malformed records, mismatched identities, unexpected sequence gaps, and callback-application errors invalidate the stream and take the same frontend refresh path; no acknowledgement is sent for a failed batch. IPC setup/health failures retry with 1-second exponential backoff capped at 30 seconds, becoming stale after three consecutive failures. Clear the IPC failure count only on successful registration plus a successful health/processing acknowledgement. If registration completion is uncertain or live continuity was lost, refresh before replacement; never retry the same token blindly. Best-effort token-specific unsubscribe and replacement/lease cleanup handle uncertain completion. This is snapshot refresh recovery, not a durable event log or a promise to reconstruct every missed live update.

A live-command observation timeout marks local delivery stale immediately and invalidates callbacks; it does not cancel the underlying native invocation. Do not accumulate unresolved retries: defer further calls of that live operation until its underlying invocation settles or the document reloads. A late subscribe completion is cleaned up by its token and cannot publish; lease expiry reclaims it even if the bridge never recovers. Once the bridge responds, recover through historical refresh before replacement. Unsubscribe remains best-effort and cannot block local disposal indefinitely.

## Reconnect and status ownership

Rust owns upstream connection/reconnect state, including existing backoff, per-subscription rejection, Alpaca shared feed acknowledgement/readiness, market-clock state, delayed-feed labeling, and grace/capacity behavior. Preserve stale-after-three and confirmed-progress reset rules where they currently apply. Rust retains shared upstream ownership during an outage. After an established upstream connection drops and recovers, Market Data Session pauses live application, invalidates the old token, refreshes the current selection’s historical Candles, resets its merge baseline, and resumes with a fresh token only after a non-stale baseline. Coalesce this with sleep/resume, network and IPC recovery; preserve available Candles, Drawings and Viewport, and reject superseded selection results. This explicitly supersedes the earlier ordinary-upstream-reconnect exception under the [lifecycle resolution](https://github.com/MichaelBailly/ai-tradingeye/issues/112#issuecomment-7754293756). Shared provider connections remain independently managed by Rust.

The frontend owns local IPC setup/delivery health. Effective status is the worse of local IPC health and provider status (`stale` before `reconnecting`, otherwise provider `live/delayed/market_closed`). Historical REST-result staleness, now command-result staleness, retains precedence in Market Data Session. SSE headers, comment keepalives, EventSource, and its browser-network reconnect loop disappear; the idle acknowledgement above serves local subscription health instead.

## Implementation verification requirements

These are checks for the future port, not claims about code implemented by this documentation change:

- Command tests cover typed success/error serialization, explicit required arguments, stale-but-usable results, canonical IDs, timestamp units, all Drawing types and normalization, name conflicts, and atomic Template overwrite/delete conflicts. Test Drawing delete idempotence separately from Template missing-target failure.
- Session/adapter tests preserve lazy catalog loading, selection deduplication/retry, obsolete invoke completions, disposal, same/different-Instrument failure behavior, independent Drawing loading, and visible Drawing refresh errors retaining known data.
- Live tests use controlled callbacks/timers to cover replay before subscribe resolves, delayed superseded registration, old-token cleanup, synchronous cancellation during attachment, replacement, page-load/window/app teardown, no-traffic lease expiry, and release of every Channel clone/hub handle.
- Delivery tests hold an acknowledgement, burst records past each count/byte limit, and verify bounded intermediary/in-flight state, preserved order/volume metadata, duplicate/future acknowledgements, stalled callbacks, send failure, and terminal-state discovery. A paused renderer must not cause unbounded Channel sends.
- Recovery tests prove a real history reload bypasses selection deduplication, resets the monthly baseline, rejects stale fallback as a resume condition, and does not reopen a stream after selection/disposal. Cover failure after an uncertain subscribe and resumed operation following lease expiry.
- Provider tests preserve shared hubs/readiness, Kraken monthly and Alpaca aggregation, delayed/closed statuses, rejection isolation, and established-connection reconnect with coordinated historical repair and a fresh subscription token.

## Desktop startup, settings, and shutdown commands

These additions follow the [final integration decision](https://github.com/MichaelBailly/ai-tradingeye/issues/118). All use the same named camelCase arguments, snake_case commands, finite JSON values, runtime validation and error conventions as the commands above. They expose no arbitrary SQL, filesystem paths or provider URLs.

| Command                        | Arguments                           | Successful result                                                                                     |
| ------------------------------ | ----------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `get_startup_state`            | none                                | `{ state: 'initializing' }` or `{ state: 'ready' }`                                                   |
| `load_preferences`             | none                                | `{ preferences: DesktopPreferences, warning: string \| null }`                                        |
| `save_preferences`             | `preferences: DesktopPreferences`   | `null`                                                                                                |
| `get_provider_configuration`   | none                                | `ProviderConfiguration`                                                                               |
| `test_provider_configuration`  | `input: ProviderConfigurationInput` | `{ valid: true }`                                                                                     |
| `apply_provider_configuration` | `input: ProviderConfigurationInput` | `ProviderConfiguration`                                                                               |
| `clear_provider_credentials`   | none                                | `ProviderConfiguration`                                                                               |
| `prepare_shutdown`             | none                                | `{ state: 'ready' }` or `{ state: 'blocked', reason: 'timeout' \| 'write_failure', message: string }` |

`DesktopPreferences` is a complete validated snapshot: `instrument`, `timeframe`, `chartAppearance`, `indicatorPreferences`, `rsiPaneHeight`, `priceScale`, `timezone`, and `drawingDefaults`. Reuse current domain field structures/ranges for appearance, Indicator settings, scales/timezone and type-specific Drawing defaults; do not invent alternate representations. The versioned JSON storage envelope is private to Rust, not a caller-controlled path/version. Rust merges defaults and validates individual stored fields before returning the snapshot. Invalid submitted values reject with `invalid_input` rather than silently accepting invalid drafts. The frontend serializes saves and sends the latest snapshot; Rust serializes file operations with atomic replacement. No active gesture, Viewport, open dialog or selected Drawing is persisted. An unreadable/unsupported file is preserved and reported through `warning`; replacement requires an explicit user recovery action, never an automatic startup save.

`ProviderConfiguration` is `{ alpaca: { configured: boolean, feed: 'delayed_sip' | 'sip' | 'iex', paper: boolean } }`. Availability/status continues through existing catalog/live results. `ProviderConfigurationInput` is `{ credentials: { keyId: string, secretKey: string } | null, feed: 'delayed_sip' | 'sip' | 'iex', paper: boolean }`. Null credentials explicitly retain the saved pair, allowing feed/account edits without returning secrets; when no complete saved pair exists, testing/applying requires a complete replacement pair. Empty/incomplete replacements are invalid. Clearing is a separate confirmed UI action, retaining feed/account settings and cached data. Neither success nor failure echoes secrets.

Test validates authentication and selected-feed access without saving/activating. Add `provider_authentication_failed` and `provider_feed_access_denied` to `IpcError.code`; network/other provider failures retain `provider_failure`. Apply validates before committing, serializes configuration changes and guards generations; obsolete validation cannot activate settings. Persistence failure returns `storage_failure` and leaves prior saved/active settings in force. Save provider settings and required feed-cache deletion transactionally before activating the new configuration. After commitment, invalidate old operations, reconnect and reload; subsequent provider connection failure is reported as current availability/status, never falsely reported as a failed database save. Clear disconnects and disables Stocks without deleting history or Drawings. Full invalidation/refresh behavior follows the port specification.

Startup initialization begins once in Rust composition. `get_startup_state` observes it without restarting migrations. Database initialization failure rejects with sanitized `storage_failure`; keep the shell visible, preserve files, and offer retry by restarting initialization/application after the underlying issue is corrected. No chart commands are enabled before ready. Preference warnings do not relax this database gate and do not block chart use.

Close orchestration first prevents the OS close and asks frontend Drawing Editing/configuration owners to flush/drain existing queues. It then invokes `prepare_shutdown`, which awaits backend writes and coordinates cleanup. The frontend owns a single overall five-second deadline covering both phases; timeout or a blocked result keeps the window open with Retry, Cancel Close, Quit Anyway. Do not start a second five-second allowance after frontend flushing. `prepare_shutdown` does not destroy the window, replay mutations, or permanently disable activity when close is cancelled. Desktop lifecycle authorizes final destruction only after successful preparation or explicit Quit Anyway. Repeated preparation observes outstanding work; uncertain mutations are never blindly retried.

## Tauri references

- [Rust Channel lifecycle and ordering](https://docs.rs/tauri/latest/tauri/ipc/struct.Channel.html): last-clone drop notifies the frontend and unregisters its callback; ordering is built in, application processing acknowledgement is additional.
- [JavaScript Channel](https://v2.tauri.app/reference/javascript/api/namespacecore/#channel): frontend callback installation and channel arguments.
- [WebView page-load hook](https://docs.rs/tauri/latest/tauri/webview/struct.WebviewWindowBuilder.html#method.on_page_load): Started/Finished lifecycle notification for full document loads.
