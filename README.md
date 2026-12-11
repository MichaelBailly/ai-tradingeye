# ai-tradingeye

A single-chart cryptocurrency price viewer built with SvelteKit, Svelte 5, TypeScript, Tailwind CSS, Drizzle ORM (`better-sqlite3`), and a custom Canvas 2D renderer. It displays OHLCV candlesticks from Kraken across multiple timeframes with real-time updates, indicators (Bollinger Bands, RSI), interactive drawings and drawing templates, and chart appearance customization.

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

SQLite tables are created automatically on startup (`src/lib/server/db/factory.ts`).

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

Run linting, typechecking, and unit/component tests:

```sh
npm run lint
npm run check
npm run test:unit -- --run
```

Run targeted Vitest suites:

```sh
# Node/server unit tests
npm run test:unit -- --run --project server src/lib/server/...

# Browser/component tests (Chromium via Playwright)
npm run test:unit -- --run --project client src/lib/components/...
```

Run Playwright end-to-end tests:

```sh
npm run test:e2e
```

Run formatting:

```sh
npm run format
```

## Documentation

- Domain vocabulary: [`GLOSSARY.md`](./GLOSSARY.md)
- Architecture decisions: [`docs/adr/`](./docs/adr/)
- Agent instructions and repo conventions: [`AGENTS.md`](./AGENTS.md)
