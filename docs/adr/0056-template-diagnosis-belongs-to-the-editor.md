# Template diagnosis belongs to the editor

The citation-template walkthrough showed a missing partial's name,
explanation, and two recovery actions squeezed into one source-line widget.
The preview repeated the failure. Researchers need room to read an
explanation and choose a repair while they edit the template.

The editor owns a dedicated Problems area for detailed template diagnosis
and repair suggestions. Source locations carry short markers that open the
corresponding problem. The preview names the effect on its result and links
to that same explanation. This keeps diagnosis available when the editor is
open without a preview pane and gives detailed guidance a stable home outside
the source text.

Expansion follows the reader's action. Automatic previews show a compact
problem summary while preserving editor focus, cursor, and scroll. Selecting
Show problem or a source marker, a failed explicit Run, and opening the
Workbench from a failed note operation expand the explanation. Later
automatic results preserve the reader's open or collapsed choice. A template
can be temporarily invalid while the reader types; this behavior keeps that
editing stable and provides immediate guidance after a deliberate failed
attempt.

Diagnosis leads with a plain explanation and a text suggestion for what to
check or change. The Problems area performs no repair at all — every diagnosis
keeps text suggestions alone, and readers make repairs through the normal
editor and settings; diagnostic controls serve navigation, disclosure, and
reporting. Unpack partials lives in the editor's Partials menu (beside the
vault's partials and New partial, offered only while the open document carries
bundled partials), and the `bundled-partial` problem names that route in its
suggestion. This keeps the Problems area simple and avoids a second set of
editing workflows.

The repair location is separate from the engine's reported location and is
verified by one rule: the source this render read holds a call naming the
template the engine blamed, or the partial it could not resolve. That call is
the repair target and outranks the part the failure was reported under,
because a failure inside a called template (such as the walkthrough's Citation
text error caused by data from its calling note) is repaired where it was
called. A template the engine never resolved gets no reported location at all, since nothing was read there,
and a caller is recorded only when the failure names a document path rather
than a placeholder reference. Everything else leaves the repair location
absent and says so. A source that spells the blamed template at
several calls leaves the location absent (the exception is an unresolved
partial, where every call naming it is broken by the same missing document so
the first call is the target). Unknown failures get a plain fallback
explanation with their original evidence; unavailable locations are stated
explicitly. Technical details start collapsed, with Copy error report
available beside the disclosure.

The copied report keeps the error classes, the reported location and source
excerpt where the engine gives a position, and the original engine message of
a failed parse of a template source. Unavailable fields are marked explicitly. The report's own
labels and its `unavailable` marker stay English whatever language the
explanation above them is read in, keeping pasted reports comparable alongside
untranslated engine output, while the explanation, disclosure label, and
reporting controls stay localized. The report remains tied to that attempt
while the reader edits or changes the selection. Technical details shows the
exact report text, and Copy error report remains available while that
disclosure is collapsed. This gives issue investigation the original evidence while researchers can work from the plain explanation.
Researchers paste the copied report in public forums to ask for help, so its
text comes from the template sources and from ZotLit, never from template data:
the message of a failure while the template runs with data stays on their
computer, and each template file is named without its vault folders.

Preview retention is per preview surface. One attempt renders the note name,
the note body, the annotation, the Citation text, and a Shared Partial apart:
the note name renders first in its own guarded step ahead of the note body, so
a mistake in the Filename Template leaves the body, Managed Frontmatter, and
Managed Region on screen, while a mistake elsewhere leaves the last working
note name standing, and a note that failed beside a working annotation keeps
the last working note while the annotation updates. The render diagnostic's
`part` names the failed surface and outranks the captured rendering root when
the explanation names the object (the part is evidence from the renderer,
while the root only records which data the reader had open); a surface that
produced nothing plus a diagnostic naming it is what a preview reads as that
surface's failure. Preview failures retain the last successful output for the
same Template Document and preview selection, labeled Showing the last
successful preview; a change to the Template Document, Item, Annotation,
example, root, caller Profile, mode, or variant shows Preview unavailable when
the retained output no longer matches. This gives the researcher a useful comparison while repairing source and keeps output from another preview selection out of that comparison. A document that fails to parse is a
separate failure input from a paused or not-yet-ready hold: it takes the
retained-preview sentence and offers Show problem like a render failure, while
other holds, on-demand waits, and pending live checks keep their own wording. One sentence over both causes was the wrong-cause failure the design guide names.

The area shows one full explanation at a time with a selector for detected
problems. A problem's identity holds no offset — typing above a failed call
shifts offsets without repairing it, and an identity that moved with them
read as a repair the reader never made — so what distinguishes two problems is
the code, the named object, and the reported section; a failure with no
verified object or repair call is its own problem each time (equal message
text alone establishes nothing). Occurrences group when their cause and repair
target match. Counts name the problems found, including when a parser can only
report its first error. A compact area follows the first problem found; an
open area holds the selected problem from the moment it opens (whether chosen
or first) so checks do not change the explanation under the reader, and lets
go once a check finds nothing at all or the reader reclaims the area. If the
held problem resolves while others remain, its resolved state offers Next
problem so the reader controls the change of explanation; a check that finds
nothing ends the reading so the next failure arrives as itself rather than as
a resolved state with Next problem.

Source and Problems share the editor. An open Problems area takes a settled
CSS share of the editor pane (rather than measuring content height in
JavaScript), set by a draggable, keyboard-accessible divider and retained
through content changes, switching problems, checks, and reopening without
shifting source. Expand — or a pane with no room for the split — gives the
explanation the whole pane while source keeps a flexible height; navigating to
the source leaves Expand behind and returns the area to its settled share
first so it never sends the reader to hidden source. Reporting controls stay
outside the scrolling explanation, and long labels wrap to keep them reachable.

Edits await the next automatic check, or Run in on-demand mode. Only a
successful applicable check clears the failure and publishes new output;
superseded or abandoned attempts cannot replace the current result or report.
An open Problems area keeps its share and shows No problems found in this
preview until the reader returns to the template or collapses it. The
inspected failure remains available as Copy last error report. A collapsed
area clears its warning and stays collapsed after success.

## Considered options

- **Detailed guidance in the preview:** meets the researcher where they
  inspect the result, but competes with that result and needs another route
  when the preview pane is closed.
- **An expanded block below the source line:** keeps one local error close
  to its source, but moves source text as problems appear and becomes harder
  to follow with repeated errors or errors in another template file.
- **Expand on every detected problem:** makes each explanation visible,
  but temporary editing errors repeatedly change the available source space.
- **Expand only on request:** gives the reader full control of space,
  but adds a step after an explicit failed attempt.
- **Engine message first:** gives template experts the original detail
  immediately, but asks other researchers to translate it into a repair.
- **Copy only the friendly explanation:** produces a short report, but
  loses the engine evidence and failed-attempt context needed to investigate.
- **Clear the preview on every failure:** makes the failed state
  unambiguous, but removes the last working output during a repair.
- **Repair buttons inside Problems:** shorten some fixes, but duplicate
  editor and settings workflows and add mutation handling to diagnosis.
- **Expand every problem:** exposes all explanations at once, but competes
  for reading space. One selected explanation leaves room for suggestions.
- **Keep a split at every size or collapse it automatically on success:**
  preserves simultaneous context or reclaims space sooner, but squeezes the
  explanation or moves the editor during a repair.

## Consequences

The Problems area uses editor space when expanded. Its space limits need to
preserve useful editing room. Diagnostics need structured causes and repair
targets for specific guidance, and captured technical context for reporting.
A source hash identifies content, not a unique attempt.
Selection matching uses the preview's rendering root;
moving focus within the field explorer leaves that identity intact. The
detected-problem selector extends the first-only validation presentation in
[ADR 0032](0032-the-template-workbench-edits-one-source-document.md); parsers can still
stop at their first error. Draft saving and note-operation retry behavior
remain independent of preview success. Diagnostic suggestions require no
repair-command registry or mutation handlers.

This extends the local Annotation-format diagnosis in
[ADR 0041](0041-annotation-format-has-its-own-workbench-tab.md) and follows the
Workbench UI boundary in
[ADR 0044](0044-workbench-ui-is-headless-and-hosts-own-the-look.md).

A missing Shared Partial found during a Profile render carries that Profile document's path so the recovery action opens the call site. Keep it a subtype of the missing-template error so existing preview, notice, and CLI readers can handle it.

Carry the captured refusal diagnostic and report with a recovery request. Open the document that contains the unresolved call, or the Default Profile when the failure names no document. Explain the captured failure on arrival because a later check can report a different problem.

Use structured template names when attributing an engine error. Lazy template data can throw an application error whose message mentions a path, so a path in the message cannot identify the failing template.

## Attribution and retained repair marks

When two attempts report a failure, deduplicate by structured cause, never
by equal message text.

### Report capture and preview retention

Give attempt sequence its own identity because two attempts can read
identical bytes. A successful empty string is output.

When a host explains diagnostics in its own status line, use the shared
underline-only extension. CodeMirror suppresses the hover tooltip when
the filter returns no list. An empty list still creates the tooltip.

If Copy error report fails, open Technical details so the existing
report can be selected and copied manually.

### Problems layout and navigation

Keep the explanation scroll surface keyboard-focusable and draw its focus ring inside because Obsidian suppresses outlines. If a parser check runs before Temporal is available, capture its report on the next eligible render.
