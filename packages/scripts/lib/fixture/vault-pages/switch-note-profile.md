---
title: Switch literature note profile
---
# Switch literature note profile

This page checks what the dialog of **ZotLit: Switch literature note profile**
offers for the Imported Notes of a Literature Note, and where the switch moves a
note that is in a subfolder. Run it in a fresh Fixture Vault with the
`configured` Vault Case.

For each row, open the note, run the command, and select **Books**. Read the
dialog, then select **Cancel**. Nothing changes in the vault.

| Note | Expected dialog |
| --- | --- |
| `literatures/AAAAAAAA.md`, which has one Imported Note. | Two unchecked checkboxes: **Move to books/** and **Also switch 1 imported note**. |
| `literatures/CCCC3333.md`, which has no Imported Note. | One unchecked checkbox, **Move to books/**. No text mentions imported notes. |
| A new note `literatures/missing-item.md` with the property `zotero-key: MSSNGXY2`, a key that no Zotero item has. Delete the note after the check. | One unchecked checkbox, **Move to books/**. The text says "Imported notes could not be checked. Only this literature note will switch." |

To check that the switch itself leaves out notes the dialog did not offer, run
the command on `literatures/CCCC3333.md` again, select **Books**, and
select **Switch to “Books”** with **Move to books/** unchecked.

Expected: the note stays in `literatures/` and its `zotlit-profile` property
reads `Books (V1StGXR8Z5jd)`. No note in `zotero_notes/` changes.

## Move a note that is in a subfolder

Use another fresh Fixture Vault with the `configured` Vault Case: the switch
above leaves one more note under **Books**. In this section, the profile gives its
two folders in another letter case than the vault.

1. In `templates/zotlit-profile.books.md`, change `folder: books` to
   `folder: Books`, and add the line `importFolder: Imports` below it.
2. Create the folders `books/2024` and `imports/2024`.
3. Move `books/books-duplicateWithin2020.md` to `books/2024`, and
   `zotero_notes/NNNNAAAA.md` to `imports/2024`.
4. Give `NNNNAAAA.md` the property `zotlit-profile` with the value
   `Books (V1StGXR8Z5jd)`.

Each case keeps the subfolder `2024`. The command is not there for an Imported
Note, so the last case moves it.

| Action | Expected path |
| --- | --- |
| Open `books-duplicateWithin2020.md` and run the command. Select **Default**, check **Move to literatures/2024/**, and switch. | `literatures/2024/books-duplicateWithin2020.md` |
| Switch the note back to **Books**, with the move. | `books/2024/books-duplicateWithin2020.md` |
| In **Settings → ZotLit → Literature note profiles**, select **More actions → Delete profile** for **Books**. Keep **Default** for its notes, check **Move files to literatures/, zotero_notes/**, and select **Delete profile and switch 2 notes**. | `literatures/2024/books-duplicateWithin2020.md` and `zotero_notes/2024/NNNNAAAA.md` |
