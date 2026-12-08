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

Use `pnpm e2e` for functional checks. Read timing measurements in the run evidence or the GitHub artifact. For a performance change or a timing regression, use the optional `pnpm e2e:performance` command on the reference MacBook.

## Landing App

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

The compatibility integer of the pack (`PACK_COMPAT` in
`packages/resource-pack/src/format.ts`) is not a version. It changes only when
the container format or the meaning of an entry changes; a new version of a
binary with the same interface keeps it.

### How to release

1. For a release that changes search, the SQLite Engine or the Worker, run
   the phone search pass with an iPhone connected and Obsidian unlocked in
   the foreground: `pnpm --filter @zotlit/obsidian measure:phone-search`.
   It relaunches Obsidian for each library size, compares the phone's
   answers with the Mac's, and fails on a difference or on a SQLite heap
   above the search budget that the phone's Worker budget gives. Paste the `report.md` that it names into the
   record PR of the release. `PHONE_MODE=webkit` runs the same pass in WebKit on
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
   `PHONE_SERIAL` to the serial that `adb devices -l` lists. The pass reaches the
   Obsidian page over adb and the Chrome DevTools Protocol on
   `PHONE_CDP_PORT` (9234), serves the library to the phone through
   `adb reverse` on `PHONE_PORT` (8766), and starts Obsidian again with `am`.
   Its memory column is the PSS plus swap PSS of the WebView renderer, from
   `dumpsys meminfo`.
2. Check out `main` at the tip of `origin/main`, with a clean tree, and run
   `pnpm release`. The End-to-end Run needs Docker. The start-up measurement
   uses the host Obsidian and an awake, unlocked display.
3. No job deploys the production docs site. After the release lands, run
   `pnpm site:release --to`.

### Release cycle

1. **Start the beta.** On `main`, run `pnpm release`, pick
   `preminor` → `2.4.0-beta.0`.
2. **Iterate.** Land changes onto `main` with `pnpm land`. Run `pnpm release`
   with `prerelease` → `2.4.0-beta.1`, `.2`, …
3. **Ship stable.** On `main`, run `pnpm release` and pick `minor` → `2.4.0`.
   `release.yml` publishes it on the stable line.
4. **Start the next beta.** Run `pnpm release` on `main` with `preminor` →
   `2.5.0-beta.0`.

### Stable hotfix

A stable patch (a security fix, a regression) normally ships as a stable
release from `main`. When `main` holds unfinished work that must not ship, cut
the fix from the latest stable release instead. The hotfix commits reach
`aidenlx/zotlit-repo` through the release tag alone; no branch other than
`main` is pushed there.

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

   `release:publish` takes a commit that `origin/main` lacks only for a
   stable version that is a patch of the latest stable release, greater than
   it, on a commit that descends from that release's tag. The release tag it
   pushes to `aidenlx/zotlit-repo` carries the hotfix commits.

5. Land the fix onto `main` separately: on a task branch off `origin/main`,
   cherry-pick the fix commits (not the version commit), add the hotfix
   version to the root `versions.json`, so the next stable shell lists it, and
   run `pnpm land`. Then remove the hotfix worktree with
   `wt remove hotfix/2.3.1`.
6. Land the changelog entry of the hotfix as a record PR of its own, and put
   it on the production docs site with `pnpm site:release --pick <record PR>`.
   The site never builds from the hotfix tag.

### ZotLit and ZotLit Reader

ZotLit's annotation tools come with ZotLit Reader: ZotLit adds them to the
Reader's view. Before you start a ZotLit release, check this item:

- [ ] A ZotLit release that has no overlay on Obsidian's PDF view waits until the community directory lists ZotLit Reader.

The release order is: a ZotLit Reader beta on BRAT, then the community
directory listing of ZotLit Reader, then that ZotLit release.

### First release of a new plugin

A plugin's npm bundle package does not exist before its first release, so
trusted publishing cannot be set for it yet. That one release publishes from
the lead's machine, logged in to npm as the owner of the scope, while the
`Release` workflow is disabled.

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
   to `main` starts no publish from CI. Then land the commit that turns the
   product's `publish` switch on, with the app at its first version: with
   `pnpm land` when the app already holds that version (`apps/reader` started
   at `1.0.0-beta.0`), else in the version commit of `pnpm release`.
3. On that commit of `origin/main`, with a clean tree, run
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

Run the same publish again: re-run the failed job, or run `release.yml` with
`workflow_dispatch` on `main`. A stable hotfix runs `pnpm release:publish`
again on its commit. npm versions are immutable: when the fix changes a bundle
that is on npm, release a new version.

The Companion `update channel` step stops before an upload when another
publish put a newer version on that channel after this run downloaded it. Run
the publish again: the new run builds on the current channel.

A release whose fix needs a new version can leave an orphan `res-<version>`
or a draft in `aidenlx/zotlit`, and a version on npm that no release uses
(`npm deprecate` it). Delete the orphan release by hand.
