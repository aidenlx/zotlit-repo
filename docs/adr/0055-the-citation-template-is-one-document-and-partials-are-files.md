# The Citation Template is one document with a gesture variant, and Shared Partials are files

After the Literature Note Template moved into one Profile document per Profile (ADR 0025, ADR 0031, ADR 0035), two vault-global things stayed in the 2.1.x per-slot shape: the `cite` / `cite2` pair and the bare partial files `zotlit-<name>.liquid.md`. The Template Workbench had no editor, preview, or data root for either. We decided that both become Template Documents the same view opens, beside the Profile document.

**One Citation Template, one gesture enum.** `zotlit-citation.md` replaces `cite` and `cite2`. The citation suggester hands the template a Citation Variant — `main` on Enter, `alt` on Shift+Enter or a trailing `/` — and the template decides what each variant renders. The variant names the gesture only. The alternative, keeping two files or handing the template a Pandoc form such as `prefer-author-in-text`, was rejected because the two gestures do not mean parenthetical and author-in-text; that is one mapping a user may keep, change, or drop inside one source. An annotation's `zt.citation` renders the same template with the `main` variant and a page locator. Citation data enters the Template Contract as the `citation` root, so the explorer, completion, the CLI, and the generated reference share one description of it.

**Shared Partials are files; the manifest copy is a transport.** A partial is `zotlit-partial.<name>.md`, vault-global in one flat namespace, per [ADR 0025](0025-literature-note-template-is-one-document-per-profile.md)'s ruling. The Profile manifest's `partials` list exists only so a Profile shares as one pasteable file: import unpacks each entry to a file, and a document opened for editing that still carries one reports a `bundled-partial` problem directing the reader to Unpack partials in the Partials menu ([ADR 0056](0056-template-diagnosis-belongs-to-the-editor.md)). A partial has no root data of its own; the Workbench previews it under a context the user chooses — Note, Annotation, or Citation — and remembers per file. Inference from callers was rejected: it fails on an unused partial and on one called from two roots.

**Plain documents, prefix classification.** A citation or partial document is an optional YAML manifest carrying `language`, then one source; no frontmatter means Liquid. The template folder classifies by prefix — `zotlit-profile.`, `zotlit-citation`, `zotlit-partial.` — and reports any other `zotlit-` file once in settings. A one-shot converter, the same prompted and byte-verified pass that folds the note slots, folds `cite` plus `cite2` into the if/else form and renames each bare partial. Only the 2.1.x shipped shapes convert.

**Dependencies stay a recommendation.** The textual dependency scan preselects the Share checklist and does nothing else: no reverse index, no "used by" cue, no scan-based problems. A missing partial is the engine's own render failure, surfaced as a diagnostic that names the partial with Create and Pick actions in the Workbench, and as a refused Literature Note render with an Open template workbench action in the vault. A note with a silent hole was rejected in favour of a refused write.

## Mixed-language rendering

The facade dispatches by registered name and gives Liquid precedence when both languages define it. Liquid's in-memory filesystem supplies a bridge tag whose read owns name resolution, so a missing partial raises a typed error with the name. The file adapter supplies both synchronous and asynchronous methods because the LiquidJS interface requires both. Read location rows and columns as one-based positions.

Legacy Citation Template conversion compares each variant's inline output with the replaced legacy render before the caller writes it. A conversion render failure becomes a refusal the prompt can report while the legacy files stay available.

Serialize a manifest even for the default language so template source beginning with its own fence survives a round trip.

Keep the gesture names local to the fold because the database package depends on the template engine.

A Shared Partial cannot take a registered template slot name because the facade has one namespace. Keep the Citation Template name and the legacy note slots reserved, including the Annotation Section's slot. Check duplicate names without case so manually created files cannot collide on a case-insensitive filesystem. Leave a bare legacy file named `zotlit-citation.liquid.md` unrecognized because it cannot become a partial of that name.

Store the conversion result with a null document when there were no Literature Note slots to fold. Keep legacy files that failed to move to trash in the pending cleanup list so Welcome can retry. Read older results with an empty list.

Route the command, Citation settings row, and Template Workbench through one open action. Materialize the built-in source on the first open so the user edits the text they already see. Reset moves the customized document to trash.

Keep bare legacy registration available until the converter replaces the files. A Shared Partial document wins over its legacy file so the later trash event cannot unregister the new document. Liquid wins a mixed-language pair and the unconverted Eta source stays in the vault. Reconcile the Citation Template on every full rebuild so a vault without its file still registers the bundled source.

Report invalid names and case-only conflicts separately, and leave those entries in the bundle. Validate a pasted name before using it as a path.

## Template folder reconciliation

Use the stored folder's spelling because the scanner compares exact paths, even on a case-folding filesystem.

Open an existing Citation Template without replacing it. A Shared Partial file that the parser rejects still owns its name, but its unreadable source cannot be bundled. An inert file with readable source can travel because the recipient's JavaScript Templates setting controls its execution.

## Citations in Imported Notes

Use the cited Group Library when a URI names one, even if the note's Library has the same key. Prefer a live Citation Key, then look for an embedded key against each cited URI, then show a parseable Item key with a question mark. Keep raw citation HTML when every reference lacks a usable key.

Unload stops a waiting caller and lets an admitted partial write finish. Keep the engine runner available until an active unpack's Scope closes.

The vault editor reports a manifest's transported partials until Unpack
partials puts them in vault files. After the corresponding vault files exist,
remove their manifest entries in one undo step and leave the rest of
the authored bytes in place.

## Partial Placeholder boundaries

The
Liquid scanner recognizes a closed `render` or `include` with a quoted
name. The Eta parser recognizes a closed tag containing one direct
`include` call with a string name. Leave dynamic names and other call
shapes as source.

## Preview data choices

Restoring Sample Item
dates needs Temporal, which the plugin installs on a host that lacks it
before it loads a feature module. Keep the bundled
highlight's page label as the Annotation citation locator. A missing
label is a fixture defect. Supply the literal leading or trailing
space in affix examples because the formatter preserves the input
and Pandoc needs a separator.

Build the Annotation's citation during render from the parent Item and
page label using the main Citation Variant. Leave the value absent without
a Citation Template or a parent citation key.

Show one open Partial Placeholder preview per pane. Render through the host
for the pane's caller data, and stop observing the partial when no preview
is open. Without a host, calls remain editable source.

Use the vault's full registry for partial suggestions when it is
available. Without a partials host, suggestions use the draft's
dependency scan and have no creation action.

### Extract a Shared Partial from the editor

Liquid's `render` opens an isolated
scope, so pass `zt` by name. Include the clipboard actions because the
custom menu takes the place of Electron's context menu.

Replace the selection in one history entry. Undo restores the text and keeps
the file. If the document changes while the name prompt is open, keep the
editor text because the old offsets may select different text. The created
Shared Partial remains available.

A document absent from the partial registry does
not get a partial editor because no render can call it.

Preserve the document's language and emit a manifest so a leading delimiter in the selection remains body content. A language change edits the manifest while the reader rewrites the template. During unpack, keep an existing file with the same spelling and drop its bundled entry. If only a different-case file exists or the write refuses, retain the bundled entry and report the outcome.

Classify a file as the Citation Template or a Shared Partial only inside the
template folder, where the registry scans it. A same-named note elsewhere
uses the Profile tabs.

Replace the selection only after a
successful write.

Remember the last nondefault caller and Profile by Partial path on this
device. This preference stays off vault sync.
