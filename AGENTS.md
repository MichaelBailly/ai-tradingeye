# AGENTS.md

When the user invokes `$<name>`, read `.agents/skills/<name>/SKILL.md` before starting.

## Project Overview & Architecture

Electron hosts a static SvelteKit SPA with Svelte 5, TypeScript, Tailwind CSS v4 and Canvas 2D. The TypeScript main process in `desktop/` owns SQLite, JSON preferences, Kraken and Alpaca. Use Bun 1.5.0 and Node 26.15.0. Run `bun run worktree:setup` in a new worktree.

## Verification Commands

- `bun run verify` checks formatting, typed lint, TypeScript, Svelte diagnostics, unit tests, and browser tests.
- `bun run test:unit ./desktop` runs backend tests with Bun. Supply another directory or file to focus the run, or omit the path for all unit tests.
- `bun run test:client <path>` runs Svelte component tests in Chromium through Vitest. Name these files `*.svelte.spec.ts` or `*.svelte.test.ts` to keep them out of Bun's unit suite.
- `bun run check` uses Bun's type checker with the Svelte content mapper, then checks Svelte and CSS diagnostics. `bun run lint` uses Bun with the existing ESLint configuration.
- `bun run test:e2e:install chromium` installs Chromium.
- `bun run test:e2e` runs both `test:e2e:ui` and `test:e2e:desktop`. Set PLAYWRIGHT_PORT for parallel worktrees.
- `bun run test:e2e:desktop:only <filter>` runs matching desktop E2E specs against the existing build without rebuilding.
- `bun run build` creates an unpacked application.
- `bun run format` formats the repository.

## Git & GitHub Workflow

Single canonical workflow for all implementation, spec, and documentation runs:

- **Feature branches**: Create a feature branch from `origin/main` for every change; keep `main` free of direct commits.
- **Incremental commits**: Commit logical slices early during multi-file work so progress is preserved across interruptions, and leave the working tree clean on handoff.
- **PRs & issue closure**: Open a PR targeting `main` with `Closes #<n>` in the PR body so GitHub closes issues on merge; leave issues open until merged. If `gh pr edit` hits a GraphQL error, update the PR via REST instead (`gh api -X PATCH repos/{owner}/{repo}/pulls/<pr> -f body=...`).
- **Final verification**: Run `bun run verify` on every branch, and run `bun run test:e2e` on the final integration branch before reporting completion.
- **Worktree & branch cleanup**: Remove temporary worktrees (including read-only review worktrees) when a thread finishes, and run `bun run worktree:prune` to prune merged worktrees and local branches.

## Repo Gotchas

- **Use `#lib/*` subpath imports**: Import internal modules via `#lib/*` (configured in `package.json#imports`, with explicit `.ts`/`.svelte` extensions) instead of `$lib/*`.
- **Forced Svelte 5 runes mode**: `vite.config.ts` forces `runes: true` for all project files outside `node_modules`. Write all components with Svelte 5 runes (`$state`, `$derived`, `$props`, `$effect`, `{@attach}`).
- Every test must execute at least one assertion. The Bun preload in `scripts/test-assertions.mjs` and Vitest's `requireAssertions` enforce this. Both runners support the existing `vitest` imports.
- Use Electron's built-in `node:sqlite`. Keep ordered migrations in `desktop/database.ts`.
- Keep the renderer sandboxed and context-isolated. Only the dedicated `e2e/desktop/main.mjs` entry may install test hooks. Exclude test bundles from packaging.

## Agent Skills & Domain Docs

- **Coding standards & UI conventions**: Read [`CODING_STANDARDS.md`](CODING_STANDARDS.md) when editing `src/lib/components/`, writing Svelte components, or reviewing code.
- **Domain vocabulary & ADRs**: Read `GLOSSARY.md` and relevant `docs/adr/` entries before exploring or naming domain concepts. See `docs/agents/domain.md`.
- **Issue tracker**: Read `docs/agents/issue-tracker.md` before fetching, creating, or updating GitHub issues or specs (`MichaelBailly/ai-tradingeye` via `gh`).
- **Triage labels**: Read `docs/agents/triage-labels.md` when triaging or applying canonical labels (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`).
