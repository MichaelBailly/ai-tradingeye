---
name: implement
description: "Implement a piece of work based on a spec or set of tickets."
disable-model-invocation: true
---

Implement the work described by the user in the spec or tickets, following `AGENTS.md` → **Git & GitHub Workflow** for branching, commits, verification, and PR/issue closure.

If the user passes a ticket reference, fetch it (and its spec, if any) from the issue tracker and state its title before starting. If the reference is ambiguous, ask.

Call the "tdd" skill through available tool where possible, at pre-agreed seams.

Run typechecking regularly, single test files regularly, and `bun run verify` once at the end.

Once done, commit any remaining work on the feature branch.

Then call "code-review" skill through available tool to review the work. Commit any fixes on top, push the feature branch, and open a PR targeting `main`.