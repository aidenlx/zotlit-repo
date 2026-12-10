# @zotlit/e2e

The Android journey runs on an emulator of the Mac ([Android journey](src/mobile/AGENTS.md)). Start Docker before running a journey. The [Fixture guide](../../docs/fixture.md) owns the vault cases and data.

## Edit a journey

1. Extend the feature’s existing journey in `src/`. Use `registerEndToEndRunHooks()` for the shared Fixture. A file that opens its own vault registers `registerRunVaultGuard` for that vault.
2. From the repo root, run `pnpm e2e --project=desktop src/<area>.e2e.ts`. Add `-t '<test name>'` to iterate. Use `--project=paired` for Zotero interaction. Each paired area file sets up its own Zotero session, so it runs alone.
3. Read the evidence directory printed by the launcher. For a run started by another tool, give it a dedicated `ZOTLIT_E2E_RESULTS` directory. Concurrent runs can move the `latest` link. When a case fails, run it at most 3 times without a code change (`--repeat=3` does this in one start), then decide from the evidence of a failed run.
4. Rerun the complete changed file after the focused case passes.

### Inspect a held run

To find selectors, read state, or see why a case fails, hold the run and inspect the guest's own Obsidian and Zotero:

1. Start the focused run in the background with `ZOTLIT_E2E_HOLD=1` and a dedicated `ZOTLIT_E2E_RESULTS` directory. To explore before you write steps, select a case that reaches the workflow. The first case of a file holds right after its start-up.
2. Wait for `held.json` in that directory. It names the container and the targets to probe.
3. Probe with `docker exec <container> <command>`. The guest runs the repo scripts as the host does: `/obsidian-debug` and `/zotero-rdp-debug` give the commands. For the whole display, use `scrot`; for OS input, `xdotool`; for windows, `xwininfo`. Add `--user root` for root, or `-it` with `bash` for a shell. Write output to `/results/<name>`, the evidence directory. Read a file from the live worktree at `/source/<path>`.
4. Delete `held.json` to go on. The run holds again after each later case and then ends as usual.

`pnpm e2e --help` has the hold contract. To try a code edit, start a new run: the guest builds from the files of its start.

To enforce a hardware-sensitive limit, run the optional `pnpm e2e:performance` alone on the [reference MacBook](../../docs/adr/0116-e2e-timing-limits-use-a-reference-machine.md#reference-baseline).

### Walk a workflow

`mise run walk start` starts Obsidian with the Fixture vault in a Run Container and opens a walk session. `drop` removes the line and the screenshot of the last step after an exploring action; the app keeps the effect of that step, and the video still shows it with no caption, so a journey of the kept lines can start from another state than the walk had.

Every text that `fill` or `type` enters is in the step line, the caption, `steps.json`, the screenshots and the video. For an API key, a password or a sign-in code, put it in an environment variable named `WALK_SECRET_<NAME>` and use `fill <loc> --secret WALK_SECRET_<NAME>` or `type --secret WALK_SECRET_<NAME>`. Other places that show the value, such as a heading that repeats a search or an account name, stay visible.

`mise run walk report <pull request> [<session folder>]` uploads the steps, the screenshots, the `shot` images and the recording to the public R2 bucket `zotlit-pr-evidence` and posts them as a comment. Each file gets a key with a random part and the hash of its bytes: the bucket lists no keys, so only a reader of the comment finds the files.

The machine that reports needs a Cloudflare login of the `cf` CLI of `@zotlit/docs` (`pnpm --filter @zotlit/docs exec cf`), `gh`, and the network for the store of Tokenizer Builds. The report reads only the session folder and the git objects of the head, so any checkout of the repository can report the folder of a walk from another machine: copy the session folder `.scratch/walk/<time>/` there and run `mise run walk report <pull request> <that folder>`. An agent session whose permissions refuse the upload stops and reports this, with the path of the session folder.

In a new journey, import `* as walk from "./walk/walk.ts"`, paste the step lines, and write each assertion with `obRunUntil`. A walk asserts nothing itself: a broken feature passes every step, and the assertion proves the behaviour. Locate by role and name; use `sel` with a `data-*` hook when a control has no name. An accessible name has a space between the texts of its child elements; when a name differs only in spaces, `Missing:` names the element that has it.

## Page callbacks

Use `obRun` from [obsidian-cli.ts](src/obsidian-cli.ts) for page code.

Read a saved note from disk when testing its contents. Wait for indexing when the next action depends on the index.

Use the [page helpers](src/page-helpers.ts) for gestures. `page.activateLeafWindow(leaf)` represents the user switching windows. An Obsidian `Menu` binds its keys a timer after it shows, so await `page.menuReady()` between seeing a menu and pressing one of its items. Read the active document when locating a modal. In a host run, attach the Electron debugger before sending debugger input. In the Run Container, herbstluftwm gives each new window the focus except Zotero's, so a journey works in Obsidian with Zotero in the background. Use `page.reader` for the Reader and `page.scratch` for state shared by callbacks. For embedded Query Views, use [note-query-view.ts](src/note-query-view.ts). For startup-order bugs, use [reloadWindow](src/window-reload.ts) to reload the whole vault window.

## Run Container

- **Image changes.** Refresh the Node base digest and Debian snapshot together in [the Dockerfile](container/Dockerfile). When changing an app version, update its archive checksums for both architectures. Verify the full desktop and paired projects.
- **Permissions.** The launcher keeps a pnpm store volume per UID and a `zotlit-e2e-worktree-*` volume per worktree for `node_modules` and the Turbo cache; reset a worktree's volume with `docker volume rm`. On a Linux engine with user namespace remapping, apply bind-mount permissions to the mapped identity.
- **Parallel runs.** Use one full suite at a time on the reference Mac’s 8 GiB Docker VM. For the measured 10 GiB overlap and the single-container cap comparison, see the [sizing trials](https://github.com/aidenlx/zotlit-repo/issues/197#issuecomment-7081075509). The cgroup peak in `memory-peak.bytes` includes filesystem cache.
- **Fixture plugins.** The suite uses development builds for commands such as `zotlit:library-scope`. Install the Resource Pack with `installWithoutEnabling` so ZotLit can read its entries while the Pack stays disabled.

## Docs walks

For a lesson walkthrough, capture, recording, or recut, use the [docs-walk guide](src/docs-walks/AGENTS.md).

## Host measurements

Enable Obsidian’s CLI on the host. The Paint Check, Memory Gate and leases are in [desktop-slot.ts](../scripts/lib/desktop-slot.ts), [desktop-paint.ts](../scripts/lib/desktop-paint.ts) and [memory-gate.ts](../scripts/scripts/memory-gate.ts).

- **Query planner.** Run `pnpm --filter @zotlit/e2e measure:query` before release and after planner changes. Keep the vault window visible. Read the invocation in [query-measure.ts](src/query-measure.ts) and its report under `.scratch/query-measure/`.
