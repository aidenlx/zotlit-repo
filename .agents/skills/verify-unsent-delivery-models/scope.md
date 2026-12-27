# Scope of the unsent delivery model

## Bounds

- Two annotations with one text each. Each is in My Library or in the one group.
- `Budget` counts what the user, the computer, the network and the group do: 5 in the safety configs, 3 or 4 in the liveness configs and the replay. Answers to questions, "Keep Zotero's version" and "Discard" cost nothing.
- The user types two texts for each annotation.
- The local configs have one annotation, in a group of a local Zotero. The replay does not run them.
- The configs with `EditorStays` have one annotation too, and the replay does not run them. `online/service.test.ts` checks the open editor in the code.

## What the model assumes

- A write succeeds in the end: each loss spends Budget. `Stuck` is the exception.
- A request arrives when it leaves, or never. A request that arrives after ZotLit gave up on it is not in the model.
- Each wait is over at the next step of the sender. `delivery.test.ts` checks the lengths of the waits.

## What the model leaves out, and what checks it

| Left out | Checked by |
| --- | --- |
| More than one field, tags, the trash, a replica that is behind, a refusal of one annotation, a delete at a question other than "Deleted in Zotero" | `every-order.test.ts` |
| A tag half typed when the app ends, a text that is too long for Zotero | `online/service.test.ts` |
| The waits, the count of requests, the notices, a new key, a late 403 | `delivery.test.ts` |
| The change of the account, and a store that fails | `online/sender.test.ts`, `online/service.test.ts` |
| The write to the disk, and typing during it | `online/sender.test.ts`: "with the last words, when a write of … to the disk ends after them" and "not when the user … the words during the write" |
| The former text of an annotation that a computer writes again: it looks like a save that did not arrive | nothing |

## Accepted gaps

- A local Zotero gets a new annotation, its answer is lost, and the user deletes the annotation there. The sender finds nothing and saves it again under the same key, so the next sync with zotero.org deletes it. The model leaves this case out (`CanTell`).
- A change in a local Zotero between the read and the write that follows it can keep the version. In the model, the two are one step.
- A delete has no answer, the user takes the delete back, and the library then refuses. "Keep Zotero's version" does not tell that Zotero can have deleted the annotation. The model counts that choice as the user's (`Keep` clears `back`).
- Zotero refuses a request that the access allows. A lost answer in that library is not read until the user returns or edits. LostIsRead leaves this case out (`doubt = "refusing"`).
