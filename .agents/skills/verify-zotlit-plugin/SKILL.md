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
| What ZotLit saves to a running Zotero, or shows after a change in Zotero: annotations, tags, edit permission, live updates, the Zotero reader, the Companion | Paired walk | `mise run walk start --paired` (add `--ask-permission` to start without saved edit permission) |
| Obsidian on Android: touch, the phone layout, the WebView, the online library | Android walk, or an Android journey | `mise run walk start --android`; [Open a PDF on Android](features/open-pdf-on-android.md) shows the walk and the journey |
| iOS, a real phone, or an Android state that no journey reaches | A hold of the device | `/obsidian-debug-mobile` |
| The account website | A journey of ZotLit Cloud | `verify-zotlit-cloud` in ZotLit Cloud |

To see why an existing journey fails, hold that journey: "Inspect a held run" in `packages/e2e/AGENTS.md`.

The sections below are for the walk, the paired walk and the Android walk.

## Launch

1. Start Docker. Run `mise run walk start` for Obsidian on the Fixture vault, `mise run walk start --paired` to also start Zotero on the same library, or `mise run walk start --paired --ask-permission` to start with no saved edit permission. A paired walk prints the `Paired Zotero:` command. With `--ask-permission`, an edit first shows a notice whose `Allow editing` action opens Zotero's permission window.
2. On Android, run `mise run walk start --android`. It runs on this Mac, builds the plugins, takes the Emulator Slot, boots the emulator with the plugins installed, and starts signed in to the local stand-in of ZotLit Cloud with a small online library.
3. Ready means the line `Walk session ready on vault <id>. Evidence: <folder>`. When other runs use the Mac, start waits; its log shows `Memory Gate: waiting`. A code change needs `mise run walk stop`, then the same start command.
4. A start that gets no slot before its deadline exits 75 (the Disk Gate needs 15 GB free; an Android start needs the Emulator Slot). Report it as blocked, not a failure.

## Doctor

Run these before you drive, and whenever a result looks wrong:

- `mise run walk ping` prints `walk session of vault <id>`, the same id as the ready line.
- `mise run walk eval 'app.vault.getName()'` prints `e2e-fixture-vault-worktree`, or `e2e-paired-vault-worktree` in a paired walk. On Android it prints `ZotLit E2E`.
- `mise run walk eval 'app.plugins.plugins.zotlit?.manifest.version ?? null'` prints a version, not `null`.
- In a paired walk, the `Paired Zotero:` command with `'Zotero.version'` prints a version.

If `ping` says "No walk session", no session of this worktree is open. Run one walk at a time, and stop it before you run `pnpm e2e`.

## Drive

**Before a walk that signs in or enters a key.** `report` makes the evidence public: type the value with `--secret` (`mise run walk help`). A notice or an account label that shows the value stays visible, so check the screenshots before you post.

- **See.** Scope `look` to the view, for example `.workspace-leaf-content[data-type=zotlit-library]` or `.modal-container`. Read each `shot` PNG. In a paired walk, `look` and `shot` under `walk zotero` show Zotero's windows, dialogs and reader frames. On Android the screenshot is the whole phone screen.
- **Locate** by role and name from `look`. When a control has no name, use `sel` with its `data-*` hook from `look`, or `textIncludes`. A name has a space between the texts of its child elements; when a name differs only in spaces, `Missing:` names the element that has it. In Zotero a XUL button is named by its label.
- **On Android** `click` is a real tap and `rightclick` is a long press. `hover` and `dblclick` fail with a clear message. The other verbs and evidence match desktop.
- **Drive Zotero.** In a paired walk, `mise run walk zotero ...` acts in Zotero's own windows with real X11 input; `mise run walk help` lists its verbs. Its screenshots come from the display, so an open menu is in the picture; `zotero type` refuses a password field and has no `--secret`.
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

- `mise run walk stop` ends the session and lets the Run Container exit; Docker removes it. On Android it stops the recording, writes `walk.mp4`, ends the emulator and gives the Emulator Slot back. `pnpm device-slot status` shows the emulator Free.
- Stop only your session. If the walk process died, read `.scratch/walk/current.json`, run `docker rm -f <its container>`, and delete that file.
- After a failed attempt, run `mise run walk stop` before the next `start`. A failed step does not end the session; `stop` still cleans up.
