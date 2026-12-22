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
  the test files of the changed code             each with the Vitest config of its package
  pnpm verify --local                            format, generated files, lint (the typecheck)
push, open a pull request against next          CI runs lint and tests; squash-merge
                                                 after a PASS and green CI
review the task worktree                         preserve local work and evidence
wt remove fix/<topic>                            when the checkout is ready to retire
```

## Releasing

- `pnpm release` on `next` bumps the versions and opens the Release PR
  (`--base stable` on `stable` for a stable hotfix).
- After its merge, the publish jobs of `release.yml` wait for the approval of
  the maintainer in the GitHub environment `release` ("Review deployments" on
  the page of the run).
- `pnpm promote` opens the promotion of `next` to `stable`, here and in
  `zotlit-site`.
- `pnpm release:publish` runs the publish steps of one product on a machine.

- `pnpm verify --release` adds the release checks and the full local End-to-end
  Run, and `mise run startup` measures host start-up.

A push to `next` that changes a file the site reads rebuilds beta.zotlit.com
(`site-build.yml`), and `release.yml` publishes each app version on it that is
not yet released, after the approval. `stable` started at the tag `site-22`.
Until the first promotion of `next` into `stable`, it holds the `release.yml` of
that tag, which runs on a push to `main` only. After it, `release.yml` also
publishes each app version on `stable` that is not yet released.

`--help` of each command gives its steps, the forward port of a commit of
`stable` and the hotfix from a release tag included.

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
