---
title: Link format
---
# Link format

This page checks that a link that ZotLit writes to an image, or to the note that
it creates, follows the Obsidian setting **New link format**. Use the `all` Scope
Case, start from a fresh Fixture Vault (`pnpm fixture open --purge`), and run the
cases in order. Read each link in source mode.

Before the first case, open **Settings → Files and links**:

- Set **Default location for new attachments** to **In subfolder under current
  folder**, and **Subfolder name** to `images`.
- Keep **New link format** at **Shortest path when possible**.

To overwrite the imported note, open `zotero_notes/NNNNAAAA.md`, run **Overwrite
imported note**, and select **Overwrite**.

## Imported images

| Action | Expected links in the note |
| --- | --- |
| Overwrite the imported note. ZotLit writes the note before it copies the images. | `![[SNAP2345-snapshot.png]]`, `![[SNAP3456-snapshot.png]]` and `![[FRZN2345-snapshot.png]]`. Each image shows. |
| Overwrite it again. The images are in the vault now. | The same three links. |
| Outside Obsidian, copy `zotero_notes/images/SNAP3456-snapshot.png` to a new folder `copies` in the vault. Wait until the copy shows in the file explorer, then overwrite the note. | `![[zotero_notes/images/SNAP3456-snapshot.png]]`, because the name is not unique. The other two links stay names alone. |
| Delete all images in `zotero_notes/images`, keep the copy in `copies`, then overwrite the note. | The same links as in the case before. ZotLit looks for the other file before its own copy is there. |
| Set **New link format** to **Path from current file**, then overwrite the note. | `![[images/SNAP2345-snapshot.png]]`, and the same form for the other two. |
| Set **New link format** to **Path from vault folder**, then overwrite the note. | `![[zotero_notes/images/SNAP2345-snapshot.png]]`, and the same form for the other two. |

## Excerpt images

Set **New link format** to **Shortest path when possible** again. Open
`literatures/rougierTenSimpleRules2014.md`, and put the note that gets the card
beside it in a split. Run **Open Zotero annotations**, and select the
literature note to show its cards. Drag the second card, the orange ink mark on
page 1. In the cases, `<id>` is the long name that ZotLit gives the image.

| Action | Expected links in the note |
| --- | --- |
| Create the note `drafts/First.md`, and drag the card into it. | `![[zotlit-excerpt-<id>.webp]]`. The image is in `drafts/images` and shows in the note. |
| Create the note `other/Second.md`, and drag the same card into it. | `![[other/images/zotlit-excerpt-<id>.webp]]`, because the name is not unique now. The link in `First.md` does not change and its image still shows. |
| Turn on **Settings → ZotLit → Imported notes → Render annotations from template**, then overwrite the imported note. | Two links `![[zotlit-excerpt-<id>.webp]]`, for two other annotations than the dragged one, and `![[FRZN2345-snapshot.png]]`. |
| Set **New link format** to **Path from current file**, then overwrite the imported note. | The two excerpt links do not change, because a note keeps the link that it has to an excerpt image. The third link is `![[images/FRZN2345-snapshot.png]]`. |

## A link of a new note to itself

Set **New link format** to **Shortest path when possible**. In
`templates/zotlit-profile.books.md`, add these lines above
`Citation key: {{ zt.citationKey }}`:

```liquid
This note: {{ zt.noteLink }}
Its path: {{ zt.notePath }}
```

To create the note, find "Alpha of the shared reading group" in the
Library View, select **Create literature note**, and choose the **Books**
profile. Delete the created note before you create the next one.

| Action | Expected link after "This note:" |
| --- | --- |
| Create the note. | `[[books-sharedReadingAlpha2023]]`, the file name that the profile gives. |
| Run **Update literature note** on it. | The same link. The update does not change the text of the note. |
| Create a plain note `other/books-sharedReadingAlpha2023.md`, then create the literature note. | `[[books/books-sharedReadingAlpha2023]]`, because the name is not unique. |
| Move the plain note to `books/books-sharedReadingAlpha2023.md`, then create the literature note. | The literature note takes the name `books-sharedReadingAlpha2023_XXXXXX`, with six random characters, and the link is `[[books-sharedReadingAlpha2023_XXXXXX]]`. |
| Delete the plain note. Set **New link format** to **Path from current file**. In the template file, change `folder: books` to `folder: Books`. Create the literature note, then run **Update literature note** on it. | `[[books-sharedReadingAlpha2023]]`, and the path `books/books-sharedReadingAlpha2023.md`, because the vault holds the folder as `books`. The update does not change the text of the note. |

## A link to a related item without a literature note

In Zotero, "Personal item without a citation key" has the related item "Alpha of
the personal library". Delete their literature notes,
`literatures/EEEE5555.md` and `literatures/AAAAAAAA.md`. Set **New link format**
to **Shortest path when possible**.

To create the note, find "Personal item without a citation key" in the Library
View, select **Create literature note**, and choose the **Default** profile.
Delete the created note before you create the next one.

| Action | Expected value of the property `related` |
| --- | --- |
| Create the note. | `[[literatures/personalAlpha2024]]`, the path that the note of the related item will have. |
| Create a plain note `literatures/personalAlpha2024.md`, then create the literature note. | `zt-error:AAAAAAAA`. ZotLit gives no link, because the plain note holds the path. |
| Rename the plain note to `PersonalAlpha2024`, then create the literature note. | The same. Obsidian finds a note in any letter case, so a link would open the plain note. |
| Rename the plain note to `personalAlpha2024` again. Rename the folder `literatures` to `Literatures`, and do not update the links. Create the literature note. | The same. The setting **Literature note folder** still says `literatures`. |

A profile can have its own note name. In `templates/zotlit-profile.books.md`,
set `folder: books` again, and add this line below `{% managed %}`:

```
Related: {{ zt.relatedItems | note_links | join: ", " }}
```

Delete the created note, create it again, and choose the **Books** profile. The
note says `Related: [[books/books-personalAlpha2024]]`. Then create the
literature note of "Alpha of the personal library" with the **Books** profile.
Its path is `books/books-personalAlpha2024.md`, and the link opens it.

Two items can get the same note name. Delete both notes, and set
`filename: Paper` in the same file. Create the literature note of "Personal item
without a citation key" with the **Books** profile. Its path is `books/Paper.md`,
and it says `Related: zt-error:AAAAAAAA`. ZotLit gives no link, because a link to
`books/Paper` would open the new note itself.

The preview of a shared partial uses the note name of the profile too. Delete the
created note, put the first `filename` back, and add this line at the end of
`templates/zotlit-partial.book-details.md`:

```
> Related: {{ zt.relatedItems | note_links | join: ", " }}
```

| Action | Expected line |
| --- | --- |
| Open `templates/zotlit-profile.books.md` and run **Open template workbench**. Choose "Personal item without a citation key", and select **Preview partial** on `book-details` in the note body. | `Related: [[books/books-personalAlpha2024]]` |
| From the repository root, run `node packages/scripts/scripts/obsidian-cli.ts vault=<vault name> zotlit:template-check document=partial:book-details root=note profile=Books output=all key=EEEE5555`. | The same line in `outputs.partial`. |

The journey "creates durable image and ink excerpts with PDF views closed" in
`annotations-excerpts.e2e.ts` checks the links of a new Literature Note and of
an imported note. `markdown-link.test.ts` checks each link format, and
`operations.test.ts` the link of a new note to itself and to a related item.
