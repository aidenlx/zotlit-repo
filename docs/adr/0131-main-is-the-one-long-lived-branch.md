# `main` is the one long-lived branch

`aidenlx/zotlit-repo` has one long-lived branch, `main`. Every feature and fix lands on `main` through `pnpm land`, which pushes an ephemeral task branch for its record pull request ([ADR 0102](0102-each-land-opens-a-record-pull-request.md)) and deletes that branch once merged. Every release, beta or stable, is a version commit on `main`, and the SemVer version alone selects the release line.

```text
task branch ──pnpm land (verify --local + record PR verify --pr)──▶ main (task branch deleted)
main ─────────pnpm release (verify --release + record PR CI)───────▶ main + version commit
                                                                      │ release.yml on push
              2.4.0-beta.N ─▶ beta line:   npm `beta`, GitHub pre-release, update-beta.json
              2.4.0        ─▶ stable line: npm `latest`, update.json, production docs by site release
```

## Decision

- **Single trunk and record PRs.** `main` is the only long-lived branch; `next`, graduation lands, and merge-path lands are gone. `pnpm land` rebases onto `origin/main`, runs the local gate and record PR CI, has the landing App fast-forward `main`, updates the local `main` worktree if clean, and deletes the remote task branch.
- **Gate scope.** Affected packages compute from the merge base with `origin/main` (so local hotfix branches also check their own diff). Agent-doc-only branches take the agent-docs path (format, generated artifacts and agent guide size); build inputs (snapshots, fixture pages, docs content) run the regular gate.
- **Release planning and version selection.** `pnpm release` runs on clean `main` matching `origin/main`, offers only eligible SemVer bumps (hiding `patch`/`prepatch` on prereleases, constraining a combined ZotLit + Resource Pack release to one line), and refreshes default Obsidian manifests and compatibility maps on stable releases only. `release.yml` plans before installing dependencies and gates each product on its source tag ([ADR 0130](0130-releases-publish-across-two-repositories-gated-by-source-tags.md)).
- **Stable hotfixes.** When `main` holds unreleased work and a stable patch must ship, cut a local branch from the latest stable release tag, commit the patch version, pass `pnpm verify --release`, and publish with `pnpm release:publish` (which accepts an off-`main` commit only for a stable patch descending from the latest stable tag). The release tag keeps the commits reachable; land the fix and `versions.json` entry on `main` separately.
- **Docs deployments.** Affected pushes to `main` deploy Pre-release Docs (`beta` mode, `zotlit-beta.aidenlx.site`) via `docs-deploy.yml`, checking the full docs dependency closure plus root message catalogs and uploading missing content-hashed R2 recordings before publish. Production (`zotlit.aidenlx.site`) deploys only from `site-<N>` tags via `site-release.yml` after maintainer approval, refusing any tag that does not descend from the live release.

## Considered Options

- **Keep `main` and `next` with graduation lands**: duplicated state already held by `aidenlx/zotlit`'s `main` and `beta` shell branches and required graduation, hotfix land, and ancestry guards.
- **Push zero task branches to `aidenlx/zotlit-repo`**: replaced in [ADR 0102](0102-each-land-opens-a-record-pull-request.md) by ephemeral record PR branches so GitHub hosts PR CI and permanent land records while `main` remains the only long-lived branch.
- **Post-land End-to-end Run after every push**: retired in [ADR 0115](0115-the-end-to-end-run-runs-in-a-container-of-its-own.md) in favor of focused Run Container runs and nightly full runs.
- **Long-lived stable hotfix branch**: recreates the second branch under another name for a rare path.
- **Deploy production docs on every `main` push**: leaks unreleased trunk features to stable users.

## Consequences

- A stable hotfix publishes from a local machine (no npm provenance; production docs take its changelog entry through `pnpm site:release --pick`) and the next stable release on `main` must exceed the hotfix version.
- Both docs sites share one R2 media bucket and link to `main` for page edits; beta builds omit Web Analytics when their token is empty.
- Land implementation lives in [land.ts](../../packages/scripts/lib/land.ts) and [land-queue.ts](../../packages/scripts/lib/land-queue.ts).
