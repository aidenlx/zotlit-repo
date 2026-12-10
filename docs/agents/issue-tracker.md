# Issue tracker: GitHub

Issues, specifications, and tickets for this repo live in GitHub Issues at `aidenlx/zotlit-repo`, the source repository. `aidenlx/zotlit` is the publish repository of the desktop plugin and the Companion. Use the `gh` CLI for all operations.

## Conventions

- [Triage labels](triage-labels.md) maps each triage role of a skill to its label.
- **Close an issue**: post the explanation with `gh issue comment <number> --body "..."`, then `gh issue close <number> --reason completed`. On an already-closed issue, `gh issue close --comment` drops the comment and exits 0.

Run commands inside this clone so `gh` infers the repository from the `origin` remote. When `gh` asks which repository to use, choose `aidenlx/zotlit-repo` with `gh repo set-default aidenlx/zotlit-repo`.

## Query sub-issues and dependencies

- **Search for children across the repo**: `gh issue list --search "parent-issue:aidenlx/zotlit-repo#<parent>"`. This qualifier needs the full `OWNER/REPO#NUMBER` form, and it combines with other qualifiers such as `state:open` and `no:assignee`.

To select the frontier — each open sub-issue with no assignee and no open blocker, in sub-issue map order:

```sh
gh api --paginate repos/aidenlx/zotlit-repo/issues/<parent>/sub_issues \
  --jq '.[] | select(.state == "open" and (.assignees | length) == 0 and .issue_dependencies_summary.blocked_by == 0) | "#\(.number) \(.title)"'
```

To count open blockers on one issue directly: `gh api repos/aidenlx/zotlit-repo/issues/<n> --jq .issue_dependencies_summary.blocked_by` (0 means startable).

## Specs and tickets

- Label a spec (PRD) issue `spec`. Label each tracer-bullet implementation issue carved from it `ticket`.
- A ticket is a sub-issue of its spec and declares blocking edges to the tickets that gate it.

## Test failures

`test-failure` marks an issue for a failing test or a CI error, from any run. When you file one, add it beside the type label (`bug` or `ticket`). The nightly reports open their issues with it, so `gh issue list --label test-failure` lists the known failures: read that list first, and add your evidence to the open issue of the same failure.

## Ticket updates

A ticket gets one progress comment when its pull request merges — what changed, the merge SHA, the tests run, the review findings with their outcomes, open points with their exits — and is closed right after. Comments and assignees otherwise wait for that point.

A pull request merges as [Branches and pull requests](../../AGENTS.md#branches-and-pull-requests) describes. After the last merge of a spec, close the spec and each ticket still open with `gh issue close`.

The tickets of a spec merge one by one, in dependency order: each branch starts from `origin/next` after the pull requests of its blockers merge.

## Pull requests as a triage surface

External pull requests are not a request or triage surface. Triage GitHub issues only.

## When a skill says "publish to the issue tracker"

Create a GitHub issue.

## When a skill says "fetch the relevant ticket"

Read it with `gh issue view <number> --json number,title,body,labels,comments`.

## Wayfinding operations

Used by `/wayfinder`. The **map** is one issue with child issues as tickets.

- **Map**: an issue labelled `wayfinder:map` that holds Notes, Decisions-so-far, and Fog.
- **Child ticket**: a GitHub sub-issue linked to the map. If sub-issues are unavailable, add the child to a task list in the map body and put `Part of #<map>` at the top of the child body.
- **Ticket type**: apply `wayfinder:<type>`, where type is `research`, `prototype`, `grilling`, or `task`.
- **Blocking**: use GitHub issue dependencies. If dependencies are unavailable, put `Blocked by: #<number>, #<number>` at the top of the child body.
- **Frontier**: select the first open child that has no open blocker and no assignee, with the frontier query above.
- **Claim**: run `gh issue edit <number> --add-assignee @me`.
- **Resolve**: add the answer as a comment, close the child issue, and add a short result with its link to Decisions-so-far in the map.
