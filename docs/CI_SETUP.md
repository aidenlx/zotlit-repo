# CI setup

The Record PR workflow holds the SHA-256 of the Obsidian app archive, the same
value as `packages/e2e/container/Dockerfile`.

Keep workspace dependencies out of the root `package.json`: a root workspace
dependency hashes that package's source for every task and widens the affected
set.

## Release workflow

The `obsidian` job pushes the shell commit and the version tag to
`aidenlx/zotlit` with `RELEASE_REPO_TOKEN`, and the `reader` job pushes them
to `aidenlx/zotlit-reader` with the same token. A tag pushed with a token, not with
that repository's own `GITHUB_TOKEN`, starts the shell's `plugin-release.yml` there.

## Cloudflare configuration

The docs deployment needs these values in `aidenlx/zotlit-repo`, the repository
that runs it:

- Secret `CLOUDFLARE_API_TOKEN` — `cf deploy`, `cf workers versions
  create`, and the deployment reads and writes of `site-deploy.ts`
- Secret `CLOUDFLARE_ACCOUNT_ID` — `cf deploy` and the media upload
- Secrets `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` — the S3 key pair of
  the media upload (`pnpm --filter @zotlit/docs upload:media`)
- Variable `CF_BEACON_TOKEN` — the production line's Web Analytics site token
- Variable `CF_BEACON_TOKEN_BETA` — the Pre-release Docs line's site token

The `GITHUB_TOKEN` Worker secret is configured separately for each Worker with
`cf workers secrets update GITHUB_TOKEN --worker <name>`.

## Settings outside the repository

The production docs site needs two settings before its first site release:

- [ ] **`production` environment.** In the repository settings, create the
      environment `production`, add the maintainer as a required reviewer,
      leave "Prevent self-review" off, and limit its deployment tags to
      `site-*`. A job that names a missing environment creates it without
      protection, so create it before the first `site-*` tag.
- [ ] **Version URLs.** In the Cloudflare dashboard, open the `zotlit-docs`
      Worker, Settings > Domains & Routes, and enable Version URLs. Only
      `cf deploy` applies `previewUrls` from `cloudflare.config.ts`, and
      production takes `cf workers versions create` alone.

Then release once with `pnpm site:release --bootstrap --to`, and approve its
deploy.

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
      npm trust github <bundle package> --repo aidenlx/zotlit-repo --file release.yml --allow-publish -y
      npm access set mfa=publish <bundle package>
      ```

      Then check "Require two-factor authentication and disallow tokens" on
      the package's settings page on npmjs.com, and run
      `gh workflow enable Release -R aidenlx/zotlit-repo`. The workflow needs
      npm 11.5.1 or later; the Node of `mise.toml` brings it. Reader: done.

- [ ] **`RELEASE_REPO_TOKEN`**: the fine-grained token needs **Contents: read
      and write** and **Workflows: read and write** on each publish
      repository (`aidenlx/zotlit`, `aidenlx/zotlit-reader`). Git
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
      `plugin-release.yml`.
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
3. Confirm a changed `GITHUB_SHA` gives `@zotlit/docs#build` a different hash.
4. Record the GitHub Actions durations for checkout, setup, install, build, and
   the complete job before and after the change.

Hosted-runner durations are diagnostic data. They are not a fixed CI pass or
fail threshold.
