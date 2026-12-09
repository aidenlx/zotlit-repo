# Contributing

ZotLit has two repositories:

| Repository                                                      | Holds                                                                                         |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| [`aidenlx/zotlit-repo`](https://github.com/aidenlx/zotlit-repo) | The source: all code, its history, the docs site, and the issue tracker                       |
| [`aidenlx/zotlit`](https://github.com/aidenlx/zotlit)           | The releases, and a tree generated at each release that builds the plugin from an npm package |

The maintainer writes all ZotLit code. You help ZotLit most with what you know
about research work.

- **Bug reports, feature requests and questions** go to the
  [ZotLit forum](https://forum.zotlit.com). Describe the research
  task, what you expected, and what happened. GitHub Issues in
  `aidenlx/zotlit-repo` hold the defects a maintainer has confirmed. The
  [Credits page](https://zotlit.com/docs/credits) lists the people
  whose ideas shipped.
- **Templates, CSS snippets and query examples** that you share on the forum
  stay yours. Before ZotLit shows one in the docs or ships it, the maintainer
  asks you.
- **Code** comes from the maintainer only. Pull requests in
  `aidenlx/zotlit-repo` are open to collaborators.
- **Maintainer changes** go to `aidenlx/zotlit-repo` against `main`. Run
  `pnpm verify` before you push. A pull request into `main` runs
  `pnpm verify --pr` in CI (`.github/workflows/record-pr.yml`). The maintainer
  lands a change through the Land Queue (see
  [Landing a change](#landing-a-change)).
- **The ZotLit name and logos** follow the [trademark policy](TRADEMARKS.md).

## Development flow

```text
mise run init                                    once per clone: dependencies, generated types
wt switch --create fix/<topic> --base origin/main   one worktree per change
  edit, commit                                   pre-commit: format, lint, messages
  pnpm verify                                    format, lint (the typecheck), tests of the
                                                 changed packages and their dependents
pnpm land                                        rebase, squash, verify --local, record PR,
                                                 wait for its CI tests, fast-forward main
review the task worktree                         preserve local work and evidence
wt remove fix/<topic>                            when the checkout is ready to retire
```

The root [`AGENTS.md`](AGENTS.md) is the reference for each step, for people
and agents alike:

| Step                         | Read                                                                                                                                |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Toolchain and first setup    | `AGENTS.md` "Bootstrap & toolchain"                                                                                                 |
| Where code goes              | `AGENTS.md` "Repo shape", then the `AGENTS.md` of the app or package: lint enforces their layers                                    |
| Worktrees and scratch files  | `AGENTS.md` "Worktrees" and "Working files", then [Retire the task worktree](.agents/skills/land/SKILL.md#retire-the-task-worktree) |
| Checks and tests             | `AGENTS.md` "Commands" and "Testing"; `packages/e2e/AGENTS.md` for the End-to-end Run                                               |
| Landing, the queue, failures | `AGENTS.md` "Landing a change"                                                                                                      |
| Decisions and their reasons  | `docs/adr/`                                                                                                                         |

The gate is `pnpm verify`. `pnpm land` runs `pnpm verify --local` on the tree
it pushes, and the record pull request of the land runs `pnpm verify --pr` in
CI before `main` moves
([ADR 0126](docs/adr/0126-land-gates-split-between-local-checks-record-pr-ci-and-release-verify.md),
[ADR 0128](docs/adr/0128-changes-land-on-main-through-a-serial-land-queue.md),
[ADR 0102](docs/adr/0102-each-land-opens-a-record-pull-request.md)).

Use `pnpm e2e` for functional checks. Read timing measurements in the run evidence or the GitHub artifact. For a performance change or a timing regression, use the optional `pnpm e2e:performance` command on the reference MacBook. [Reference machine and run conditions](docs/adr/0116-e2e-timing-limits-use-a-reference-machine.md#reference-baseline)

### Branching model

`main` is the one long-lived branch of `aidenlx/zotlit-repo`. Every change
lands on it, and every release, beta or stable, is a version commit on it. The
version picks the release line: a pre-release version (`2.3.0-beta.1`) ships
on the beta line, any other version (`2.3.0`) on the stable line. The code of
a release is its tag. A land pushes its task branch to `aidenlx/zotlit-repo` as
the head of its record pull request, and deletes it once the PR shows as
merged. See
[ADR 0131](docs/adr/0131-main-is-the-one-long-lived-branch.md) and
[ADR 0102](docs/adr/0102-each-land-opens-a-record-pull-request.md).

### Landing a change

A change reaches `main` through `pnpm land`, run from the task worktree on its
branch with a clean tree. Lands on one machine run one at a time, in a queue:
each fetches `origin/main`, rebases the branch, and creates one commit using
the record title and body. It installs the
dependencies when the rebase changed a lockfile or manifest, runs
`pnpm verify --local` on the rebased tree, pushes the branch and opens or
updates its record pull request from the record file, waits for the CI check
of the PR (`pnpm verify --pr`), and dispatches the landing workflow on `main`.
The workflow checks the PR, CI result, and the attribution and Conventional Commits subject of each incoming commit.
The landing App fast-forwards `main` to the verified commit. A failed check fails the land, and `main` stays as it was.
GitHub then shows the PR as merged. `pnpm land --help` names the record file
and its sections. `pnpm land --no-verify` skips the gate; the CI check
still runs. `pnpm land --no-ci` lands without the CI check: the land does not wait for it, and the landing workflow does not require it. Give both flags to skip every check. Use `pnpm land --no-squash` to preserve the rebased commits. `pnpm land --after-ci` is for a session whose GitHub token cannot dispatch workflows, such as a cloud agent: it marks the new record PR, the landing workflow lands that PR when its CI check passes (a `workflow_run` trigger with the same checks), or when the marker or the ready-for-review state comes after the check passed (a `pull_request_target` trigger), and the land waits for `main` to move. `pnpm land --draft` stops after it opens the record PR as a draft, for a review before the land; a later `pnpm land` marks the PR ready and lands it. Every commit that reaches `main` has a [Conventional Commits](https://www.conventionalcommits.org/) subject: the record title for a squash land, each commit subject for `--no-squash`. Releases preserve their version commit.

### Landing App

1. Install a dedicated GitHub App on the source repository only. Grant write
   access to Contents and Workflows so the App can land workflow changes.
2. Create the GitHub Actions environment `land`. Under deployment branches
   and tags, select only the branch `main`. Set the environment variable
   `LAND_APP_ID` and environment secret `LAND_APP_PRIVATE_KEY` there.
3. Bootstrap the workflow onto `main` through the previous land command.
   Land one reviewed change with the new command. Confirm that the landing run
   succeeded and that the record PR head is the commit on `main`.
4. Activate a separate branch ruleset targeting `main` with **Restrict updates**.
   Give only the landing App an **Always allow** bypass on this ruleset.
   Keep force-push and deletion protection in their existing ruleset.
   Verify that GitHub lists the update restriction for `main` and that the App
   is its only bypass actor.

## Releasing

The source lives in `aidenlx/zotlit-repo`. Releases publish to the publish
repository `aidenlx/zotlit`: the plugin releases, the Resource Releases, the
Companion releases and its `zotero-release` update channel. Code reads the two
names from `packages/config/src/worker/repositories.ts`. The publish repository holds a
generated shell that builds the plugin from the npm bundle package
([ADR 0095](docs/adr/0095-the-publish-repository-is-a-thin-generated-shell.md)).

Each app's `apps/{app}/package.json#version` is the sole version source.

| Product                             | Tag format          | Example                                     |
| ----------------------------------- | ------------------- | ------------------------------------------- |
| Obsidian (`@zotlit/obsidian`)       | bare semver         | `2.0.0`, `2.1.0-beta.1`                     |
| Zotero (`@zotlit/zotero`)           | `zt-` prefix        | `zt-2.0.0`, `zt-2.1.0-beta.1`               |
| Reader (`@zotlit/reader`)           | `reader-` prefix    | `reader-1.0.0`, `reader-1.0.0-beta.0`       |
| Resource Pack (`@zotlit/resources`) | `resources-` prefix | `resources-1.0.0`, `resources-1.0.0-beta.0` |

Both repositories carry the tags of ZotLit and the Companion. In
`aidenlx/zotlit-repo` a tag names the commit the release was built from; in
`aidenlx/zotlit` it names the shell commit (plugin) or the release
(Companion). ZotLit Reader publishes to its own publish repository,
`aidenlx/zotlit-reader`, and the npm bundle package `@zotlit/reader-plugin`:
`aidenlx/zotlit-repo` tags `reader-<version>` on the source commit, and
`aidenlx/zotlit-reader` tags the bare version on the shell commit. The
Resource Pack does the same with `aidenlx/zotlit-resources`,
`@zotlit/resources-plugin` and the source tag `resources-<version>`.

### Version policy

Each version is greater than the version before it on its branch. A stable
release (`2.3.0`) follows the betas of its version (`2.3.0-beta.N`); the next
beta cycle starts from it (`2.4.0-beta.0`). A stable hotfix (`2.3.1`) is a
patch of the latest stable release; `release:publish` refuses any other
version from a commit that neither `next` nor `stable` has.

The Resource Pack has its own version line, apart from ZotLit's, and its
version picks its release line as for each product. Its line follows the
ZotLit release that builds it: a version commit that releases ZotLit and the
pack takes both versions on one line, a pre-release pack version in a beta of
ZotLit and a stable pack version in a stable release. `pnpm release` offers
the pack the bumps of ZotLit's line and refuses versions on two lines. A pack
released alone ships on the line of its own version.

The compatibility integer of the pack (`PACK_COMPAT` in
`packages/resource-pack/src/format.ts`) is not a version. It changes only when
the container format or the meaning of an entry changes; a new version of a
binary with the same interface keeps it.

### How to release

```text
person          pnpm release ─▶ version commit ─▶ Release PR ─▶ merge into next or stable
                                (CI and Release Check run the release checks)
aidenlx/zotlit-repo  release.yml on the push to next or stable:
                plan ─▶ verify ─▶ obsidian: npm ─▶ shell commit + tag ─▶ tag here
                               ├▶ zotero:   zt-<v> release ─▶ update channel ─▶ tag here
                               ├▶ reader:   npm ─▶ shell commit + tag ─▶ reader-<v> here
                               └▶ resources: npm ─▶ shell commit + tag ─▶ resources-<v> here
aidenlx/zotlit, aidenlx/zotlit-reader  plugin-release.yml of the shell, on the tag:
                official Obsidian action ─▶ res-<v> ─▶ publish the release
aidenlx/zotlit-resources  plugin-release.yml of the shell, on the tag:
                official Obsidian action ─▶ publish the release
```

1. Check out `next` at the tip of `origin/next` (`stable` for a stable
   hotfix), with a clean tree. The
   release takes the Search Tokenizer libraries and the SQLite engine from the
   Tokenizer Build that a run on `next` stored for the source digest of the tree
   (`packages/search-tokenizer/AGENTS.md`); the release workflow builds and
   stores it first for a new digest, and the release check verifies its
   attestation and refuses a local build.
   For a release that changes search, the SQLite Engine or the Worker, run
   the phone search pass with an iPhone connected and Obsidian unlocked in
   the foreground: `pnpm --filter @zotlit/obsidian measure:phone-search`.
   It relaunches Obsidian for each library size, compares the phone's
   answers with the Mac's, and fails on a difference or on a SQLite heap
   above the search budget that the phone's Worker budget gives. Paste the `report.md` that it names into the
   Release PR. `PHONE_MODE=webkit` runs the same pass in WebKit on
   the Mac, with no phone; `PHONE_MODE=clean` removes the OPFS pools of
   earlier passes from the phone. Set `PHONE_VAULT` to the name of the test
   vault: a relaunch stops when the phone opens another vault.
   `PHONE_MODE=plugin` runs the steps that need ZotLit itself in that vault.
   It builds ZotLit and ZotLit Resource Pack with `build:dev`, installs them
   and keeps the earlier files aside, syncs the served library, reads the
   "Search index" row, runs "Remove the data of this vault", syncs again, and
   puts the earlier files, device records and key back. It writes
   `plugin-report.md`. `PHONE_PLUGIN_SYNC` is the longest time in seconds
   that each sync can take (900). `PHONE_MODE=restore` puts the earlier files
   back after a plugin run that stopped before its end.
   To run the pass on an Android phone, set `PHONE_DEVICE=android` and
   `PHONE_SERIAL` to the serial that `adb devices -l` lists. Prepare the phone
   as the obsidian-debug skill's Android guide says. The pass reaches the
   Obsidian page over adb and the Chrome DevTools Protocol on
   `PHONE_CDP_PORT` (9234), serves the library to the phone through
   `adb reverse` on `PHONE_PORT` (8766), and starts Obsidian again with `am`.
   Its memory column is the PSS plus swap PSS of the WebView renderer, from
   `dumpsys meminfo`.
2. Run `pnpm release` (`mise run release`). The script bumps the versions,
   syncs the root `manifest.json` and `versions.json` for a stable plugin
   release, refreshes the lockfile, commits on a local release branch, pushes
   it and opens the Release PR to the base: `next`, or `stable` with
   `--base stable`. The PR body names each version and its line, carries the
   changelog entry of the docs and the commits since the last release. For a
   release from `next` it links the last nightly runs on `next`; for a
   release from `stable` it says that the nightly runs cover `next` only. When the Search Tokenizer changed
   since the last release of the Resource Pack, the script adds a pack version
   on ZotLit's line, because a release check refuses a changed tokenizer in a
   released pack version. CI and the Release Check workflow
   (`release-check.yml`: the Obsidian guideline review, the Publish shell check
   and the Search Tokenizer in the Resource Pack) run on the PR. The maintainer
   merges it. `--dry-run` stops after the local commit and writes the PR body
   to `.scratch/release-pr.md`. The release gate leaves out the start-up
   measurement; `mise run startup` runs it on a desktop host.

   To release without prompts, name each app and its version: a bump that the
   current version offers, or an explicit version.

   ```sh
   pnpm release --obsidian prerelease --zotero prerelease   # the next beta
   pnpm release --obsidian 2.3.0-beta.0 --zotero 2.3.0-beta.0
   pnpm release --obsidian minor --zotero minor             # a stable release
   pnpm release --reader prerelease                         # the next Reader beta
   pnpm release --resources prerelease                      # the next Resource Pack beta
   pnpm release --obsidian prerelease --resources prerelease  # a ZotLit beta with a new pack
   ```

   When the version bump, the lockfile refresh or the commit fails, the script
   deletes its release branch and returns to the base. When the push or
   `gh pr create` fails, the version commit stays on the local release branch
   (`release/<product>-<version>`, joined with `+`), and you stay on it. Fix
   the cause, then push that branch and open the pull request with `gh pr
   create --base <base>`. Or start again: delete the branch with
   `git switch <base> && git branch -D <branch>`, and also with
   `git push origin --delete <branch>` when the push had passed.

3. `release.yml` in `aidenlx/zotlit-repo` runs on the push to `next` or `stable`. Its `plan` job
   publishes each product whose `publish` switch in
   `packages/scripts/lib/release/lines.ts` is on and whose version has no
   release tag in
   `aidenlx/zotlit-repo` yet. The `verify` job runs the release gate on the
   pushed tree (the desktop checks skip there). Then each product runs
   `pnpm release:publish <product>`:
   - **Obsidian:** production build with the docs site of the line, the npm
     bundle package (dist-tag `beta` or `latest`, with provenance), the shell
     with its lockfile resolved from npm, a frozen install and build in a
     clean folder that must reproduce the app's `main.js` and `styles.css`,
     the shell commit on `beta` or `main` of `aidenlx/zotlit` with the version
     tag (one atomic push), and the tag in `aidenlx/zotlit-repo`.
   - **Reader:** the same steps as Obsidian, for `apps/reader`: the npm
     bundle package `@zotlit/reader-plugin`, the shell commit and the bare
     version tag in `aidenlx/zotlit-reader`, and the tag `reader-<version>`
     in `aidenlx/zotlit-repo`. A stable Reader release also writes
     `apps/reader/versions.json` in step 2.
   - **Resource Pack:** the same steps as Obsidian, for `apps/resources`:
     the npm bundle package `@zotlit/resources-plugin`, the shell commit and
     the bare version tag in `aidenlx/zotlit-resources`, and the tag
     `resources-<version>` in `aidenlx/zotlit-repo`. The pack's `main.js`
     holds its data files at byte offsets, so its build, its npm package and
     its shell copy the file byte for byte: the shell has no bundler, and the
     check compares `main.js` alone. A stable pack release also writes
     `apps/resources/versions.json` in step 2.
   - **Companion:** the XPI on the release `zt-<version>`, the update
     manifests on `zotero-release`, and the tag in `aidenlx/zotlit-repo`.
   - **Docs:** `release.yml` deploys no docs site. `docs-deploy.yml` deploys
     beta.zotlit.com on a push to `next` that changes the docs, and
     zotlit.com on a push to `stable` that changes them. A stable version
     reaches zotlit.com when `next` is promoted to `stable`; a hotfix's
     changelog entry reaches it with its pull request to `stable`.
4. The tag starts the shell's own `plugin-release.yml` in the publish
   repository (`aidenlx/zotlit`, `aidenlx/zotlit-reader` or
   `aidenlx/zotlit-resources`). It runs
   the official Obsidian action (scanner lint, attestation, draft release),
   creates and checks the Resource Release `res-<version>`, and publishes the
   release (a pre-release for a beta). The Resource Pack downloads nothing at
   runtime, so its workflow makes no Resource Release. See
   [docs/CI_SETUP.md](docs/CI_SETUP.md#release-workflow).

`pnpm release:publish <product> --dry-run [--version <v>]` runs the whole
publish with local stand-ins and prints the commands a real run executes.

### Release cycle

1. **Start the beta.** On `next`, run `pnpm release`, pick
   `preminor` → `2.4.0-beta.0`.
2. **Iterate.** Merge changes into `next`. Run `pnpm release`
   with `prerelease` → `2.4.0-beta.1`, `.2`, …
3. **Ship stable.** On `next`, run `pnpm release` and pick `minor` → `2.4.0`.
   `release.yml` publishes it on the stable line.
4. **Start the next beta.** Run `pnpm release` on `next` with `preminor` →
   `2.5.0-beta.0`.

### Promote next to stable

`pnpm promote` (`mise run promote`) opens the promotion pull request from
`next` to `stable`. Its commit has the tree of `next` and two parents, `next`
and `stable`, and the trailer `Promotes-next: <sha>`. Merge it with **Create a merge commit**: then the merge base of
`next` and `stable` is the promoted commit of `next`. Before it builds the
commit, the command checks that each commit on `stable` since the last
promotion is on `next` (a `Forward-ported-from: <sha>` or
`(cherry picked from commit <sha>)` line on `next`, such a line on the stable
commit that names a commit of `next` with the same change, the same patch, or a change that `next`
already holds). It skips a commit that changes only version numbers: the
`version` of an app's `package.json`, and the `version` and `minAppVersion`
of the generated `manifest.json`. An entry of a `versions.json` file is a
change like any other.
It stops and lists each missing commit. It also stops at each released version entry of a `versions.json` file
that `stable` has and `next` lacks or lists with another value: bring the
entry to `next` in a pull request (the forward port of the release commit
brings it), or, when `next`
removed or changed it on purpose, make `stable` match in a pull request to
`stable`. A second run while the promotion PR of
the same `next` is open names that PR; a run after `next` moved names the open
promotion PR that it leaves open beside the new one. `--dry-run` pushes nothing. `stable`
has no promotion before the first one; `--since <commit>` names where the
check of the first promotion starts.

### Forward-port stable to next

A forward port brings a commit of `stable` to `next`, so that the next
promotion keeps it. For each push to `stable` with new commits,
`forward-port.yml` opens an issue with the label `forward-port`. The issue
lists each commit of the push that is not a merge and that `next` does not
contain, with its full SHA and title. The list compares SHAs: a commit that
`next` holds under another SHA, such as a cherry-pick, is listed too and gets
an answer. After a force push, or when the commit before the push is unknown,
the issue lists the commits since the last promotion, so it can repeat
commits of earlier issues. Answer each listed commit in one of two ways:

- **Port it.** In a worktree from `origin/next`, pick the commit with
  `git cherry-pick -x <sha>`, or write the change by hand and put the
  trailer `Forward-ported-from: <full 40-character sha>` on the last line
  of the commit message, after a blank line. `pnpm promote` reads the
  trailer and the `(cherry picked from commit <sha>)` line of `-x`, and
  the squash merge keeps them. Keep the version lines as `next` has them:
  the `version` of an app's `package.json`, and the `version` and
  `minAppVersion` of `manifest.json`. Port everything else, including the
  entry that a release commit adds to a `versions.json` file. The port is a
  normal pull request with base `next`: CI runs, a verifier posts PASS or
  FAIL, and the owner merges it. Its body links the issue and the stable pull
  request, and copies the 试用 section of the stable pull request when it has
  one. The commits of one push can share one pull request, with one commit
  for each stable commit in the order of `stable`. Port a fix and its revert
  both, in one pull request.
- **Answer it.** When the commit needs no port, write the reason in a
  comment on the issue: it changes only the version lines above and no
  `versions.json` entry, `next` already holds the change, or `next`
  replaces it on purpose. For a commit that `next` replaces on purpose, the
  next promotion starts its check after it with `--since`.

Close the issue when each listed commit is ported or answered.
`pnpm promote --dry-run` is the check: it lists each commit of `stable`
since the last promotion with its status, and MISSING marks a commit that
`next` lacks. When a run of `forward-port.yml` fails and opens no issue,
use `pnpm promote --dry-run` to find the commits to port.

### Stable hotfix

After `stable` holds a promoted release, a stable patch takes a pull request
of the fix to `stable`, then `pnpm release --base stable` on `stable`;
`release.yml` publishes it from `stable`. Until `stable` holds its first
promoted release (2.3.0), cut the fix from the latest stable release tag
instead, as the steps below say. On that path the hotfix commits reach
`aidenlx/zotlit-repo` through the release tag alone; no branch is pushed for
them.

1. Cut a local branch from the latest stable release tag, and make the fix:

   ```sh
   git fetch origin --tags
   wt switch --create hotfix/2.3.1 --base 2.3.0
   # commit the fix
   ```

2. Commit the version on the same branch: set `version` in
   `apps/obsidian/package.json` (and `apps/zotero/package.json` when the
   Companion ships too) to the patch version, set the same `version` in the
   root `manifest.json`, add it to the root `versions.json` with the
   manifest's `minAppVersion`, run `pnpm install --lockfile-only`, and commit
   `chore: release obsidian@2.3.1`.
3. Run the release gate on that commit: `pnpm verify --release`.
4. With a clean tree on that commit, publish each product:

   ```sh
   pnpm release:publish obsidian --dry-run   # read its output
   pnpm release:publish obsidian
   pnpm release:publish zotero               # when the Companion ships too
   ```

   `release:publish` takes a commit that `origin/next` and `origin/stable` lack only for a
   stable version that is a patch of the latest stable release, greater than
   it, on a commit that descends from that release's tag. The release tag it
   pushes to `aidenlx/zotlit-repo` carries the hotfix commits.

5. Bring the fix to `next` in a pull request of its own: on a branch off
   `origin/next`, cherry-pick the fix commits (not the version commit), add
   the hotfix version to the root `versions.json`, so the next stable shell
   lists it, and merge it after its CI passes. Then remove the hotfix
   worktree with `wt remove hotfix/2.3.1`.
6. Open the changelog entry of the hotfix as a pull request to `stable`.
   After the first promotion of `next` into `stable`, `stable` holds
   `docs-deploy.yml`, and the merge deploys zotlit.com. Before it, `stable`
   holds the `docs-deploy.yml` of `site-22`, which runs on a push to `main`
   only, so the merge deploys nothing. Bring the same entry to `next` too. The site never builds from the hotfix tag.

### ZotLit and ZotLit Reader

ZotLit's annotation tools come with ZotLit Reader: ZotLit adds them to the
Reader's view. Before you start a ZotLit release, check this item:

- [ ] A ZotLit release that has no overlay on Obsidian's PDF view waits until the community directory lists ZotLit Reader.

The release order is: a ZotLit Reader beta on BRAT, then the community
directory listing of ZotLit Reader, then that ZotLit release.

ZotLit Reader `1.0.0-beta.0` proved the Reader's release pipeline. The Reader
is still in development: the next Reader release comes when the maintainer
says so, and fixes reach `next` as normal pull requests.

### Distribution channels

| Channel     | Obsidian                                             | Zotero                                         |
| ----------- | ---------------------------------------------------- | ---------------------------------------------- |
| Pre-release | [BRAT](https://github.com/TfTHacker/obsidian42-brat) | `update-beta.json` on the `zotero-release` tag |
| Stable      | Community plugin store + BRAT                        | `update.json` on the `zotero-release` tag      |

### First release of a new plugin

A plugin's npm bundle package does not exist before its first release, so
trusted publishing cannot be set for it yet. That one release publishes from
the lead's machine, logged in to npm as the owner of the scope, while the
`Release` workflow is disabled. The desktop plugin's first release in this
flow was `2.3.0-beta.0`. ZotLit Reader's was `1.0.0-beta.0`: product `reader`,
source tag `reader-1.0.0-beta.0`, publish repository `aidenlx/zotlit-reader`,
npm bundle package `@zotlit/reader-plugin`, on BRAT. The Resource Pack's was
`1.0.0-beta.0`: product `resources`, source tag `resources-1.0.0-beta.0`,
publish repository `aidenlx/zotlit-resources`, npm bundle package
`@zotlit/resources-plugin`.

1. Add the plugin to `PUBLISHED_PLUGINS`
   (`packages/scripts/lib/shell/plugins.ts`) with the profile of its kind
   (`profiles.ts` beside it), its product to `PRODUCTS`
   (`packages/scripts/lib/release/lines.ts`) with the `publish` switch off,
   and its publish job to `release.yml`. Create the publish repository and do
   the settings in
   [docs/CI_SETUP.md](docs/CI_SETUP.md#settings-outside-the-repository) that
   come before a first publish.
2. Disable the `Release` workflow in `aidenlx/zotlit-repo`
   (`gh workflow disable Release -R aidenlx/zotlit-repo`), so that the push
   to `next` starts no publish from CI. Then merge the commit that turns the
   product's `publish` switch on into `next`, with the app at its first
   version: in a pull request of its own when the app already holds that
   version (`apps/reader` started at `1.0.0-beta.0`), else in the Release PR
   of `pnpm release`.
3. On that commit of `origin/next`, with a clean tree, run
   `pnpm release:publish <product> --dry-run`, read its output, then
   `pnpm release:publish <product>` with an npm one-time password (OTP): pass
   the code as `npm_config_otp=<code>` in front of the command, or run it in
   a terminal that npm can prompt in. The run publishes the npm package
   without provenance, pushes the shell commit and the version tag to the
   publish repository, and pushes the source tag here. GitHub starts the
   tag's run only when `main` holds the shell's
   `.github/workflows/plugin-release.yml`. When `main` of the new publish
   repository has no files, the same atomic push also fast-forwards `main`
   to the shell commit; the dry run names `main` in its `push` step. So a
   new plugin's `main` holds its first beta shell until its first stable
   release. If GitHub still lists no "Plugin release" workflow and starts no
   run, delete the version tag in the publish repository and push it again
   on the same commit.
4. Watch the shell's `plugin-release.yml` in the publish repository publish
   the release and its Resource Release.
5. Set trusted publishing for the npm package from the lead's machine, each
   npm command with an OTP (docs/CI_SETUP.md):

   ```sh
   npm trust github <bundle package> --repo aidenlx/zotlit-repo --file release.yml --allow-publish -y
   npm access set mfa=publish <bundle package>
   ```

   Then check "Require two-factor authentication and disallow tokens" on the
   package's settings page on npmjs.com, and enable the `Release` workflow
   again with `gh workflow enable Release -R aidenlx/zotlit-repo`. Later
   releases publish from `release.yml`.

### A step failed half way

Every step of `pnpm release:publish` finds what an earlier run did, so the
first action is to run the same publish again: re-run the failed job, or run
`release.yml` with `workflow_dispatch` on the branch that holds the version
(`next` or `stable`). A stable hotfix cut from a tag runs
`pnpm release:publish` again on its commit.

| Step that failed                      | State                                                    | Action                                                                                                                |
| ------------------------------------- | -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `verify`, `build`, `pack`             | nothing published                                        | Merge the fix, then run the workflow again.                                                                           |
| `npm`: other files on npm             | that version is on npm with other content                | npm versions are immutable. Release a new version (`pnpm release`, `prerelease`).                                     |
| `registry`                            | the package is on npm; the registry did not serve it yet | Run again; the publish step skips the version on npm.                                                                 |
| `shell`, `check`                      | the package is on npm; nothing pushed                    | Run again. When the fix changes the bundle, release a new version: the version on npm stays as it is.                 |
| `commit`: the tag names another tree  | the tag exists in `aidenlx/zotlit`                       | Check that tag by hand. A published version is not made again: release a new version.                                 |
| `push`                                | nothing moved (the push is atomic)                       | Run again. When `beta` or `main` of `aidenlx/zotlit` moved, the next run builds on its new tip.                       |
| `source tag`                          | everything in `aidenlx/zotlit` is done                   | Run again; the plan publishes the product until this tag exists.                                                      |
| Companion `release`, `update channel` | `zt-<v>` may exist                                       | Run again. The run reuses the XPI on `zt-<v>`, so the update manifests hash the file users download.                  |
| shell workflow in `aidenlx/zotlit`    | the tag exists there; the release may be a draft         | Re-run that workflow. When the official action stops on the draft it made, delete the draft (not the tag) and re-run. |

The Companion `update channel` step uploads only the update manifests it
changed. It stops before an upload when another publish put a newer version on
that channel after this run downloaded it. Run the publish again: the new run
builds on the current channel.

A release whose fix needs a new version can leave an orphan `res-<version>`
or a draft in `aidenlx/zotlit`, and a version on npm that no release uses
(`npm deprecate` it). Delete the orphan release by hand.
