# The Annotation View is the Annotations Layout of the Query View

One Query View draws a Query File in its tab, a Query File embed, a Query Block and the sidebar Annotation View. The Annotation Cards, card editing, Card Selection and the Annotation Repository stay as they are and become the Annotations Layout, next to Table, List and Cards. The sidebar Annotation View is a Query View whose Query Context is the Item and the Attachment its Follow Mode gives; its filter is `attachment == this.attachment`, so it shows the Annotations of one Attachment as before. It shows only the controls that have a meaning for one Attachment — colour, tag, search, and, in its More options menu, sort, grouping by colour or tag, and "Filter..." for the full filter — and "Save as query file" turns its current state into a Query File ([#1459](https://github.com/aidenlx/zotlit/issues/1459)).

## Considered Options

- **A new query view next to the current Annotation View** (rejected): two card lists and two filter models for the same Annotations.
- **The full query toolbar in the sidebar** (rejected): view switching, properties, limits and grouping by Item have no meaning for one Item.
- **Express the paired-tag formatting rule as a filter expression for search** (rejected): one backreference pass keeps the inner markup of nested formats, and the exact form writes about 845 characters into each saved Query File.
- **Add a new Item Query method that uses the paired-tag parser** (rejected): it expands the query language, and saved Query Files then require a plugin version that knows the method.

## Consequences

- `this` carries an Item and, when there is one, an Attachment, read as `this.item` and `this.attachment`. It is the note that embeds the file or holds the block, and the Item and Attachment the sidebar follows. It is also the Item selected in the Library View, for its Reading Card (ADR 0071). In a Query File's own tab `this` has no value, and a filter that uses it shows a diagnostic.
- The sidebar keeps the per-Attachment scope of the Annotation View, so the daily workflow does not change; "Save as query file" can save the Attachment or the whole Item.
- The query reads the Zotero database and can lag behind a Local API write. The Annotations Layout shows live records from the Annotation Repository in the order and groups the query gives, so a card edit shows at once.
- [ADR 0047](0047-annotation-reading-is-continuous-and-editing-is-an-added-capability.md) still holds in every host: reading never waits for the Editing Capability.

The Annotation Suggester reserves triggers that overlap the Citation Suggester or Obsidian's link suggester. Whitespace and the At Trigger marker are also unavailable.

Search the readable content of Zotero annotation text and comments. Paired inline formatting contributes its contents, and ordinary angle brackets remain searchable. Each surface reads Zotero's stored formatting by its own rule ([#149](https://github.com/aidenlx/zotlit-repo/issues/149)):

- **Display.** The resting card converts the comment through Turndown with an HTML DOM, and the Quoted Text goes through `sanitizeHTMLToDom`. An unmatched tag becomes formatting.
- **Editor and comment copy.** They use Zotero's paired-tag rule ([comment format](../../../../packages/annotations/src/core/annot-view/comment-format.ts)). An unmatched or crossing tag stays literal text.
- **Search.** The sidebar search and the Annotation Suggester remove each recognized `b`, `i`, `sub` and `sup` tag on its own ([visible text](../../../../packages/query-views/src/core/item-query/visible-text.ts)). A search for a literal unmatched tag, such as `<sub>`, finds nothing.

Accepted limit: the three surfaces disagree on a literal unmatched formatting tag, and a change to search alone cannot make them agree. Literal formatting tags in comments and Quoted Text are rare.

## Sidebar filters, export, and reveal

Keep the followed Attachment filter outside the dialog's editable Match tree. The Attachment can change while the dialog is open.

## Suggester search and insertion

Use database-only search so it works with Zotero closed. The lint of `packages/query-views` refuses an import of the Zotero Local API or the Annotation Repository in the suggester folders.

Cancel the previous search on a new keystroke. A superseded request returns null, which Obsidian skips. An empty list would instead close the popup.

## Staging the next Item

The [Annotation View tests](../../../../packages/query-views/src/desktop/annot-view/view.test.ts) fail when the old Item's save subscriptions outlive a switch to a different pinned Item. In the follow modes, which no test drives, dispose the old Item's save subscriptions before updating state for a different Item. Store subscriptions fire synchronously, so the old listener could otherwise save the new state under the old Item's key. Start the new Item's save subscriptions only after the store holds its staged state: the staged state clears the old Item's choices, and a listener that is already live saves that clear under the new Item's key. A reload of the same Item keeps the subscriptions so a choice made while loading is retained. A reload that comes while the Item is still staged stages it again, because the store still holds the old Item's state.

Closing the view saves an open card editor and unmounts its cards.

## Annotation Card styling in Obsidian

Align task checkboxes with the card's list indentation because Obsidian's checkbox alignment targets Reading view.

## Annotation View presentation

Read stable slices from the store and derive header and body with memoized values. The external store compares snapshot references, so a selector that constructs each result at read time cannot settle.

Focus a revealed search field in a layout effect, at mount. Give it a hidden label and use a text input so the browser does not consume Escape to clear a native search field.

Use a row-major grid so widening the pane preserves reading order. Leave bottom padding and scroll padding so the last or newly focused card can clear Obsidian's fixed status bar.

## Annotation Card presentation

The overflow control remains visible while the edit controls at rest use the opacity selected by the card contrast check. That check measured 3.26:1 at 70% and 1.84:1 at 40% in the tested theme.

The Annotation Card sends Zotero's stored comment HTML through the same Markdown conversion as the Annotation template. The preview and Literature Note then agree on Markdown syntax entered in Zotero.

## Insertion placement and lifetime

Capture the editor and destination before asynchronous preparation. Track the range as unrelated edits move it. Remove the range tracker before the commit so the edit cannot cancel itself. Use CodeMirror's nearest drop position, which can locate a drop over an empty line.

Bracketed citations end at their closer so punctuation can follow immediately. Other citation forms leave a trailing space so a bare key cannot reopen the Citation Suggester.

## Annotation Filter and header presentation

Key Tags by name because the Local API provides no numeric Tag identifier. Prune saved values that no longer occur in the loaded Annotations so a filter cannot act invisibly. Reject the old numeric Tag shape on load.

## View model lifetime

Mount each leaf's writable atoms from construction to close because a registry can release unread atom state on a later task. Keep the Query View's store exports available over this model for existing consumers.

### Group, filter, and export proof

In the side dock, use the Annotation header's More options because Obsidian hides the view header.
