# Briefs for an external agent

The worker sees its brief, the repository and its own session, and nothing of the lead's conversation. Write the brief to `.scratch/<task>/BRIEF.md` inside the worktree the worker runs in, and launch with the one-sentence prompt `Read <absolute path to BRIEF.md> and carry it out exactly.` Create a `.scratch/<task>/` folder for each task to hold the brief, the log and the report.

## Every brief

- **Goal:** the outcome and why it matters, with the files, issues, sources and branches of prior work to read first.
- **The user's words:** the request's constraints, prohibitions and authorizations, copied verbatim under a heading of their own. The lead's framing goes around them.
- **Settled and open:** the decisions already made, each checked against the facts it rests on (a version, an API, a file), and the decisions left to the worker.
- **Scope:** what the worker reads or changes, and the files the lead owns.
- **Time limit:** when the user's time matters, the limit, and "deliver the best result by then, with its gaps named". Set the CLI's own timeout to match.
- **Done when:** a checkable criterion per item, with the command that checks it.
- **Working rules**, pasted as written:

  > Do this work yourself, in this one turn: start no subagents or background agents, and run each command in the foreground until it ends. Keep scratch files in `.scratch/<task>/`. When something you observe contradicts a premise of this brief (a version, an API, a file, a behaviour), report it under `## Conflicts with the brief` with its evidence, and work from the verified facts. Write your final message only after all your work has finished. The final message is the whole report, in the report shape of this brief. Begin it with `Status: DONE`, `Status: DONE_WITH_CONCERNS` or `Status: BLOCKED` (then say what you need).

- **The contract and report of its kind**, from the sections below.

Done when a reader with only the brief and the repository can do the work and tell when it is finished.

## Research

Paste into the brief:

> - Source each key claim: a file path with line numbers, a command with its output, or a URL you read. Search to find a source, then read the source itself.
> - Mark an inference as one ("inferred from X, not observed").
> - Change no tracked files.
>
> Report: `## Summary` (the answer in 3–5 sentences), `## Findings` (most important first, each with its evidence), and `## Open questions` (always present; "None" when empty): what you could not confirm, and what would confirm it.

Before you build on the report, check the two or three claims the decision rests on.

## Review

Paste into the brief, with the subject named exactly: a list of commits, a `git diff <base>...HEAD` range, a pull request (`gh pr view <n>` and `gh pr diff <n>`), or a document path. On a branch that merged its base, list the commits from `git log --no-merges --first-parent <base>..HEAD`.

> - Read the code around the change: callers of changed functions, error paths, and the invariants the change can break.
> - Cover correctness; this repository's standards (cite the AGENTS.md, policy or neighbouring code that sets each convention); alignment with the issue or spec the change implements; and security where untrusted input reaches a sink. Name an axis you dropped because the change has no surface for it.
> - Each finding: `file:line`, a severity (critical, high, medium, low, nit), the concrete failure, and how a user or a CI run reaches it. Put a suspicion you could not confirm under `## Could not verify`.
> - An empty list from a shallow read and a confident false alarm are both failures.
> - When the subject is ambiguous, report the ambiguity and stop.
> - Report findings only. Change no files.
>
> Report: `## Verdict` (approve, request changes or comment, with one sentence), `## Findings` in order of severity, and `## Could not verify` (always present).

For a plan, design or document, replace the axes with these angles: first principles (does the conclusion follow from the problem?), hidden assumptions, a simpler alternative, failure modes, and the claims you can check in the repository.

Before you pass a finding on, read its code yourself, and weigh it by reach, impact and cost. Give each finding that stays unfixed its outcome; a finding that asks for a guard against a speculative or very unlikely failure takes `waived: speculative`.

## Implementation

Paste into the brief, with the blanks filled:

> - Make the change the brief asks for, in the repository's own conventions, and nothing beside it. Changes already in the worktree belong to the user: build on them only when the brief includes them.
> - Commits: <"do not commit; leave the diff for review" | the branch you commit on>.
> - Where the brief is ambiguous in a way that changes the diff, implement the most conservative reading and name the alternatives.
> - Repository gates:
>   - Rationale goes in the commit body or an ADR, in place of code comments, as `policies/comments.md` states. Keep UI views humble: prove decisions in Node and UI/host behavior in `@zotlit/e2e` (`policies/ui-testing.md`).
>   - Name tests by behaviour: the `no-tracker-reference` lint rule rejects `#<n>` in a test name.
>   - Run single-file Vitest from the package directory: `cd <pkg> && pnpm exec vitest run <file>`.
>   - Run `pnpm lint:files <changed paths>` once, at the end.
>   - Report each gate command as written, with its result. When one cannot run, report its failure in place of a substitute command.
>   - Run unit checks only. E2e journeys, a running Obsidian or Zotero, network downloads and tool builds need this brief's permission.
>
> Report: `## What changed` (each file with a one-line reason), `## How I verified it` (each command with its result), and `## Notes` (choices the lead should check, and anything left undone).

When the work builds on held or cherry-picked commits, name the base commit in the brief.

## Accept the result

1. Save `git status --short` before the launch. After a research or review run, the worktree matches it; after an implementation run, every new change is the worker's. Read the status line and `## Conflicts with the brief` next: a confirmed conflict can overturn a settled decision.
2. Read the diff, and the output of each done-when command, in place of the summary alone. Check the choices that depart from the brief and the numbers reported as verified.
3. Run the done-when tests and `pnpm lint:files` yourself, outside any sandbox and with the memory gate on (no `ZOTLIT_MEMORY_GATE` override). A failure reported from inside a sandbox stays unconfirmed until it fails again outside it: no `ps`, no sockets or no network produce false failures.
4. Fix a small slip yourself. Send a follow-up brief to the same session for a structural gap, and start a fresh session for an independent second opinion.
5. Commit as the lead, with messages about the change. Parallel workers in one worktree leave files uncommitted that belong to other tasks, and the pre-commit `tree` hook refuses a partial commit. Commit after they finish. To split the tree per task, commit it to a scratch ref, `git reset --hard <base>`, then `git checkout <scratch> -- <paths>` and commit once per task. `git stash` is shared by every worktree: leave it alone.

Done when the lead's own run of the repository's gate passes on the final tree, or, for research and review, when each claim the lead passes on has been checked.
