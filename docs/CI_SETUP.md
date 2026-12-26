# CI setup

## Settings outside the repository

Before the first release of a plugin. For the desktop plugin (`aidenlx/zotlit`)
they are done. Each item names its state for ZotLit Reader
(`aidenlx/zotlit-reader`).

- [ ] **Publish repository.** Create the repository that
      `PUBLISHED_PLUGINS` names, public, with an empty first commit on
      `main`. The first publish also fast-forwards that `main` to the shell
      commit, and then pushes the tag, so the tag starts the shell's
      `.github/workflows/plugin-release.yml`. A new plugin's `main` holds its
      first beta shell until its first stable release (CONTRIBUTING.md
      "First release of a new plugin"). Reader: done.
- [ ] **Package store.** Add the name of the plugin's bundle package to the
      Worker `workers/packages` of `aidenlx/zotlit-admin`, and deploy the
      Worker (`pnpm --dir workers/packages run deploy` there). It takes a
      plugin bundle only from a job of `release.yml` in the environment
      `release`, on `next` or `stable`.
- [ ] **Environment `release`** of `aidenlx/zotlit-repo`: it needs the approval of
      the maintainer and accepts the branches `next` and `stable` only.
      Reader: done.
- [ ] **`RELEASE_REPO_TOKEN`**, a secret of the environment `release` and not of
      the repository: the fine-grained token needs **Contents: read
      and write** and **Workflows: read and write** on each publish
      repository (`aidenlx/zotlit`, `aidenlx/zotlit-reader`, `aidenlx/zotlit-resources`,
      `aidenlx/zotlit-reader-pack`, `aidenlx/zotlit-pandoc`). Git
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
