# Changes land on `main` through a serial Land Queue

`pnpm land` is the single path that pushes changes to `main`. Each task finishes on a clean task branch in its own worktree and joins one machine-wide FIFO Land Queue (reusing the admission machinery of [ADR 0127](0127-host-desktop-admission-combines-fifo-queue-memory-gate-leases-and-paint-check.md) with one slot, no Memory Gate, a 15 min progress-renewed silence limit, and a 1 h Admission Deadline).

```text
task worktree, clean tree
  └─ pnpm land
       wait in the Land Queue (FIFO, one turn, silence limit 15 min, wait 1 h → exit 75)
       └─ the Land Turn
            fetch origin/main
            rebase the branch onto it ── conflict? abort, branch as it was, fail
            pnpm verify --local on the rebased tree ── fail? push nothing, branch stays rebased
            push record PR branch & wait for record-pr.yml (ADR 0102)
            git push origin HEAD:main ── main moved? repeat from fetch (3 attempts)
            fast-forward local main (if clean); delete remote task branch
```

## Decision

- **Serial Land Turn on the pushed tree.** One machine runs one land gate at a time on the rebased commit that actually lands, catching semantic conflicts with the newest `main` before pushing and returning failures to the active session.
- **Hook enforcement.** Lefthook runs one shared pre-push command (since Lefthook hands stdin to one command) that enforces the Land Turn token on pushes to `main`, keeps agent-session branches local (`AI_AGENT`, `CLAUDE_CODE`, `CLAUDECODE`, `CODEX_SANDBOX`, `CODEX_THREAD_ID`), and runs attribution checks (skipping ref deletions). The commit-message hook checks trailers and session credits, and the pre-commit check rejects unstaged files before lint reads the tree.
- **Observability and test isolation.** Each land appends its wait, outcome, failed step, and attempt count to `waits.jsonl` in the shared queue state directory. Land and hook tests run against real temporary bare Git remotes with isolated Git config and stripped Land Turn credentials.

## Considered Options

- **Landing onto `next` with `pnpm land --to main` graduation** (former ADR 0084): dropped when `next` was removed in favor of one trunk `main` ([ADR 0131](0131-main-is-the-one-long-lived-branch.md)).
- **Detached End-to-end Run after every land** (former ADR 0084): retired in [ADR 0115](0115-the-end-to-end-run-runs-in-a-container-of-its-own.md) in favor of focused Run Container runs during development and nightly full runs.
- **Pre-push gates on parallel feature branches**: checked un-rebased trees and ran N gates concurrently on one machine.
- **Separate queue daemon or lock file**: duplicated FIFO queueing, stale-holder takeover, and Leases already tested in the Desktop Slot admission library.

## Consequences

- Agents run `pnpm land` in the background because a turn blocks for the local gate and record PR CI.
- The Land Queue serializes lands on one machine; concurrent lands from different machines retry from `fetch` inside the turn when `main` advances.
- GitHub rulesets on `main` remain the server-side backstop if `git push --no-verify` bypasses local hooks.
