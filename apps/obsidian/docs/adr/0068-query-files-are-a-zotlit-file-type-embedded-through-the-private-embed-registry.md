# Query Files are a ZotLit file type, embedded through Obsidian's private embed registry

A Query File is a `.zotquery` vault file that opens in a ZotLit tab view and embeds in a note with `![[file.zotquery]]` or `![[file.zotquery#View]]`. Its text keeps the shape of an Obsidian `.base` file (`filters`, `formulas`, `properties`, `summaries`, `views`), and ZotLit Query answers it. Obsidian's public API registers a file type (`registerExtensions` with a `TextFileView`), but only the private `app.embedRegistry` renders `![[x.ext]]` for that type; Bases uses the same registry. ZotLit calls it from one guarded module (`packages/query-views/src/obsidian/query-view/obsidian-private/embed-registry.ts`). When the registry is missing, ZotLit registers no embed and Obsidian shows its own file card, which opens the file. A Query Block saves a toolbar change through the private `ctx.replaceCode` of its code-block context, from a second guarded module (`packages/query-views/src/obsidian/query-view/block-write.ts`), so the Live Preview widget stays mounted; Bases saves its code blocks the same way. When `replaceCode` is missing, the Query Block writes through the public `getSectionInfo` and `processLiveText`, after a check for the previously rendered text at that location, and Live Preview builds a new widget ([#1459](https://github.com/aidenlx/zotlit/issues/1459), which replaces [#1275](https://github.com/aidenlx/zotlit/issues/1275)).

## Considered Options

- **A view type inside Obsidian Bases** (`registerBasesView`, rejected): Obsidian keeps the toolbar, filters and file, but each row is a `BasesEntry` with a vault `TFile`. Zotero Items, Attachments, Annotations and notes are not vault files, and a Bases view cannot add its own data source, fields or functions.
- **A Markdown note that holds a Query Block** (rejected): public API only, but the file is an ordinary note in search, the graph and the file list, not a separate object a researcher names and reuses.
- **A `.zotquery` file with a private embed** (chosen).

## Consequences

- An Obsidian update can change or remove `embedRegistry` or `replaceCode`; the two guarded modules are the only places to fix, and the plugin review can flag the calls. Without them, embeds show Obsidian's file card and Query Blocks still save through public API.
- ZotLit builds its own toolbar, sort, group, properties and results controls. The filter control reuses the Template Workbench Match editor, which already writes Filter Expressions.
- `.base` key names are kept where the meaning is the same, so a researcher who knows Bases can read a Query File.

## Query File round trips and table behavior

Preserve the unknown YAML keys and their map order when changing a known field. Report unreadable entries through file diagnostics so the file still opens. Drop an invalid column width without a diagnostic because width affects presentation only.

Changing the grouping property clears Manual group order because the old group values no longer apply. Removing a Formula also removes its property settings and visible columns in every view.

Match Bases for Table header sorting and column moves.

## Virtual rows and print

For wrapped List rows, prepare text in batches with Pretext and lay it out at the measured width. Reprepare when the font changes or its loaded version replaces the fallback measured on canvas. Paint faint row outlines on the scroll container so a quick scroll still shows the row positions when the browser cannot draw the rows in time.

Wait for the layout to draw the current store value before printing. The read may finish before Preact draws the new value in a hidden window.

## Properties and result snapshots

Leave unused settings in the Query File so they become available after a dataset or layout switch.

## Query File edits and note hosts

The document applies edits on screen first and queues writes in edit order. A menu choice includes any pending typed change in its immediate save, and a host flushes pending text when it unloads. A failure leaves the change on screen so the researcher can see it. Feed an embed's edits through the open Query File tab when one exists. This keeps the tab current and prevents its next save from overwriting the embed's change. The tab waits for each real write because Obsidian's save method returns early when another write is in progress.

A note host binds `this` from the Properties in the metadata cache because Live Preview's block processor does not supply frontmatter. On unload, save against the last known opening fence in the original note because the editor may already show another file. Show text when a block occurs inside a Query View so nested views cannot start queries. A Template Workbench note preview shows a placeholder because it has neither the final note's Item nor a save target. Preview detection uses the host element's ancestors because Obsidian adds the section to the preview before running its processors.

Defer note queries until their elements come within one screen of the note's scroll container. Use the observer from the host window for pop-outs. A host reserves its last drawn height in this session so Live Preview can rebuild it without moving the surrounding text while it loads.

Obsidian's unlayered Markdown styles also apply to Query View tables, paragraphs and lists inside notes. Use `revert-layer` on the Layout's own elements to recover the plugin styles.

Delay the empty-tab command patch until the layout has leaves. A plugin unload before layout readiness cancels installation.

## Obsidian adapters

An embed or Query Block has no Workspace Leaf of its own, so Obsidian's keymap will not take its Scope from the active leaf. Push the Scope during capture of a focus event so controls inside the view can push their own Scope above it. A text entry can keep its own Scope. Preserve the last focused view while the command palette is open so Annotation History commands can reach it. Stop drag propagation so Live Preview does not substitute the link that embeds the view for the card being dragged.

Detaching a note's Query View can reset its scroll position without a scroll event. Observe scroll events in capture because they do not bubble. Restore positions when the view has a size again.

Patch the empty view's `onOpen` after the host fills its action list. If Obsidian exposes no matching view, leave its default actions available and log the missing adapter. On plugin reload, remove a prior Query File embed registration first because duplicate registration throws.

Read assigned property types and suggestions through the same private managers as Obsidian's Properties panel. When a manager is unavailable, infer a property's type from values and keep editing available without suggestions. When the suggestion adapter cannot clear the default highlight, wait for typed input before opening the popover so Enter cannot select an unchosen value.

For long Item Layouts, keep the virtual rows in normal flow so tables retain row layout and lists retain their markers. Disable browser scroll anchoring and the virtualizer's size compensation because replacing a spacer with a measured row can move content under the pointer.

Estimate unmeasured rows from the median of measured rows of their kind. A changed estimate replaces the key callback because TanStack's measurement cache tracks that callback's identity. Detach the scroller for one draw after a window migration so the virtualizer observes the element from its new window.

## Toolbar edits and reads

Keep saved Manual group entries that have no matching row at the end of an edited order. They can become visible again when the query returns matching rows.

## Formula edits

Use the Template Workbench expression input for Formula text. Check syntax as the researcher types and apply a valid edit after a delay, on blur, or when its page closes. Use the timer of the editor's own window. Omit the edited Formula from completion to avoid offering a self-reference, and omit Vault Properties because the Formula runs without the vault.

Check that the Formula still exists before applying a pending edit to its text or Display Name. This prevents the page's pending save from restoring a deleted Formula or its settings.

Preserve the stored properties, filters, sorting, and grouping so a later dataset switch can use them again. Reserve the embed link delimiters `#` and `|` in view names.

Reset Obsidian's unlayered button styling for group headings so the toggle can inherit the surrounding text size.

## Table Child rows and export

End clipboard TSV at the last cell so spreadsheet paste does not add a row.

## Query View lifecycle

Draw the result with the current Layout because the Layout can change while the query runs. Preserve a compatible snapshot on refresh failure, including its warnings and Formula marks. A filter that depends on an invalid or missing Formula clears the previous rows.

Debounce reruns on live Annotation list changes. The live list can contain a new Annotation before Zotero's database returns it. Keep the cards on screen in this interval and take the subsequent database-triggered rerun.

Recheck save availability as the phase changes because a note host may only know its position after mounting.

Keep the Layout mounted while a status frame replaces it so it retains scroll and column widths. Name the toolbar from a hidden element to avoid an Obsidian tooltip.

### Query Block, print, and view switching proof

Open the same Query File as a tab and as embeds with different Query Contexts. Label IDs must be unique across separate Preact roots so pressing a label focuses the matching embed's input.
