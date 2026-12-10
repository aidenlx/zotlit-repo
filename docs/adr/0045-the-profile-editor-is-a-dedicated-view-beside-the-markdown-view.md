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

## Considered options

- **Augment the Markdown view with the shared extensions**: keeps one editor, but the master/slice model cannot run inside Obsidian's single editor, so Properties rows and the Annotation tab would need a second implementation.
- **Separate companion leaves (`Note Preview` and `Template Data Explorer`) linked through Obsidian's `Linked with tab` groups**: originally built to let users move, pin, and close companions as leaves, then replaced by side panels inside the Template Workbench View in [ADR 0081](0081-fields-and-preview-are-side-panels-of-the-template-workbench-view.md) because dual association rules caused desyncs and duplicate renders.
- **First-edit materialization of the Default Profile**: replaced by materializing `zotlit-profile.default.md` on Customize before editing is enabled, because first-edit failure retried on every edit and left an unpersisted editable draft.
- **Background render Worker and scheduler deadline**: dropped because real note creation has the same calling-thread exposure and the protection guarded only the milder preview path.
- **Explicit Save with a validation-blocking rule**: a second save model in Obsidian; `TextFileView` autosave matches every other note in the vault.
- **Reusing a standalone web renderer in Obsidian**: no Eta, no CSL, and a Markdown renderer that is not Obsidian's; the preview would lie about wikilinks and citation styles.

## Consequences

- The Markdown view remains a full editor for the same file; the two views are one click apart.
