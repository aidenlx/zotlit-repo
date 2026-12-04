# The Template Workbench View is a dedicated view beside the Markdown view

The Template Workbench View (originally framed as CodeMirror extensions
inside Obsidian's Markdown view on map [#835](https://github.com/aidenlx/zotlit/issues/835))
is its own main-area view — a `TextFileView` subclass with its own view type,
opened on a Template Document by Customize, a file-menu item, a command, and
the Markdown view's header action. Inside it runs the master/slice document
controller from `@zotlit/template-workbench` (`src/core/document/`), so the
tabs, Properties rows, Match tab, and Advanced slice share one undo history
([ADR 0032](0032-the-template-workbench-edits-one-source-document.md)). The view
autosaves the way Obsidian saves any note; an invalid document stays invalid
on disk with its diagnostics in Problems and on the settings row, which
[ADR 0031](0031-a-literature-note-profile-is-its-document.md) already allows
for a hand-edited file. External changes to the file arrive as one controller
transaction that keeps the undo history.

Fields and Preview are side panels of the Template Workbench View, and the
Template Data Explorer is a standalone view with no editor link; see
[ADR 0081](0081-fields-and-preview-are-side-panels-of-the-template-workbench-view.md)
for the panel layout, window routing, and single-model rules. The Preview
panel renders on the calling thread with no deadline through the plugin's
real template pipeline with inert resolvers and displays through
`MarkdownRenderer`; in update mode it shows the real Literature Note with its
managed parts replaced when one exists.

Customize creates or opens the Default document (`zotlit-profile.default.md`)
before editing is enabled. A creation failure stays at that action with
readable built-in source and an explicit retry. Closing without edits keeps
the created customization. Existing files retain native autosave, merge, and
File Recovery behavior; Preview and Run still use the current draft before
save and during save failure. Concurrent customization opens the existing
document when another attempt creates it first, preserving that document's
contents. Default retains its identity, fallback role, and bindings in plugin
settings. Restore built-in remains an explicit action with confirmation.

One Template Document has one live text value across editors. The Template
Workbench View publishes and consumes native `quick-preview(file, data)`
alongside Markdown views; incoming source updates preserve each editor's own
history and selection, and each workbench keeps its own Item context even
when another editor edits the same file. Live rendering keeps the scheduler's
quiet period; Run uses the current draft immediately. Vault events reconcile
saved content, external edits, renames, and deletion, while metadata-cache
events refresh metadata-dependent output. An older file read cannot replace a
newer live input.

A fresh opening without an explicit launch Item starts without an Item. A
saved selection restores by identity, and an unavailable Item shows a
selection action; the Item picker opens only from an explicit user action.
Configured names and Properties stay visible before preview data exists.
Annotation examples keep their independent selection and fallback rules from
[ADR 0041](0041-annotation-format-has-its-own-workbench-tab.md). Repeated
opening reveals the existing workbench leaf, and moving an editor preserves
its controller and history and updates its CodeMirror document root.

## Considered options

- **Augment the Markdown view with the shared extensions**: keeps one editor, but the master/slice model cannot run inside Obsidian's single editor, so Properties rows and the Annotation tab would need a second implementation.
- **Separate companion leaves (`Note Preview` and `Template Data Explorer`) linked through Obsidian's `Linked with tab` groups**: originally built to let users move, pin, and close companions as leaves, then replaced by side panels inside the Template Workbench View in [ADR 0081](0081-fields-and-preview-are-side-panels-of-the-template-workbench-view.md) because dual association rules caused desyncs and duplicate renders.
- **First-edit materialization of the Default Profile**: replaced by materializing `zotlit-profile.default.md` on Customize before editing is enabled, because first-edit failure retried on every edit and left an unpersisted editable draft.
- **Background render Worker and scheduler deadline**: dropped because real note creation has the same calling-thread exposure and the protection guarded only the milder preview path.
- **Explicit Save with a validation-blocking rule**: a second save model in Obsidian; `TextFileView` autosave matches every other note in the vault.
- **Reusing a standalone web renderer in Obsidian**: no Eta, no CSL, and a Markdown renderer that is not Obsidian's; the preview would lie about wikilinks and citation styles.

## Consequences

- The Markdown view remains a full editor for the same file; the two views are one click apart.
- The JavaScript Templates gate governs rendering only; the Template Workbench View edits an Eta or `js` document at any time.
- Built-in inspection is read-only. Customize creates `zotlit-profile.default.md` before editing, which is the Eject; an existing customization opens its current document.
- Run/Stop in the Preview panel pauses live rendering; a render in flight completes, because the pipeline runs on the calling thread.

## Template Data reads

Expose Template Data through one service tag so view atoms need only that tag. A preview can substitute its Profile settings and scope Note Index lookups to the selected Literature Note when several notes share one Item.

Read under a scoped Snapshot. For a key that names an Attachment, Child Note, or Annotation, resolve its owning Item within that Snapshot. Keep the missing-attachment and missing-parent outcomes distinct. Reuse an Item that was fetched during resolution. Read the parent's display reference when only its numeric ID is known, then use its Indexed Key to fetch the Item. Preserve read or build failures for the caller, including errors thrown by synchronous Template data getters.

Resolve preview links without writing. Use source file links when attachment import is off. When import is on, use the configured vault folder or the selected Literature Note's attachment folder. An unset folder and absent note leave no import target. Build synchronous resolvers over the host services so Template getters can call them during rendering. [Template Data](../../packages/notes/src/desktop/template/data.ts)

### Open and unload

Serialize leaf creation for the Template Workbench View and Template Data
Explorer at workspace scope. A second open sees the leaves the first one
created. Failure or cancellation releases the turn.

Run actions from Obsidian callbacks on the plugin bridge so unload can stop
them. Log failures and show a notice, and let interruption end quietly.
Report when a document uses Eta or JavaScript fields that only the native
editor runs. Report when the selected note cannot update from this editor.

[Layout turn](../../packages/template-workbench/src/core/editor/layout-turn.ts) ·
[Workbench actions](../../packages/template-workbench/src/desktop/editor/actions.ts)

### File lifecycle in the Workbench view

Give each loaded file a fresh editor tree. Let Obsidian's TextFileView own the native save path and three-way merge, including unsaved input from peer edits. Serializing writes prevents the native save from returning early while another write is active. On close, interrupt reads and other leaf work, and wait for writes that have started. When the normal load is pending, intercept the first saved-baseline write to reject a read made stale by an edit, a changed baseline, a different file, or interruption. Keep native methods bound to the real view so their private fields still work. Retry against current state when the same file remains active, with the merge enabled if the draft changed. Restore saved view choices before asynchronously loading the file so choices made during the load win. Materialize the Default Profile before enabling edits and join any materialization already in progress.

Update uses the note that opened the leaf. Use the Default Profile's bindings
for Name and folder when the current Profile supplies none. In settings tests,
the folder read signals that the same settings event reached the view.

[Desktop model](../../packages/template-workbench/src/desktop/view/model.ts)

A launch entry point that cannot open its editor shows a notice. Starting
from a note does not establish an update target when that editor cannot
update the originating note.

The desktop Customize case starts from an existing Default document.
It verifies the original note association and Preview in the editor's
native window. A customized Annotation callout appears once per
Annotation when the template lists them. The dedicated walkthrough
starts from a searchable Item without an existing note, exercises a
slash in the note name and a folder override, and waits for the saved
Profile document to compile before asserting its output. The built-in
name can use a YAML block scalar. Profile management stays in the
row's More actions menu.

The dedicated-window test opens from both a Profile's Markdown view
and a Literature Note. The latter carries its resolved Profile and
the note to update. Each document gets one Workbench leaf. A repeat
open reveals the same window with Preview shown. Close the source
tabs so they do not change the next case's root split.
