# The Library View is a fileless Query View host that saves to plugin data

The Library View is a host of the one Query View ([ADR 0069](0069-the-annotation-view-is-the-annotations-layout-of-the-query-view.md)) with no Query File. What it shows is its Library View Document (the Library Tree node and the tree nodes left open, the Reading State facets, the tags, the search text, the sort, and the layout of its panes and its Reading Card), which ZotLit saves for each vault under one key of plugin data. The researcher made no file for it, and expects the view back as they left it in every tab that opens it and on every device that syncs the vault.

## Considered Options

- **A Query File in the vault** (rejected): the researcher did not make it, would see it in the file explorer, and could delete or rename it from under the view.
- **Workspace state of the leaf, as the sidebar Annotation View keeps its query** (rejected): it is for one leaf and goes when the leaf closes.
- **`app.saveLocalStorage`** (rejected): for one device, and does not sync with the vault.

## Consequences

- Plugin data holds the document, not the Query View text. A toolbar change that the document has no field for cannot stay, so the toolbar of the Library View offers only the result count, Sort and "Save as query file". A researcher who wants the full Query View saves the list as a Query File and works there.
- The Library View still runs every query through the database Read Mode (ADR 0047); saving the document never writes to Zotero.
- Every Library View query has a row limit of 1,000. On a 50,000-Item Stress Build, an unlimited My Library kept the window from responding for more than 30 s.
- The Reading Card has no add buttons, and its own parts write nothing to Zotero. The Annotation Cards it mounts keep their actions, which write to Zotero when the Editing Capability and the Annotation's lock allow them.
- When the Query Context or the Libraries of a run change, the Query View clears its rows while it reads, unless its host keeps the last rows under the name of their own Item, as the sidebar Annotation View does. Rows never show under another Item's name.
