---
name: implement
description: "Implement a piece of work based on a spec or set of tickets."
disable-model-invocation: true
---

Implement the work described by the user in the spec or tickets.

Follow `AGENTS.md` → **Git & GitHub Workflow** throughout: work on a feature branch created from `origin/main` (never commit directly to `main`), commit logical slices early during multi-file work, leave the working tree clean, and close issues via `Closes #<n>` in a PR rather than closing issues on an unmerged branch.

If the user passes a ticket reference, fetch it (and its spec, if any) from the issue tracker and state its title before starting. If the reference is ambiguous, ask.

Call the Skill tool with "tdd" where possible, at pre-agreed seams.

Run typechecking regularly, single test files regularly, and `npm run verify` once at the end.

Once done, commit any remaining work on the feature branch.

Then call the Skill tool with "code-review" to review the work. Commit any fixes on top, push the feature branch, and open a PR with `Closes #<n>` (using `gh api -X PATCH` if `gh pr edit` hits a GraphQL error).
