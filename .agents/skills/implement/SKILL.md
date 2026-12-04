---
name: implement
description: "Implement a piece of work based on a spec or set of tickets."
---

Implement the work described by the user in the spec or tickets. When the user passes a ticket reference, fetch it from the issue tracker (`docs/agents/issue-tracker.md`) and state its title before starting. If the reference is ambiguous, ask.

Test each behaviour at the seams the spec names; `policies/testing-strategy.md` gives the test rules. Run `pnpm lint:files <paths>` and single test files regularly; `pnpm land` runs `pnpm verify`, and the record PR's CI runs the package suites.

When `pnpm lint:files <changed paths>` exits 0 and each new test passes, commit to the current branch. Inside `implement-spec`, stop there: the lead runs the comment pass, scan, and land. Otherwise call the Skill tool with "no-comments" on the branch diff against its base, commit any accepted comment or reshape fixes, then call the Skill tool with "code-review", with the base of the branch as the fixed point, fix the `Important` findings, give each other finding its outcome (`code-review` → Finding lines), and land the work with `land`.
