# Contributing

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
- **The ZotLit name and logos** follow the [trademark policy](TRADEMARKS.md).

## Development flow

```text
mise run init                                    once per clone: dependencies, generated types
wt switch --create fix/<topic> --base origin/next   one worktree per change
  edit, commit                                   pre-commit: format, lint, messages
  pnpm verify                                    format, lint (the typecheck), tests of the
                                                 changed packages and their dependents
push, open a pull request against next          CI runs lint and tests; squash-merge
                                                 after a PASS and green CI
review the task worktree                         preserve local work and evidence
wt remove fix/<topic>                            when the checkout is ready to retire
```

The local gate is `pnpm verify`.

### Merging a change

Every commit that reaches `next` has a
[Conventional Commits](https://www.conventionalcommits.org/) subject.

### The site check

The site is in the private repo `zotlit-site`. Workers Builds deploys
beta.zotlit.com from its `next` and zotlit.com from its `stable`. The site reads
the Messages, the template contract, the query schema and the skills of this
repo. A branch of `zotlit-site` with the same name as the pull request
branch is the pair of the pull request. The `site` check reads the site
manifest of the Preview of the pair. When there is no pair, the check reads
the site manifest of beta.zotlit.com. A pull request into `stable` has no
pair: the check reads the site manifest of zotlit.com. A promotion (a branch
`promote/…`) is the exception: its pair is the promotion of `zotlit-site`, so
the check reads the site manifest of beta.zotlit.com. The check uses the merge result of the
pull request, and it fails in three cases:

- The merge result does not have a name that the manifest lists. Keep the
  name, or change the pair so that the site does not use the name.
- The pull request changes an interface file, and no pair changes the site
  content. An interface file is a Messages file with a changed key that does
  not start with `docs_`, a `.tsx` or `.css` file of the shipped code
  ([`interactionFiles`](packages/scripts/lib/try-section.ts)), or the
  theme-hook registry, whose names the theme-hooks reference of the site
  lists ([`siteInterfaceFiles`](packages/scripts/lib/site-check.ts)). Change the
  content in the pair. If the site needs no change, add a section `## 网站`
  to the description and give the reason.
- The pull request raises the version of the Obsidian plugin, and the site has
  no changelog page for that version. Add the page in the pair.

A push to the pair does not start the check. Run the check again after the
Preview build of the pair. A pull request from a fork has no pair.

## Releasing

### Version policy

A stable release (`2.3.0`) follows the betas of its version
(`2.3.0-beta.N`); the next beta cycle starts from it (`2.4.0-beta.0`).

The compatibility integer of the pack (`PACK_COMPAT` in
`packages/resource-pack/src/format.ts`) is not a version. It changes only when
the container format or the meaning of an entry changes; a new version of a
binary with the same interface keeps it.

### How to release

1. Check out `next` at the tip of `origin/next` (`stable` for a stable
   hotfix), with a clean tree.
   Run the phone pass before a release of ZotLit that changes search or
   mobile code since the last ZotLit tag: a file of the Mobile build, of the
   search Worker or of the SQLite Engine. Version files, tests,
   `packages/e2e`, `apps/zotero` and `packages/scripts` do not count.
   `pnpm release` reminds you and never stops: for such a release with no
   valid report, it names each pass to run and its command, and goes on;
   for another release, it says that no pass is needed. For a release that
   changes search or mobile code:
   1. Connect an iPhone or an Android phone, with Obsidian unlocked in the
      foreground, and set `PHONE_VAULT` to the name of the test vault.
   2. In the checkout of the release, with no uncommitted change, run
      `PHONE_MODE=plugin pnpm --filter @zotlit/obsidian measure:phone-search`.
      When the release changes the search Worker or the SQLite Engine, also
      run `PHONE_MODE=phone pnpm --filter @zotlit/obsidian measure:phone-search`.
   3. Go on with step 2. `pnpm release` reads the newest report from a
      phone of each pass in `apps/obsidian/.scratch/phone-search` and puts it in the
      Release PR. A report stays valid until the code that the pass runs
      changes after its commit, so a merge of other code or the release
      commit keeps it. A report from WebKit on the Mac, a report with a
      problem, a report from a tree with uncommitted changes in that code, or
      a report older than a change to that code does not go in the Release
      PR, and `pnpm release` reminds you to run that pass again. When you
      run a pass after the Release PR opens, paste its report into the PR.

   The search pass (`PHONE_MODE=phone`, the default) relaunches Obsidian for each library size, compares the phone's
   answers with the Mac's, and fails on a difference or on a SQLite heap
   above the search budget that the phone's Worker budget gives. `PHONE_MODE=webkit` runs the same pass in WebKit on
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
   as the obsidian-debug-mobile skill's Android guide says. The pass reaches the
   Obsidian page over adb and the Chrome DevTools Protocol on
   `PHONE_CDP_PORT` (9234), serves the library to the phone through
   `adb reverse` on `PHONE_PORT` (8766), and starts Obsidian again with `am`.
   Its memory column is the PSS plus swap PSS of the WebView renderer, from
   `dumpsys meminfo`.

2. Run `pnpm release` (`mise run release`). The script bumps the versions,
   syncs the root `manifest.json` and `versions.json` for a stable plugin
   release, refreshes the lockfile, commits on a local release branch, pushes
   it and opens the Release PR to the base: `next`, or `stable` with
   `--base stable`. A Release PR merges like any other pull request to its
   base. After the merge, the publish jobs of `release.yml` wait until the
   maintainer approves them in the GitHub environment `release` ("Review
   deployments" on the run's page). Approve or reject soon: later `Release`
   runs wait behind this one. A rejected version stays unreleased, and the
   next push to the base asks again. `pnpm release --help` lists the flags, with examples for a
   release without prompts. The release gate leaves out the start-up
   measurement; `mise run startup` runs it on a desktop host.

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

`pnpm promote` (`mise run promote`) opens two promotion pull requests from
`next` to `stable`: one in this repo and one in `zotlit-site`. It finds the
`zotlit-site` checkout as `pnpm release` does, or takes `--site-cwd`. When a
check fails in one repo, it pushes to neither. To start the check of a repo
after a commit, give `--since <commit>` for this repo and
`--site-since <commit>` for `zotlit-site`. When `zotlit-site` has
no promotion, or its promotion changes no file in `content/`, the description
of the promotion of this repo gets a section `## 网站` that tells why the site
needs no change, so the site check passes.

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
  next promotion starts its check after it with `--since` (`--site-since`
  for a commit of `zotlit-site`).

Close the issue when each listed commit is ported or answered.
`pnpm promote --dry-run` is the check: it lists each commit of `stable`
since the last promotion with its status, and MISSING marks a commit that
`next` lacks. When a run of `forward-port.yml` fails and opens no issue,
use `pnpm promote --dry-run` to find the commits to port.

### Stable hotfix

After `stable` holds a promoted release, a stable patch takes a pull request
of the fix to `stable` and a pull request of its changelog entry to `stable`
of `zotlit-site`, then `pnpm release --base stable` on `stable`;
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

5. Bring the fix to `next` in a pull request of its own: on a branch off
   `origin/next`, cherry-pick the fix commits (not the version commit), add
   the hotfix version to the root `versions.json`, so the next stable shell
   lists it, and merge it after its CI passes. Then remove the hotfix
   worktree with `wt remove hotfix/2.3.1`.
6. Open the changelog entry of the hotfix as a pull request to `stable` of
   `zotlit-site`, and bring the same entry to `next` of `zotlit-site`. The
   merge into `stable` of `zotlit-site` deploys zotlit.com, and its build
   reads `stable` of this repo, so merge it after the hotfix is on `stable`.
   The site never builds from the hotfix tag.

### ZotLit and ZotLit Reader

ZotLit's annotation tools come with ZotLit Reader: ZotLit adds them to the
Reader's view. Before you start a ZotLit release, check these items:

- [ ] A ZotLit release that has no overlay on Obsidian's PDF view waits until the community directory lists ZotLit Reader.
- [ ] A ZotLit release that asks for a Reader API minor (`READER_API` in `packages/reader-api/src/index.ts`) above the one of the released ZotLit Reader waits until a ZotLit Reader with that minor is released, or ships with it.

The release order is: a ZotLit Reader beta on BRAT, then the community
directory listing of ZotLit Reader, then that ZotLit release.

### First release of a new plugin

A plugin's npm bundle package does not exist before its first release, so
trusted publishing cannot be set for it yet. That one release publishes from
the lead's machine, logged in to npm as the owner of the scope, while the
`Release` workflow is disabled.

1. Add the plugin to `PUBLISHED_PLUGINS`
   (`packages/scripts/lib/shell/plugins.ts`) with the profile of its kind
   (`profiles.ts` beside it). `pnpm lint` then asks for its product in
   `PRODUCTS`, its flag of `pnpm release` and its job in `release.yml`. Keep
   the `publish` switch of the product off. Create the publish repository and
   do the settings in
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
   npm trust github <bundle package> --repo aidenlx/zotlit-repo --file release.yml --env release --allow-publish -y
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

| Step that failed                     | State                                            | Action                                                                                                                |
| ------------------------------------ | ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| `verify`, `build`, `pack`            | nothing published                                | Merge the fix, then run the workflow again.                                                                           |
| `npm`: other files on npm            | that version is on npm with other content        | npm versions are immutable. Release a new version (`pnpm release`, `prerelease`).                                     |
| `shell`, `check`                     | the package is on npm; nothing pushed            | Run again. When the fix changes the bundle, release a new version: the version on npm stays as it is.                 |
| `commit`: the tag names another tree | the tag exists in `aidenlx/zotlit`               | Check that tag by hand. A published version is not made again: release a new version.                                 |
| shell workflow in `aidenlx/zotlit`   | the tag exists there; the release may be a draft | Re-run that workflow. When the official action stops on the draft it made, delete the draft (not the tag) and re-run. |

A release whose fix needs a new version can leave an orphan `res-<version>`
or a draft in `aidenlx/zotlit`, and a version on npm that no release uses
(`npm deprecate` it). Delete the orphan release by hand.
