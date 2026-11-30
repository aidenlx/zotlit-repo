# Annotation Tags save once per session, merge by name, and draw Pending Proposals

Annotation Tags are edited inline in discrete sessions started from explicit controls (the Annotation Card's tag toggle or the Mark Popup's tag verb, never by clicking a tag chip). Closing a session sends one merged full-list Local API write and immediately draws the merged tags as a **Pending Proposal** until settlement ([ADR 0064](0064-surfaces-draw-pending-proposals-from-query-core-mutation-variables.md)).

## Decision

- **Session lifecycle and surface behavior.** Enter adds one typed tag name (commas are ordinary characters; exact case-sensitive duplicates are ignored; suggestions load once from the Annotation's Library). Blur or toggle adds any remaining typed text before saving; Escape discards uncommitted typed text (respecting IME composition).
  - **Annotation Card:** blur saves the session and keeps the editor open (read-only while saving) for the next session, matching the card's comment editor ([ADR 0061](0061-the-annotation-view-owns-its-card-selection.md)); Escape, a second toggle press, or a Card Selection change saves and closes.
  - **Mark Popup:** blur, second tag-verb press, mark change, popup hide, or unmount saves and closes at once onto Pending Proposal chips. Tag and comment editors are mutually exclusive in the Mark Popup.
- **Name-based merge and single retry (no Write Conflict).** At session close, the repository applies the session's added and removed names to Zotero's current confirmed tags and sends the full list (Zotero replaces the field). Kept tags preserve their numeric tag types; new tags are manual; automatic tags can be removed. Unrelated Zotero tag changes survive the merge; a version precondition refusal (412) re-reads the Annotation and reapplies the same name diff once, holding the draft as a failed save only on a second failure. An unchanged session sends no write.
- **Reversible per-session History Step.** One tag session produces one History Step whose undo/redo reverses its added and removed names (with original tag types) against Zotero's current tag list, replacing [ADR 0059](0059-annotation-history-is-per-attachment-checked-by-field-value-and-restores-under-a-new-key.md)'s exact-field check for tags alone.
- **Authorization and held drafts.** Follows [ADR 0087](0087-annotation-drafts-and-pending-writes-stay-in-memory-per-field.md) and [ADR 0062](0062-editing-requires-a-remembered-authorization-and-allow-leaves-zotlit-read-only.md): if editing becomes unavailable, Zotero refuses, or the reply is lost, the changed draft stays held after the session ends until the researcher selects **Save tags** (or **Discard**). Read-only mode still renders tag chips and toggles the Annotation Filter on click ([ADR 0047](0047-annotation-reading-is-continuous-and-editing-is-an-added-capability.md)).

## Considered Options

- **Keep the tag editor open in a disabled saving state until read-back** (former ADR 0063): dropped in [ADR 0064](0064-surfaces-draw-pending-proposals-from-query-core-mutation-variables.md) once Pending Proposals let the Mark Popup close immediately onto pending chips without flickering back to old tags.
- **One write per added or removed chip**: creates excessive pending states, History Steps, and conflicts.
- **Typing-pause autosave**: tags are discrete tokens with no typing burst to protect.
- **Whole-list conflict panel**: forces users to choose between lists that merge cleanly by name.

## Consequences

- The Template Workbench's chip input shares the same tags input component (ignoring exact duplicates and trimming accepted suggestions).
- A card whose saved tags no longer match the active Annotation Filter leaves the filtered list once confirmed.
- Implementation and paired proofs live in [tag-editor.tsx](../../../../packages/annotations/src/obsidian/annot-view/tag-editor.tsx), [card-controls.ts](../../../../packages/annotations/src/obsidian/annot-view/card-controls.ts), [paired-annotation-sync.e2e.ts](../../../../packages/e2e/src/paired-annotation-sync.e2e.ts), and [paired-annotation-history.e2e.ts](../../../../packages/e2e/src/paired-annotation-history.e2e.ts).
