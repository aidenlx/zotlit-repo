---
title: Excerpt display
---
# Excerpt display

Use the `all` Scope Case. In the Library View, open the Literature Note for
**Ten Simple Rules for Better Figures**, then show its Annotations. Its image
and ink cards are the subjects of these checks.

| Action | Expected result |
| --- | --- |
| Show the image and ink cards with the PDF reader closed. | Each card displays its excerpt. Opening the PDF reader preserves the same excerpt. |
| Refresh the Annotation View. | Each card keeps its previous image while the replacement is read, then displays the current image. |
| Close and reopen the Annotation View. | The stored image appears while the current pixels are read. |
| In a Paired Run, save an ink colour change, then save a second colour before its replacement finishes. | The card finishes with the second saved colour. An older result does not replace it. |
| In a Paired Run, close the card, save an ink colour change, then reopen the card. | A previously displayed image is refreshed even while its card is closed. |
| Clear the excerpt cache in ZotLit settings. | Mounted cards release their images and show "Image unavailable". |
| Select **Refresh data** in **More options** of the Annotation View after the clear. | Each open image and ink card displays its excerpt again. |
| Clear the excerpt cache again, then open the Literature Note in a second tab. | The image and ink cards display their excerpts again in the new tab and in the Annotation View. |
| Refresh, then disable ZotLit while a read is pending. Enable ZotLit and reopen the card. | The pending read stops at unload. The new card displays the current saved excerpt. |
| Turn off ZotLit Reader in **Settings → Community plugins**, clear the excerpt cache, then close and reopen the Annotation View. | Each card displays the picture that Zotero saved for the annotation. |
| With ZotLit Reader still off, move `zotero-data/cache/library/4PE492KU.png` of the Fixture to another folder. Clear the excerpt cache, then close and reopen the Annotation View. Put the file back after the check. | The orange ink card says "ZotLit Reader shows this image." beside a **Turn on** button. The other image and ink cards display Zotero's picture. |
| Turn ZotLit Reader on again while the Annotation View is open. | Each card displays the excerpt that ZotLit Reader draws, in place of Zotero's picture or the prompt. You do not need to refresh. |
| Turn on **Settings → ZotLit → Imported notes → Render annotations from template**. Open `zotero_notes/NNNNAAAA.md` and run **Overwrite imported note**. Turn ZotLit Reader off, clear the excerpt cache, and overwrite the note again. Turn ZotLit Reader on and overwrite the note a third time. | The note links the same two excerpt files each time. No second copy of an excerpt appears in the attachment folder. |

Saved edits require the disposable Fixture's Paired Zotero and editing permission.
The deterministic unload checks also run in `display-lifecycle.test.ts`; the
desktop checks are in `annotations-excerpts.e2e.ts`.
