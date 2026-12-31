# Electron IPC reference

This describes the implemented Electron bridge. The [Tauri IPC contract](tauri-ipc-contract.md) records the previous design. The `DesktopCommands` map and explicit `WRITE_COMMANDS` set in `src/lib/ipc/types.ts` define command arguments, results and shutdown write tracking for main, preload, renderer and the UI E2E mock. See [architecture](../desktop-architecture.md) for process ownership.

## Bridge and errors

`desktop/preload.ts` exposes `window.desktop.invoke`, `onFrame`, `onClose`, and `destroy`. `invoke` sends a command and serializable arguments over Electron's `command` channel. The main process returns a value or a structured error; preload preserves error codes across context isolation. Unknown failures become a generic `storage_failure` message. Renderer adapters normalize errors through `src/lib/ipc/client.ts`.

The dedicated `src/lib/ipc/live.ts` protocol subscribes directly to preload `onFrame`, which returns an unsubscribe function. Callback objects stay in the renderer. `onClose` also returns an unsubscribe function. `destroy` completes the renderer’s close flow.

## Commands

| Commands                                                                                                                                    | Adapter / implementation                           |
| ------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `load_preferences`, `save_preferences`                                                                                                      | `src/lib/ipc/client.ts`, `desktop/settings.ts`     |
| `get_provider_configuration`, `test_provider_configuration`, `apply_provider_configuration`, `clear_provider_credentials`, `set_okx_region` | `src/lib/ipc/client.ts`, `desktop/settings.ts`     |
| `list_instruments`, `load_candles`                                                                                                          | `src/lib/ipc/client.ts`, `desktop/market/index.ts` |
| `backfill_history`, `cancel_history`                                                                                                        | `src/lib/ipc/client.ts`, `desktop/archive.ts`      |
| `subscribe_live`, `ack_live`, `unsubscribe_live`                                                                                            | `src/lib/ipc/live.ts`, `desktop/market/index.ts`   |
| `list_drawings`, `create_drawing`, `update_drawing`, `delete_drawing`                                                                       | `src/lib/ipc/client.ts`, `desktop/drawings.ts`     |
| `list_drawing_templates`, `create_drawing_template`, `rename_drawing_template`, `overwrite_drawing_template`, `delete_drawing_template`     | `src/lib/ipc/client.ts`, `desktop/drawings.ts`     |
| `prepare_shutdown`                                                                                                                          | `src/lib/ipc/client.ts`, `desktop/backend.ts`      |

The backend is initialized lazily by the shell. The chart page loads Settings first, displays fatal storage failures with Retry, and preserves non-fatal Settings warnings in the workspace. The framework-independent `createDesktopBackend` owns typed command dispatch, tracks explicitly declared write promises for `prepare_shutdown`, and resets or disposes market and archive resources on host lifecycle events. Renderer write queues and the guarded close flow remain responsible for flushing drafts and handling uncertain writes.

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
