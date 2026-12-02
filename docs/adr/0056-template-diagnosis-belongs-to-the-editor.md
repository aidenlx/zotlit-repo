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

The copied report preserves the original engine message and available error
name, stack, causes, source excerpt, and reported location. It captures the
caller and repair target separately, together with the failure time, trigger,
Template Document and section, template language, rendering root and options,
selected Item/Annotation/example reference, and available ZotLit, host, and
engine versions. Unavailable fields are marked explicitly. The report's own
labels and its `unavailable` marker stay English whatever language the
explanation above them is read in, keeping pasted reports comparable alongside
untranslated engine output, while the explanation, disclosure label, and
reporting controls stay localized. The report remains tied to that attempt
while the reader edits or changes the selection. Technical details shows the
exact report text, and Copy error report remains available while that
disclosure is collapsed. This gives issue investigation the original evidence while researchers can work from the plain explanation. Ask the community links to the existing community
page beside Copy error report, giving the reader a direct route to help.
The copied report remains suitable for the existing debug-log collection
workflow; full logs and template-data exports remain separate, explicit
collection steps. The report is a bounded local record for inspection and
manual sharing.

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
first so it never sends the reader to hidden source. Return to template exits
the reading by reclaiming the area and returning the caret where the reader
left it, and one ghost chevron opens or closes the area and restores source
focus. Verified source ranges carry persistent CodeMirror lint underlines,
independent of the explanation's disclosure state. A red dot in a narrow left
gutter opens the line's diagnosis in Problems; that panel owns the
explanation. Reporting controls stay outside the scrolling explanation, and
long labels wrap to keep them reachable.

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
The current render path reduces errors to their message and publishes result
identities without retaining the failed request. Capture the original error
detail before that reduction and pair it with the attempt's source and
preview context. A source hash identifies content, not a unique attempt.
The existing CLI's preservation of engine source context
provides a precedent for this capture. The preview needs separate records
for the latest failure and the last successful output; a runtime failure
currently replaces the successful result with empty output. Capture the
attempt's triggering action to distinguish explicit Run failures from
automatic failures. Selection matching uses the preview's rendering root;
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
Implementation scope and acceptance criteria live in
[spec #1078](https://github.com/aidenlx/zotlit/issues/1078).

A missing Shared Partial found during a Profile render carries that Profile document's path so the recovery action opens the call site. Keep it a subtype of the missing-template error so existing preview, notice, and CLI readers can handle it. Prefer the engine's structured source span when present. For Eta and other errors that report only line and column, locate the character in the source passed to the engine. Leave the span absent when there is no position. Unwrap Template service errors at plain call sites so their readers keep the external exception and diagnostic shape.

Carry the captured refusal diagnostic and report with a recovery request. Open the document that contains the unresolved call, or the Default Profile when the failure names no document. Explain the captured failure on arrival because a later check can report a different problem. At the synchronous Template and Profile edges, preserve the original cause so plain callers can still read the engine's diagnostics.

Use structured template names when attributing an engine error. Lazy template data can throw an application error whose message mentions a path, so a path in the message cannot identify the failing template. Traverse error causes, LiquidJS original errors, and arrays of errors nearest-first. Preserve a typed inert failure. Use the recorded compile error for a named template whether it was called directly or reached through an include. Keep the message, engine excerpt, and source span when available.

## Attribution and retained repair marks

Treat the engine location, the document that contains the call, and
the call's source range as separate facts. Use the Liquid token to locate
the failure within the template the engine named. A named Template
error can supply the template identity alone. Keep Eta's message as
diagnostic text without inferring a structured offset. A synthetic
document reference supplies no vault path. Use a verified unique call
for a failure in a named template. If the named partial is missing,
use the first call because each call needs the same repair. Citation
input mismatch requires runtime evidence and a verified caller. When
two attempts report a failure, deduplicate by structured cause, never
by equal message text.

Find a retained mark in the author's current text only while it still
holds the failed value. A Liquid token's source text must occur
uniquely. A single-line block scalar can omit the trailing newline YAML
added for the engine. A JSON-e mark requires both the reported path
and the same value at that path. Narrow a single-operator fault to an
unknown operator key or its lone expression when that gives sufficient
evidence. Missing required branches and ambiguous paths keep the
whole node because a sibling with the same key may have succeeded.
[Render attribution](../../packages/template-workbench/src/core/render/call-attribution.ts) · [Repair marks](../../packages/template-workbench/src/core/render/locate.ts)

### Report capture and preview retention

Capture the failure and context from the same attempt. Technical details
and Copy error report use one serializer. Walk causes breadth-first
through `cause`, Liquid's non-enumerable `originalError`, and aggregate
`errors`. A plain wrapper can lead to an Error, so follow its links and
record only the Errors. Capture source excerpts and raw engine text
before reducing the failure to a diagnostic code. Keep host copy in
the localized code and parameters. For a parser problem, use the same
report with its source revision and diagnostic range. No render attempt
or Item appears if the parser stopped the run. Preserve multiline
evidence as separate text blocks.

Give attempt sequence its own identity because two attempts can read
identical bytes. A source hash tracks the revision, while preview
retention matches the selected data, caller and mode across edits.
Keep the newest output for each surface. The note's Properties and
Annotation marks stay with its body. A successful empty string is
output. A complete result keeps its object identity so subscribers
can recognize it as the same publication.

Render the note name and Annotation Section independently before the
note body. Keep a failure on its own surface and let the other
surfaces finish. A note-name repair offset refers to the decoded scalar
text the pane shows. A whole-document search could find the same
partial in an unrelated body call, so it cannot supply that repair mark.
Use verified call text to identify a repair independently of its offset.
For a Properties row, show the innermost engine message because the
row already identifies the entry.
[Error report](../../packages/template-workbench/src/core/render/problem-report.ts) · [Render result](../../packages/template-workbench/src/core/render/result.ts)

When a host explains diagnostics in its own status line, use the shared
underline-only extension. CodeMirror suppresses the hover tooltip when
the filter returns no list. An empty list still creates the tooltip.
[Underline-only diagnostics](../../packages/template-workbench/src/obsidian/workbench-ui/underline-lint.ts)

If Copy error report fails, open Technical details so the existing
report can be selected and copied manually. Keep the action controls
outside the scrolling explanation so they remain reachable.
[Problems area tests](../../packages/template-workbench/src/obsidian/workbench-ui/problems.test.ts)

### Problem reading and source navigation

Present parser and renderer findings through one Problems area. Count
only findings the checks reported because a parser can stop at the
first error. Localize the condition and recovery from the finding code
and parameters. Keep the engine's wording as evidence. A finding tied
to a preview surface uses that surface as its subject before the
input root. Group occurrences only when the problem and repair identity
agree. Grouping an engine failure also requires a reported source
location and captured cause. Retain each occurrence's own evidence.

Keep the selected identity stable while the open area receives new
checks. If that problem goes away while another remains, offer
Next problem without selecting it. Closing the area returns focus
and space to the editor. Automatic checks keep the current disclosure.
Open on an explicit failed attempt, source marker, or Show problem.
The explanation scrolls separately from its controls.

Capture parser reports only when the clock is available. In the browser
a first check can precede the Temporal polyfill. Keep the first report
for each current parser problem and discard its entry when it is no
longer found. Retain at most the last inspected report after repair,
so it remains available for copying. The selected problem's report
takes priority. Use the same report text for Technical details and
the clipboard.

Route a problem to the editable field, Properties row, or source pane
that can repair it. A verified call takes priority over the reported
render surface. When its source location is gone, keep the current
editor position and explain that the location is unavailable. Close
the explanation before moving the caret if it obscures source. Close
the Fields popup on a reveal so focus reaches the editing pane. A
repeat reveal uses a new selection request.

Source marks are available whether the Problems area is open or closed.
Convert verified locations to the pane's shown offsets and remove
trailing layout whitespace for JSON-e. Attach a property or filename
failure only to the pane that owns its expression. Mount a keyboard
control next to affected lines and drop that gutter when the pane
becomes clean.
[Problems area](../../packages/template-workbench/src/obsidian/workbench-ui/problems-footer.tsx) · [Problem grouping](../../packages/template-workbench/src/obsidian/workbench-ui/problems.ts) · [Repair routing](../../packages/template-workbench/src/obsidian/workbench-ui/problem-route.ts) · [Source diagnostics](../../packages/template-workbench/src/obsidian/workbench-ui/source-diagnostics.tsx)

### Workbench core render evidence

The core renders a Profile against an Item Snapshot without CSL processing. The view handles Citation Template and Shared Partial previews, and synthesizes a note for Update when the host has none. The result and scheduler share a source and snapshot identity stamp so the editor can discard stale output. Attribute errors against the exact source supplied to that render. The Workbench scans the caller's template calls to name a missing Partial and locate the call that reached it. On a later edit, find the source again and verify that the target still identifies the same call. For a missing Partial, use the first matching call. Use the JSON-e operator catalog to verify whether a JSON field identifies an operator. Locate a filename error in the note-name template shown by that pane, independent of how the manifest quoted it.

Capture document parser failures using the same report shape as render failures. Record the source revision and exception evidence once. The parser runs automatically on each edit, before a render has read an Item Snapshot, so the record carries no snapshot or engine location unless it has direct evidence.

### Problems layout and navigation

Keep the explanation scroll surface keyboard-focusable and draw its focus ring inside because Obsidian suppresses outlines. Put disclosure and reporting controls below that surface. The divider serves as the open area's top border and crosses its error mark. Allow long translated control labels and engine template names to wrap. Keep the report itself preformatted and scrollable in both directions so the caret in a source excerpt stays aligned.

Use the problem selector as the object heading when several problems exist. Keep the user's chosen pane size through checks, repairs, and reopening. Show each occurrence's engine location separately from the verified repair site. An unclassified failure shows the first line of its evidence while the full report retains stack and excerpt data. If a parser check runs before Temporal is available, capture its report on the next eligible render.

Repair routing closes Fields and preserves the current panel choices. It offers textual repair instructions. Navigate only to an insertion caret the user placed in a slice that still exists. When focus moves to a source call, announce the condition through the Problems status.

When a diagnosed field is inside collapsed Profile details, open the disclosure before revealing and focusing the control. Keep Show problem in the failure sentence as a link-style action.

The desktop renderer captures exception evidence before turning it into a diagnostic code and message. Keep the stack and source excerpt for the copied report. Share call attribution with the core renderer so both use the exact draft the failure read. A plain template declares its own language. An unparseable Profile uses Liquid for call scanning.

When a note operation refuses, offer to open the Template Document that supplied the failing call. Use the built-in Default if no document is named and present the arriving problem in that Workbench session.

Capture the Workbench report context once for each failure. A linked, pinned preview reports the Item it actually rendered. Keep a refused note operation's arriving report even when the editor's own check differs. Consume the arrival once and open its explanation. A deliberate request foregrounds the editor, while an attempt result leaves the reader in the current pane. When the manifest has no parsed field pane, route problems to available source. Keep form values from the last parsed manifest during repair. A new applicable success clears the active failure while the last inspected report remains readable. Measure the source and Problems region itself to place its explanation.

Use one native hover popup per host view and route its work through the leaf
runner. Native completion follows Obsidian's suggester keymap. Put a tag's
syntax and example in its documentation popup so completion rows stay
compact. The Workbench and Template Data Explorer share the native clipboard
operation.

Without an insertion target, Fields keeps path search available and
explains the disabled insert in its key hint and Mod+Enter notice.
Preview's Show problem uses the shared repair command. In both
panel layouts it focuses the failing Partial call, scrolls it into
view at the editor height floor, and announces the failure in the
editor status.

### Diagnostic identity and recovery

Use the same diagnostic record for Workbench renders and refused note
operations. Hosts localize the diagnostic code and parameters, while
preserving engine or host text when those fields cannot describe it.
Keep engine locations in the named template's own one-based coordinates.
A repair location identifies a verified call in the source that was
actually read. Keep the same call recognizable across offset changes.
An unknown call stays unknown. A missing Shared Partial is a typed
diagnostic. A Citation input mismatch requires runtime evidence of a
direct root read and a verified caller.

Name the failed pane so other surfaces keep their previous results.
Resolve JSON-e paths, Liquid spans and entry positions only against
matching authored text. A Managed Frontmatter diagnostic without a
responsible entry goes to Advanced. Preserve the caught engine evidence
and the failed render's source identity, Citation Variant, example,
Partial context and Profile. The source revision uses FNV-1a. Freeze
the attempt so later edits and selection changes cannot change its
report. Technical details and Copy error report use one serializer.
Capture parser refusals with the same record and mark missing values
unavailable.

Share the recovery notice across note operations. Give the Workbench
the captured refusal so it can explain a failure that a later check
does not reproduce. Open beside the originating leaf when it is supplied.
[Diagnostic](../../packages/notes/src/core/template/render-diagnostic.ts) ·
[Error report](../../packages/notes/src/core/template/render-report.ts)
