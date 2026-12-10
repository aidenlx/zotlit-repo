# Releases publish across two repositories, gated by source tags

`aidenlx/zotlit-repo` holds the code, the verification and the release tags, and a publish repository for each plugin holds a thin generated shell ([ADR 0095](0095-the-publish-repository-is-a-thin-generated-shell.md)) and the GitHub releases that users reach. A push publishes each product whose version has no source tag yet, and the SemVer version selects the beta or the stable line. The source tag is the last step of a publish, so a missing tag means an incomplete release: a retry accepts the steps that hold the same content and stops at a version or tag that holds other content.

## Considered Options

- **Publish on the push of a source tag**: a failed publish would leave a tag that claims a complete release, and a retry could not read the tags.
- **Force-push `beta` of the publish repository after a stable release**: the next beta takes `main` as a second parent instead, so the history stays, and `main` keeps the stable `manifest.json`.
- **A required review on `next` as the approval of a release**: a Release PR looks like other pull requests to path and label rules, and the maintainer cannot approve a pull request of their own. The publish jobs wait for approval in the GitHub environment `release`, which holds their credentials.
- **A Git ref as a lock on the Companion update channels, or every hotfix through the `release` concurrency group**: more complex, and a crash leaves a lock to clean up. The publisher uploads only a changed channel file and first stops if the host holds a higher version. A narrow race between that check and the upload is accepted.

## Consequences

- Published npm versions are immutable: a fix to a published bundle needs a new version.
- Keep each release credential out of CLI arguments and logs, also in the shell text of a `run` step.
- The shell commits and tags are pushed with `RELEASE_REPO_TOKEN`, because a tag that the `GITHUB_TOKEN` of the publish repository pushes starts no workflow there.
- The workflow of a publish repository is `plugin-release.yml`, not `release.yml`: GitHub keeps the disabled state of the old `release.yml` of `aidenlx/zotlit` by its file path.
- Keep the prerelease suffix in the Companion update manifests, because Zotero's comparator reads it.
- Release jobs check out the full history, because the publisher reads the ancestry of the release commit.
