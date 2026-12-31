# Open a PDF on Android

In Obsidian for Android, the user taps the PDF mark of a paper in the Zotero library. ZotLit asks a signed-out user to sign in, loads the file from ZotLit Cloud, and shows it in the ZotLit Reader.

## Sub-features

- `sign-in-first` shows a notice with "Sign in" when the user is signed out, and opens no tab.
- `open-pdf` shows page 1 of the file that ZotLit Cloud holds.
- `open-second` loads a second paper while the first one loads in its hidden tab.
- `marks` draws the annotations that Zotero holds, read-only. A tap shows the comment and the tags of a mark, and a sync brings new and changed marks into the open PDF.
- `not-in-cloud` tells the user that ZotLit Cloud does not hold the file.
- `keep` downloads, keeps and removes the PDF of a paper from its row menu and from the pane menu (⋮) of its tab, and marks its row: a hollow check for downloaded, a filled one for kept.

## How to get to it (user POV)

- Run "ZotLit: Open Zotero library" and tap the PDF mark in the row of a paper.
- Tap a paper, then "Open PDF" on its card.
- In the open PDF, tap a mark.
- Long-press the row of a paper, or tap ⋮ of its PDF tab, then "Download full PDF", "Keep on this device" or "Remove from this device".

## Driving it with mise run walk

Preconditions:

- The Android SDK and the `android-37.2` image are installed, as "Before a run" in `packages/e2e/src/mobile/AGENTS.md` says.
- No other session holds the emulator longer than you can wait: `pnpm device-slot status` names its holder.

**Walk (interactive).**

- **Start.** Run `mise run walk start --android`. It builds the plugins, takes the Emulator Slot, boots the emulator, installs the plugins and opens a walk session. The session starts signed in to the local stand-in of ZotLit Cloud with a small online library. Ready is the line `Walk session ready on vault ZotLit E2E. Evidence: <folder>`.
- **Open the library.** Run `mise run walk look` to list the controls, then `mise run walk command zotlit:open-library-view` to open the Library View.
- **Open the paper.** Run `mise run walk click '{"role":"group","name":"Held paper"}'`. It taps the paper row and shows its Reading Card.
- **Open the PDF.** Run `mise run walk click '{"sel":"[data-library-card-action=pdf]"}'`, then `mise run walk sees '{"sel":"[data-type=zotlit-pdf-source]"}'` and `mise run walk gone '{"sel":"[data-zpr-part=source-status]"}'`. The `gone` step waits until the loading card is gone.
- **Proof.** Run `mise run walk shot pdf-view` after the loading card is gone. The session folder holds `steps.ts`, `steps.json`, `steps/*.png`, `shots/*.png`, `steps.srt` and `walk.mp4`. Read each screenshot. `walk.mp4` has the step captions. The text line at the top of the phone screen and the blue cross are Android's pointer-location overlay enabled for the recording, not part of ZotLit.
- **Stop.** Run `mise run walk stop`. It writes `walk.mp4` with captions, ends the emulator and gives the Emulator Slot back.
- **Report.** Run `mise run walk report <pull request>` to publish the session as artifacts of the pull request. Use `--dry-run` to write `report-1.md` and upload nothing.

**Journey (finished run).**

- **Run.** Run `ZOTLIT_DESKTOP_WAIT=60m ZOTLIT_E2E_RESULTS="$PWD/.scratch/open-pdf-on-android" pnpm e2e:mobile src/mobile/open-attachment.mobile.e2e.ts -t "Open an attachment on Android"`. It builds the plugin of the worktree, waits for the emulator, and drives Obsidian there. The journey takes about two minutes after the wait.
- **Proof.** The evidence folder holds `results.json` with `"success": true` and `"numPassedTests": 2`. Read the screenshots too: `open-attachment-signed-out.png` shows the notice, `open-attachment-page-1.png` the page, and `open-attachment-not-in-cloud.png` the message for the missing file. `open-attachment-marks.png` shows the marks, `open-attachment-mark-comment.png` the whole comment in the popup, `open-attachment-marks-synced.png` the marks after a sync, and `open-attachment-mark-bare.png` a selected mark with no popup. `open-attachment-keep-row-menu-cloud.png`, `open-attachment-keep-row-menu-downloaded.png` and `open-attachment-keep-pane-menu.png` show the menus, and `open-attachment-keep-list-marks.png` the two marks side by side.
- **Versions.** `android.json` holds the versions of Android, the WebView and Obsidian. Report them with the result.
- **Evidence.** In the evidence folder, write a `report.md` with the counts, the versions and an image link such as `![page 1](./open-attachment-page-1.png)` for each screenshot. Run there `gh pr-artifact publish <pull request> report.md --repo aidenlx/zotlit-repo --name 'Android evidence' --attach ./open-attachment-page-1.png`, with one `--attach` for each screenshot, and link the artifact on the pull request. The artifact is public, as the repository is.

## Gotchas

- Exit 75 means that the run got no emulator in time. Report it as blocked, not as a failure.
- The journey starts its own stand-ins of ZotLit Cloud and the Zotero Web API.
- `open-attachment-page-1.png` can still show the loading card: page 1 shows before the whole file is there.
- The journey signs in with a code. The sign-in page itself is part of `account.mobile.e2e.ts`, which needs the servers of ZotLit Cloud.
- On Android `hover` and `dblclick` fail with a clear message: a phone has no hover pointer and `rightclick` is a long press.
- When another app is in front, walk verbs fail and name it; during sign-in the in-app browser (Custom Tab) is in front. Run `mise run walk press Back` to return to Obsidian, then continue.
- A change that no walk or journey reaches needs a hold of the emulator: `/obsidian-debug-mobile`.
