---
name: land
description: "Use when a change is done and should reach main or wait for review in a draft record PR, when planning how many lands a batch of changes takes, when a land fails, when writing the commits or the record file a land carries, or when checking the record PRs before a release."
---

## Land

A change reaches `main` only through `pnpm land`; `pnpm land --help` gives its steps, flags and record file.

1. Commit every change on the task branch, and write the record file ([The record file](#the-record-file)).
2. Run `pnpm land` from the task worktree (for a branch with no worktree, `wt switch <branch> --no-cd` makes one that `wt remove` accepts), in the background, and wait for it to exit: it takes minutes, and the wait for the Land Turn can take longer. Use `--no-squash` when the task calls for separate commits ([Commits](#commits)). Use `--draft` when the maintainer asks to review the change before it lands, or says not to land it.
3. Read the last lines of the output. A failed land names its next action there ([A failed land](#a-failed-land)).
   - **Landed:** close the ticket as [the issue tracker guide](../../../docs/agents/issue-tracker.md#ticket-updates) describes, then [retire the task worktree](#retire-the-task-worktree). Start each follow-up branch from `origin/main`: the squash replaced the commits of the task branch.
   - **Draft:** keep the task worktree and the ticket open, and give the PR URL in the handoff.

## The land unit

The **land unit** is the work that one land carries. Each land holds a Land Turn, a gate run and a CI wait, and lands reach `main` one at a time, so name the land unit of every planned change before the first worker starts.

- **One purpose in many small changes** (one rule applied across many files, the fixes of one review, a rename): one land unit. Parallel workers commit in their own worktrees, and the lead joins their commits onto one branch and lands it. Land a part ahead only when the other parts build on it from `main`.
- **A change that is complete alone and large enough to review alone**, such as a ticket of a spec: its own land unit (`implement-spec`, step 2).

## Retire the task worktree

Confirm that the worktree HEAD is the landed commit. Run `git status --short --untracked-files=all` and `git ls-files --others --ignored --exclude-standard --directory`, and inspect the ignored folders that can hold original work: `.scratch/`, Fixture vaults, and the nested `video/` checkout. Keep what the task still needs. When only reproducible files remain, run `wt remove <branch>` from the primary worktree and confirm that `git worktree list` no longer shows it. In the handoff, report the removal, or the kept path and the work that needs it.

## The record file

Write the record file with the `pr` skill, which owns its format and its Open points. A land again on a branch with an open record PR updates that PR from the file, so edit the file first.

## Cloud sessions

Use `pnpm land --after-ci` when the GitHub token can push branches but cannot dispatch workflows (`Resource not accessible by integration`), such as a Cursor cloud agent. Keep the commit author and committer as the identity of the repository owner. When the token also cannot open a PR, the land writes the PR to `.scratch/land-pr.md`: in Cursor, open it with `ManagePullRequest` and `skip_branch_prefix_check`, then run `pnpm land --after-ci` again. When that PR differs from the record, which such a token cannot edit, open it again from the file. After `main` moves, `pnpm site:release --pick <record PR>` works from the same session.

## Skip a check

Run the local gate and the CI check, except in these cases:

| Change | Land with |
| --- | --- |
| Every changed file is an agent doc, as `isAgentDoc` in `packages/scripts/lib/agent-docs.ts` decides | `pnpm land --no-verify --no-ci`; `pnpm land --no-ci` when the change includes an `AGENTS.md`, so that the gate checks its size |
| The user asks to skip a check | the flags that the user names |

With `--no-ci`, `main` moves before the CI result: run `gh pr checks <record PR> --watch` in the background and report a check that fails as a failure on `main`. Name each check that did not run in the Evidence section of the record.

## A failed land

Do the action that the `help` line names.

A land that you stop keeps what its steps did: the rebase step squashed the branch to one commit, and the record step pushed the branch and opened the record PR. Run `pnpm land` again to continue: it updates the open record PR from the record file. A branch that started from the task branch before the squash drops the old commits of the task branch when it rebases.

## The full End-to-end Run

Each case that fails in the nightly End-to-end Run on `main` has one open issue. Keep the HTML comment at the end of its body: it ties the issue to its case when you rename the issue. Close the issue when its cause is fixed. A run with no failed case, or with more failed cases than `MAX_CASE_ISSUES` in `packages/scripts/lib/e2e-report.ts`, reports to the open issue titled exactly `End-to-end Run fails on main`. Before you fix a failure on `main`, run `git fetch` and read `git log origin/main -- <files>`, because another session can have fixed it. To find the change that caused a failure, compare the tip that the report names with the tip of the last nightly that passed.

## Releases

Before a release (`CONTRIBUTING.md`, Releasing), list the open points of the record PRs merged since the last release tag of the product. Give `--match` the tag pattern of the product from `CONTRIBUTING.md` (`'[0-9]*'`, `'zt-*'`, `'reader-*'`, `'resources-*'`):

```sh
since=$(git log -1 --format=%cI "$(git describe --tags --abbrev=0 --match '[0-9]*' origin/main)")
gh pr list --state merged --base main --limit 200 --search "merged:>$since" \
  --json url,title,body --jq '.[] | select(.body | test("(?m)^## Open points\\r?$"))
    | "\(.url) \(.title)",
      (.body | capture("(?ms)^## Open points\\r?\\n(?<s>.*?)(^## |\\z)").s
        | split("\n")[] | select(test("^[-*+] ") and (test("^[-*+] \\[[xX]\\]") | not)) | "  \(.)")'
```

## Commits

For `--no-squash`, give each commit a Conventional Commits subject and a body with the reason and the checks. Write a revert as `revert: <subject of the reverted commit>`.

To commit one part of a larger change, stash the other files before you stage the part: `git stash push --include-untracked -m <tag> -- ':(exclude)<part paths>'`. Then stage the part, commit it, and run `git stash pop`. A stash made after staging conflicts on pop when the `format` step rewrites a staged file.
