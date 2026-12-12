# ai-tradingeye

A single-chart cryptocurrency price viewer built with SvelteKit, Svelte 5, TypeScript, Tailwind CSS, Drizzle ORM (`better-sqlite3`), and a custom Canvas 2D renderer. It displays OHLCV candles from Kraken across multiple timeframes with real-time updates, indicators (Bollinger Bands, RSI), interactive drawings and drawing templates, and chart appearance customization.

## Prerequisites

- **Node.js**: Version pinned in `.nvmrc` (Node 26; `.npmrc` sets `engine-strict=true`).

```sh
nvm use
```

## Setup

1. Create your local environment file from `.env.example`:

```sh
cp .env.example .env
```

Default `.env` configuration:

```env
DATABASE_URL=local.db
```

SQLite tables are created automatically on startup (`src/lib/server/db/factory.ts`). Existing
Kraken pair databases are upgraded transactionally to Instrument keys (`KRAKEN:<PAIR>`),
preserving candles, drawings, the cached catalog, and drawing templates. No database deletion
is needed when upgrading.

2. Install dependencies:

```sh
npm ci
```

> **Git worktrees**: Run `bash scripts/worktree-setup.sh` to bootstrap `.env`, `node_modules`, and `.svelte-kit` automatically.

## Development

```sh
npm run dev
```

Build and preview a production bundle:

```sh
npm run build
npm run preview
```

## Testing & Verification

Install Chromium once (used by both Playwright E2E and Vitest browser tests; reinstall after upgrading Playwright):

```sh
npm run test:e2e:install -- --with-deps chromium
```

Run cached lint, typechecking, and unit/component tests:

```sh
npm run verify
```

Run targeted Vitest suites:

```sh
# Node/server unit tests
npm run test:unit -- --run --project server src/lib/server/...

# Browser/component tests (Chromium via Playwright)
npm run test:unit -- --run --project client src/lib/components/...
```

Run Playwright end-to-end tests separately (builds and starts its own server with in-memory SQLite; set `PLAYWRIGHT_PORT=4180` for parallel worktrees — the server fails if the port is already occupied):

```sh
npm run test:e2e
```

Run formatting:

```sh
npm run format
```

Commits run staged-file formatting followed by the full `verify` checks. GitHub Actions also runs E2E tests on pull requests.

## Ticket publishing

Use [`scripts/publish-tickets.mjs`](./scripts/README.md) to publish JSON/YAML ticket manifests as GitHub sub-issues with native dependencies. Start with `--dry-run`; see the script documentation for the manifest format and resumable publishing.

## Documentation

- Domain vocabulary: [`GLOSSARY.md`](./GLOSSARY.md)
- Architecture decisions: [`docs/adr/`](./docs/adr/)
- Agent instructions and repo conventions: [`AGENTS.md`](./AGENTS.md)
