---
title: Note path collisions
---
# Note path collisions

This page checks what ZotLit does when a new note's path is already taken.
ZotLit looks for the path in Obsidian's vault cache before it creates the
note, in the folder that the vault holds in any letter case. A file whose name
differs only in case does not count as a taken name, so the note gets no
suffix. The create then compares the names without letter case and refuses the
path. This is the same on macOS, Windows and Linux.

Run each case in a fresh Fixture Vault (`pnpm fixture open --purge`) with
the Scope Case `all`. Delete the notes a case creates before the next case.

## Import skips an existing note

1. Run **Import all child and standalone notes**.
2. In the confirmation modal, find the row for "Standalone personal note".
   Copy the path it shows, such as
   `zotero_notes/Standalone personal note_aB3dE9.md`.
3. Keep the modal open. Outside Obsidian (in Finder, Explorer or a
   terminal), create a file at exactly that path in the vault folder, with
   the text `Mine`. For example:
   `printf Mine > "zotero_notes/Standalone personal note_aB3dE9.md"`.
4. Wait until the file shows in the file explorer behind the modal. Then
   select **Import notes**.

Expected: the summary counts that note as skipped. The note you created
still holds only `Mine`. No second file for "Standalone personal note"
appears in `zotero_notes/`.

## Import beside a note that differs only in case

Do the steps above, but in step 3 change the case of one letter of the
file name, for example `zotero_notes/standalone personal note_aB3dE9.md`.

Expected: the summary counts that note as skipped. The note you created
still holds only `Mine`. No second file for "Standalone personal note"
appears in `zotero_notes/`.

## New Literature Note takes a suffix

1. Create a plain note `literatures/sharedReadingAlpha2023.md` with the
   text `Mine`. It has no `zotero-key` property, so it is not a Literature
   Note.
2. Run **Open literature note quick switcher**, search for "Alpha of the
   shared reading group", select it, and choose the **Default** profile.

Expected: ZotLit creates `literatures/sharedReadingAlpha2023_XXXXXX.md`,
where `XXXXXX` is six random letters and digits, and opens it. The plain
note still holds only `Mine`.

## New Literature Note in a folder that the profile gives in another letter case

1. In `templates/zotlit-profile.books.md`, change `folder: books` to
   `folder: Books`. The vault holds the folder as `books`.
2. Create a plain note `books/books-sharedReadingAlpha2023.md` with the text
   `Mine`.
3. Run **Open literature note quick switcher**, search for "Alpha of the
   shared reading group", select it, and choose the **Books** profile.

Expected: the profile list shows the path
`books/books-sharedReadingAlpha2023_XXXXXX.md`, where `XXXXXX` is six random
letters and digits. ZotLit creates the note at that path and opens it. The
plain note still holds only `Mine`, and no folder `Books` appears.

## New Literature Note beside a note that differs only in case

Do the steps of "New Literature Note takes a suffix", but in step 1 name the
plain note `literatures/SharedReadingAlpha2023.md`.

Expected: the create fails with a notice that
`literatures/SharedReadingAlpha2023.md` already exists, and no new note
appears. The plain note still holds only `Mine`.

## New Profile takes a second name

1. Outside Obsidian, create `templates/zotlit-profile.fieldwork.md` with the
   text `Mine`.
2. In **Settings → ZotLit → Literature note profiles**, select **Add
   profile**, enter the name `Fieldwork`, and create it.

Expected: ZotLit writes the new Profile to
`templates/zotlit-profile.fieldwork-<id>.md`, where `<id>` is the Profile's
12-character ID. Your file still holds only `Mine`.

## New Profile beside a file that differs only in case

1. Outside Obsidian, create `templates/zotlit-profile.Fieldwork.md` with
   the text `Mine`.
2. In the debugger, set a breakpoint on `await draft.create()` in
   `profile-destination-modal.ts`.
3. In **Settings → ZotLit → Literature note profiles**, select **Add
   profile**, enter `Fieldwork`, and create it.
4. At the breakpoint, record `draft.profile.document`. Resume execution
   and compare the new file name in `templates` with the name you recorded.

Expected: the draft and the new file have the same name,
`zotlit-profile.fieldwork-<id>.md`, including the same 12-character Profile
ID. Your original file still holds only `Mine`.

## Profile import keeps a partial that appeared during the import

1. Run **Import profile…** and choose
   `profile-examples/profile-import-partials.md`. The sheet says it unpacks
   `reading-log`.
2. Keep the sheet open. Outside Obsidian, create
   `templates/zotlit-partial.reading-log.md` with the text `Mine`. Wait until
   it shows in the file explorer.
3. Select **Import profile**.

Expected: the import completes. `templates/zotlit-partial.reading-log.md`
still holds only `Mine`.

## Profile import beside a partial that differs only in case

Do the steps above, but in step 2 name the file
`templates/zotlit-partial.Reading-log.md`.

Expected: the import completes, and your file still holds only `Mine`. No
second partial appears beside it.

## Profile import refuses when its file appeared during the import

1. Run **Import profile…** and choose
   `profile-examples/profile-import-partials.md`. The sheet names one
   profile file, `templates/zotlit-profile.shared-partials.md`.
2. Keep the sheet open. Outside Obsidian, create a file at exactly that path
   with the text `Mine`. Wait until it shows in the file explorer.
3. Select **Import profile**.

Expected: the import fails with "The profile files changed while this sheet
was open; reopen the import to review the current files." Your file still
holds only `Mine`.

## Profile import beside a file that differs only in case

Do the steps above, but in step 2 change the case of one letter of the file
name, for example `templates/zotlit-profile.Shared-partials.md`.

Expected: the import fails with "The profile files changed while this sheet
was open; reopen the import to review the current files." Your file still
holds only `Mine`.

## Profile import takes a second name

1. Outside Obsidian, create `templates/zotlit-profile.shared-partials.md` with
   the text `Mine`. Wait until it shows in the file explorer.
2. Run **Import profile…** and choose
   `profile-examples/profile-import-partials.md`.
3. Select **Import profile**.

Expected: the sheet names
`templates/zotlit-profile.shared-partials-ImportPart01.md`, and the import
writes the Profile there. Your file still holds only `Mine`.

## Profile import takes a second name beside a file that differs only in case

Do the steps above, but in step 1 name the file
`templates/zotlit-profile.Shared-partials.md`.

Expected: the same as above.

## Cases this page does not run

- **A previewed Literature Note path taken before the create.** When another
  note lands at the path a creation preview showed, after the preview and
  before the create, the create fails with "File already exists.". Earlier
  builds tried a new suffix. It is a race between the preview and the
  create, which a tester cannot time by hand. A note-feature test covers it
  (`operations.test.ts`, "keeps the preview's random suffix and refuses when
  another file takes that path").
- **Eject the Default beside a file that differs only in case.** With
  `templates/Zotlit-profile.default.md` in place, ZotLit opens that file and
  writes no second one. A service test covers it (`profile/service.test.ts`,
  "opens a Default document held under another case").
- **Save the Default where its document path is taken.** ZotLit refuses the
  save as "document exists". It is reached only when a save from the web
  Template Workbench races a file that lands at the Default's document path,
  which a tester cannot time by hand. Service tests cover it
  (`profile/service.test.ts`, "refuses to save the Default where a folder
  holds its document path").
