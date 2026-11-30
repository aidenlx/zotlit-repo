# Annotation drafts and pending writes stay in memory, one draft per field

Zotero is the source of truth for Annotation existence and saved content. ZotLit keeps per-field **Annotation Drafts** (comment, tags, Quoted Text) and session-scoped pending writes in shared repository memory, while every surface draws submitted writes as **Pending Proposals** until they settle ([ADR 0064](0064-surfaces-draw-pending-proposals-from-query-core-mutation-variables.md)).

## Decision

- **One in-memory draft per `(database, Annotation, field)`.** Comment, Quoted Text, and tag drafts save, hold, conflict, and discard independently, while writes on one Annotation still serialize one at a time. A database identity switch hides drafts from the retired database and closes their editors without submitting. Confirmed deletion in Zotero removes the card/mark, closes its editor, and discards its drafts and timers. Unsubmitted drafts are lost on shutdown; startup reads Zotero's saved state.
- **Text field autosave and explicit held save.** Comment and Quoted Text submit after a 1 s typing pause or 10 s burst limit from the first unsaved edit, and immediately on blur, `Mod+Enter` (via Obsidian `Scope`, keeping editor open), Escape (closing editor), or view close (saving continues on the repository Scope). One request runs per Annotation while newer typing replaces the queued value. If editing becomes unavailable, Zotero refuses authorization, or a response is lost, the draft stays held for explicit **Save** (per [ADR 0062](0062-editing-requires-a-remembered-authorization-and-allow-leaves-zotlit-read-only.md), only a held draft waits for explicit save). A Write Conflict compares only its own field; a remote value already equal to the draft ends the draft with no write. Tag drafts follow [ADR 0089](0089-annotation-tags-save-once-per-session-merge-by-name-and-draw-pending-proposals.md).
- **Local API wire contracts and Scope order.**
  - Create sends a one-object batch POST with a fresh 32-char hex write token, omitting key/version, with `annotationType` first so Zotero's ordered setters succeed.
  - Patch sends the bare item key with exact object version, then reads the single Annotation back for its new version (invalidating the collection if that read fails). Empty string clears Comment or Quoted Text; Quoted Text edits preserve position and Sort Index.
  - Delete sends `If-Unmodified-Since-Version`. Precondition refusals enter the changed-copy conflict path; preflight refusals send no write.
  - Acquire the Reader Surface Model registry before the write runner so scope closure waits for in-flight writes (allowing a Text Draft to commit during close) before disposing state.
- **Accepted native concurrency risk.** Overlapping edits to the same Annotation in Zotero and Obsidian can still overwrite without conflict due to unresolved Zotero Local API races (#1165). Users are warned in [edit-pdf-annotations.mdx](../../../docs/content/docs/how-to/edit-pdf-annotations.mdx) to edit in one app at a time; conflict handling and paired race reproductions stay in place.

## Considered Options

- **Show confirmed data while pending, with special cases for Geometry Edits and silent comment saves** (former ADR 0048): replaced by uniform Pending Proposals from Query Core mutation variables in [ADR 0064](0064-surfaces-draw-pending-proposals-from-query-core-mutation-variables.md).
- **Durable on-disk pending queue and creation reconciliation** (former ADR 0039): dropped for a simpler session-only memory model where uncertain writes prompt an ordinary Zotero refresh.
- **Single shared draft across all fields of an Annotation**: caused a comment Write Conflict to block tag or Quoted Text edits.

## Consequences

- Each due autosave runs on a separate fiber in the repository Scope so saves outlive their timer and view close.
- Implementation and paired proofs live under `packages/annotations/src/obsidian/annotation-repository/`, [paired-reader-session.ts](../../../../packages/e2e/src/paired-reader-session.ts), [paired-mark-handles.e2e.ts](../../../../packages/e2e/src/paired-mark-handles.e2e.ts), and [paired-annotation-sync.e2e.ts](../../../../packages/e2e/src/paired-annotation-sync.e2e.ts).
