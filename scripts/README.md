# Publishing tickets

`publish-tickets.mjs` creates tickets as sub-issues of an existing parent and links their native GitHub `blocked_by` dependencies. It uses authenticated `gh api` calls, including database IDs for [sub-issue links](https://docs.github.com/en/rest/issues/sub-issues) and [dependency links](https://docs.github.com/en/rest/issues/issue-dependencies).

Use the Node version from `.nvmrc`, install development dependencies with `bun install --frozen-lockfile`, and authenticate `gh` with Issues read/write access to the target repository. The repository must support native sub-issues and dependencies; unsupported APIs fail with GitHub's error rather than falling back to body text.

## Manifest

Save a JSON or YAML manifest (YAML shown here):

```yaml
repo: MichaelBailly/ai-tradingeye
parent: 123
tickets:
  - id: api
    title: Add the API
    body: |
      ## Acceptance criteria
      - Return the requested data.
  - id: ui
    title: Add the UI
    body: |
      Use the API to display the data.
    blockedBy: [api]
```

`repo`, `parent`, and a nonempty `tickets` array are required. Each ticket needs a unique `id` (letters, digits, underscores, or hyphens), a nonblank `title`, and a string `body`. `blockedBy` is optional and contains IDs from the same manifest, including forward references. Unknown fields, duplicate IDs/blockers, missing references, and cycles are rejected before contacting GitHub. All tickets share the existing parent; nested parents, existing child tickets, and external blockers are outside this helper's manifest format.

## Run

```sh
node scripts/publish-tickets.mjs tickets.yaml --dry-run
node scripts/publish-tickets.mjs tickets.yaml
```

Dry-run validates and prints the parsed manifest without contacting GitHub or writing progress. Publishing creates all tickets and parent links before adding dependencies. Markdown bodies go to `gh` as JSON on stdin, preserving newlines and avoiding shell interpretation. Successful publishing prints JSON with the repository, parent number, and each ticket's manifest key, database ID, and issue number. Errors go to stderr with exit status 1.

## Resume after failure

Progress is saved atomically to `<manifest>.published.json` immediately after each successful issue creation. Keep that file and rerun the same command with the unchanged manifest. Saved issues are reused; parent links and dependencies are read from GitHub with pagination and only missing links are added. Completed runs can also be repeated to repair missing links. The helper does not update ticket titles or bodies on repeat runs.

A manifest fingerprint prevents accidentally reusing progress for different work. Do not delete the progress file to bypass a mismatch: doing so creates a new set of issues. Keep separate manifests and progress files for separate batches. The `.published.json` files and temporary/lock companions are ignored by Git.

Only one process may publish a given manifest at a time. A hard interruption can leave `<manifest>.published.json.lock`; after confirming its recorded process ID is no longer running, remove that lock before resuming.

If GitHub accepts an issue creation but its response is lost, or the process stops before progress is saved, the issue may exist without a saved entry. Inspect GitHub before retrying and add the missing `{ "key": "<ticket-id>", "id": <database-id>, "number": <issue-number> }` entry to the progress file's `issues` array. Use `gh api repos/OWNER/REPO/issues/NUMBER --jq '{id, number}'` to recover the IDs. The helper deliberately does not automatically retry failed writes, since an uncertain creation could otherwise produce duplicates.
