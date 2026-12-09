---
name: verify-zotlit-plugin
description: Drive the ZotLit Obsidian plugin in a disposable Run Container the way a user does, prove a feature's behaviour, and post the evidence on a pull request. Use to verify a plugin change in the real app, to walk a workflow blind as a verifier, or to record the step lines of a new journey.
---

# Verify the ZotLit plugin

The tool is the walk of `@zotlit/e2e`. Its owner guide is the "Walk a workflow" section of `packages/e2e/AGENTS.md`; `mise run walk help` prints every command. Run all commands from the root of the worktree under test.

## Launch

1. Start Docker. Run `mise run walk start`. It copies the worktree, including uncommitted edits, into a new Run Container, builds the plugin there, starts Obsidian on the Fixture vault, and opens a walk session.
2. Ready means the line `Walk session ready on vault <id>. Evidence: <folder>`. A start takes about one minute when the Run Container image is built; the first build of a new image adds a few minutes.
3. A code change needs a new session: `mise run walk stop`, then `mise run walk start`.
4. A start that prints `Report this as blocked by the Disk Gate` (exit 75) did not run: the Run Container needs 15 GB of free disk. Free disk space or wait, then start again. Report it as blocked, not as a failure.

## Doctor

Run these before you drive, and whenever a result looks wrong:

- `mise run walk ping` prints `walk session of vault <id>`, the same id as the ready line.
- `mise run walk eval 'app.vault.getName()'` prints `e2e-fixture-vault-worktree`.
- `mise run walk eval 'app.plugins.plugins.zotlit?.manifest.version ?? null'` prints a version, not `null`.

If `ping` says "No walk session", no session of this worktree is open. Run one walk at a time, and stop it before you run `pnpm e2e`.

## Drive

**Before a walk that signs in or enters a key.** Every text that `fill` or `type` enters goes into the step line, the caption, `steps.json`, the screenshots and the video, and `report` makes them public. Put the value in an environment variable named `WALK_SECRET_<NAME>` and type it with `fill <loc> --secret WALK_SECRET_<NAME>` or `type --secret WALK_SECRET_<NAME>`: the evidence names only the variable, and the focused element shows dots until a reload (in a note, the whole editor). `pnpm e2e` passes `WALK_SECRET_*` variables to the journey, so the line replays. A notice or an account label that shows the value stays visible, so check the screenshots before you post.


- **See.** `mise run walk look '<css of a container>'` lists the visible named controls, headings, dialogs, menus and notices as `role "name" <element> in <view>`; a control with no role shows its tag in place of the role. Scope it to the view, for example `.workspace-leaf-content[data-type=zotlit-library]` or `.modal-container`. `mise run walk shot <name>` saves a screenshot; read the PNG.
- **Act.** `click`, `dblclick`, `rightclick`, `hover`, `fill <loc> <text>`, `type <text>`, `press <key>` (`Enter`, `Escape`, `Ctrl+p`), `command <id>`, `open <vault path>`, `reload`. Wait with `sees <loc>` or `gone <loc>`.
- **Locate** with JSON: `'{"role":"button","name":"Write literature note"}'`. Prefer role and name from `look`: every verb searches what `look` lists, and `"any": true` searches every element. When a control has no name, use `sel` with its `data-*` hook from `look`, or `textIncludes`, which takes the innermost element that holds the text. A name has a space between the texts of its child elements; when a name differs only in spaces, `Missing:` names the element that has it.
- **Set up** state that is not part of the user path with `eval` (an expression; wrap statements in an async IIFE). Change ZotLit settings as `.agents/skills/obsidian-debug/gotchas.md` ("Driving state") shows.
- Each successful action prints one journey line and a screenshot path. `drop` removes the line and screenshot of the last step after an exploring action. The app keeps that step's effect, and the video still shows it with no caption: a journey of the kept lines can start from another state, so `reload` or set the state again when the dropped step changed it. A failed action prints `Missing:`, `Not visible:` or `Covered:` and records nothing.

The feature map in [features/README.md](features/README.md) has the recipe of each feature.

## Helpers

- `mise run walk help` prints every walk command with its arguments.
- `mise run walk steps` prints the step lines recorded so far.
- `mise run walk drop` removes the last recorded step.
- `mise run walk report <pull request> [<session folder>]` posts the evidence of the last session, or of the given one. `--dry-run` writes `report.md` in the session folder and posts nothing.

## Evidence

- Capture the action and the state after it. Each step's screenshot is automatic; add `shot` for a state you assert.
- Prove side effects with a second, read-only view: read the note file, the setting, or the editor text with `eval` after the user action.
- Drive the user path. Use `eval` only for setup and for reading proof, never to do the step under test.
- `mise run walk stop` leaves in `.scratch/walk/<time>/walk/`: `steps.ts`, `steps.json` (with the commit and a hash of the files that the Run Container copied), `steps/`, `shots/`, `steps.srt`, `recording.mkv`, `walk.mp4` (the whole display with each step named) and `walk.gif`.
- `mise run walk report <pull request>` uploads the steps, screenshots, `shot` images and recording to a public bucket that keeps them 180 days, and posts them as a comment on the pull request. It posts only a walk whose copied files are those of the pull request's head; when it refuses, walk that commit again and leave the worktree unchanged until `start` is done.
- The walk asserts nothing. A broken feature passes every step, so the proof is the read-only check above, or the journey assertion below.
- For a journey, paste the step lines into it and write each pass condition as an `obRunUntil` assertion. Then prove that the assertion fails when the change is reverted.

## Cleanup

- `mise run walk stop` ends the session and lets the Run Container exit; Docker removes it. The evidence stays in `.scratch/walk/<time>/`.
- Stop only the session you started. If the walk process died, read `.scratch/walk/current.json`, run `docker rm -f <its container>`, and delete that file.
- After a failed attempt, run `mise run walk stop` before the next `start`.
