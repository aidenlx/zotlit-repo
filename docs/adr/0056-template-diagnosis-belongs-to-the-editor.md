# Template diagnosis belongs to the editor

A template failure once showed a missing partial's name, an explanation and two repair actions squeezed into one source-line widget, and the preview repeated it. So the Template Workbench editor owns a Problems area that leads with a plain explanation and a text suggestion; source markers and the preview link to it. Researchers need room to read and choose a repair while they edit, also with the preview pane closed. The copied error report is for forums where researchers ask for help, so it carries the engine's evidence that is safe to share and leaves out their Zotero data and vault folders.

## Considered Options

- **Detailed guidance in the preview:** competes with the result, and needs another route when the preview is closed.
- **An expanded block below the source line:** moves source text as problems appear, and is hard to follow with several errors or an error in another template file.
- **Expand on every detected problem:** temporary errors while the reader types keep changing the source space.
- **Expand only on request:** adds a step after a deliberate failed attempt, such as a failed Run.
- **Expand every problem at once:** the explanations compete for reading space; one selected explanation leaves room for its suggestion.
- **Keep the split at every size, or collapse it on success:** squeezes the explanation, or moves the editor during a repair.
- **Engine message first:** asks researchers who are not template experts to translate it into a repair.
- **Copy only the friendly explanation:** loses the evidence that a helper needs.
- **Copy the raw engine evidence:** an engine message, a cause or a stack can quote the item data that a template failed on, and researchers paste the report in public.
- **Clear the preview on every failure:** removes the last working output during a repair.
- **Repair buttons inside Problems:** duplicate editor and settings workflows and add mutation handling to diagnosis.

## Consequences

- The Problems area performs no repair: every diagnosis keeps text suggestions alone.
- Expansion follows the reader's action: Show problem, a source marker, a failed Run, or an arrival from a failed note operation. Automatic checks keep the area as the reader left it, because a template is often invalid for a moment while the reader types.
- The note name renders in its own step ahead of the note body, so a mistake in the Filename Template leaves the body on screen and a mistake elsewhere leaves the last working note name.
- A document that fails to parse is worded apart from a paused or waiting check: one sentence for both named the wrong cause.
- The repair target is a call in the source that this render read, naming the template the engine blamed. Attribution uses structured template names, never a path in an engine message.
- When two attempts report a failure, deduplicate by structured cause, never by equal message text. A problem's identity holds no offset.
- An open Problems area holds the selected problem until a check finds nothing or the reader reclaims the area.
- Only a successful applicable check clears the failure and publishes new output. Preview failures keep the last successful output for the same Template Document and preview selection.
- The report's labels and its `unavailable` marker stay English whatever the UI language, so pasted reports stay comparable.
- A missing Shared Partial keeps the path of the Profile document that calls it, and stays a subtype of the missing-template error.
- An attempt has its own sequence, because two attempts can read identical bytes.
- A source that names the blamed template at several calls leaves the repair target absent, except an unresolved partial, whose first call is the target. A template the engine never resolved gets no reported location.
- Copy error report stays available while Technical details is collapsed. If the copy fails, Technical details opens so that the report can be copied by hand.
- Opening the Workbench from a failed note operation carries the captured diagnostic and report, opens the document with the unresolved call (or the Default Profile), and explains the captured failure on arrival, because a later check can report a different problem.
- A successful empty string is output. Draft saving and note-operation retry do not wait for a successful preview.
- A host that explains diagnostics in its own status line uses the shared underline-only extension, because CodeMirror still creates a tooltip for an empty list.
- A parser check that runs before Temporal is available captures its report at the next eligible render.
- The explanation scroll surface stays keyboard-focusable and draws its focus ring inside, because Obsidian suppresses outlines.
