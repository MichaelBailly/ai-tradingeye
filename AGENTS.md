# AGENTS.md

## Project Overview & Architecture

`ai-tradingeye` is a desktop-only **Tauri v2** cryptocurrency and US stocks chart viewer built with a **Rust** backend (`rusqlite` SQLite persistence, Tokio async Kraken/Alpaca REST & WebSocket hubs, app-config JSON preferences) and a **SvelteKit (`@sveltejs/adapter-static`) + Svelte 5 + TypeScript + Tailwind CSS v4** static SPA frontend with a custom Canvas 2D renderer. Node/npm/Vite/SvelteKit/TypeScript are retained strictly as development tooling and for mocked-IPC UI testing.

- **Node, npm & Rust Pins**: Node `26.15.0` (`.nvmrc`), npm `11.21.3` (`packageManager`; `.npmrc` enforces `engine-strict=true`), Rust `1.100.1` (`rust-toolchain.toml`). Run `nvm use` before `npm ci` rather than bypassing `engine-strict`.
- **Worktree Bootstrap**: Run `npm run worktree:setup` (cross-platform Node) or `bash scripts/worktree-setup.sh` if a worktree is missing `node_modules` or `.svelte-kit` (runs automatically on new T3 Code worktrees). No `.env` files are copied or used.

## Verification Commands

Always invoke Vitest through `npm run test:unit -- ...` or `./node_modules/.bin/vitest` (bare `npx vitest` can hang on an interactive install prompt or resolve a different version).

- **Full local verification**: `npm run verify` (runs `lint`, `check`, `test:unit -- --run`, `lint:rust`, and `test:rust`)
- **Targeted unit tests (Node)**: `npm run test:unit -- --run --project unit <path>`
- **Targeted component/browser tests (Chromium)**: `npm run test:unit -- --run --project client <path>`
- **Rust backend tests**: `npm run test:rust`
- **Aggregate end-to-end tests**: `npm run test:e2e` (runs both `test:e2e:ui` and `test:e2e:desktop`; set `PLAYWRIGHT_PORT` for parallel worktrees)
- **Focused UI E2E (Playwright static SPA, mocked IPC)**: `npm run test:e2e:ui` (install Chromium once with `npm run test:e2e:install -- --with-deps chromium`)
- **Focused native desktop E2E (embedded WDIO, real Rust IPC + SQLite)**: `npm run test:e2e:desktop`
- **Ordinary desktop bundle build**: `npm run build` (or `npm run build -- --bundles deb`)
- **Format**: `npm run format`

## Git & GitHub Workflow

Single canonical workflow for all implementation, spec, and documentation runs:

- **Feature branches**: Create a feature branch from `origin/main` for every change; keep `main` free of direct commits.
- **Incremental commits**: Commit logical slices early during multi-file work so progress is preserved across interruptions, and leave the working tree clean on handoff.
- **PRs & issue closure**: Open a PR targeting `main` with `Closes #<n>` in the PR body so GitHub closes issues on merge; leave issues open until merged. If `gh pr edit` hits a GraphQL error, update the PR via REST instead (`gh api -X PATCH repos/{owner}/{repo}/pulls/<pr> -f body=...`).
- **Final verification**: Run `npm run verify` on every branch, and run `npm run test:e2e` on the final integration branch before reporting completion.
- **Worktree & branch cleanup**: Remove temporary worktrees (including read-only review worktrees) when a thread finishes, and run `npm run worktree:prune` to prune merged worktrees and local branches.

## Repo Gotchas

- **Use `#lib/*` subpath imports**: Import internal modules via `#lib/*` (configured in `package.json#imports`, with explicit `.ts`/`.svelte` extensions) instead of `$lib/*`.
- **Forced Svelte 5 runes mode**: `vite.config.ts` forces `runes: true` for all project files outside `node_modules`. Write all components with Svelte 5 runes (`$state`, `$derived`, `$props`, `$effect`, `{@attach}`).
- **Strict Vitest assertions**: `vite.config.ts` sets `test.expect.requireAssertions: true`. Every `it`/`test` block must execute at least one `expect(...)` assertion.
- **Rust SQLite schema & migrations**: All SQLite tables, indexes, and versioned migrations live in `src-tauri/src/persistence/migrations.rs` (using `rusqlite_migration`). Never reintroduce Node/Drizzle/`better-sqlite3` runtime code.
- **Automation isolation**: Ordinary builds (`src-tauri/tauri.conf.json`, `npm run build`) must keep `withGlobalTauri: false`, exclude `wdio` plugins/capabilities, and compile without the optional Cargo `e2e` feature. E2E hooks are gated strictly behind `--features e2e` + `src-tauri/tauri.e2e.conf.json` + `VITE_TAURI_E2E=1`.
- **Svelte 5 writable `$derived` draft reset**: Overridden writable `$derived` form drafts (e.g., `let input = $derived(String(prop))`) only recompute when their tracked prop changes. If a user enters an invalid draft while the prop is already at its default value, calling `onReset()` leaves the prop unchanged—explicitly reassign draft and error state in the reset handler (see `src/lib/components/BollingerSettingsModal.svelte`).

## UI Conventions

- **Settings modals**: Compose with `SettingsDialog.svelte` (backdrop dismissal, `Escape`, focus trap via `trapDialogFocus` in `dialogFocus.ts`, chart shortcut/pointer isolation, and standard header/tabs/footer). Reuse `SettingsField.svelte`, `SegmentedControl.svelte`, and `ColorSliderRow.svelte` for form controls.
- **Icons**: Reuse `CloseIcon.svelte` and `SettingsGearIcon.svelte` instead of inlining duplicate SVGs.
- **Popovers & menus**: Dismiss on `Escape` and outside `pointerdown` using `<svelte:window onpointerdown={...} onkeydown={...} />` with `rootEl?.contains(event.target)` (see `src/lib/components/IndicatorsMenu.svelte`).
- **Chart shortcut & pointer isolation**: Add `data-suppress-chart-shortcuts="true"` and stop pointer/mouse/wheel propagation on overlays and dialogs so chart pan/zoom and shortcuts do not fire underneath.
- **Theme palette**: Use the existing dark palette (`#131722` canvas/input background, `#1e222d` modal/panel surface, `#2a2e39` dividers/hover, `#363a45` borders, `#d1d4dc` primary text, `#787b86` muted text, `#2962ff` accent, `#ef5350` error).

## Svelte MCP (Optional)

When the Svelte MCP server is available in your session, use it for Svelte 5 / SvelteKit documentation and code validation. If it is not configured in your environment (for example, in Codex sessions), skip it and proceed without probing for MCP tools.

- `list-sections`: Discover available Svelte 5 / SvelteKit documentation sections first when researching Svelte topics.
- `get-documentation`: Fetch all relevant sections identified via `list-sections`.
- `svelte-autofixer`: Run on Svelte components you write or edit until no issues or suggestions remain.
- `playground-link`: Only generate on explicit user request, and never for code written into project files.

## Agent Skills & Domain Docs

- **Domain vocabulary & ADRs**: Read `GLOSSARY.md` and relevant `docs/adr/` entries before exploring or naming domain concepts. See `docs/agents/domain.md`.
- **Issue tracker**: Read `docs/agents/issue-tracker.md` before fetching, creating, or updating GitHub issues or specs (`MichaelBailly/ai-tradingeye` via `gh`).
- **Triage labels**: Read `docs/agents/triage-labels.md` when triaging or applying canonical labels (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`).
