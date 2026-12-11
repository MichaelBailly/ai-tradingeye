# AGENTS.md

## Project Overview & Architecture

`ai-tradingeye` is a SvelteKit + Svelte 5 + TypeScript + Tailwind CSS v4 cryptocurrency chart viewer backed by Kraken REST/WebSocket market data, a custom Canvas 2D renderer, and SQLite persistence via Drizzle ORM (`better-sqlite3`).

- **Node & Package Manager**: `npm`, Node pinned in `.nvmrc` (Node 26; `.npmrc` enforces `engine-strict=true`). Run `nvm use` before `npm ci` rather than bypassing `engine-strict`.
- **Worktree Bootstrap**: Run `bash scripts/worktree-setup.sh` if a worktree is missing `node_modules` or `.env` (runs automatically on new T3 Code worktrees).

## Verification Commands

Always invoke Vitest through `npm run test:unit -- ...` or `./node_modules/.bin/vitest` (bare `npx vitest` can hang on an interactive install prompt or resolve a different version).

- **Full local verification**: `npm run verify` (runs cached `lint`, `check`, and `test:unit -- --run`)
- **Targeted server/unit tests (Node)**: `npm run test:unit -- --run --project server <path>`
- **Targeted component/browser tests (Chromium)**: `npm run test:unit -- --run --project client <path>`
- **End-to-end tests (Playwright)**: `npm run test:e2e` (set `PLAYWRIGHT_PORT` for parallel worktrees; install browser once with `npm run test:e2e:install -- --with-deps chromium`)
- **Format**: `npm run format`

## Git & GitHub Workflow

Single canonical workflow for all implementation, spec, and documentation runs:

- **Feature branches**: Create a feature branch from `origin/main` for every change; never commit directly to `main`.
- **Incremental commits**: Commit logical slices early during multi-file work so progress is preserved across interruptions. Leave the working tree clean on handoff—at the end of `$grill-with-docs`, commit `GLOSSARY.md` and `docs/adr/*` updates cleanly as `docs:` commits.
- **PRs & issue closure**: Open a PR targeting `main` with `Closes #<n>` in the PR body so GitHub closes issues on merge; never manually close GitHub issues for unmerged local branches. If `gh pr edit` hits a GraphQL error, update the PR via REST instead (`gh api -X PATCH repos/MichaelBailly/ai-tradingeye/pulls/<pr> -f body=...`).
- **Final verification**: Run `npm run verify` on every branch, and run `npm run test:e2e` on the final integration branch before reporting completion.
- **Worktree & branch cleanup**: Remove temporary worktrees (including read-only review worktrees) when a thread finishes, and run `npm run worktree:prune` (supports `--dry-run` and `--force`) to prune merged worktrees and local branches.

## Repo Gotchas

- **Use `#lib/*` subpath imports**: Import internal modules via `#lib/*` (configured in `package.json#imports`, with explicit `.ts`/`.svelte` extensions) instead of `$lib/*`.
- **Forced Svelte 5 runes mode**: `vite.config.ts` forces `runes: true` for all project files outside `node_modules`. Write all components with Svelte 5 runes (`$state`, `$derived`, `$props`, `$effect`, `{@attach}`).
- **Strict Vitest assertions**: `vite.config.ts` sets `test.expect.requireAssertions: true`. Every `it`/`test` block must execute at least one `expect(...)` assertion.
- **Keep `INIT_SQL` and `schema.ts` in lockstep**: `src/lib/server/db/factory.ts` creates SQLite tables/indexes via raw `INIT_SQL` on startup, while `src/lib/server/db/schema.ts` defines the Drizzle schema. Update both whenever changing tables, columns, or indexes.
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
