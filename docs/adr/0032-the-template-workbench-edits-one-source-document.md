# The Template Workbench edits one source document

The Template Workbench View presents one Profile document through body and
Annotation editors, Properties, Details, and Advanced. In the
[#930 design session](https://github.com/aidenlx/zotlit/issues/930), we chose
the complete source text as the authority, with parsed values as a derived
view. Every form or editor change applies a targeted source edit, preserving
unrelated bytes, including YAML comments, key order, quoting, and line
endings; saves write that source. This preserves hand-written documents
across the different editing surfaces, at the cost of source mapping and
targeted YAML edits instead of whole-manifest serialization.

All surfaces share one document undo history, including text edits, form
changes, row operations, and structural actions. Switching Advanced on or
off preserves that history and adds no undo step. Save preserves history
and marks the saved source. Invalid drafts remain editable in memory; the
Obsidian editor autosaves the file and shows document and Profile validation
errors in Problems and on the settings row
([ADR 0045](0045-the-profile-editor-is-a-dedicated-view-beside-the-markdown-view.md)),
while errors found only during preview remain separate.

Recovery follows KISS. The active editor keeps the user's text while
validation fails, and form refresh waits for a valid document.
The user repairs the text in the current editor, uses Undo, or opens
Advanced. YAML that a form cannot safely edit remains available in
Advanced with its source preserved. Use the existing parser and one
cohesive editing core as the starting point.

Rule rows edit values stored under `value` in the YAML manifest. A
hand-written `value` may use any YAML form the manifest parser reads, such as
a block mapping or plain text; the Workbench reports a rule only when the
manifest cannot read it. The property editor displays the rule as JSON with
two-space indentation of the value its text reads as, and on edit stores that
value as compact JSON (so comments inside that one rule do not survive its
first edit, while other entries keep their bytes). Draft snapshots,
including formatting-only changes, belong to the same document undo history.

A manifest scalar that a pane edits — the note name and a Liquid property
rule — shows the text YAML reads, without its quotes or escapes. Every edit
stores a YAML spelling that reads back as the typed text: the scalar keeps
its quoting while that quoting holds the text, and otherwise takes the first
of plain, single-quoted, and double-quoted that does. A note name written as
a one-line block scalar is edited as its line, which YAML holds as written.
The controller chooses this rule for each slice, so typed text cannot make
the manifest invalid
([discussion #1197](https://github.com/aidenlx/zotlit/discussions/1197)). The
JSON authoring syntax from the
[#938 ruling](https://github.com/aidenlx/zotlit/issues/938#issuecomment-5468828547)
retains the shared source as authority, with JSON-e as the evaluation
language. Fixtures and starter rules change with implementation; migration is
outside scope because this beta has not shipped.

The Workbench core owns document edit rules, history, source mapping, and
structural editor extensions, while the Obsidian host supplies layout, popup
presentation, and file access. The three-column layout and default depth from
[#938](https://github.com/aidenlx/zotlit/issues/938), the language
interactions from [#932](https://github.com/aidenlx/zotlit/issues/932), and
the Annotation tab from
[ADR 0041](0041-annotation-format-has-its-own-workbench-tab.md) are the
shell's settled inputs. The Workbench work is under [#863](https://github.com/aidenlx/zotlit/issues/863).

## Eta tag boundaries in the shared editor

The Workbench uses a Lezer grammar for Eta tag boundaries. It keeps the
tag body as tokens for range detection and lets the Eta engine interpret
the body. Strings and block comments consume embedded closing delimiters
so an embedded delimiter cannot end the editor's tag range. An unfinished
tag still gives the completion engine a body range, so suggestions work
as the author types before entering the closing delimiter. The parser
and range functions run without editor state or DOM dependencies. This
lets editor input and other template tools use the same ranges.

## Document controller and slice ownership

The last valid engine and language stay available during repair. Changing
language edits the manifest and leaves the source for the author to rewrite.

Preserve the document's CRLF or LF convention on save
and render. Split inserted text into lines so LF from an editor
does not become a literal character in a CRLF line. Reconcile disk text
as an undoable edit without writing the same change back. Replace the
changed span only and keep matching text in place.

Place a new key at the end without
moving existing keys. The Match field can read authored YAML
as well as the JSON form it writes.

### YAML edits and slice text

The JSON scanner's token constants mirror ambient
const enums that verbatim module syntax cannot import.

In a standalone Preview, Update uses a synthesized note and assumes a
free filename. The vault resolves collisions when it saves.

### Name and Properties forms

The Default Profile's vault bindings are read-only
here because the host owns their settings. A connected host supplies its
effective values and installed CSL styles; standalone uses the built-in
defaults and a style ID field. Keep a stored style visible
even when it is absent from the installed list.

Remove an
optional string key when cleared. Restore inherited values by removing
the override key.

Read drag state
through refs because consecutive drag events can arrive before a render.
Use the pointer position when Chromium omits the related target.
