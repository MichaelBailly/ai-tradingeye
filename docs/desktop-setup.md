# Electron desktop development

Use Bun 1.5.0 and the Node version from `.nvmrc`. Run `bun run worktree:setup` to install the locked dependencies and sync SvelteKit. The first launch may download the Electron binary. On headless Linux install Xvfb and xauth. Run `bun run test:e2e:install --with-deps chromium` for Chromium and its Linux dependencies.

## Development loop

Start `bun run dev` once. Vite serves the renderer on loopback port 1420 and hot-reloads renderer-only edits.

The dev script watches the files Bun reports as inputs to the main and preload bundles. It groups saves within 100 ms and asks Electron to close normally after a successful rebuild. Pending writes go through the usual close guard. The next process starts after the old one exits and uses the same Vite server. A build error leaves the current window running. Fix the error and save to retry. Closing the window manually ends the dev session.

Run `bun run build:main` to rebuild only the main and preload bundles.

## Launch without packaging

`bun run dev` launches the real desktop application with SQLite and provider connections. To test optimized production assets with the installed Electron runtime:

```sh
bun run build:desktop
env -u ELECTRON_RUN_AS_NODE bun run electron .
```

The `env` command above is for POSIX shells; on Windows, clear `ELECTRON_RUN_AS_NODE` in your shell before launching Electron. This builds `dist/` and `build-desktop/` without creating a distributable. `bun run dev` clears that variable for its Electron child automatically.

## Verification

| Command                       | Scope                                                                                                      |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `bun fmt --check`             | Check formatting, including Svelte markup and Tailwind class order. Run `bun fmt` to apply fixes.          |
| `bun run lint`                | Run Bun's type-aware linter against the ESLint config, including the Svelte plugin.                        |
| `bun run check`               | Sync SvelteKit, type-check TypeScript and Svelte with Bun, then check Svelte compiler and CSS diagnostics. |
| `bun run test:unit ./desktop` | Run the backend suite in Bun. Omit the path to include all non-browser tests.                              |
| `bun run test:client`         | Run Svelte component tests through Vitest and Chromium.                                                    |
| `bun run verify`              | Run all of the above without modifying source files.                                                       |
| `bun run test:e2e`            | Exercise both the mocked SPA and Electron with isolated storage and local provider fixtures.               |

Bun runs the existing unit tests through its Vitest compatibility API. The browser suite still needs Svelte's Vite plugin. Keep the desktop E2E suite in the release checks because Electron uses Node's SQLite implementation at runtime.

The type check enables external code for the Svelte content mapper registered in `tsconfig.json`. The mapper uses TypeScript 7.1 under the `@typescript/native` alias. TypeScript 6 remains installed for the ESLint and Svelte tooling. The watch command uses `svelte-check` for continuous diagnostics.

## Data

Electron opens the existing `com.aitradingeye.desktop` directories. Back up these directories with the app closed before trying the migration. The SQLite database includes plaintext Alpaca credentials. Chart preferences remain in versioned JSON.

| System  | tradingeye.db                   | preferences.json              |
| ------- | ------------------------------- | ----------------------------- |
| Linux   | XDG_DATA_HOME or ~/.local/share | XDG_CONFIG_HOME or ~/.config  |
| macOS   | ~/Library/Application Support   | ~/Library/Application Support |
| Windows | LOCALAPPDATA                    | APPDATA                       |

Append `com.aitradingeye.desktop` to each base directory. The schema version stays at 3. Migrations reject future versions.

## Packaging

Run `bun run build` for an unpacked application, or `bun run build:appimage` on Linux. For platform installers run `bun run build:desktop` followed by `bun run electron-builder --publish never` on the target OS. Distribution signing requires separate platform credentials.

## Further reading

See [architecture and module ownership](desktop-architecture.md), the [IPC reference](specs/electron-ipc-contract.md), and [release verification](specs/electron-release-verification.md). Older Tauri specifications and release logs remain historical records.
