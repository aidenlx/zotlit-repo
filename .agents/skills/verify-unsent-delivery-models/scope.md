# Scope of the unsent delivery model

## Bounds

- Two annotations with one text each. Each is in My Library or in the one group.
- `Budget` counts what the user, the computer, the network and the group do: 5 in the safety configs, 3 or 4 in the liveness configs and the replay. Answers to questions, "Keep Zotero's version" and "Discard" cost nothing.
- The user types two texts for each annotation.
- The local configs have one annotation, in a group of a local Zotero. The replay runs `live-local`.
- The configs with `EditorStays` have one annotation too, and the replay does not run them. `online/service.test.ts` checks the open editor in the code.
- The configs with `TypesNew` have one annotation that the user makes in a field, and the disk beside the memory. A quit writes the last letters first. After a kill of the app, the letters that were not on the disk are no promise more. The replay does not run them: `pdf-annotation-editor/creation.test.ts` checks the field and the quit in the code.

## What the model assumes

- A write succeeds in the end: each loss spends Budget. `Stuck` is the exception.
- A request to zotero.org arrives when it leaves, or never.
- A write to a local Zotero can arrive after its connection broke (`transit`). It arrives in less than a second, so only the user does something before that. The replay checks that the first read waits longer (`arrivesWithinMs`).
- In a local Zotero, a check of the access gives the present rights. `local-zotero.ts` learns that a group is read-only only from a refused write, so its check can say "edit" first. The next refusal then starts another check: `online/send-target.test.ts` checks this.
- Each wait is over at the next step of the sender. `delivery.test.ts` checks the lengths of the waits.

## What the model leaves out, and what checks it

| Left out | Checked by |
| --- | --- |
| More than one field, tags, the trash of zotero.org, a restore in Zotero from its trash, a replica that is behind, a newer row of the replica during an open question, a refusal of one annotation, a delete at a question other than "Deleted in Zotero" | `every-order.test.ts` |
| A new annotation whose words the user erased before the field closed | `pdf-annotation-editor/creation.test.ts` |
| A tag half typed when the app ends, a text that is too long for Zotero | `online/service.test.ts` |
| The waits, the count of requests, the notices, a new key, a late 403 | `delivery.test.ts` |
| The change of the account, and a store that fails | `online/sender.test.ts`, `online/service.test.ts` |
| A write to the disk that takes time or fails, and typing during it | `online/sender.test.ts`: "with the last words, when a write of … to the disk ends after them" and "not when the user … the words during the write" |
| The former text of an annotation that a computer writes again: it looks like a save that did not arrive | nothing |

## Accepted gaps

- A local Zotero gets a new annotation, its answer is lost, and the user deletes the annotation there. The sender finds nothing and saves it again under the same key, so the next sync with zotero.org deletes it. The model leaves this case out (`CanTell`).
- A change in a local Zotero between the read and the write that follows it can keep the version. In the model, the two are one step.
- The user takes an annotation out of the trash of a local Zotero, the answer is lost, and the user deletes it in Zotero again before the read. ZotLit restores it one more time. The model leaves this case out (`JustBack`).
- Obsidian restarts, or Zotero closes, in the moment between the lost connection and the write that still arrives.
- A delete has no answer, the user takes the delete back, and the library then refuses. "Keep Zotero's version" does not tell that Zotero can have deleted the annotation. The model counts that choice as the user's (`Keep` clears `back`).
- Zotero refuses a request that the access allows. A lost answer in that library is not read until the user returns or edits. LostIsRead leaves this case out (`doubt = "refusing"`).
