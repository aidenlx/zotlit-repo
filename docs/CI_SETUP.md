# CI setup

The effective Node version is in `ZOTLIT_TOOLCHAIN` (`node-v26.13.1`): the
`[env]` of `mise.toml` sets it on the Mac, and the setup action writes the same
value in CI. The root `turbo.json` puts it in the global hash (`globalEnv`),
with `mise.toml` (`globalDependencies`); the root `package.json`, which pins
pnpm, is in the global hash by default. A toolchain change therefore
invalidates cached tasks even when package source files are unchanged. A shell
that mise did not activate in the repository has no `ZOTLIT_TOOLCHAIN`, so its
turbo runs hash apart from the others; run them under `mise exec --`.

## Turborepo cache for CI

The test shards of CI restore and save their local `.turbo` cache through
GitHub Actions.

The test shards of `CI` run the Electron renderer tests (`it.skipIf(!testElectron)`):
`mise run test` sets `ZOTLIT_TEST_ELECTRON_PATH` to the Electron of
`apps/obsidian` and runs the tests under `xvfb-run` for a display, and the
workflow lets the Electron sandbox start and downloads the Obsidian app archive
that `mise run init` extracts for the tests that read Obsidian's PDF.js. The
release gate of `release.yml` skips these tests.

## Release workflow

`.github/workflows/release.yml` runs on every push to `next` and `stable`, and on
manual dispatch on either branch. Keep its file name: npm trusted publishing
names it. It publishes ZotLit and the Companion to the publish
repository `aidenlx/zotlit` (`RELEASE_REPOSITORY`), ZotLit Reader to
`aidenlx/zotlit-reader` (`PUBLISHED_PLUGINS.reader`) and the Resource Pack to
`aidenlx/zotlit-resources` (`PUBLISHED_PLUGINS.resources`), and keeps its steps in
`packages/scripts/lib/release/`:

| Job               | Runs                                                                 | Credential                                                                                                         |
| ----------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `tokenizer`       | `tokenizer-build.yml`: the Tokenizer Build of the source digest      | none                                                                                                               |
| `tokenizer-store` | `tokenizer-store.yml` on `next`, when no stored build has the digest | `GITHUB_TOKEN` (`contents: write`, `id-token: write`, attestations, `artifact-metadata: write`)                    |
| `plan`            | `release-plan.ts`: which products the push ships                     | none (reads the tags of `origin`)                                                                                  |
| `verify`          | `pnpm verify --release`, the desktop checks skipped                  | `GITHUB_TOKEN` (`attestations: read`)                                                                              |
| `obsidian`        | `pnpm release:publish obsidian`                                      | npm trusted publishing (`id-token: write`), `RELEASE_REPO_TOKEN`, `GITHUB_TOKEN` (`contents: write`, the tag here) |
| `zotero`          | `pnpm release:publish zotero`, then the attestation                  | `RELEASE_REPO_TOKEN`, `GITHUB_TOKEN` (`contents: write`, attestations)                                             |
| `reader`          | `pnpm release:publish reader`                                        | npm trusted publishing (`id-token: write`), `RELEASE_REPO_TOKEN`, `GITHUB_TOKEN` (`contents: write`, the tag here) |
| `resources`       | `pnpm release:publish resources`                                     | npm trusted publishing (`id-token: write`), `RELEASE_REPO_TOKEN`, `GITHUB_TOKEN` (`contents: write`, the tag here) |

The `obsidian` job pushes the shell commit and the version tag to
`aidenlx/zotlit` with `RELEASE_REPO_TOKEN`, and the `reader` job pushes them
to `aidenlx/zotlit-reader` with the same token. A tag pushed with a token, not with
that repository's own `GITHUB_TOKEN`, starts the shell's `plugin-release.yml` there,
which runs with its own `GITHUB_TOKEN`: the official Obsidian action
(`mode: release`, `strict: true`), the Resource Release `res-<version>`, an
anonymous download check, the attestation of the resources, and the release.

The four publish jobs run in the GitHub environment `release`, so each waits
for the maintainer's approval. The environment accepts the branches `next` and
`stable`. It holds `RELEASE_REPO_TOKEN`, and npm trusted publishing names it, so
a job outside the environment has no credential to publish with. A push
with no new version starts no publish job and asks for no approval.

`pnpm release:publish <product>` runs the same steps on a machine, with the npm
login and the Git and `gh` login (or `RELEASE_REPO_TOKEN`). Its `--dry-run`
packs into a local registry, commits into the bare clone
`.scratch/publish-remote/<plugin>.git` of the plugin's publish repository, pushes no tag, and prints
the commands a real run executes.

## Docs deployment

```sh
gh workflow run docs-deploy.yml                    # Pre-release Docs from next
gh workflow run docs-deploy.yml -f ref=<commit>
```

While the repository variable `BETA_DEPLOYER` is `zotlit-site`, the workflow
skips the beta line, because Workers Builds of `aidenlx/zotlit-site` deploys
beta (ZotLit Home ADR 0011). Delete the variable to deploy beta from here again.

The docs build pins the archive URLs of the agent skills to `GITHUB_SHA`, which
GitHub Actions sets for every step. The URLs stay correct when an earlier
`.turbo` directory is restored.

## Site build

`site-build.yml` calls the Deploy Hook of the Worker `zotlit-docs-beta` on a
push to `next` that changes a file that the site build of `aidenlx/zotlit-site`
reads: the message catalogs, `project.inlang`, the Query Schema, and the
`SKILL.md` and `agents/openai.yaml` of each skill. Workers Builds then builds
beta from `next` of zotlit-site, and the build clones the head of `next` of
this repository (ZotLit Home ADR 0011). The secret
`SITE_BETA_DEPLOY_HOOK` holds the hook URL; while it is not set, the job
starts nothing.

## Cloudflare configuration

The docs deployment needs these values in `aidenlx/zotlit-repo`, the repository
that runs it:

- Secret `CLOUDFLARE_API_TOKEN` — `cf deploy` and the Previews of
  `docs-preview.yml`
- Secret `CLOUDFLARE_ACCOUNT_ID` — `cf deploy` and the Previews
- Secrets `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` — the media upload of
  the workflows on `stable`. Delete both, and their R2 token, after the first
  promotion of `next` that holds the docs media in Git
- Variable `CF_BEACON_TOKEN` — the production line's Web Analytics site token

The `GITHUB_TOKEN` Worker secret is configured separately for each Worker with
`cf workers secrets update GITHUB_TOKEN --worker <name>`.

## Zotero release host

The release workflow expects a permanent prerelease named `zotero-release` in
the publish repository (`RELEASE_REPOSITORY` in
`packages/config/src/worker/repositories.ts`). It exists, with `update.json` and
`update-beta.json` assets. The workflow downloads those files before it
updates a release channel, and a missing host fails the release before it
changes a channel.

## Settings outside the repository

Before the first release of a plugin. For the desktop plugin (`aidenlx/zotlit`,
`@zotlit/obsidian-plugin`) they are done. Each item names its state for ZotLit
Reader (`aidenlx/zotlit-reader`, `@zotlit/reader-plugin`).

- [ ] **Publish repository.** Create the repository that
      `PUBLISHED_PLUGINS` names, public, with an empty first commit on
      `main`. The first publish also fast-forwards that `main` to the shell
      commit, so the tag starts the shell's
      `.github/workflows/plugin-release.yml`. A new plugin's `main` holds its
      first beta shell until its first stable release (CONTRIBUTING.md
      "First release of a new plugin", step 3). Reader: done.
- [ ] **npm scope.** Create the npm organization of the scope in the bundle
      package's name (`PUBLISHED_PLUGINS` in
      `packages/scripts/lib/shell/plugins.ts`), or change that one value to a
      scope the lead owns. The lead logs in with `npm login` as its owner.
      Reader: done.
- [ ] **First npm publish** from the lead's machine with an OTP
      (CONTRIBUTING.md "First release of a new plugin"); a package must
      exist before trusted publishing can be set for it. Reader: done
      (`1.0.0-beta.0`).
- [ ] **Trusted publishing**, after that first publish, as the owner of the
      scope, each npm command with an OTP:

      ```sh
      npm trust github <bundle package> --repo aidenlx/zotlit-repo --file release.yml --env release --allow-publish -y
      npm access set mfa=publish <bundle package>
      ```

      Then check "Require two-factor authentication and disallow tokens" on
      the package's settings page on npmjs.com, and run
      `gh workflow enable Release -R aidenlx/zotlit-repo`. The workflow needs
      npm 11.5.1 or later; the Node of `mise.toml` brings it. Reader: done.

- [ ] **`RELEASE_REPO_TOKEN`**, a secret of the environment `release` and not of
      the repository: the fine-grained token needs **Contents: read
      and write** and **Workflows: read and write** on each publish
      repository (`aidenlx/zotlit`, `aidenlx/zotlit-reader`, `aidenlx/zotlit-resources`). Git
      refuses a push of a commit that adds or changes
      `.github/workflows/*.yml` without the Workflows permission, and every
      shell commit carries the shell's `plugin-release.yml`. It also needs Metadata:
      read (always on). Reader: done.
- [ ] **Actions in `aidenlx/zotlit-repo`**: enable Actions; keep workflow
      permissions read-only (each job grants its own). `id-token: write` is
      granted in the job, which needs no repository setting. Reader: done.
- [ ] **Actions in `aidenlx/zotlit-reader`**: Actions stay enabled for the
      shell's `plugin-release.yml`; the repository has no other workflow.
      Reader: done.
- [ ] **Actions in `aidenlx/zotlit`**: Actions stay enabled for the shell's
      `plugin-release.yml`. Its old monorepo workflows run from the branch
      they are on: `Docs Deploy` and `Release` are disabled there
      (`gh workflow disable -R aidenlx/zotlit`), since a push to its old
      `next` would deploy the old docs. GitHub keeps that state by file
      path, so the shell's workflow has a path of its own; a shell workflow
      at `.github/workflows/release.yml` would be disabled with the old one. `Issue triage gate` runs on issues
      from the default branch until the first stable shell replaces `main`;
      keep or disable it by choice.
- [ ] **Branches of `aidenlx/zotlit`**: the default branch stays `main`. Its
      ruleset "no force push, no deletion" fits the flow, which pushes
      fast-forwards only. Leave `beta` without a ruleset, or give it the same
      one. Delete or archive the old `next` when it is no longer needed.
- [ ] **Directory pre-scan**: run the community directory's "Review branch"
      pre-scan on `beta` of the publish repository after its first shell
      commit. Reader: not done.
- [ ] **Directory listing**: submit the plugin to
      `obsidianmd/obsidian-releases` and answer the review. Reader: not done.

## Verification

For a CI cache change:

1. Run a clean docs build.
2. Run the same build again and confirm Turbo reports cache hits.
3. Record the GitHub Actions durations for checkout, setup, install, build, and
   the complete job before and after the change.

Hosted-runner durations are diagnostic data. They are not a fixed CI pass or
fail threshold.
