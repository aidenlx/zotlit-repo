# Open a PDF on Android

In Obsidian for Android, the user taps the PDF mark of a paper in the Zotero library. ZotLit asks a signed-out user to sign in, loads the file from ZotLit Cloud, and shows it in the ZotLit Reader.

## Sub-features

- `sign-in-first` shows a notice with "Sign in" when the user is signed out, and opens no tab.
- `open-pdf` shows page 1 of the file that ZotLit Cloud holds.
- `open-second` loads a second paper while the first one loads in its hidden tab.
- `not-in-cloud` tells the user that ZotLit Cloud does not hold the file.
- `keep` downloads, keeps and removes the PDF of a paper from its row menu and from the pane menu (⋮) of its tab, and marks its row: a hollow check for downloaded, a filled one for kept.

## How to get to it (user POV)

- Run "ZotLit: Open Zotero library" and tap the PDF mark in the row of a paper.
- Tap a paper, then "Open PDF" on its card.
- Long-press the row of a paper, or tap ⋮ of its PDF tab, then "Download now", "Keep on this device" or "Remove download".

## Driving it with pnpm e2e:mobile

Preconditions:

- The Android SDK and the `android-36` image are installed, as "Before a run" in `packages/e2e/src/mobile/AGENTS.md` says. The journey starts its own stand-ins of ZotLit Cloud and the Zotero Web API.
- No other session needs the emulator longer than you can wait: `pnpm device-slot status` names its holder.

- **Run.** Run `ZOTLIT_DESKTOP_WAIT=60m ZOTLIT_E2E_RESULTS="$PWD/.scratch/open-pdf-on-android" pnpm --filter @zotlit/e2e mobile src/mobile/open-attachment.mobile.ts`. It builds the plugin of the worktree, waits for the emulator, and drives Obsidian there. The journey takes about two minutes after the wait.
- **Proof.** The evidence folder holds `results.json` with `"success": true` and `"numPassedTests": 1`. Read the screenshots too: `open-attachment-signed-out.png` shows the notice, `open-attachment-page-1.png` the page, and `open-attachment-not-in-cloud.png` the message for the missing file. `open-attachment-keep-row-menu-cloud.png`, `open-attachment-keep-row-menu-downloaded.png` and `open-attachment-keep-pane-menu.png` show the menus, and `open-attachment-keep-list-marks.png` the two marks side by side.
- **Versions.** `android.json` holds the versions of Android, the WebView and Obsidian. Report them with the result.
- **Evidence.** `mise run walk report` takes only a walk. In the evidence folder, write a `report.md` with the counts, the versions and an image link such as `![page 1](./open-attachment-page-1.png)` for each screenshot. Run there `gh pr-artifact publish <pull request> report.md --repo aidenlx/zotlit-repo --name 'Android evidence' --attach ./open-attachment-page-1.png`, with one `--attach` for each screenshot, and link the artifact on the pull request. The artifact is public, as the repository is.

## Gotchas

- Exit 75 means that the run got no emulator in time. Report it as blocked, not as a failure.
- `open-attachment-page-1.png` can still show the loading card: page 1 shows before the whole file is there.
- The journey signs in with a code. The sign-in page itself is part of `account.mobile.ts`, which needs the servers of ZotLit Cloud.
- A change that no journey reaches needs a hold of the emulator: `/obsidian-debug-mobile`.
