# @zotlit/e2e

The Android journey runs on an emulator of the Mac ([Android journey](src/mobile/AGENTS.md)). To test the ZotLit Reader with real iOS touches, use the [iOS Reader journeys](src/ios-reader/AGENTS.md). The [Fixture guide](../../docs/fixture.md) owns the vault cases and data.

## Edit a journey

1. Run `pnpm e2e --project=desktop src/<area>.e2e.ts`. Use `--project=paired` for Zotero interaction. Each paired area file sets up its own Zotero session, so it runs alone. It uses Zotero 11, or Zotero 10 with `ZOTLIT_PAIRED_ZOTERO=10`.
2. Read the evidence directory printed by the launcher. When a case fails, run it at most 3 times without a code change (`--repeat=3` does this in one start), then decide from the evidence of a failed run.
3. Rerun the complete changed file after the focused case passes.

### Inspect a held run

To find selectors, read state, or see why a case fails, hold the run and inspect the guest's own Obsidian and Zotero. `pnpm e2e --help` has the hold contract.

1. Start the focused run in the background with `ZOTLIT_E2E_HOLD=1` and a dedicated `ZOTLIT_E2E_RESULTS` directory. To explore before you write steps, select a case that reaches the workflow. The first case of a file holds right after its start-up.
2. Probe with `docker exec <container> <command>`. The guest runs the repo scripts as the host does: `/obsidian-debug` and `/zotero-rdp-debug` give the commands. For the whole display, use `scrot`; for OS input, `xdotool`; for windows, `xwininfo`. Add `--user root` for root, or `-it` with `bash` for a shell. Write output to `/results/<name>`, the evidence directory. Read a file from the live worktree at `/source/<path>`.

To try a code edit, start a new run: the guest builds from the files of its start.

To enforce the hardware-sensitive limits, run the optional `pnpm e2e:performance`.

### Walk a workflow

`mise run walk help` has the walk commands.

`mise run walk report` publishes the walk as artifacts of the pull request (the Artifacts tab, a public preview of GitHub that each person turns on under Feature preview). To report a walk from another machine, copy its session folder `.scratch/walk/<time>/` here and run `mise run walk report <pull request> <that folder>`.

In a new journey, import `* as walk from "./walk/walk.ts"`, paste the step lines, and write each assertion with `obRunUntil`. A walk asserts nothing itself: a broken feature passes every step, and the assertion proves the behaviour. Locate by role and name; use `sel` with a `data-*` hook when a control has no name. In a paired journey, replace `run.vaultId` and `run.m` of the step lines with `vaultId!` and `m` of [paired-run-fixture.ts](src/paired-run-fixture.ts).

## Page callbacks

Use `obRun` from [obsidian-cli.ts](src/obsidian-cli.ts) for page code.

Use the [page helpers](src/page-helpers.ts) for gestures. `page.activateLeafWindow(leaf)` represents the user switching windows. Use `page.reader` for the Reader and `page.scratch` for state shared by callbacks. For embedded Query Views, use [note-query-view.ts](src/note-query-view.ts). For startup-order bugs, use [reloadWindow](src/window-reload.ts) to reload the whole vault window.

## Docs walks

For a lesson walkthrough, capture, recording, or recut, use the [docs-walk guide](src/docs-walks/AGENTS.md).

## Host measurements

`mise run reader-bench -- --help` measures ZotLit Reader on a phone, an iPad or this Mac.

`pnpm --filter @zotlit/e2e measure:query` measures the query planner in the Obsidian of the host.
