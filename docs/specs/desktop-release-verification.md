# Desktop Release & Installation Verification Log

Tracking manual and automated build, automation-exclusion, and install/launch verification for [#137](https://github.com/MichaelBailly/ai-tradingeye/issues/137) (parent [#120](https://github.com/MichaelBailly/ai-tradingeye/issues/120)).

> **Compatibility note**: Hosted GitHub Actions runners (`ubuntu-22.04`, `windows-2022`, `macos-15`, `macos-15-intel`) validate native bundling and embedded-WDIO smoke scenarios, but hosted CI alone does **not** prove compatibility on older or different OS baselines (e.g., `macos-15` does not prove macOS 14; `windows-2022` does not prove Windows 11). Every required target baseline below must be manually installed and launched on a matching host before claiming release sign-off.

## 1. Local Linux x86_64 Build & Verification (Completed)

- **Commit**: `3f396fc` (`feat/issue-137`)
- **Host OS / Architecture**: Fedora Linux 44 (`Linux 7.3.8-200.fc44.x86_64 x86_64`)
- **Commands & Results**:
  - `npm run verify`: **PASS** (Prettier, ESLint, `svelte-check`, Vitest `unit` + Chromium `client` projects, `cargo fmt --check`, `cargo clippy --all-targets --locked -- -D warnings`, 157 Rust unit/integration tests)
  - `PLAYWRIGHT_PORT=4197 npm run test:e2e`: **PASS** (`test:e2e:ui`: 5/5 Playwright mocked-IPC workflows; `test:e2e:desktop`: 11/11 embedded-WDIO native desktop specs against real Rust IPC, SQLite, and local fake providers)
  - `npm run build -- --bundles deb`: **PASS** — produced `src-tauri/target/release/ai-tradingeye` (20 MiB) and `src-tauri/target/release/bundle/deb/ai-tradingeye_0.1.0_amd64.deb` (6.71 MiB)
  - **Automation-surface exclusion audit**: **PASS** — `grep -rn "wdio" build-desktop/` returned no matches; `strings src-tauri/target/release/ai-tradingeye | grep "e2e_set_hold_writes"` returned no matches; `src/lib/scripts/automationIsolation.spec.ts` passed (8/8).

## 2. Target-Baseline Manual Install & Launch Matrix

| Target Baseline / OS     | Architecture | Package Format   | Commit    | Status                      | Notes                                                                                        |
| ------------------------ | ------------ | ---------------- | --------- | --------------------------- | -------------------------------------------------------------------------------------------- |
| Ubuntu 22.04             | x86_64       | `.deb`           | `3f396fc` | Pending manual verification | Local `.deb` built on Fedora 44 x86_64; clean Ubuntu 22.04 install/launch pending            |
| Ubuntu 22.04             | x86_64       | `.AppImage`      | `3f396fc` | Pending manual verification | Requires Ubuntu 22.04 CI artifact and manual launch on Ubuntu 22.04                          |
| Windows 11               | x86_64       | NSIS `setup.exe` | `3f396fc` | Pending manual verification | Uses Evergreen WebView2 download bootstrapper (internet required if WebView2 absent)         |
| macOS 14 (Apple Silicon) | arm64        | `.app`           | `3f396fc` | Pending manual verification | Built on `macos-15` CI lane (`MACOSX_DEPLOYMENT_TARGET=14.0`); test on macOS 14 arm64        |
| macOS 14 (Apple Silicon) | arm64        | `.dmg`           | `3f396fc` | Pending manual verification | Built on `macos-15` CI lane (`MACOSX_DEPLOYMENT_TARGET=14.0`); test on macOS 14 arm64        |
| macOS 14 (Intel)         | x86_64       | `.app`           | `3f396fc` | Pending manual verification | Built on `macos-15-intel` CI lane (`MACOSX_DEPLOYMENT_TARGET=14.0`); test on macOS 14 x86_64 |
| macOS 14 (Intel)         | x86_64       | `.dmg`           | `3f396fc` | Pending manual verification | Built on `macos-15-intel` CI lane (`MACOSX_DEPLOYMENT_TARGET=14.0`); test on macOS 14 x86_64 |

## 3. Out-of-Scope Confirmation

The following remain explicitly out of scope for #120 / #137:

- Code signing and notarization (Windows Authenticode, macOS Developer ID / notarization)
- Auto-updater and automated release publishing
- Offline Windows installers and `.msi` packages
- Linux ARM64 and Windows ARM64 packages
- Universal macOS (`arm64` + `x86_64`) binaries
