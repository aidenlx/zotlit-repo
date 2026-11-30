# Issue tracker: GitHub

Issues, specifications, and tickets for this repo live in GitHub Issues at `aidenlx/zotlit-repo`, the source repository. `aidenlx/zotlit` is the publish repository of the desktop plugin and the Companion. Use the `gh` CLI for all operations.

## Conventions

- **Create an issue**: `gh issue create --title "..." --body "..."`.
- **Create a sub-issue**: add `--parent <parent-number>` to `gh issue create`, or link an existing issue with `gh issue edit <parent-number> --add-sub-issue <child-number>`.
- **Create a blocking edge**: add `--blocked-by <blocker-numbers>` to `gh issue create`, or link an existing issue with `gh issue edit <blocked-number> --add-blocked-by <blocker-number>`.
- **Read an issue**: `gh issue view <number> --json number,title,body,labels,comments`.
- **List issues**: `gh issue list --state open --json number,title,body,labels,comments --jq '[.[] | {number, title, body, labels: [.labels[].name], comments: [.comments[].body]}]'` with suitable `--label` and `--state` filters.
- **Comment on an issue**: `gh issue comment <number> --body "..."`.
- **Apply or remove labels**: `gh issue edit <number> --add-label "..."` or `--remove-label "..."`.
- **Close an issue**: post the explanation with `gh issue comment <number> --body "..."`, then `gh issue close <number> --reason completed`. On an already-closed issue, `gh issue close --comment` drops the comment and exits 0.

Run commands inside this clone so `gh` infers the repository from the `origin` remote. When `gh` asks which repository to use, choose `aidenlx/zotlit-repo` with `gh repo set-default aidenlx/zotlit-repo`.

## Query sub-issues and dependencies

`gh issue view` and `gh issue list` read the relationship graph through `--json`. Use these fields instead of the GraphQL API:

| Field              | Shape                                    | Holds                         |
| ------------------ | ---------------------------------------- | ----------------------------- |
| `parent`           | object, or `null`                        | The parent issue              |
| `subIssues`        | connection                               | The child issues              |
| `subIssuesSummary` | `{ completed, total, percentCompleted }` | Child progress counts         |
| `blockedBy`        | connection                               | The issues that gate this one |
| `blocking`         | connection                               | The issues this one gates     |

A connection is `{ nodes: [{ id, number, state, title, url }], totalCount }`. Reach the members through `.nodes[]`.

- **List the children of one issue**: `gh issue view <parent> --json subIssues --template '{{range .subIssues.nodes}}{{.number}}	{{.state}}	{{.title}}{{"\n"}}{{end}}'`.
- **Search for children across the repo**: `gh issue list --search "parent-issue:aidenlx/zotlit-repo#<parent>"`. This qualifier needs the full `OWNER/REPO#NUMBER` form, and it combines with other qualifiers such as `state:open` and `no:assignee`.

To select the frontier — each open sub-issue with no assignee and no open blocker, in sub-issue map order:

```sh
gh api --paginate repos/aidenlx/zotlit-repo/issues/<parent>/sub_issues \
  --jq '.[] | select(.state == "open" and (.assignees | length) == 0 and .issue_dependencies_summary.blocked_by == 0) | "#\(.number) \(.title)"'
```

To count open blockers on one issue directly: `gh api repos/aidenlx/zotlit-repo/issues/<n> --jq .issue_dependencies_summary.blocked_by` (0 means startable). `--jq` overrides `--template` when both are present.

## Specs and tickets

- Label a spec (PRD) issue `spec`. Label each tracer-bullet implementation issue carved from it `ticket`.
- A ticket is a sub-issue of its spec and declares blocking edges to the tickets that gate it, using the relationship commands above.

## Test failures

`test-failure` marks an issue for a failing test or a CI error, from any run. When you file one, add it beside the type label (`bug` or `ticket`). The nightly reports open their issues with it, so `gh issue list --label test-failure` lists the known failures: read that list first, and add your evidence to the open issue of the same failure.

## Ticket updates

A ticket gets one progress comment when its branch lands, or merges into the integration branch of its spec — what changed, the landed or merge SHA, the tests run, the finding lines of its scan with their outcomes, open points with their exits ([`pr` skill, Open points](../../.agents/skills/pr/SKILL.md#open-points)) — and is closed right after. Comments and assignees otherwise wait for that point.

After a [land](../../AGENTS.md#landing-a-change), the landed SHA is the merged record PR head. After the last land of a spec, close the spec and each ticket still open with `gh issue close`.

The tickets of a spec land one by one, in dependency order: each branch starts from `origin/main` after the lands of its blockers. `implement-spec` step 2 names the case that takes one integration branch.

## Pull requests as a triage surface

External pull requests are not a request or triage surface. Triage GitHub issues only.

## When a skill says "publish to the issue tracker"

Create a GitHub issue.

## When a skill says "fetch the relevant ticket"

Read it as in **Read an issue** above (`gh issue view <number> --json number,title,body,labels,comments`).

## Wayfinding operations

Used by `/wayfinder`. The **map** is one issue with child issues as tickets.

- **Map**: an issue labelled `wayfinder:map` that holds Notes, Decisions-so-far, and Fog.
- **Child ticket**: a GitHub sub-issue linked to the map with the sub-issue commands above. If sub-issues are unavailable, add the child to a task list in the map body and put `Part of #<map>` at the top of the child body.
- **Ticket type**: apply `wayfinder:<type>`, where type is `research`, `prototype`, `grilling`, or `task`.
- **Blocking**: use GitHub issue dependencies with the blocking-edge commands above. If dependencies are unavailable, put `Blocked by: #<number>, #<number>` at the top of the child body.
- **Frontier**: select the first open child that has no open blocker and no assignee, with the frontier query above.
- **Claim**: run `gh issue edit <number> --add-assignee @me`.
- **Resolve**: add the answer as a comment, close the child issue, and add a short result with its link to Decisions-so-far in the map.
