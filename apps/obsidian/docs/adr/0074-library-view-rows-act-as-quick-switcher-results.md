# Library View rows act as quick switcher results

A row of the Library View answers the same keys as a quick switcher result, so one habit opens a paper from either: Enter opens the Literature Note, or writes it through the same Profile selection when there is none; Shift+Enter opens the PDF in Obsidian; Mod+Enter opens the Literature Note in a new pane. Double click opens the PDF, since a researcher coming from Zotero double-clicks to read. Space on the selected row turns the item details on or off ([ADR 0071](0071-the-library-view-is-a-fileless-query-view-host-that-saves-to-plugin-data.md)); a quick switcher result has no card, so Space there stays text. Insert citation, Copy citation key, Open PDF to the right and Show in Zotero live in the row menu, built through the existing menu-event seam, and run the operations every other surface runs: Show in Zotero opens the same `zotero://select` link as the citation popover and the References view. Dragging a row into a note inserts a citation; it is the first Item drag, with its own payload type next to the Annotation drag, and the editor drop reads both ([#1549](https://github.com/aidenlx/zotlit/issues/1549)).

## Considered Options

- **Enter opens the PDF, Shift+Enter the note, Mod+Enter cites** (rejected): the spec's first list. It put reading first, but the quick switcher binds Enter to the note, and two surfaces that open the same paper with different keys teach two habits.
- **Rebind the quick switcher to Enter = PDF as well** (rejected): it changes a habit researchers already have, for a surface they have not used yet.
- **The quick switcher's keys** (chosen): Cite moves to the row menu, where Zotero users look for it.
- **A Library-only "Show in Zotero" that checks Zotero first** (rejected): a second behaviour for one action. When Zotero is closed, the operating system starts it from the link. Opening a `zotero://` link gives no failure signal, so nothing warns when no handler is installed.

## Consequences

- One module opens notes and PDFs for both the quick switcher and the rows, so the two keep the same keys and Profile selection.
- The row menu raises `zotlit:item-menu` (`{source: "library-view", indexedKey}`, sections `open`, `insert`, `clipboard`, `zotero`) after its own entries, so other plugins can add theirs.
- Insert citation goes to the note that was active last, because Obsidian names no active editor while the Library View tab is active.
- The selection is session state, not part of the Library View Document.
