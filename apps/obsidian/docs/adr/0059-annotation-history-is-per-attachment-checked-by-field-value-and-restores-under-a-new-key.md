# Annotation History is per Attachment, checked by field value when undone, and restores under a new key

The Geometry Edit and ink specs ([#1200](https://github.com/aidenlx/zotlit/issues/1200), [#1207](https://github.com/aidenlx/zotlit/issues/1207)) left undo out because "Zotero holds no history, and neither does ZotLit". ZotLit keeps an Annotation History: an ephemeral record of its own confirmed edits, one per Attachment, recorded in the annotation repository that every surface already writes through. It starts when the first PDF view of the Attachment opens and ends when the last one closes. A History Step holds the before and after values of the fields it changed, taken from confirmed records, so a failed write never enters it. An undo is an ordinary write through the same verbs: it first compares the step's after values with the current confirmed record, writes the before values when they match, and otherwise drops that one step with a notice. Tag editing sessions are the exception: their undo reverses the session's added and removed names against the current tags instead of checking field values ([ADR 0089](0089-annotation-tags-save-once-per-session-merge-by-name-and-draw-pending-proposals.md)). Redo is built from the undo's confirmed result, and a new edit clears it.

## Considered Options

- **One history per PDF view, as Zotero's reader keeps one per reader** (rejected): an edit from a card or from a second view of the same PDF would be a foreign change to it, so ZotLit's own edits would cut its own history.
- **Cut every step on an Annotation when Zotero reports a change to it, as Zotero's reader does** (rejected): it needs a listener on outside changes and throws away steps whose fields Zotero never touched. A check at undo time needs neither, and an outside edit to a different field does not block the undo.
- **Check the Zotero version recorded with the step** (rejected): each undo of an earlier step on the same Annotation bumps the version, so a chain of undos would fail its own check. The field check passes an equal value, which matches the Write Conflict rule that an equal Zotero value is no conflict.
- **Restore a deleted Annotation under its old key** (rejected): delete is an erase, and Zotero 10 refuses a client-supplied key on create. The re-created Annotation gets a new key, and the history renames the old key in every step, as Zotero's reader does.
- **Keep a retry step for the members of a grouped undo or redo that did not land** (rejected): mid-group failure is rare (requiring a sync version change, a missing record, a rate limit, or a lost connection mid-group), so dropping the unapplied tail and reporting the applied count in the notice keeps the history model simpler.

## Consequences

- An undo of a delete, or a redo of a create, gives the Annotation a new Zotero key. Links in notes, excerpt images, and `obsidian://` URIs that name the old key no longer resolve. The app shows no notice for this; the docs page on annotation editing states it.
- An undo is a write: it needs the Editing Capability and is ignored while a write on the Attachment is pending or an Annotation the step touches has an open Annotation Draft.
- The history holds at most 100 steps and lives in memory only ([ADR 0087](0087-annotation-drafts-and-pending-writes-stay-in-memory-per-field.md)).

Ignore a second history key while a History Step is pending. The first undo must still finish and create its redo step.

An Annotation View delete asks once before erasing. A PDF reader can erase a single selected mark immediately, and asks once for a group.

Only the card or an ordinary control in it can receive the Annotation History chords. A text editor keeps its own undo. Register the card chords through an Obsidian Scope catch-all because a keyed registration ends the lookup even when it takes no action.

Use Obsidian's undo and redo icons, and leave global default shortcuts to Obsidian.

A group recolor or delete sends one request per Annotation and retains each outcome, including conflicts. The readiness query can show an available step while a momentary guard still blocks execution.

## Step identity and concurrent edits

Store a deleted Annotation's writable content because a restore cannot refer to an erased record. Restore the saved PDF position, Page Label, text, color, and tag types. Only writable positions support restore. A record without a saved color has no previous color to restore. Compare a Geometry Edit's position, Sort Index, and Quoted Text together because the last two depend on the first.

An intervening value discards the step. A lock refuses the entire step before any request and leaves the step available.

Take a completed step out of its stack by identity so work recorded while it ran stays in the stack.

A text editing session groups saves across surfaces and keeps the original baseline. A session that returns to its starting text leaves no step. A pending Attachment write or armed autosave can prevent a history key from acting. The missed key is not queued for later execution.

Check all group members against their expected values before sending any history write. A grouped undo or redo writes its members in order and stops at the first write that fails (such as a 400, 404, 412, or 429 reply or a lost connection). The members that Zotero acknowledged go onto the opposite stack as one History Step, while the failed member and the members after it leave the history. The notice reads "Undid {done} of {total} annotations." or "Redid …", followed by the failure, in both the PDF reader and the Annotation View ([#174](https://github.com/aidenlx/zotlit-repo/issues/174), [PR 224](https://github.com/aidenlx/zotlit-repo/pull/224)). Accepted limit: the researcher cannot retry the members that left the history and repeats that edit by hand; the count in the notice tells how many members changed. Remove an existence step before sending its writes because a restore rewrites the key in both stacks, which would replace the identity needed to remove the step later.

The Reader Keymap uses Command+Z and Command+Shift+Z on macOS. On Windows and Linux it uses Ctrl+Z, Ctrl+Shift+Z, and Ctrl+Y. Compare all modifiers and let native text controls keep their own history.

A view may close and the plugin may unload while a History Step awaits Zotero. Let the step settle and update the stacks.
