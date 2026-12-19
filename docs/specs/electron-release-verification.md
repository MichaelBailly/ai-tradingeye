# Electron release verification

Use this checklist for Electron releases. The [Tauri release log](desktop-release-verification.md) and [original parity audit](desktop-parity-assertion-map.md) are historical evidence only. They do not prove Electron platform compatibility.

## Required checks

Run with the pinned toolchain from [desktop setup](../desktop-setup.md):

```sh
bun run verify
bun run test:e2e
bun run build
```

`verify` includes Bun unit tests and Chromium component tests. E2E covers mocked renderer workflows and Electron with real SQLite and local provider fixtures. Desktop cases cover startup, selection, live Kraken and Alpaca delivery, reconnect recovery, archive cancellation, Drawing and Drawing Template restart persistence, provider configuration, and guarded shutdown.

Inspect ordinary `dist/` and `build-desktop/` output for `e2e_set_hold_writes` and `TRADINGEYE_E2E_`; neither may appear. Keep `build-desktop-test/` outside packaged files. The automation-isolation unit suite checks the build configuration too.

## CI and manual acceptance

The current workflow builds on `ubuntu-24.04`, `windows-2022`, and `macos-15`, checks production output for test hooks, and runs desktop E2E on each host. Linux also runs `verify` and UI E2E. These are configured gates, not a claim that any particular CI run passed.

For each intended release platform, record commit, actual OS/version, architecture, package format, build command, install/launch result, and persistence/shutdown smoke result. Verify supported OS baselines on matching hosts. Hosted runner names alone establish no older OS compatibility. Windows uses Electron's bundled Chromium; the old WebView2 bootstrap instructions no longer apply.

| Artifact                  | Command                                                                  | Acceptance evidence                                              |
| ------------------------- | ------------------------------------------------------------------------ | ---------------------------------------------------------------- |
| Unpacked host application | `bun run build`                                                          | Launch from `release/`, verify charts and restart persistence    |
| Linux AppImage            | `bun run build:appimage`                                                 | Launch on each intended Linux baseline                           |
| Other host installers     | `bun run build:desktop`, then `bun run electron-builder --publish never` | Install and launch on the target OS; record actual output format |

No new manual platform sign-off is recorded here. Signing, notarization and release publishing require separate configuration and evidence. Back up the existing profile with the app closed before migration testing; Electron uses the same database and preference locations.
