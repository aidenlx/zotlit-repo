# Surfaces draw Pending Proposals from query-core mutation variables

When a comment saved on blur, drawing only the confirmed record while a write was pending made the Mark Popup flash the old comment for one frame after the editor closed. Each surface had its own workaround for that gap: geometry drew the drag's proposal until the write settled, the tag editor stayed open in a saving state, and the comment editor had none. Instead of per-surface exceptions, one repository rule serves pending proposals across every surface, building on [root ADR 0060](../../../../docs/adr/0060-held-reads-are-realized-on-tanstack-query-core.md) and pairing with [ADR 0087](0087-annotation-drafts-and-pending-writes-stay-in-memory-per-field.md) and [ADR 0089](0089-annotation-tags-save-once-per-session-merge-by-name-and-draw-pending-proposals.md).

Every Annotation write that changes a field runs as a `@tanstack/query-core` mutation in the plugin's `MutationCache`. Its variables are the write's **Pending Proposal**: the comment, colour, tags, or position, sortIndex, and text that Zotero will store. The mutation's scope is the Annotation, so writes to one Annotation run in order, and a write that waits behind another is already `pending` with its variables. This follows TanStack's "optimistic updates via the UI" pattern: the query cache keeps only confirmed data, and the proposal is read from the pending mutations.

The repository's published list (`read()`, `peek()`, and the Held Read it announces) is the confirmed list with each pending mutation's fields applied over it, later writes over earlier ones. Everything that decides a write reads the confirmed list: versions, Write Conflicts, the tag merge, and History Steps. A proposal applies only over a list from the Zotero database that the write was sent to. The repository announces `annotations-changed` synchronously when a proposing write starts and when it settles, and the Annotation View and the PDF binding draw from `peek()` in the same task, so there is no frame between the closed editor and the new value. A confirmed write then draws what Zotero answered; a refused, conflicted, or lost write draws the confirmed value again and reports as before.

The tag editor closes at once onto the proposed chips. A Geometry Edit draws the Reader Surface State's drag proposal while the pointer is down and the repository's proposal from release, rounded as Zotero stores it. Pixels (the Excerpt Image) are announced only on confirmation. Delete and create keep their visible behaviour. The `MutationState` a surface reads for saving, failure, and verb stand-down is unchanged.

A comment saved behind a comment save in flight coalesces: a waiting comment mutation sends nothing when a later comment or delete write waits after it, or when its draft is gone or in conflict. Only the newest text reaches Zotero.

## Considered Options

- **Write the proposal into the query cache and roll it back on failure** (TanStack's "via the cache" pattern, rejected): the cache feeds versions, conflicts, the tag merge, and History Steps, which must see only confirmed values. Concurrent writes also need the rollback bookkeeping described in "Concurrent Optimistic Updates in React Query", which the scoped mutation variables make unnecessary.
- **A hand-rolled proposal map beside the query cache** (rejected): query-core already holds each write's variables, status, scope order, and settlement, and the repository already depends on it.
- **Keep per-surface exceptions and add one for the comment** (rejected): each new field would need its own gap fix, and the surfaces would disagree about what is saved.

## Consequences

- A filter, a note insertion, and a copy read the displayed record, so they see the Pending Proposal.
- The query-client service pins Query Core's focus to true. A mutation that waits in a scope starts only while Query Core counts the window focused, and with no mounted client it reads that from the document, which a minimised or covered window reports hidden. This keeps [root ADR 0060](../../../../docs/adr/0060-held-reads-are-realized-on-tanstack-query-core.md)'s rule of no focus tracking.
- A comment save applies its outcome to the draft before the next write on the Annotation starts, so a save queued behind a failed one is held for **Save comment**, as [ADR 0087](0087-annotation-drafts-and-pending-writes-stay-in-memory-per-field.md) specifies.
- `MutationState` reads its `pending` from the same mutation cache: an Annotation is pending from the moment a write is asked for until the last write queued on it settles, and names the write in flight. The repository keeps only the failure or conflict a settled write leaves standing, and announces `annotation-changed` in the same task as a write starts and settles. A queue of writes on one Annotation therefore never shows idle between them.
- One signal carries everything the repository holds about one Annotation beside its record. `annotation-changed` replaces `mutation-changed`, `comment-draft-changed`, `comment-draft-hidden`, and `annotation-deleted`. A surface re-reads one snapshot, `annotationState(key)`: the `MutationState`, the comment draft, the tag draft, `hidden` (a database switch hid a draft, so its editor closes with nothing to save), and `gone`. The record stays on `annotations-changed`.
- `gone` is true for every Annotation that a complete read no longer answers, with a draft or without, so the Annotation View and the Reader Surface State use one rule to close its editors and drop its record.
- One rule decides the tag names and the comment text that every surface draws (`shownTagNames`, `shownComment`): the draft's value while it is edited, held, or failed, and the record's value, which holds the Pending Proposal, from the moment the draft saves.

When a blur starts a text save and Escape closes the editor, keep the typed text visible while the save is pending.

Submit an editor's closing write on the plugin-lifetime command so closing the editor or its view leaves the write running until completion or plugin unload.

A field-specific retry or discard acts on that field's conflict. Retrying starts from the value Zotero holds. Discard keeps that value and drops the draft.

## Shared editor and conflict presentation

Use the text draft in an open editor even during a save because later typing can be newer.

A held panel gives an action the researcher can use. Preserve the panel DOM for equal content, reasons and actions so an update cannot remove a button between pointer press and release.

A delete shows an explicit prompt against the refreshed card.

A new write takes over existing failures and its own field's conflict. Conflicts on other fields can still stand.

Resolve a rejected write silently when the fresh value already equals what the edit asked for. A refused delete has no value to compare, so ask against the fresh record.

A queued command sends nothing if the repository closes before the command starts. Keep the Annotation visible until Zotero acknowledges its deletion. Leave high-frequency card state accessors untraced because the Annotation View calls them per Annotation or per field.

Run Annotation mutations with Query Core's network mode set to always because the Local API is on the same device. All callers of a write and its joiners wait on its mutation promise. Notify surfaces of the settled state before releasing those callers.

Keep the Pending Proposal on a refresh that returns the old value while the write is in flight. The proposal expires on refusal and the read-back value supplies both the card and the conflict.

A plugin unload interrupt passes through without a write notice.
