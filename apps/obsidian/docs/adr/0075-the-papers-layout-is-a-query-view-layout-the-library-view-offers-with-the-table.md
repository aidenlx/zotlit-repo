# The Papers Layout is a Query View Layout and the sole Layout of the Library View

The Papers Layout is a fifth Layout of the Query View for the Items dataset, next to Annotations, Table, List and Cards: each Item row has two lines (the title, cut to one line; creators, year and publication), and it expands into Attachments, child notes and Annotations through the expansion the Table uses. A Query File can name it like any Layout, so "Save as query file" reproduces the rows the Library View shows. A host names the Layouts it offers and the view menu lists only those; the Library View offers only Papers ([#1547](https://github.com/aidenlx/zotlit/issues/1547)).

## Considered Options

- **Offer the Table Layout alongside Papers in the Library View** (dropped): the Library View is a single-purpose first look at the library, not a place for the full Query View; researchers who want the Table or other layouts use "Save as query file".
- **Rows drawn by the Library View itself** (rejected): a second Item list beside the Query View, with its own expansion, selection and refresh, and a saved Query File could not show it.
- **Restyle the List Layout** (rejected): List is a Layout of every dataset, and a Query File that uses it today would change.
- **A new Layout, offered per host** (chosen): one way to draw Items, available to every Query File, and the Library View stays as small as its jobs.

## Consequences

- The Query View host contract gains the list of Layouts it offers; a host that names none offers every Layout of the dataset, as today. Under `displayOnly` (ADR 0071) a host that offers one Layout shows no view menu at all. A host that gives `saveAs` shows "Save as query file" as a toolbar button ([#1553](https://github.com/aidenlx/zotlit/issues/1553)); the saved file uses the Papers Layout, so it opens on the rows the Library View showed, with the Table and every other control one click away.
- A row has no reading-state line: three lines per paper with an Annotation count read as noise in a list meant for finding a paper. The row reads only the title, creators, date, Venue, Item type and Attachment kinds, not the Annotation colours. The reason the host gives the row, when it gives one (ADR 0076), ends the second line. The Literature Note shows as the note icon at the end of the row; the Annotated facet and the Reading Card carry the rest of the Reading State.
- A Papers row starts with the icon of its Item type, as Zotero's item list does: a book, a journal article, a thesis, a letter, a web page and the rest each show a Lucide icon from one map, with a document icon for a type the map does not name. The icon is decoration; the type is not read out, since the title names the row.

Choose a Lucide icon included in Obsidian for each top-level Zotero Item type.
Reserve the PDF icon for a PDF attachment indicator, so articles use their
periodical icon. Use a document icon for unknown types. Keep Show in Library
behind a capability provided by the Library View so other surfaces can
request it without the App.
