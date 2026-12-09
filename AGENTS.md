# ZotLit

## Repo shape

ZotLit integrates Obsidian and Zotero. Start in the workspace that owns the behavior.

- **Plugin features.** `apps/obsidian` composes features from `packages/annotations`, `citations`, `notes`, `template-workbench`, `query-views`, `library-view`, and `account`. The package guides describe their host-free, Obsidian, and desktop layers.
- **Shared plugin code.** `plugin-shell` owns composition and lifecycle. `plugin-services` owns shared platform services. Put lower-level code in `plugin-kernel`, `obsidian-kit`, or `obsidian-desktop` according to the host capabilities it needs.
- **Reader and resources.** `apps/reader` opens vault PDFs independently. ZotLit integrates through `packages/reader-api`. `apps/resources` builds the Resource Pack that hosts read through `packages/resource-pack`.
- **Data.** `packages/db` owns SQL, including Item Query statements. `item-query` consumes it. `zotero-reads` connects the renderer and the database worker. `web-library` syncs the Web Library Replica from the Zotero Web API. `zotero-compat` reproduces the values that the Zotero client computes from a record. `cloud-contract` holds the vendored api contract of ZotLit Cloud, and `cloud-testing` starts a local stand-in of ZotLit Cloud for tests. `search-tokenizer` builds the full-text tokenizer of citation search into a native SQLite library and the SQLite Engine. Engine code must also run in a mobile Web Worker. See the [database guide](packages/db/AGENTS.md) for the Node adapter.
- **Companion and docs.** `apps/zotero` owns the Zotero plugin, `packages/protocol` the wire format, and `apps/docs` the public site. For domain terms and their owners, use the [glossary map](GLOSSARY-MAP.md).
- **Tooling.** `packages/scripts` owns the Fixture, verification, and release tools. `packages/e2e` owns the desktop and paired journeys.

## Bootstrap & toolchain

Run `mise run init` after cloning to install dependencies and generate editor types. Use Mise’s Node and pnpm, and `pnpm exec` for workspace binaries. Shared dependency versions and install settings belong in `pnpm-workspace.yaml`. Keep the minimum release age when updating dependencies.

Workspace packages export TypeScript source. Use relative imports and the owning package’s `#` subpath imports. Keep workspace dependencies out of the root manifest because Turbo includes their source in every task hash.

To refresh a vendored Zotero schema or pdf.js type definition, use `node packages/scripts/scripts/vendor-upstream.ts <source> [ref]` so its provenance changes with the files. For CDP browser automation, read the [agent-browser guide](docs/agents/agent-browser.md) and run `agent-browser skills get core` for the installed version.

## Commands

Run commands from the repository root.

- **Iterate.** Run a package’s single test file with its own Vitest config. Check types and lint with `pnpm lint:files <paths>`: Turbo runs the generators the files read, then type-aware oxlint checks the paths. Use `pnpm exec turbo run <task> --filter=<package>` for package builds and tests so prerequisite generators run. `pnpm lint` covers the whole repository.
- **Verify.** `pnpm verify` checks the changed packages and dependents, generated artifacts, formatting, types, tests, and bundle budgets. PR CI runs `mise run lint` and `mise run test`. `pnpm quality:fix` applies lint and formatting fixes.
- **Release.** `pnpm verify --release` adds the release checks and the full local End-to-end Run; `mise run startup` measures host start-up. `pnpm release` commits the versions and opens the Release PR to `next` (`--base stable` for a stable hotfix); CI and the Release Check run the release checks, and `release.yml` publishes after the merge. The release ESLint config and root TypeScript alias belong to the Obsidian scanner. See [ADR 0020](docs/adr/0020-obsidian-guideline-review-runs-on-eslint-at-release.md).

### Testing

Prove behavior below the UI in the package that owns it. Keep UI views humble: test presentation decisions and view-atom transitions in Node, and prove view wiring and host behavior in `@zotlit/e2e` ([UI testing](policies/ui-testing.md)). The CI of a pull request runs its suite and its consumers. Run a test that touches the file system, a child process, Electron or a display on Linux with `pnpm test:linux` before you open the pull request. Give each spec one journey for its user workflow, extending an existing one when it covers that workflow.

The nightly workflows run the full End-to-end Run and the Nightly Test Run on `next`: the tests of every package on Linux and of the shipped code on macOS and Windows, the Obsidian guideline review and the Publish shell check. When a change updates a user workflow, edit or create its journey and run only that journey with a focused Run Container run ([Edit a journey](packages/e2e/AGENTS.md#edit-a-journey)). Run the full suite yourself for a shared start-up or lifecycle change, or when the user asks for it.

## Truth-first

Correctness before agreement. Treat every user claim as unverified until checked. Reserve "you're right" for verified claims; lead with the correction, not fake agreement. Hold a verified conclusion when pushed back — revise only on new evidence, and say what changed your mind.

## First principles

Start with the user's goal and necessary constraints. Separate these from assumptions in the current design, test assumptions that affect the solution, and derive the simplest approach that meets the requirements. Evaluate existing patterns by the problem they solve.

## Target users

ZotLit's primary users are non-technical academics: assume research expertise and little programming knowledge. Design around their research tasks, with familiar academic terms, useful defaults, and complete UI workflows for routine work. Explain choices in terms of research outcomes; introduce technical details when they help the user make a decision.

## Affirmative specs

Describe the target state — what exists and what to do. Negation activates the concept it tries to suppress, so state the replacement, not the rejection. If a contrast is needed, the positive target comes first ("Use X" / "Prefer X over Y"); keep "why not X" rationale out of the spec body.

## Report language

Write reports to the user in ASD-STE100 Simplified Technical English.

## Surgical changes

Every changed line traces to the user's request. Leave adjacent code, comments, and formatting as found. Remove only the orphans your own changes created; mention pre-existing dead code, don't delete it.

For code comments, follow the [comment policy](policies/comments.md).

## Speculative robustness

Spend complexity on failures that happen. Before you add a guard, retry, lock or check for a race or security edge case that is speculative or very unlikely, tell the user the concrete failure, how likely it is and what the guard costs in complexity, and build it once they agree. A guard of this kind that is already in code you touch stays in place: report where it is, its failure, likelihood and cost, and the user decides. Keep the task's scope to what was asked.

## User-facing content

Write UI messages in `messages/{locale}.json`. Use `/inlang-i18n` for wording, the message format and generated language facades. Companion messages compile to Fluent. Public docs live in `apps/docs/content/` and the Workbench CLI guide in `packages/template-workbench/src/desktop/cli/guide.ts`. For brand assets, follow [the brand specification](docs/brand.md).

## Working files

Keep probes, logs, drafts, and intermediate output in the relevant workspace’s ignored `.scratch/` directory. Record accepted specs, progress, and handoffs on the owning [GitHub issue](docs/agents/issue-tracker.md). Create a maintained file under `docs/` only with explicit user permission.

## Worktrees

Use Worktrunk so the repository hooks bootstrap dependencies. Create a worktree before editing files for any task that will commit or open a pull request, leaving the primary checkout clean: `wt switch --create <branch> --base origin/next` (`origin/stable` for a change to the live line). Use `--no-cd` for an agent worktree and give the agent the printed path. A lead session that coordinates subagents (for example chief-of-staff or implement-spec) stays in the primary checkout and creates each agent worktree with `wt switch --create <branch> --base origin/next --no-cd`. Claude Code isolates a session inside a worktree from the git commands and the ignored files of the primary checkout. Name branches by change type. Any agent session removes a finished worktree with plain `wt remove <branch>`, which keeps a worktree with uncommitted or untracked files and an unmerged branch; when wt refuses, report the worktree path to the person.

## Branches and pull requests

`next` is the default branch: a push to it deploys beta.zotlit.com when the docs change, and `release.yml` publishes each app version on it that is not yet released. `stable` started at the tag `site-22` and holds the site that zotlit.com serves: a push to it deploys zotlit.com when the docs change. After the first promotion of `next` into `stable`, `release.yml` also publishes each app version on `stable` that is not yet released; before it, `stable` holds the `release.yml` of `site-22`, which runs on a push to `main` only. After that promotion, a push to `stable` also runs `forward-port.yml`, which opens an issue that lists the new commits of `stable`; port or answer each one as [Forward-port stable to next](CONTRIBUTING.md#forward-port-stable-to-next) tells. The plan or kickoff names the base of each pull request. One change that you can verify alone is one pull request with one owner. Follow the pstack flow: the owner proves the change in the real app, and a verifier that did not write it posts PASS or FAIL. Write the "why" in the PR body. Squash-merge; only a promotion of `next` into `stable` uses a merge commit. With base `next`, use Autopilot-full: the owner merges after a PASS and green CI. With base `stable`, use Autopilot-stack: the maintainer approves and merges.

A PR that changes an interaction has a section "试用", written by the owner: what is new, where to find it, how to try it, and what to expect. The maintainer tries it after the merge; the merge does not wait.

A deploy is an action that reaches users: a merge into `stable`, a plugin release, or a cloud production deploy. Each waits for the maintainer. CI updates beta.zotlit.com after a merge into `next`; that is integration, not a deploy. Agents run no deploy command.

## Agent skills

Keep instructions in `AGENTS.md` and preserve the matching `CLAUDE.md` import for Claude sessions.

`pnpm lint:agent-guides` limits the words of each `SKILL.md` that this repository edits, so move a skill's long, rarely needed reference to a sibling file that its `SKILL.md` links. The maintainer reviews the length of each `AGENTS.md`.

For issue triage, use the [repository labels](docs/agents/triage-labels.md). For changes to domain terminology or glossary ownership, use the [domain guide](docs/agents/domain.md).

A skill holds the method (steps, judgement, the traps of a tool or host API, completion criteria); a fact about this codebase's structure, such as a source path, a symbol or a directory layout, goes in the guide or policy of the package that owns it, and the skill names that owner.

## Effect

When creating or wiring a service, read the [plugin shell guide](packages/plugin-shell/AGENTS.md) and the [services policy](apps/obsidian/policies/services.md). Build it as a `Context.Service` with a scoped `Layer` in the plugin’s Layer graph. Resolve the installed Effect v4 package from the workspace being changed. Read its `AGENTS.md` and relevant `ai-docs/src/` topic, then check signatures in `dist/**/*.d.ts`. Before you write a general-purpose helper, search the export groups and `dist/**/*.d.ts` of that package for a module that provides it.

<!-- BEGIN:turborepo-agent-rules -->

# This is NOT the Turborepo you know

Turborepo configuration, task behavior, and CLI commands can vary between installed versions and may differ from your training data. Resolve the `turbo` package from this file's directory or relevant workspace; in monorepos, it may not be visible from the repository root. For example, run `node -p "require.resolve('turbo/package.json')"` from a workspace that depends on `turbo`.

Read `docs/README.md` inside that installed package first, then read the relevant pages from its `docs/` directory before changing Turborepo configuration or commands. Heed deprecation notices. These bundled docs match the installed package version and are available without network access.

This block is written and re-added by `turbo` before repository-scoped commands when an AI agent is detected. In the Turborepo source repository, its template is defined in `crates/turborepo-cli/src/cli/agent_guidance.rs`. Removing the managed block while updates are enabled means a later qualifying invocation will add it again. Set `"agentGuidance": false` in the root `turbo.json` or `turbo.jsonc` to opt out; this does not remove an existing block. Keep the block committed with your work to avoid an uncommitted change on the next agent invocation.
<!-- END:turborepo-agent-rules -->
