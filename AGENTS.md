## Project Configuration

- **Language**: TypeScript
- **Package Manager**: npm
- **Node Version**: pinned in `.nvmrc` (Node 26; `.npmrc` sets `engine-strict=true`)
- **Add-ons**: prettier, eslint, vitest, playwright, tailwindcss, devtools, sveltekit-adapter, drizzle, ai-tools

## Development & Testing

- **Running Vitest**: Never run bare `npx vitest` (it can hang on an interactive install prompt when `node_modules` is missing or resolve a different version). Always use `npm run test:unit -- --run` (or `npm run test:unit -- <args>`) or `./node_modules/.bin/vitest`.
- **Node & `npm ci`**: Use the Node version pinned in `.nvmrc` (`nvm use`) so `npm ci` succeeds with `engine-strict=true` — do not bypass with `--engine-strict=false`.
- **Worktree bootstrap**: Run `bash scripts/worktree-setup.sh` if a worktree is missing `node_modules` or `.env` (automatically triggered on new T3 Code worktrees).

---

You are able to use the Svelte MCP server, where you have access to comprehensive Svelte 5 and SvelteKit documentation. Here's how to use the available tools effectively:

## Available Svelte MCP Tools:

### 1. list-sections

Use this FIRST to discover all available documentation sections. Returns a structured list with titles, use_cases, and paths.
When asked about Svelte or SvelteKit topics, ALWAYS use this tool at the start of the chat to find relevant sections.

### 2. get-documentation

Retrieves full documentation content for specific sections. Accepts single or multiple sections.
After calling the list-sections tool, you MUST analyze the returned documentation sections (especially the use_cases field) and then use the get-documentation tool to fetch ALL documentation sections that are relevant for the user's task.

### 3. svelte-autofixer

Analyzes Svelte code and returns issues and suggestions.
You MUST use this tool whenever writing Svelte code before sending it to the user. Keep calling it until no issues or suggestions are returned.

### 4. playground-link

Generates a Svelte Playground link with the provided code.
After completing the code, ask the user if they want a playground link. Only call this tool after user confirmation and NEVER if code was written to files in their project.

## Agent skills

### Issue tracker

Issues and specs are tracked in GitHub Issues (`MichaelBailly/ai-tradingeye`) via `gh`. See `docs/agents/issue-tracker.md`.

### Triage labels

Default canonical triage labels (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context layout (`GLOSSARY.md` and `docs/adr/` at the repo root). See `docs/agents/domain.md`.
