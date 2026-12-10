# Annotation History is per Attachment, checked by field value when undone, and restores under a new key

Zotero holds no history that ZotLit can use over the Local API, so ZotLit keeps an Annotation History of its own confirmed edits, in memory ([ADR 0087](0087-annotation-drafts-and-pending-writes-stay-in-memory-per-field.md)), one for each Attachment while a PDF view of it is open. An undo is an ordinary write: it first compares the after values of the step with the current record, and writes the before values only when they match. Tag editing sessions are the exception: their undo reverses the added and removed names against the current tags ([ADR 0089](0089-annotation-tags-save-once-per-session-merge-by-name-and-draw-pending-proposals.md)).

## Considered Options

- **One history for each PDF view, as Zotero's reader keeps one for each reader** (rejected): an edit from a card or from a second view of the same PDF would be a foreign change to it, so ZotLit's own edits would cut its own history.
- **Cut every step on an Annotation when Zotero reports a change to it, as Zotero's reader does** (rejected): it needs a listener on outside changes and throws away steps whose fields Zotero never touched. A check at undo time needs neither, and an outside edit to a different field does not block the undo.
- **Check the Zotero version recorded with the step** (rejected): each undo of an earlier step on the same Annotation changes the version, so a chain of undos would fail its own check.
- **Restore a deleted Annotation under its old key** (rejected): Zotero 10 refuses a key that the client supplies on create.
- **Keep a retry step for the members of a grouped undo or redo that did not land** (rejected): a failure in the middle of a group is rare. The history drops the members that did not land, and the notice gives how many changed, so the researcher repeats the rest by hand.

## Consequences

- An undo of a delete, or a redo of a create, gives the Annotation a new Zotero key. Links in notes, excerpt images, and `obsidian://` URIs that name the old key no longer resolve.
- An Annotation View delete asks once before erasing. A PDF reader can erase a single selected mark immediately, and asks once for a group.
