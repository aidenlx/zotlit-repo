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
  the page of the run). A stable version reaches `main` of its publish
  repository after its public release has the files, because Obsidian offers
  the version that `main` names.
- `pnpm promote` opens the promotion of `next` to `stable`, here and in
  `zotlit-site`.
- `pnpm release:publish <product> --dry-run` runs the publish steps of one
  product on a machine, with a local stand-in for each step that publishes.

- `release-gate.yml` runs the release gate in CI, on parallel runners.
  `pnpm verify --release` runs it on a machine with the full End-to-end Run, and `mise run startup` measures host start-up.

A push to `next` or `stable` that changes a file the site reads publishes
`@zotlit/site-data` (`publish-packages.yml`), and the package bot of `zotlit-admin`
moves the pin on `next` of the site. `release.yml` publishes each app version on
`next` that is not yet released, after the approval. `release.yml` on `stable` does the same
for each app version there.

`--help` of each command gives its steps, the forward port of a commit of
`stable` included.

### ZotLit and ZotLit Reader

ZotLit's annotation tools come with ZotLit Reader: ZotLit adds them to the
Reader's view. Before you start a ZotLit release, check these items:

- [ ] A ZotLit release that has no overlay on Obsidian's PDF view waits until the community directory lists ZotLit Reader.
- [ ] ZotLit and ZotLit Reader connect when they have the same major of `READER_API` (`packages/reader-api/src/connect.ts`) and the minor of ZotLit is not higher than the Reader's. A ZotLit release with a higher minor waits until ZotLit Reader with that minor is released. For a new major, release both together.

The release order is: a ZotLit Reader beta on BRAT, then the community
directory listing of ZotLit Reader, then that ZotLit release.

### The packs

ZotLit and ZotLit Reader each have a pack of the same version, and start no
feature with another version of it. The pack releases with its plugin:

| Plugin        | Pack                                    | Command                                     |
| ------------- | --------------------------------------- | ------------------------------------------- |
| ZotLit        | ZotLit Resource Pack (`apps/resources`) | `pnpm release --obsidian <bump or version>` |
| ZotLit Reader | ZotLit Reader Pack (`apps/reader-pack`) | `pnpm release --reader <bump or version>`   |

The command sets both versions, `pnpm lint` fails when they differ, and
`release.yml` publishes the pack before its plugin. While the `publish` switch
of a pack is off, its plugin does not publish either.

The ZotLit Pandoc Pack (`apps/pandoc-pack`) has its own version line. A new pin
in its `packEntries` changes the hash that ZotLit accepts, so one release
carries ZotLit and that pack:
`pnpm release --obsidian prerelease --pandoc prerelease`. `pnpm release` then
holds the pack to ZotLit's line.

### First release of a new plugin

1. Add the plugin to `PUBLISHED_PLUGINS`
   (`packages/scripts/lib/shell/plugins.ts`) with the profile of its kind
   (`profiles.ts` beside it). `pnpm lint` then asks for its product in
   `PRODUCTS`, its flag of `pnpm release` and its job in `release.yml`. Keep
   the `publish` switch of the product off until its first release.
2. Do the settings in
   [docs/CI_SETUP.md](docs/CI_SETUP.md#settings-outside-the-repository).
3. Run `pnpm release:publish <product> --dry-run` and read its output.
4. Turn the `publish` switch on, in a pull request of its own or in the
   Release PR. After its merge, `release.yml` publishes the first version as
   each later one.

GitHub starts the tag's run only when `main` of the publish repository holds
the shell's `.github/workflows/plugin-release.yml`. When `main` has no files,
the first publish also moves `main` to the shell commit, so `main` holds the
first beta shell until the first stable release. If GitHub lists no "Plugin
release" workflow and starts no run, delete the version tag in the publish
repository and push it again on the same commit.
