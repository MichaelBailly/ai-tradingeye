# Electron IPC reference

This describes the implemented Electron bridge. The [Tauri IPC contract](tauri-ipc-contract.md) records the previous design. Shared DTOs live in `src/lib/ipc/types.ts`; the typed adapters beside it define each command's arguments and results. See [architecture](../desktop-architecture.md) for process ownership.

## Bridge and errors

`desktop/preload.ts` exposes `window.desktop.invoke`, `onFrame`, `onClose`, and `destroy`. `invoke` sends a command and serializable arguments over Electron's `command` channel. The main process returns a value or a structured error; preload preserves error codes across context isolation. Unknown failures become a generic `storage_failure` message. Renderer adapters normalize errors through `src/lib/ipc/invoke.ts`.

`src/lib/ipc/bridge.ts` installs one frame listener and routes messages to the active live adapter. Callback objects stay in the renderer; they are removed from subscribe arguments before crossing IPC. `onClose` returns an unsubscribe function. `destroy` completes the renderer's close flow.

## Commands

| Commands                                                                                                                                | Adapter / implementation                                 |
| --------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `get_startup_state`, `retry_startup`                                                                                                    | `src/lib/ipc/startup.ts`, `desktop/shell.ts`             |
| `load_preferences`, `save_preferences`                                                                                                  | `src/lib/ipc/preferences.ts`, `desktop/settings.ts`      |
| `get_provider_configuration`, `test_provider_configuration`, `apply_provider_configuration`, `clear_provider_credentials`               | `src/lib/ipc/providerSettings.ts`, `desktop/settings.ts` |
| `list_instruments`, `load_candles`                                                                                                      | `src/lib/ipc/market.ts`, `desktop/market/index.ts`       |
| `backfill_history`, `cancel_history`                                                                                                    | `src/lib/ipc/market.ts`, `desktop/archive.ts`            |
| `subscribe_live`, `ack_live`, `unsubscribe_live`                                                                                        | `src/lib/ipc/live.ts`, `desktop/market/index.ts`         |
| `list_drawings`, `create_drawing`, `update_drawing`, `delete_drawing`                                                                   | `src/lib/ipc/drawings.ts`, `desktop/drawings.ts`         |
| `list_drawing_templates`, `create_drawing_template`, `rename_drawing_template`, `overwrite_drawing_template`, `delete_drawing_template` | `src/lib/ipc/drawingTemplates.ts`, `desktop/drawings.ts` |
| `prepare_shutdown`                                                                                                                      | `src/lib/ipc/shutdown.ts`, `desktop/shell.ts`            |

The backend is initialized lazily by the shell. Startup commands report ready after initialization succeeds. Mutation promises are tracked for `prepare_shutdown`. Renderer write queues and the guarded close flow remain responsible for flushing drafts and handling uncertain writes.

## Live frames

Frames carry a subscription token, increasing sequence number and ordered records. Renderer token checks reject obsolete subscriptions. Acknowledgements report the last applied sequence and renew the lease. Delivery invalidation requires recovery through a fresh historical baseline.

The current limits in `desktop/market/delivery.ts` are:

| Limit                             | Value      |
| --------------------------------- | ---------- |
| Outstanding frames                | 1          |
| Records per frame                 | 32         |
| Serialized record bytes per frame | 63 KiB     |
| Pending records                   | 256        |
| Pending serialized record bytes   | 256 KiB    |
| Acknowledgement timeout           | 30 seconds |
| Subscription lease                | 60 seconds |

Overflow, invalid acknowledgements, send failure and acknowledgement timeout invalidate delivery. Unsubscription, navigation and window teardown release provider subscriptions. The provider hubs own upstream sharing; the delivery layer owns renderer backpressure.
