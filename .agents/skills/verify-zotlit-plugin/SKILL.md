---
name: verify-zotlit-plugin
description: Drive the ZotLit Obsidian plugin the way a user does, on desktop, beside a running Zotero or on Android, prove a feature's behaviour, and post the evidence on a pull request. Use to verify a plugin change in the real app, to walk a workflow blind as a verifier, or to record the step lines of a new journey.
---

# Verify the ZotLit plugin

The tool is the walk of `@zotlit/e2e`. Its owner guide is the "Walk a workflow" section of `packages/e2e/AGENTS.md`; `mise run walk help` prints every command. Run all commands from the root of the worktree under test.

## Choose the surface

Verify on each surface that the change reaches. A pass on one surface is no evidence for another.

| The change reaches | Surface | Start |
| --- | --- | --- |
| Obsidian on desktop | Walk | `mise run walk start` |
| What ZotLit saves to a running Zotero, or shows after a change in Zotero: annotations, tags, edit permission, live updates, the Zotero reader, the Companion | Paired walk | `mise run walk start --paired` |
| Obsidian on Android: touch, the phone layout, the WebView, the online library | Android walk, or an Android journey | `mise run walk start --android`; [Open a PDF on Android](features/open-pdf-on-android.md) shows the walk and the journey |
| iOS, a real phone, or an Android state that no journey reaches | A hold of the device | `/obsidian-debug-mobile` |
| The account website | A journey of ZotLit Cloud | `verify-zotlit-cloud` in ZotLit Cloud |

To see why an existing journey fails, hold that journey: "Inspect a held run" in `packages/e2e/AGENTS.md`.

The sections below are for the walk and the paired walk.

## Launch

1. Start Docker. Run `mise run walk start`, or `mise run walk start --paired`. It copies the worktree, including uncommitted edits, into a new Run Container, builds the plugin there, starts Obsidian on the Fixture vault, and opens a walk session. A paired walk also starts Zotero on the same library, gives ZotLit the permission to edit, and prints the `Paired Zotero:` command.
2. On Android, run `mise run walk start --android`. It runs on this Mac. It builds the plugins, takes the Emulator Slot, boots the emulator from its Ready Snapshot, installs the plugins, and opens a walk session signed in to the local stand-in of ZotLit Cloud with a small online library. `--paired` with `--android` fails with a clear message.
3. Ready means the line `Walk session ready on vault <id>. Evidence: <folder>`. On Android the vault id is `ZotLit E2E`. A start takes about one minute when the Run Container image is built; the first build of a new image adds a few minutes. When other runs use the Mac, start waits; its log shows `Memory Gate: waiting`.
4. A code change needs a new session: `mise run walk stop`, then the same `start` command again.
5. A start that prints `Report this as blocked by the Disk Gate` (exit 75) did not run: the Run Container needs 15 GB of free disk. Free disk space or wait, then start again. Report it as blocked, not as a failure. An Android start that gets no Emulator Slot before its deadline also exits 75; report it as blocked.

## Doctor

Run these before you drive, and whenever a result looks wrong:

- `mise run walk ping` prints `walk session of vault <id>`, the same id as the ready line.
- `mise run walk eval 'app.vault.getName()'` prints `e2e-fixture-vault-worktree`, or `e2e-paired-vault-worktree` in a paired walk. On Android it prints `ZotLit E2E`.
- `mise run walk eval 'app.plugins.plugins.zotlit?.manifest.version ?? null'` prints a version, not `null`.
- In a paired walk, the `Paired Zotero:` command with `'Zotero.version'` prints a version.

If `ping` says "No walk session", no session of this worktree is open. Run one walk at a time, and stop it before you run `pnpm e2e`.

## Drive

**Before a walk that signs in or enters a key.** `report` makes the evidence public: type the value with `--secret` (`mise run walk help`). A notice or an account label that shows the value stays visible, so check the screenshots before you post.

- **See.** Scope `look` to the view, for example `.workspace-leaf-content[data-type=zotlit-library]` or `.modal-container`. Read each `shot` PNG. On Android the screenshot is the whole phone screen.
- **Locate** by role and name from `look`. When a control has no name, use `sel` with its `data-*` hook from `look`, or `textIncludes`. A name has a space between the texts of its child elements; when a name differs only in spaces, `Missing:` names the element that has it.
- **On Android** `click` is a real tap and `rightclick` is a long press. `hover` and `dblclick` fail with a clear message. The other verbs and evidence match desktop.
- **Set up** state that is not part of the user path with `eval`. Change ZotLit settings as `.agents/skills/obsidian-debug/gotchas.md` ("Driving state") shows.
- After `drop`, the app keeps that step's effect: a journey of the kept lines can start from another state, so `reload` or set the state again when the dropped step changed it.

The feature map in [features/README.md](features/README.md) has the recipe of each feature.

## Evidence

- Capture the action and the state after it. Each step's screenshot is automatic; add `shot` for a state you assert.
- Prove side effects with a second, read-only view: read the note file, the setting, or the editor text with `eval` after the user action.
- In a paired walk, prove the result in the app that did not make the change: read Zotero with the `Paired Zotero:` command after an action in Obsidian, and wait with `sees` in Obsidian after a change in Zotero. Put each command and its output in the pull request, because the report holds no value of Zotero.
- Drive the user path. Use `eval` only for setup and for reading proof, never to do the step under test.
- Post the evidence with `mise run walk report <pull request>`. When it refuses a walk whose copied files are not those of the pull request's head, walk that commit again and leave the worktree unchanged until `start` is done.
- The walk asserts nothing. A broken feature passes every step, so the proof is the read-only check above, or the journey assertion below.
- For a journey, paste the step lines into it and write each pass condition as an `obRunUntil` assertion. Then prove that the assertion fails when the change is reverted.

## Cleanup

- `mise run walk stop` ends the session and lets the Run Container exit; Docker removes it. On Android it stops the recording, writes `walk.mp4`, ends the emulator and gives the Emulator Slot back. The evidence stays in `.scratch/walk/<time>/`. `pnpm device-slot status` shows the emulator Free.
- Stop only the session you started. If the walk process died, read `.scratch/walk/current.json`, run `docker rm -f <its container>`, and delete that file.
- After a failed attempt, run `mise run walk stop` before the next `start`. A failed step does not end the session; `stop` still cleans up.
