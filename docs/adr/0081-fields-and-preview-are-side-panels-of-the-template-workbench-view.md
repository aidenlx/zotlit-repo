# Fields and Preview are side panels of the Template Workbench View

The Template Workbench View, Note Preview and Template Data Explorer were three Obsidian leaves joined through native leaf groups ("Linked with tab"), with two rules for which editor a companion described: the source followed the editor in the group, and Item selection travelled on a workspace event within the group. When a group lost its editor, the rules disagreed: Note Preview still showed the document and live edits, while Item choices stopped travelling, and layout code moved the editor to a pop-out and opened duplicates. Note Preview is never used without its editor, and the editor already owned a render scheduler and a preview session for the same document and Item. So Preview and Fields are now panels of the Template Workbench View, one Item row above them names the Item that every panel reads, and no selection event, leaf group or editor lookup connects them. The Template Data Explorer stays a standalone view for the `explore` Companion action, with its own Item choice.

## Considered Options

- **Keep three leaves and bind a group without an editor to the active editor**: keeps two rules and the event bus, so the same class of bug returns with the next layout state.
- **Link the companions again when an editor opens on their document**: changes the researcher's link groups without asking, and fails for an editor unlinked on purpose.
- **Show an empty "link an editor" state**: consistent, but shows the researcher a disconnect instead of sync.
- **A separate Fields column at wide widths and a flat Fields Picker popover at narrow widths** (tried in [#1955](https://github.com/aidenlx/zotlit/issues/1955)): two tools for one task, and resizing the view switched tools. One Fields Panel, in a popover or a pinned dock, replaced it.

## Consequences

- The Preview cannot show an Item other than the one the editor's tabs show, and there is one render for each document and Item.
- Field insertion exists only in the Fields panel, where the target editor is known.
