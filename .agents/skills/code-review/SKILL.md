---
name: code-review
description: "Review the changes since a fixed point (commit, branch, tag, or merge-base) along separate axes: Standards (does the code follow this repo's documented coding standards?), Spec (does the code match what the originating issue/spec asked for?), Reuse (does the code use established libraries, platform APIs and repo patterns where they exist?), and a Security pass when the diff touches the Zotero connection, the database, the release scripts or the Companion. Runs each axis in a parallel sub-agent and reports them side by side as finding lines. Use when the user wants to review a branch, a PR, work-in-progress changes, the deep review of a spec, or asks to \"review since X\"."
---

Review of the diff between `HEAD` and a fixed point the user supplies, along separate axes:

- **Standards**: does the code conform to this repo's documented coding standards?
- **Spec**: does the code faithfully implement the originating issue / spec?
- **Reuse**: does the code use an established library, a platform API or a pattern the repo already has, where one does the job?
- **Security**: only when the diff touches the risky surface (step 4).
- **Host cost**: only when the diff adds work that Obsidian pays for while ZotLit is idle (step 4).

The axes run as **parallel sub-agents** so they don't pollute each other's context, then this skill aggregates their findings. Start every sub-agent with a fresh context window.

The issue tracker should have been provided to you. If `docs/agents/issue-tracker.md` is missing, tell the user to run `/setup-matt-pocock-skills`.

## Process

### 1. Pin the fixed point

Whatever the user said is the fixed point (a commit SHA, branch name, tag, `main`, `HEAD~5`, etc.). If they didn't specify one, ask for it.

Capture the diff command once: `git diff <fixed-point>...HEAD` (three-dot, so the comparison is against the merge-base). Also note the list of commits via `git log <fixed-point>..HEAD --oneline`.

Before going further, confirm the fixed point resolves (`git rev-parse <fixed-point>`) and the diff is non-empty. A bad ref or empty diff should fail here, not inside two parallel sub-agents.

### 2. Identify the spec source

Look for the originating spec, in this order:

1. Issue references in the commit messages (`#123`, `Closes #45`, GitLab `!67`, etc.), fetched via the workflow in `docs/agents/issue-tracker.md`.
2. A path the user passed as an argument.
3. A spec file under `docs/`, `specs/`, or `.scratch/` matching the branch name or feature.
4. If nothing is found, ask the user where the spec is. If they say there isn't one, the **Spec** sub-agent will skip and report "no spec available".

### 3. Identify the standards sources

Read root `CODING_STANDARDS.md` and each ancestor `CODING_STANDARDS.md` for the paths in the diff. Follow the policy links relevant to the change. Package exceptions apply within their scope. The Spec axis checks the requested behavior separately.

On top of whatever the repo documents, the Standards axis always carries the **smell baseline** below: a fixed set of Fowler code smells (_Refactoring_, ch.3) that applies even when a repo documents nothing. Two rules bind it:

- **The repo overrides.** A documented repo standard always wins; where it endorses something the baseline would flag, suppress the smell.
- **Always a judgement call.** Each smell is a labelled heuristic ("possible Feature Envy"), always a `Nit`. Like any standard here, skip anything tooling already enforces.

Each smell reads *what it is* → *how to fix*; match it against the diff:

- **Mysterious Name**: a function, variable, or type whose name doesn't reveal what it does or holds. → rename it; if no honest name comes, the design's murky.
- **Duplicated Code**: the same logic shape appears in more than one hunk or file in the change. → extract the shared shape, call it from both.
- **Feature Envy**: a method that reaches into another object's data more than its own. → move the method onto the data it envies.
- **Data Clumps**: the same few fields or params keep travelling together (a type wanting to be born). → bundle them into one type, pass that.
- **Primitive Obsession**: a primitive or string standing in for a domain concept that deserves its own type. → give the concept its own small type.
- **Repeated Switches**: the same `switch`/`if`-cascade on the same type recurs across the change. → replace with polymorphism, or one map both sites share.
- **Shotgun Surgery**: one logical change forces scattered edits across many files in the diff. → gather what changes together into one module.
- **Divergent Change**: one file or module is edited for several unrelated reasons. → split so each module changes for one reason.
- **Speculative Generality**: abstraction, parameters, or hooks added for needs the spec doesn't have. → delete it; inline back until a real need shows.
- **Message Chains**: long `a.b().c().d()` navigation the caller shouldn't depend on. → hide the walk behind one method on the first object.
- **Middle Man**: a class or function that mostly just delegates onward. → cut it, call the real target direct.
- **Refused Bequest**: a subclass or implementer that ignores or overrides most of what it inherits. → drop the inheritance, use composition.

### 4. Spawn the sub-agents in parallel

Each axis has one reviewer. A finding stands on the rule or spec line it cites.

**Standards sub-agent prompt** should include:

- The full diff command and commit list.
- The list of standards-source files you found in step 3, **plus the smell baseline from step 3** pasted in full (the sub-agent has no other access to it).
- The [finding line](#finding-lines) format and its severities, pasted in full.
- The brief: "Report each finding as one finding line, then cite under it: (a) for a place where the diff violates a documented standard, the standard (file + the rule); (b) for a baseline smell, its name and the hunk. A breach is `Important` only when it is one of the three blocking kinds and carries its proof; every other breach and every baseline smell is a `Nit`. A documented repo standard overrides the baseline. Skip anything tooling enforces. Under 400 words."

**Spec sub-agent prompt** should include:

- The diff command and commit list.
- The path or fetched contents of the spec.
- The [finding line](#finding-lines) format and its severities, pasted in full.
- The brief: "Report each finding as one finding line: (a) requirements the spec asked for that are missing or partial; (b) behaviour in the diff that wasn't asked for (scope creep), as a `Nit`; (c) requirements that look implemented but where the implementation looks wrong. Quote the spec line under each finding. Under 400 words."

If the spec is missing, skip the Spec sub-agent and note this in the final report.

**Reuse sub-agent prompt** should include:

- The diff command and commit list.
- The [finding line](#finding-lines) format and its severities, pasted in full.
- The brief: "Find code in the diff that builds again what an established solution already gives. Check each new helper, parser, polyfill, detection or protocol against: (a) a maintained npm library, preferably one already in `pnpm-workspace.yaml` or the lockfile (for example core-js, temporal-polyfill and urlpattern-polyfill for language and web APIs); (b) the host's platform API (Obsidian's `Platform` and the `obsidian` module, Effect v4 modules, web platform APIs); (c) a pattern or module that the repo already has for the same need. Flag runtime detection by user agent: the web pattern is feature detection, and a platform branch reads Obsidian's `Platform`. Report each finding as one finding line with the axis `Reuse`, and name the library, API or module to use, with its licence for a new dependency. Every Reuse finding is a `Nit`. Under 400 words."

**Security sub-agent**, only when the diff touches the risky surface:

- the Zotero connection: `packages/protocol`, and `zotero-local-api`, `local-server` and `zotero-pref` under `packages/plugin-services/src/`;
- the database: `packages/db`, `packages/zotero-reads`, and `database` under `packages/plugin-services/src/`;
- the release scripts: `packages/scripts/lib/release`, `packages/scripts/lib/shell`, `.github/workflows/release.yml`;
- the CI and the land's GitHub client: `.github/workflows/record-pr.yml` (it holds an OIDC token), `.github/actions/setup-workspace`, `packages/scripts/lib/land-github.ts`;
- the Companion: `apps/zotero`.

Its prompt holds the diff command, the commit list, the finding line format, and the brief: "Report each way the diff lets untrusted input, a credential, or a published artifact do harm, as one finding line with the axis `Security`, and give the steps that exploit it as its reproduction. Under 400 words."

**Host-cost sub-agent**, only when the diff touches a stylesheet, a class list with a `has`, `group`, `peer` or `in` variant, a listener on `window`, `document` or the workspace, an observer, a style or layout read, or a Markdown post-processor or editor extension. Its prompt holds the diff command, the commit list, the finding line format, and the brief of [`host-cost.md`](host-cost.md), pasted in full.

### 5. Aggregate

Start with the counts: findings per axis, and per severity within each axis. Then present each axis's finding lines under its own `## Standards`, `## Spec`, `## Reuse` (and `## Security`, `## Host cost`) heading, in the reviewer's order. Keep the findings of each axis apart, because the axes are deliberately separate (see _Why separate axes_).

Give each finding that stays unfixed its outcome ([Finding lines](#finding-lines)). A finding that asks for a guard, retry, lock or check against a failure that is speculative or very unlikely ([Speculative robustness](../../../AGENTS.md#speculative-robustness)) takes the outcome `waived: speculative` and nothing else: no fix, no issue, no question to the person.

The record PR is public. A Security finding that stays unfixed goes to a private place, a draft GitHub security advisory or a local note under `.scratch/notes/`, and the record shows only the count of such findings.

## Finding lines

Each finding is one line, and the Review section of the record file (`pr`) holds these lines:

```text
<severity> · <axis> · <location> · <outcome>
```

- **Severity:** `Important` is exactly one of the three blocking kinds, with its proof: (a) a check or test that fails, shown by the command; (b) a spec or ticket line that is missing, partial or wrong, quoted; (c) a defect a user can reach, with its reproduction. Only `Important` findings block a ticket or a land. `Nit` is every other finding, such as a breach of a documented standard without such proof, a smell or a reuse suggestion. `Pre-existing` is a defect in code the diff did not change.
- **Axis:** `Standards`, `Spec`, `Reuse`, `Security` or `Host cost` from this review, `Scan` from the ticket scan of `implement-spec`, `Architecture` from `improve-codebase-architecture` in the deep review of `implement-spec`.
- **Location:** `path:line`, relative to the repository root.
- **Outcome:** `fixed <sha>`, an issue link, `dropped: <reason>`, `decision: <the author's pick>`, or `waived: speculative`. A reviewer writes the first three fields; the author who answers the finding writes the outcome. The record file's Open points list each finding with an issue link, `dropped` or `decision` (`pr` → Open points). An unfixed Security finding takes the private exit of step 5.

The Review section starts with the counts: findings per severity, and per outcome.

## Why separate axes

A change can pass one axis and fail another:

- Code that follows every standard but implements the wrong thing → **Standards pass, Spec fail.**
- Code that does exactly what the issue asked but breaks the project's conventions → **Spec pass, Standards fail.**

Reporting them separately stops one axis from masking another.
