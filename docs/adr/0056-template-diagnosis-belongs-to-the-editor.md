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
reporting. This keeps the Problems area simple and avoids a second set of
editing workflows.

The copied report remains suitable for the existing debug-log collection
workflow; full logs and template-data exports remain separate, explicit
collection steps. The report is a bounded local record for inspection and
manual sharing.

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
preserve useful editing room.

This extends the local Annotation-format diagnosis in
[ADR 0041](0041-annotation-format-has-its-own-workbench-tab.md) and follows the
Workbench UI boundary in
[ADR 0044](0044-workbench-ui-is-headless-and-hosts-own-the-look.md).
