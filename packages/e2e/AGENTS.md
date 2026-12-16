# @zotlit/e2e

The Android journey runs on an emulator of the Mac ([Android journey](src/mobile/AGENTS.md)). Start Docker before running a journey. The [Fixture guide](../../docs/fixture.md) owns the vault cases and data.

## Edit a journey

1. Run `pnpm e2e --project=desktop src/<area>.e2e.ts`. Use `--project=paired` for Zotero interaction. Each paired area file sets up its own Zotero session, so it runs alone.
2. Read the evidence directory printed by the launcher. For a run started by another tool, give it a dedicated `ZOTLIT_E2E_RESULTS` directory. Concurrent runs can move the `latest` link. When a case fails, run it at most 3 times without a code change (`--repeat=3` does this in one start), then decide from the evidence of a failed run.
3. Rerun the complete changed file after the focused case passes.

### Inspect a held run

To find selectors, read state, or see why a case fails, hold the run and inspect the guest's own Obsidian and Zotero. `pnpm e2e --help` has the hold contract.

1. Start the focused run in the background with `ZOTLIT_E2E_HOLD=1` and a dedicated `ZOTLIT_E2E_RESULTS` directory. To explore before you write steps, select a case that reaches the workflow. The first case of a file holds right after its start-up.
2. Probe with `docker exec <container> <command>`. The guest runs the repo scripts as the host does: `/obsidian-debug` and `/zotero-rdp-debug` give the commands. For the whole display, use `scrot`; for OS input, `xdotool`; for windows, `xwininfo`. Add `--user root` for root, or `-it` with `bash` for a shell. Write output to `/results/<name>`, the evidence directory. Read a file from the live worktree at `/source/<path>`.

To try a code edit, start a new run: the guest builds from the files of its start.

To enforce the hardware-sensitive limits, run the optional `pnpm e2e:performance` with builds and other heavy work stopped.

### Walk a workflow

`mise run walk help` has the walk commands. After a `drop`, the app keeps the effect of the dropped step, so a journey of the kept lines can start from another state than the walk had.

Every text that `fill` or `type` enters is in the step line, the caption, `steps.json`, the screenshots and the video. For an API key, a password or a sign-in code, put it in an environment variable named `WALK_SECRET_<NAME>` and use `fill <loc> --secret WALK_SECRET_<NAME>` or `type --secret WALK_SECRET_<NAME>`. Other places that show the value, such as a heading that repeats a search or an account name, stay visible.

`mise run walk report` publishes the walk as artifacts of the pull request (the Artifacts tab, a public preview of GitHub that each person turns on under Feature preview). This repository is public, so the recording and the screenshots are too. GitHub takes 50 attachments for each publish, so a long walk gets more than one artifact. A second report of the same session adds a version to the same artifacts. It needs `gh`, signed in with write access, and its extension: `gh extension install github/gh-pr-artifact`.

The report reads only the session folder and the git objects of the head, so any checkout of the repository can report the folder of a walk from another machine: copy the session folder `.scratch/walk/<time>/` there and run `mise run walk report <pull request> <that folder>`. An agent session whose permissions refuse the upload stops and reports this, with the path of the session folder.

In a new journey, import `* as walk from "./walk/walk.ts"`, paste the step lines, and write each assertion with `obRunUntil`. A walk asserts nothing itself: a broken feature passes every step, and the assertion proves the behaviour. Locate by role and name; use `sel` with a `data-*` hook when a control has no name. In a paired journey, replace `run.vaultId` and `run.m` of the step lines with `vaultId!` and `m` of [paired-run-fixture.ts](src/paired-run-fixture.ts).

## Page callbacks

Use `obRun` from [obsidian-cli.ts](src/obsidian-cli.ts) for page code.

Read a saved note from disk when testing its contents. Wait for indexing when the next action depends on the index.

Use the [page helpers](src/page-helpers.ts) for gestures. `page.activateLeafWindow(leaf)` represents the user switching windows. In a host run, attach the Electron debugger before sending debugger input. In the Run Container, herbstluftwm gives each new window the focus except Zotero's, so a journey works in Obsidian with Zotero in the background. Use `page.reader` for the Reader and `page.scratch` for state shared by callbacks. For embedded Query Views, use [note-query-view.ts](src/note-query-view.ts). For startup-order bugs, use [reloadWindow](src/window-reload.ts) to reload the whole vault window.

## Run Container

- **Image changes.** Refresh the Node base digest and Debian snapshot together in [the Dockerfile](container/Dockerfile). When changing an app version, update its archive checksums for both architectures. Verify the full desktop and paired projects.
- **Permissions.** Reset a worktree's volume with `docker volume rm`. On a Linux engine with user namespace remapping, apply bind-mount permissions to the mapped identity.
- **Parallel runs.** Use one full suite at a time on the reference Mac’s 8 GiB Docker VM. Each Run Container uses at most 4 CPUs (`RUN_CONTAINER_CPUS`), or fewer when the Docker VM has fewer; a performance run has no CPU limit. For the measured 10 GiB overlap and the single-container cap comparison, see the [sizing trials](https://github.com/aidenlx/zotlit-repo/issues/197#issuecomment-7081075509). The cgroup peak in `memory-peak.bytes` includes filesystem cache.
- **Fixture plugins.** The suite uses development builds for commands such as `zotlit:library-scope`. Install the Resource Pack with `installWithoutEnabling` so ZotLit can read its entries while the Pack stays disabled.

## Docs walks

For a lesson walkthrough, capture, recording, or recut, use the [docs-walk guide](src/docs-walks/AGENTS.md).

## Host measurements

Enable Obsidian’s CLI on the host.

- **Query planner.** Run `pnpm --filter @zotlit/e2e measure:query` before release and after planner changes.
