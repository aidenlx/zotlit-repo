# Contributing

> Contribution guidelines (code style, PR process, issue triage) will be
> added here as the project matures.
>
> Bug reports and feature requests via
> [GitHub Issues](https://github.com/aidenlx/zotlit-repo/issues) are welcome.

## Releasing

This branch holds the 2.2.x line. `next` holds the current development, with
its own release guide.

```text
pull request into stable ─▶ release.yml on the push to stable:
                plan ─▶ verify ─▶ approval of the environment `release`
                     ─▶ obsidian: packages.zotlit.com ─▶ shell commit + tag ─▶ tag here
aidenlx/zotlit  plugin-release.yml of the shell, on the tag:
                official Obsidian action ─▶ res-<v> ─▶ publish the release
```

1. Set the version in `apps/obsidian/package.json` and the root
   `manifest.json`, add it to the root `versions.json`, run
   `pnpm install --lockfile-only`, and commit `chore: release obsidian@<v>`.
2. Run `pnpm verify --release` and `pnpm release:publish obsidian --dry-run`.
   The dry run uses local stand-ins and prints the commands that a real run
   executes.
3. Merge the pull request into `stable`. `release.yml` publishes each product
   whose version has no release tag here, after the maintainer approves the
   environment `release`.
4. Add the `versions.json` entry to `next`, so that the next stable shell
   lists it.

### Distribution channels

| Channel     | Obsidian                                             | Zotero                                         |
| ----------- | ---------------------------------------------------- | ---------------------------------------------- |
| Pre-release | [BRAT](https://github.com/TfTHacker/obsidian42-brat) | `update-beta.json` on the `zotero-release` tag |
| Stable      | Community plugin store + BRAT                        | `update.json` on the `zotero-release` tag      |

### A step failed half way

Every step of `pnpm release:publish` finds what an earlier run did, so the
first action is to run the same publish again: re-run the failed job, or run
`release.yml` with `workflow_dispatch` on `stable`.

| Step that failed                      | State                                              | Action                                                                                                                |
| ------------------------------------- | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `verify`, `build`, `pack`             | nothing published                                  | Land the fix, then run the workflow again.                                                                            |
| `store`: other bytes                  | the address of this commit holds another build     | Merge a new commit: its run publishes this version from its own address.                                              |
| `shell`, `check`                      | the bundle is in the package store; nothing pushed | Run again. When the fix changes the bundle, merge it as a new commit.                                                 |
| `commit`: the tag names another tree  | the tag exists in `aidenlx/zotlit`                 | Check that tag by hand. A published version is not made again: release a new version.                                 |
| `push`                                | nothing moved (the push is atomic)                 | Run again. When `beta` or `main` of `aidenlx/zotlit` moved, the next run builds on its new tip.                       |
| `source tag`                          | everything in `aidenlx/zotlit` is done             | Run again; the plan publishes the product until this tag exists.                                                      |
| Companion `release`, `update channel` | `zt-<v>` may exist                                 | Run again. The run reuses the XPI on `zt-<v>`, so the update manifests hash the file users download.                  |
| shell workflow in `aidenlx/zotlit`    | the tag exists there; the release may be a draft   | Re-run that workflow. When the official action stops on the draft it made, delete the draft (not the tag) and re-run. |

A release whose fix needs a new version can leave an orphan `res-<version>`
or a draft in `aidenlx/zotlit`. Delete the orphan release by hand.
