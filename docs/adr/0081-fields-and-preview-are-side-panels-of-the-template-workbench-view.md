# Fields and Preview are side panels of the Template Workbench View

## Context

Three separate Obsidian leaves (the Template Workbench View, Note Preview, and Template Data Explorer) associated through native leaf groups ("Linked with tab") relied on two rules to decide which editor a companion described:

- The source binding followed the editor in the group, while Note Preview also read its document through `quick-preview` and vault events by file path.
- Item and Annotation selection traveled on a workspace event, accepted only within the same group.

When a group lost its editor — for example when the editor's leaf moved to another file and the Profile opened again in a new tab — the two rules disagreed. Note Preview kept showing the document and live edits so it looked connected, while item choices stopped traveling between it, Fields, and the editor; layout code then saw "unrelated" companions, moved the editor to a pop-out, and opened duplicates.

Note Preview is never used without its editor, and Template Data Explorer is rarely used with one. The editor already owns a render scheduler and a preview session for its Properties and Name tabs, so a separate Note Preview leaf duplicated both for the same document and Item.

## Decision

- **One view, one selection, one Item row.** The Template Workbench View shows Preview as a side (or lower) panel and Fields in an inset popover or docked leading column. One shared Item row above the panels (`ItemRow` in `@zotlit/template-workbench/obsidian/workbench-ui/item-row.tsx`, carrying the "Choose item" button rather than a header action) names the Item every panel reads once. Each panel reads the editor's own selection, render scheduler, and preview session; no selection event, leaf group, or editor lookup connects them.
- **Every open lands in the Workbench window.** It reveals the window that already holds the document; an open starting from a leaf in a Workbench window (Open as Markdown and back, Edit partial, Extract to partial, Customize citation text from the pane menu) opens in that window; a Workbench leaf restored in the main window moves into a Workbench window; otherwise the open makes a new window.
- **One command.** "Open template workbench" (`open-template-workbench`) opens the active Profile, Citation Template, Shared Partial, or the Profile of the active Literature Note with its Item and the note to update. The file menu and Markdown header action carry the same entry; the pane menu's citation entry uses "Customize citation text".
- **Derived placement from measured view size (specs [#1952](https://github.com/aidenlx/zotlit/issues/1952), [#1962](https://github.com/aidenlx/zotlit/issues/1962); tickets [#1953](https://github.com/aidenlx/zotlit/issues/1953), [#1954](https://github.com/aidenlx/zotlit/issues/1954), and feedback on [#1960](https://github.com/aidenlx/zotlit/issues/1960)).** Panel state (Preview shown flag, width, and lower-height share; Fields `pinned`, `hidden`, and `width`) lives in the Workbench model and is saved with the view's state, while placement is derived from panel state and the measured box below the shared Item row. Resizing changes only placement, never what the reader chose to show.
- **The Template Data Explorer stays a standalone view** for the `explore` Companion action and its command. It keeps its own Item and Annotation choice. It follows, publishes to, and inserts into no editor. Its fields are copy-only.
- **The Note Preview view type, selection event, and companion lookup are removed.** `zotlit:workbench-selection`, `activeTemplateWorkbench`, `subscribeActiveTemplateWorkbench`, and companion layout opens are gone, with no migration for saved Note Preview leaves. A saved Explorer leaf restores as a standalone Explorer, and its group membership has no effect.

### One Fields Panel, in the Fields popover or docked

One Fields Panel (`FieldsPanel` in `packages/template-workbench/src/desktop/view/fields-panel.tsx`) provides the same content and action at every width, in two presentations (spec [#1962](https://github.com/aidenlx/zotlit/issues/1962), tickets [#1963](https://github.com/aidenlx/zotlit/issues/1963)–[#1969](https://github.com/aidenlx/zotlit/issues/1969)).

### The Workbench is Effect-native, with no zustand

The Workbench's view state runs on Effect Atom (`effect/reactivity`), following [apps/obsidian ADR 0082](../../apps/obsidian/docs/adr/0082-obsidian-views-read-effect-services-through-view-atoms.md), so each fact has one owner and no surface can hold a stale copy:

- **The rest of the Workbench UI is Effect-native too.** The document controller publishes its source, slices, and Problems as atoms in place of `subscribe` listeners for state. `subscribe` stays as the transaction stream for the readers that need every CodeMirror transaction (partial boxes, the note pane, the slice ViewPlugin, and the Obsidian insert target), because an atom keeps only its last value. The host interface (`WorkbenchHost`) gives Effects and services, and no runner: the UI forks its work on the registry's runtime, so an unmount interrupts it. React components read atoms and call commands, holding no `useState` copy of model state, no `useEffect` subscription, and no forked-Effect hook.
- **One read per chosen Item.** A derived atom reads the chosen Item's data through `TemplateDataReads`. The tabs, the Fields panel, and the Preview panel all derive from it. A new choice interrupts the read it replaces, eliminating generation counters, late-result guards, and separate snapshot loads.
- **Gestures are per-leaf commands**: choose an Item, choose an Annotation, Run, refresh, insert a field, and export Template Data. The leaf's close interrupts them.

## Considered options

- **Keep three leaves; bind a group without an editor to the active editor.** Keeps two association rules and the event bus; the same class of bug returns with the next unplanned layout state.
- **Re-link companions when an editor opens on their document.** Changes the reader's link groups without asking and fails for an editor unlinked on purpose.
- **Show an empty "link an editor" state.** Consistent, but gives the reader a visible disconnect rather than sync.
- **Separate Fields column at wide widths and a flat Fields Picker popover at narrow widths** (tried in [#1955](https://github.com/aidenlx/zotlit/issues/1955)): gave the reader two different tools for one task and switched tools when resizing the view. Replaced in [#1962](https://github.com/aidenlx/zotlit/issues/1962) by one Fields Panel in either a popover or a pinned dock.

## Consequences

- One render per document and Item, not two. The Preview panel cannot show an Item other than the one the editor's tabs show.
- The Preview's settings from [ADR 0048](0048-the-note-preview-keeps-its-settings-in-native-chrome.md) live in the editor's pane menu while the Preview panel shows. Show Markdown and the updated-section choice are pane-menu entries only, not view actions.
- Moving, pinning, and closing a panel as an Obsidian leaf are no longer available. Hide, pin, and resize are the controls; "Open template workbench" keeps its dedicated window so Preview has room.
- Problems found by the Preview reach the editor's Problems area directly, removing cross-view problem hand-off.
- Field insertion exists only in the Fields panel, where the target editor is known.
- A saved workspace that holds a Note Preview leaf shows it as a tab of an unknown view type, which the reader closes.
