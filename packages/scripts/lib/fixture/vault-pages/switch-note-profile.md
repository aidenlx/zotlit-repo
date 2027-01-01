---
title: Switch literature note profile
---
# Switch literature note profile

This page checks what the dialog of **ZotLit: Switch literature note profile**
offers for the Imported Notes of a Literature Note. Run it in a fresh Fixture
Vault with the `configured` Vault Case.

For each row, open the note, run the command, and select **Books**. Read the
dialog, then select **Cancel**. Nothing changes in the vault.

| Note | Expected dialog |
| --- | --- |
| `literatures/personalAlpha2024.md`, which has one Imported Note. | Two unchecked checkboxes: **Move to books/** and **Also switch 1 imported note**. |
| `literatures/duplicateWithin2020.md`, which has no Imported Note. | One unchecked checkbox, **Move to books/**. No text mentions imported notes. |
| A new note `literatures/missing-item.md` with the property `zotero-key: MSSNGXY2`, a key that no Zotero item has. Delete the note after the check. | One unchecked checkbox, **Move to books/**. The text says "Imported notes could not be checked. Only this literature note will switch." |

To check that the switch itself leaves out notes the dialog did not offer, run
the command on `literatures/duplicateWithin2020.md` again, select **Books**, and
select **Switch to “Books”** with **Move to books/** unchecked.

Expected: the note stays in `literatures/` and its `zotlit-profile` property
reads `Books (V1StGXR8Z5jd)`. No note in `zotero_notes/` changes.
