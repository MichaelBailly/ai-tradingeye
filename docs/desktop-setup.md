# Electron desktop development

Use Bun 1.5.0 and the Node version from `.nvmrc`. Run `bun run worktree:setup` to install the locked dependencies and sync SvelteKit. The first launch may download the Electron binary. On headless Linux install Xvfb and xauth. Run `bun run test:e2e:install --with-deps chromium` for Chromium and its Linux dependencies.

## Development loop

Start `bun run dev` once. Vite serves the renderer on loopback port 1420 and hot-reloads renderer-only edits.

The dev script watches the files Bun reports as inputs to the main and preload bundles. It groups saves within 100 ms and asks Electron to close normally after a successful rebuild. Pending writes go through the usual close guard. The next process starts after the old one exits and uses the same Vite server. A build error leaves the current window running. Fix the error and save to retry. Closing the window manually ends the dev session.

Run `bun run build:main` to rebuild only the main and preload bundles. Run `bun run test:unit --run --project unit desktop` for backend tests. The Vitest runner uses Node. The desktop tests launch Electron through Playwright with isolated directories, local HTTP and WebSocket fixtures, and a separate test entry point.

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
