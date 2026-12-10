# Releases publish across two repositories, gated by source tags

Every release is a version commit on `main` landed through a record pull request like every other change (ADR 0102), where the SemVer version selects the beta or stable line. The source repository `aidenlx/zotlit-repo` owns the code, verification, and release tags; publish repositories (`aidenlx/zotlit`, `aidenlx/zotlit-reader`, `aidenlx/zotlit-resources`) hold thin generated shells ([ADR 0095](0095-the-publish-repository-is-a-thin-generated-shell.md)) and user-facing GitHub releases.

```text
person               pnpm release ─▶ version commit on main ─▶ Land Turn (pnpm verify --release, record PR CI)
                     (stable hotfix: local branch cut from latest stable tag ─▶ pnpm release:publish)

aidenlx/zotlit-repo  release.yml on push to main
                       plan      publish each product whose version has no source tag yet
                       verify    pnpm verify --release (desktop checks skip)
                       obsidian  pnpm release:publish obsidian
                                   build ─▶ pack ─▶ npm (OIDC, beta|latest) ─▶ shell lockfile & byte check
                                   ─▶ atomic push of branch + tag (RELEASE_REPO_TOKEN) ─▶ source tag (GITHUB_TOKEN)
                       reader    pnpm release:publish reader ─▶ aidenlx/zotlit-reader ─▶ reader-<v> tag
                       resources pnpm release:publish resources ─▶ aidenlx/zotlit-resources ─▶ resources-<v> tag
                       zotero    pnpm release:publish zotero
                                   build ─▶ zt-<v> ─▶ changed-only rolling manifests ─▶ zotero-release ─▶ source tag

aidenlx/zotlit       plugin-release.yml on tag (own GITHUB_TOKEN) ─▶ official action ─▶ res-<v> ─▶ publish release
```

## Decision

- **Source release tag is the completion gate.** Each product writes its tag in `aidenlx/zotlit-repo` as its final step. Every earlier step is idempotent on retry (verifying identical archive bytes on npm, identical tree on publish branches/tags, and resolving annotated tags to commits) and stops if an existing version or tag holds different content.
- **Publish repository history stays linear without force-pushes.** Stable shell commits go on `main` of `aidenlx/zotlit`, pre-release commits on `beta` (taking `main` as a second parent after a stable release `beta` lacks so `main` retains the stable `manifest.json`).
- **One injectable publisher for CI, local recovery, and dry runs.** Publish logic lives in `packages/scripts/lib/release/` behind injected outward operations. `--dry-run` runs against a local npm registry and a refreshed bare stand-in of the publish repository with no tag writes and restores overridden package manifests on exit or signal.
- **The maintainer approves each publish, not the merge.** The publish jobs run in the GitHub environment `release`, which holds their credentials. A Release PR looks like other pull requests to path and label rules, and the maintainer cannot approve a pull request of their own, so a required review on `next` cannot hold this.
- **Credentials.** npm trusted publishing (`id-token: write`) publishes bundle packages; `RELEASE_REPO_TOKEN` pushes shells and Companion releases (so pushed tags trigger `plugin-release.yml`); `GITHUB_TOKEN` writes source tags. The release scripts give `RELEASE_REPO_TOKEN` to a command only in its environment. Keep each release credential out of CLI arguments and logs, also in the shell text of a `run` step.
- **Companion manifests write changed channels only with a version guard.** The rolling release holds `update.json` (stable) and `update-beta.json` (stable + prerelease), preserving prerelease suffixes for Zotero's comparator. Before each channel upload, the publisher re-downloads that file and stops if the host already holds a higher version; unchanged channel files are not uploaded, and CI attests the XPI and rewritten channel files.

## Considered Options

- **Dual-branch `next`/`main` releases with graduation and `--hotfix` lands**: dropped in ADR 0131 because `aidenlx/zotlit` already holds the stable/beta branch state and the SemVer version alone selects the line.
- **Release pull requests**: added merge overhead after local gating; version commits land through the Land Turn, and the land opens and merges their record pull request like a feature land (ADR 0102).
- **Publish triggered by pushing a source tag**: a failed publish would leave a tag claiming a completed release, breaking tag-based retry gating.
- **Force-pushing `beta` after each stable release**: avoided via a second parent commit.
- **Locking Companion channel publishes with a Git ref or routing every hotfix through the hosted `release` concurrency group**: higher complexity and crash-cleanup risk than the per-channel changed-only upload plus pre-upload version guard (accepting the narrow race between check and upload).

## Consequences

- Published npm bundle versions are immutable; a post-npm bundle fix requires a new version.
- The setup action activates the pinned Mise Node/pnpm versions and includes them in Turborepo hashes; release builds check out full history to verify `main` ancestry.
- `aidenlx/zotlit` runs `plugin-release.yml` on tags (not `release.yml`, which stays disabled by file path).
