---
name: no-comments
description: "Enforce the no-comments policy on a diff or set of files: spawn Comment Sicko, fix accepted findings, and encode or report claimed constraints. Use before code-review and land in implement, during ticket lands and deep review in implement-spec, or whenever the user runs /no-comments."
license: MIT
metadata:
  author: Lauren Tan
  source: https://github.com/cursor/plugins/tree/b7b93c36be9bcc36a74db438e0fd385d660bc559/harness/pstack/claude-code/skills/no-comments
---

# No comments

Spawn Comment Sicko. Act on accepted findings.

Defer to Comment Sicko's fresh perspective.

## Scope

Use the caller's files or diff. Otherwise use the current diff against the base branch, default `main`, including the working tree.

## Steps

1. Spawn a subagent with `subagent_type: "comment-sicko"`. Pass the scope. Name the model explicitly. Do not restate its rules. In a session without that agent, such as Codex, spawn a fresh general subagent and give it the instructions of [`.claude/agents/comment-sicko.md`](../../../.claude/agents/comment-sicko.md) with the scope.
2. Inspect its report and diff. Reject application-code edits, scope escapes, exception-protected deletions, misstated `MUST KILL` reasons, and flags that treat kept intentional code as guilty. Reshape flags on our-code surprises stay actionable. Do not restore those comments. A keep survives only with proof it is about something we cannot change. Audit missed scoped lint and TypeScript suppressions. Correctness or safety suppressions stay actionable `MUST KILL`s. Restore deletions only with exact exceptions and scoped proof. Before accepting thin `IMPORTANT` or `do not remove` kills or keeps, trace their symbol through its callers, `git log -S`, and `git blame`. If a kill is ambiguous, do not restore. If a keep is refuted or still ambiguous, delete it. Revert and rerun one rejected report with the failure named. Reject a second, report it open, and fail `/no-comments`.
3. Fix trivial accepted flags directly by deleting a dead path, dropping a parameter, or using the real API. If any fix needs a shape, run the `codebase-design` skill once for the accepted set and surrounding code. Stop at the sketch. The design skill shapes. Step 4 implements.
4. Implement the smallest root-cause fix in scope, or hand the accepted reshape set to the caller's batch implementer when the caller owns code edits (such as `implement-spec`). Remove every named workaround. If the root cause is out of scope, land the smallest in-scope fix and report the rest open. The [root fixes policy](../../../policies/root-fixes.md) guides intent only. It authorizes neither widening the fence nor fixing instances outside it. Never bolt on symptom guards.
5. Constraint comments say `do not remove`, `do not change wording`, or `talk to X before changing`. Leave keeps about things we cannot change. Offer the cheapest in-scope type, runtime, test, or CI lint. Wait for interactive approval unless the caller pre-approved encodings (for example, `implement-spec`'s Choices rule for easy-to-reverse in-scope encodings). If approved, encode then delete (or hand the encoding to the caller's batch implementer). Otherwise delete, report the constraint open, and sketch out-of-scope work.
6. Report the deletion count, restored comments, reruns, design sketch, fixes, encoding offers, encodings, unenforced constraints, and other open work.
