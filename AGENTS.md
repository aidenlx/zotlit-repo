# ZotLit

## Repo shape

ZotLit integrates Obsidian and Zotero. Start in the workspace that owns the behavior.

- **Plugin features.** `apps/obsidian` composes features from `packages/annotations`, `citations`, `notes`, `template-workbench`, `query-views`, `library-view`, and `account`.
- **Shared plugin code.** `plugin-shell` owns composition and lifecycle. `plugin-services` owns shared platform services. Put lower-level code in `plugin-kernel`, `obsidian-kit`, or `obsidian-desktop` according to the host capabilities it needs.
- **Reader and resources.** `apps/reader` opens vault PDFs independently. ZotLit integrates through `packages/reader-api`. `apps/resources` builds the Resource Pack that hosts read through `packages/resource-pack`.
- **Data.** `packages/db` owns SQL, including Item Query statements. `item-query` consumes it. `zotero-reads` connects the renderer and the database worker. `web-library` syncs the Web Library Replica from the Zotero Web API. `zotero-compat` reproduces the values that the Zotero client computes from a record. `@zotlit/cloud-contract` supplies the published api contract of ZotLit Cloud, and `cloud-testing` starts a local stand-in of ZotLit Cloud for tests. `search-tokenizer` builds the full-text tokenizer of citation search into a native SQLite library and the SQLite Engine. Engine code must also run in a mobile Web Worker. See the [database guide](packages/db/AGENTS.md) for the Node adapter.
- **Companion and docs.** `apps/zotero` owns the Zotero plugin and `packages/protocol` the wire format. The public site lives in the private repo `aidenlx/zotlit-site` (ZotLit Home ADR 0011). For domain terms and their owners, use the [glossary map](GLOSSARY-MAP.md).
- **Tooling.** `packages/scripts` owns the Fixture, verification, and release tools. `packages/e2e` owns the desktop and paired journeys.

## Bootstrap & toolchain

Run `mise run init` after cloning. Use Mise’s Node and pnpm, and `pnpm exec` for workspace binaries. Shared dependency versions and install settings belong in `pnpm-workspace.yaml`.

To refresh a vendored Zotero schema, use `node packages/scripts/scripts/vendor-upstream.ts <source> [ref]` so its provenance changes with the files. For CDP browser automation, read the [agent-browser guide](docs/agents/agent-browser.md) and run `agent-browser skills get core` for the installed version.

## Commands

Run commands from the repository root.

- **Iterate.** Make **focused runs**: the test files of the changed code, each with the Vitest config of its package, and `pnpm lint:files <paths>` for types and lint. Use `pnpm exec turbo run <task> --filter=<package>` for package builds so prerequisite generators run. Before the push, run `pnpm verify --local`, the checks with no tests.
- **Verify.** CI gives each head its full run: `pnpm verify` checks the changed packages and dependents, generated artifacts, formatting, types, tests, and bundle budgets. Run it yourself when the user asks for it. Edit a bundle size line in `packages/scripts/lib/shell/plugins.ts` only when `pnpm check:bundle` fails on it, and then set it to the measured size plus 5 percent, rounded up to a multiple of 10,000 B. `pnpm quality:fix` applies lint and formatting fixes.
- **Release.** `pnpm verify --release` adds the release checks and the full local End-to-end Run; `mise run startup` measures host start-up. `pnpm release` commits the versions and opens the Release PR to `next` (`--base stable` for a stable hotfix). The release ESLint config and root TypeScript alias belong to the Obsidian scanner. See [ADR 0020](docs/adr/0020-obsidian-guideline-review-runs-on-eslint-at-release.md).

### Testing

| Mutation testing rule                                                              | Enforcement                                                                                       |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Select a high-risk decision on demand. Use browser or host journeys for UI events. | Review the [risk and expected behavior](policies/tautological-tests.md) before choosing the test. |
| Report survivors without a score threshold. Fail an incomplete run.                | `pnpm mutate`. The `--retained` check still requires the named test to catch the specified fault. |

Prove behavior below the UI in the package that owns it. A test does not repeat what the declarative UI already states: its text, style or layout. Test a choice of a view (which message, which control) through the typed value of the function or store below the view ([UI testing](policies/ui-testing.md)). `pnpm test:linux` runs on this Mac the Linux tests that CI runs. Use it to reproduce a Linux-only CI failure.

A journey proves that a user can complete one full workflow of a feature. It asserts the outcome of the task (the data that it writes, the state that it reaches, the navigation), not what each control shows or does. Give each workflow one journey, and extend an existing one when it covers that workflow. When a change updates a user workflow, edit or create its journey and run only that journey with a focused Run Container run ([Edit a journey](packages/e2e/AGENTS.md#edit-a-journey)). Run the full suite yourself for a shared start-up or lifecycle change, or when the user asks for it.

| Rule                                                                             | Enforced by                            |
| -------------------------------------------------------------------------------- | -------------------------------------- |
| No assertion on the text, style or layout of the UI, in a unit test or a journey | `zotlit-tests/no-ui-surface-assertion` |
| No view rendered in a unit test, also to an HTML string                          | `zotlit-tests/no-mounted-view-test`    |
| No read of a real clock in a test                                                | `zotlit-tests/no-real-clock`           |
| No fixed wait (a timer sleep, `waitForTimeout`)                                  | `zotlit-tests/no-fixed-wait`           |
| No disable comment for a test rule                                               | `pnpm lint:test-gates`                 |

`test-baselines.json` lists the findings that were there when a rule came. Remove findings; do not add an entry.

## Speculative failures

Spend complexity on failures that happen. When only a constructed test can trigger a failure (an injected fault, a crafted input, a simulated server or a timing that the test holds), tell the maintainer the concrete failure, how likely it is, and what the guard, retry, lock or check costs in complexity. Build it once the maintainer agrees to that finding. A guard of this kind that is already in code you touch stays in place: report its location, failure, likelihood and cost, and the maintainer decides. Keep the scope of the task to what was asked.

## Target users

ZotLit's primary users are non-technical academics: assume research expertise and little programming knowledge. Design around their research tasks, with familiar academic terms, useful defaults, and complete UI workflows for routine work. Explain choices in terms of research outcomes; introduce technical details when they help the user make a decision.

## User-facing content

Write UI messages in `messages/{locale}.json`. Use `/inlang-i18n` for wording, the message format and generated language facades. Public docs live in zotlit-site, and the Workbench CLI guide in `packages/template-workbench/src/desktop/cli/guide.ts`. For brand assets, follow [the brand specification](docs/brand.md).

## Working files

Keep probes, logs, drafts, and intermediate output in the relevant workspace’s ignored `.scratch/` directory.

## Worktrees

Use Worktrunk so the repository hooks bootstrap dependencies. Create a worktree before editing files for any task that will commit or open a pull request, leaving the primary checkout clean: `wt switch --create <branch> --base origin/next` (`origin/stable` for a change to the live line). Use `--no-cd` for an agent worktree and give the agent the printed path. A lead session that coordinates subagents stays in the primary checkout and creates each agent worktree with `wt switch --create <branch> --base origin/next --no-cd`. Claude Code isolates a session inside a worktree from the git commands and the ignored files of the primary checkout. Name branches by change type. Any agent session removes a finished worktree with plain `wt remove <branch>`, which keeps a worktree with uncommitted or untracked files and an unmerged branch; when wt refuses, report the worktree path to the person.

## Branches and pull requests

`next` is the default branch: a push to it that changes a file the site reads rebuilds beta.zotlit.com from zotlit-site (`site-build.yml`), and `release.yml` publishes each app version on it that is not yet released, after the maintainer approves the run in the GitHub environment `release`. `stable` started at the tag `site-22` and is the live line. After the first promotion of `next` into `stable`, `release.yml` also publishes each app version on `stable` that is not yet released; before it, `stable` holds the `release.yml` of `site-22`, which runs on a push to `main` only. Port each commit of `stable` to `next` as [Forward-port stable to next](CONTRIBUTING.md#forward-port-stable-to-next) tells. The plan or kickoff names the base of each pull request. Squash-merge; only a promotion of `next` into `stable` uses a merge commit. With base `next`, run pstack's Autopilot-full playbook; a Release PR merges the same way. With base `stable`, run Autopilot-stack: the maintainer approves and merges.

A PR that changes an interaction has a section "试用", written by the owner: what is new, where to find it, how to try it, and what to expect. The maintainer tries it after the merge; the merge does not wait.

The `site` check compares a product PR with the site in `zotlit-site`. A `zotlit-site` branch with the same name as the PR branch is the pair of the PR. A push to the pair does not start the check. Run the check again after the Preview build of the pair. [The site check](CONTRIBUTING.md#the-site-check) lists the two failures.

`zotlit-site` also copies some files of this repository byte for byte; the `provenance.json` at the root of `zotlit-site` `next` lists them. A PR here that changes a copied file lands alone: `zotlit-site` refreshes its copy when it needs the change.

A deploy is an action that reaches users: a merge into `stable`, the approval of a plugin release in the environment `release`, or a cloud production deploy. Each is the maintainer's own action. CI updates beta.zotlit.com after a merge into `next`; that is integration, not a deploy.

## Effect

When creating or wiring a service, read the [plugin shell guide](packages/plugin-shell/AGENTS.md) and the [services policy](apps/obsidian/policies/services.md). Build it as a `Context.Service` with a scoped `Layer` in the plugin’s Layer graph. Resolve the installed Effect v4 package from the workspace being changed. Read its `AGENTS.md` and relevant `ai-docs/src/` topic, then check signatures in `dist/**/*.d.ts`. Before you write a general-purpose helper, search the export groups and `dist/**/*.d.ts` of that package for a module that provides it.

<!-- BEGIN:turborepo-agent-rules -->

# This is NOT the Turborepo you know

Turborepo configuration, task behavior, and CLI commands can vary between installed versions and may differ from your training data. Resolve the `turbo` package from this file's directory or relevant workspace; in monorepos, it may not be visible from the repository root. For example, run `node -p "require.resolve('turbo/package.json')"` from a workspace that depends on `turbo`.

Read `docs/README.md` inside that installed package first, then read the relevant pages from its `docs/` directory before changing Turborepo configuration or commands. Heed deprecation notices. These bundled docs match the installed package version and are available without network access.

This block is written and re-added by `turbo` before repository-scoped commands when an AI agent is detected. In the Turborepo source repository, its template is defined in `crates/turborepo-cli/src/cli/agent_guidance.rs`. Removing the managed block while updates are enabled means a later qualifying invocation will add it again. Set `"agentGuidance": false` in the root `turbo.json` or `turbo.jsonc` to opt out; this does not remove an existing block. Keep the block committed with your work to avoid an uncommitted change on the next agent invocation.
<!-- END:turborepo-agent-rules -->
