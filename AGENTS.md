# ZotLit

## Repo shape

ZotLit integrates Obsidian and Zotero. Start in the workspace that owns the behavior.

- **Plugin features.** `apps/obsidian` composes features from `packages/annotations`, `citations`, `notes`, `template-workbench`, `query-views`, `library-view`, and `account`.
- **Shared plugin code.** `plugin-shell` owns composition and lifecycle. `plugin-services` owns shared platform services. Put lower-level code in `plugin-kernel`, `obsidian-kit`, or `obsidian-desktop` according to the host capabilities it needs.
- **Reader and resources.** `apps/reader` opens vault PDFs independently. ZotLit integrates through `packages/reader-api`. `apps/resources` builds the Resource Pack of ZotLit and `apps/reader-pack` the Reader Pack of ZotLit Reader; hosts read both through `packages/resource-pack`.
- **Data.** `packages/db` owns SQL, including Item Query statements. `item-query` consumes it. `zotero-reads` connects the renderer and the database worker. `web-library` syncs the Web Library Replica from the Zotero Web API. `zotero-compat` reproduces the values that the Zotero client computes from a record. `@zotlit/cloud-contract` supplies the published api contract of ZotLit Cloud, `device-grant` holds the OAuth device grant to ZotLit Cloud that the plugin and the Companion share, and `cloud-testing` starts a local stand-in of ZotLit Cloud for tests. `search-tokenizer` builds the full-text tokenizer of citation search into a native SQLite library and the SQLite Engine. Engine code must also run in a mobile Web Worker. See the [database guide](packages/db/AGENTS.md) for the Node adapter.
- **Companion and docs.** `apps/zotero` owns the Zotero plugin and `packages/protocol` the wire format. The public site lives in the private repo `aidenlx/zotlit-site`. For domain terms and their owners, use the [glossary map](GLOSSARY-MAP.md).
- **Tooling.** `packages/scripts` owns the Fixture, verification, and release tools. `packages/e2e` owns the desktop and paired journeys.

## Bootstrap & toolchain

Run `mise run init` after cloning. Use Mise’s Node and pnpm, and `pnpm exec` for workspace binaries. Shared dependency versions and install settings belong in `pnpm-workspace.yaml`.

For code or data of another repository, add a package to `packages/scripts/upstream-packages.ts` instead of a copy: `node packages/scripts/scripts/pack-upstream.ts --help`. For CDP browser automation, read the [agent-browser guide](docs/agents/agent-browser.md) and run `agent-browser skills get core` for the installed version.

## Commands

Run commands from the repository root.

- **Iterate.** Make **focused runs**: the test files of the changed code, each with the Vitest config of its package, and `pnpm lint:files <paths>` for types and lint. Use `pnpm exec turbo run <task> --filter=<package>` for package builds so prerequisite generators run. Before the push, run `pnpm verify --local`, the checks with no tests.
- **Verify.** CI gives each head its full run: `pnpm verify` checks the changed packages and dependents, generated artifacts, formatting, types, tests, and the built bundles. Run it yourself when the user asks for it. `pnpm quality:fix` applies lint and formatting fixes.
- **Release.** Follow [Releasing](CONTRIBUTING.md#releasing).

### Testing

Prove behavior below the UI in the package that owns it. A test does not repeat what the declarative UI already states: its text, style or layout. Test a choice of a view (which message, which control) through the typed value of the function or store below the view ([UI testing](policies/ui-testing.md)).

A journey proves that a user can complete one full workflow of a feature. It asserts the outcome of the task (the data that it writes, the state that it reaches, the navigation), not what each control shows or does. Give each workflow one journey, and extend an existing one when it covers that workflow. When a change updates a user workflow, edit or create its journey and run only that journey with a focused Run Container run ([Edit a journey](packages/e2e/AGENTS.md#edit-a-journey)). Run the full suite yourself for a shared start-up or lifecycle change, or when the user asks for it.

- `pnpm test:linux` runs on this Mac the Linux tests that CI runs. Use it to reproduce a Linux-only CI failure.
- Before you run `pnpm mutate`, read the [risk and expected behavior](policies/tautological-tests.md).

## Speculative failures

Spend complexity on failures that happen. When only a constructed test can trigger a failure (an injected fault, a crafted input, a simulated server or a timing that the test holds), tell the maintainer the concrete failure, how likely it is, and what the guard, retry, lock or check costs in complexity. Build it once the maintainer agrees to that finding. A guard of this kind that is already in code you touch stays in place: report its location, failure, likelihood and cost, and the maintainer decides. Keep the scope of the task to what was asked.

## Rules and what enforces them

Add a rule when its mistake happens the second time, with the strongest thing that can enforce it. Delete it when the mistake cannot happen any more.

| Rule                                                                                                                                                 | What enforces it                                                                                                                                 |
| ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Support only the current version of what is not released, such as ZotLit Reader or a stored format: change it in place, with one version in the code | `pnpm lint:format-versions` for a version number that is raised too early, and review for the rest                                               |
| Block a merge only on a finding that occurs in real use                                                                                              | The merge gate of ZotLit Home                                                                                                                    |
| Import a value of a workspace package from the narrowest public entry that exports it                                                                | `zotlit-imports/narrowest-entry`                                                                                                                 |
| Show or hide an element that Obsidian renders with `el.toggle(visible)`, `el.show()` or `el.hide()`, not the HTML `hidden` attribute                 | `zotlit-css/no-hidden-attribute`                                                                                                                 |
| Give an element or a scroll box its room at the lower edge of a phone from the variables of `covered-bottom.css`, already less the keyboard          | `zotlit-css/no-raw-inset` in code and `pnpm lint:styles` in CSS                                                                                  |
| Make and start each Zotero profile, also in a scratch harness, with `pnpm zotero-profile` or `packages/scripts/lib/zotero-profile.ts`                | `launchZotero` prepares each profile that it starts, `zotlit-owners/zotero-profile` in lint, and `paired-zotero-profile.e2e.ts` on a real Zotero |
| Read the bytes of a vault file through `openVaultFile` or `vaultFileRanges` of `@zotlit/obsidian-kit/obsidian-vault-file.ts`                         | `zotlit-owners/vault-file-bytes`                                                                                                                 |

## Target users

ZotLit's primary users are non-technical academics: assume research expertise and little programming knowledge. Design around their research tasks, with familiar academic terms, useful defaults, and complete UI workflows for routine work. Explain choices in terms of research outcomes; introduce technical details when they help the user make a decision.

## User-facing content

Write UI messages in `messages/{locale}.json`. Use `/inlang-i18n` for wording, the message format and generated language facades. Public docs live in zotlit-site, and the Workbench CLI guide in `packages/template-workbench/src/desktop/cli/guide.ts`. For brand assets, follow [the brand specification](docs/brand.md).

## Working files

Keep probes, logs, drafts, and intermediate output in the relevant workspace’s ignored `.scratch/` directory.

## Worktrees

Create a worktree before editing files for any task that will commit or open a pull request, and leave the primary checkout clean: `wt switch --create <branch> --base origin/next` (`origin/stable` for a change to the live line), with `--no-cd` for an agent worktree. Give the agent the printed path. A lead session that coordinates subagents stays in the primary checkout. Name branches by change type.

Remove a finished worktree with plain `wt remove <branch>`. When wt refuses, it holds unsaved or unmerged work: report the worktree path to the person.

## Branches and pull requests

`next` is the default branch, and `stable` is the live line. The plan or kickoff names the base of each pull request.

- **Base `next`:** squash-merge, with pstack's Autopilot-full playbook. A Release PR merges the same way.
- **Base `stable`:** run Autopilot-stack; the maintainer approves and merges. Port each commit of `stable` to `next`: `pnpm promote --help` tells how. Only a promotion of `next` into `stable` uses a merge commit.

For what a push to each branch builds or publishes, read [Releasing](CONTRIBUTING.md#releasing).

A PR that changes an interaction has a section "试用", written by the owner: what is new, where to find it, how to try it, and what to expect. The maintainer tries it after the merge; the merge does not wait.

The `site` check compares a product PR with the site in `zotlit-site`. A `zotlit-site` branch with the same name as the PR branch is the pair of the PR. For a pair that reads a name that the PR adds, publish the data of the PR branch first: `node packages/scripts/scripts/pack-site-data.ts --help`. A push to the pair does not start the check. Run the check again after the Preview build of the pair.

A deploy is an action that reaches users: a merge into `stable`, the approval of a plugin release in the environment `release`, or a cloud production deploy. Each is the maintainer's own action. CI updates beta.zotlit.com after a merge into `next`; that is integration, not a deploy.

## Effect

When creating or wiring a service, read the [plugin shell guide](packages/plugin-shell/AGENTS.md). Build it as a `Context.Service` with a scoped `Layer` in the plugin’s Layer graph. Resolve the installed Effect v4 package from the workspace being changed. Read its `AGENTS.md` and relevant `ai-docs/src/` topic, then check signatures in `dist/**/*.d.ts`. Before you write a general-purpose helper, search the export groups and `dist/**/*.d.ts` of that package for a module that provides it.

<!-- BEGIN:turborepo-agent-rules -->

# This is NOT the Turborepo you know

Turborepo configuration, task behavior, and CLI commands can vary between installed versions and may differ from your training data. Resolve the `turbo` package from this file's directory or relevant workspace; in monorepos, it may not be visible from the repository root. For example, run `node -p "require.resolve('turbo/package.json')"` from a workspace that depends on `turbo`.

Read `docs/README.md` inside that installed package first, then read the relevant pages from its `docs/` directory before changing Turborepo configuration or commands. Heed deprecation notices. These bundled docs match the installed package version and are available without network access.

This block is written and re-added by `turbo` before repository-scoped commands when an AI agent is detected. In the Turborepo source repository, its template is defined in `crates/turborepo-cli/src/cli/agent_guidance.rs`. Removing the managed block while updates are enabled means a later qualifying invocation will add it again. Set `"agentGuidance": false` in the root `turbo.json` or `turbo.jsonc` to opt out; this does not remove an existing block. Keep the block committed with your work to avoid an uncommitted change on the next agent invocation.
<!-- END:turborepo-agent-rules -->
