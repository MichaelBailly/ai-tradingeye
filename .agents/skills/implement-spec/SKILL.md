---
name: implement-spec
description: "Implement the result of /to-spec and /to-tickets in code."
disable-model-invocation: true
---

You have been provided a spec. This spec should have tickets associated with it, describing how to implement the spec.

The issue tracker should have been provided to you. If not, tell the user to run `/setup-matt-pocock-skills`.

The goal is the entire spec implemented on a single **integration branch** (following `AGENTS.md` → **Git & GitHub Workflow**), opened as a PR with `Closes #<n>` so GitHub closes the spec and tickets on merge. Never commit directly to `main` and never manually close GitHub issues for unmerged local branches.

The tickets are not a list of steps. They are a **task graph** with blocking relationships between them. This means there is always a **frontier** of tickets which are ready to be grabbed.

Delegate all hands-on work, including debugging, to subagents, each started with a fresh context window.

Communication to and from subagents should be sparse. Communicate primarily through **context pointers**: to the spec, tickets, research notes, and previous commits. Don't duplicate information already available via pointers.

**Implementer subagents** should be run in the background where possible for maximum concurrency.

## Steps

1. Read the spec and tickets to understand the task graph.

2. (optional) Use an **exploration subagent** to conduct any exploration required by the tickets - relevant codebase files or external documentation. Ensure the exploration subagent can save files - it should save its markdown notes in a directory outside the repo, accessible by all future subagents. This lets **implementer subagents** focus on implementation rather than exploration.

3. Create the integration branch from `origin/main`. Open a draft PR targeting `main` after the first merge in step 5 (a branch with no commits ahead of `main` can't open one), marked with `Closes #<n>` for the spec and tickets.

4. Use a fresh **implementer subagent** for each ticket, each in its own worktree on its own branch. Each implementer subagent:
   - confirms its worktree is based on the integration branch before starting, and resets onto it if not;
   - calls the Skill tool with `tdd` to build the ticket;
   - commits logical slices early during multi-file work and leaves its working tree clean;
   - merges the integration branch tip into its own branch before reporting done

5. Once an **implementer subagent** completes, merge its work to the integration branch with a **merger subagent**.

6. If this changes the **frontier** of available tickets, kick off more **implementer subagents** to work on the new tickets. This allows for maximum concurrency.

7. Once all tickets are complete, call the Skill tool with `code-review` on the integration branch. Fix all issues raised by the code review in a single fresh **implementer subagent**, then run `npm run verify` and `npm run test:e2e` on the final integration branch before reporting completion.

8. Push the integration branch, rewrite the PR body (keeping all `Closes #<n>` references), post the code review's reports on it, and mark it ready for review. If `gh pr edit` hits a GraphQL error, update the PR via `gh api -X PATCH repos/MichaelBailly/ai-tradingeye/pulls/<pr> -f body=...`. Never manually close GitHub issues for an unmerged branch.

9. Clean up all temporary worktrees (implementer and read-only review worktrees) and run `npm run worktree:prune` to remove merged worktrees and local branches.
