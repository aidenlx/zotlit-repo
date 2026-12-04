---
name: implement-spec
description: "Implement the result of /to-spec and /to-tickets in code."
---

You have been provided a spec with tickets. The issue tracker should have been provided to you. If not, tell the user to run `/setup-matt-pocock-skills`.

The tickets are a **task graph** with blocking relationships, so there is always a **frontier** of tickets ready to be grabbed.

Start every subagent with a fresh context window, and brief it through **context pointers**: the spec, tickets, notes, and commits.

**Implementers** are `implementer` subagents with the model named in each call; a session without that agent type uses its general subagent. A new implementer takes each ticket and each fix batch. Run at most 3 implementers at the same time, in the background.

## Steps

1. Read the spec and tickets.

2. State the **land unit** before the first implementer starts:
   - **Each ticket alone** (default), when no ticket's "Lands alone" line (`to-tickets`) needs another ticket in the same land; judge a ticket without that line from its text. `<base>` is `origin/main`; record its SHA as the spec base. A ticket joins the frontier when its blockers have landed. When the person has not said to land, ask now.
   - **One integration branch** when one does: `<base>` is a branch created with `wt switch --create <branch> --base origin/main --no-cd`, and the spec lands once.

3. For each frontier ticket, run `wt switch --create <branch> --base <base> --no-cd` and give an implementer the printed path. The implementer confirms its base, tests each behaviour at the seams the spec names (`policies/testing-strategy.md`), adds the ticket's Fixture Vault page cases (`policies/fixture-pages.md`), runs `pnpm lint:files <changed paths>` and the focused test files, and commits. `pnpm test`, `pnpm verify` and `pnpm test:linux` run only at the land.

4. Scan each finished ticket once: a fresh read-only subagent reads `<base>...<ticket-branch>` for about 10 minutes and reports only `Important` finding lines with the axis `Scan` (paste `code-review` → Finding lines). In **each ticket alone** mode, also call the Skill tool with `no-comments` on `<base>...<ticket-branch>` (`Choices` pre-approves easy-to-reverse in-scope constraint encodings) and commit accepted comment deletions. A new implementer fixes any `Important` scan findings plus accepted `no-comments` reshape flags and encodings in one batch and reruns the focused checks. Before each `pnpm land`, run the one e2e journey of a user workflow that the work changes once, focused, on the tip that lands (`packages/e2e/AGENTS.md` → Edit a journey). Then:
   - each ticket alone: write the record file (`pr`) and run `pnpm land` in the ticket worktree;
   - integration branch: a merger subagent merges the ticket and runs the focused checks on the merge commit.

   Give the ticket its progress comment and close it (`docs/agents/issue-tracker.md` → Ticket updates). Start the tickets that join the frontier.

5. When all tickets are done, run the **deep review** once, on the whole spec diff. Each ticket alone: work on a new branch from `origin/main` (step 3); the fixed point is the spec base, and the scope of the comment pass and of each reviewer is the files that the spec's lands changed (`git show --name-only <land>`), with the commit list of those lands. Integration branch: merge `origin/main` in; the fixed point is `origin/main`.
   1. Call the Skill tool with `no-comments` on the spec diff (`Choices` pre-approves easy-to-reverse in-scope constraint encodings). Commit accepted comment deletions before step 2 starts, and pass accepted `MUST KILL` reshape flags and encodings to step 3's implementer batch.
   2. Run `code-review` and a review through `codex` (Code review) at the same time, one pass each, and steps 1 and 2 of `improve-codebase-architecture` scoped to the diff; pick its candidates yourself (Choices) in place of its question and grilling loop.
   3. A new implementer fixes the `Important` findings, the Nits you pick, the chosen architecture candidates, and the accepted `no-comments` reshape flags and encodings in one batch, each at its root (`policies/root-fixes.md`), and reruns the focused checks. Each other finding takes its outcome (`code-review` step 5). The review ends here.
   4. Write the record file with the finding lines of the scans and the deep review, and run the e2e journey of step 4. Run `pnpm land` when the person said to land, otherwise `pnpm land --draft`, and report the record PR URL. Notify peer sessions that build on the integration branch once.

6. Run `wt remove <branch>` once for each branch you created, with `-D` for one merged into the integration branch. Keep the integration worktree while its PR is open, and list a worktree that the owner guard refuses in the hand-off. Done when your branches are gone from `git worktree list` and every other entry is unchanged.

## Choices

Take each choice that is easy to reverse yourself, such as the candidates to fix, a finding to drop or the order of work, and list each pick with a one-line reason in the final report. Stop and ask the person only for a choice that is hard to reverse: a land they have not asked for, a schema, storage format or protocol change, or public text.
