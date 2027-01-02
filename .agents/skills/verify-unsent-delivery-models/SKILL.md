---
name: verify-unsent-delivery-models
description: "Check a change to how annotations of the online library go to Zotero against the TLA+ model UnsentDelivery in packages/annotations/models. Use when a change touches a file that this skill lists as covered, the model, a config or MANIFEST.md, or when a model check or the replay fails."
---

# Verify the unsent delivery model

Each annotation that a researcher makes in the online library goes to Zotero one time, or the researcher is told why not. The TLA+ model UnsentDelivery tries each order of the steps of two annotations: the gestures, the computer, the network, the rights in the group, a restart, the requests and their answers.

## The promises

| Rule | Promise to the researcher |
| --- | --- |
| NothingGoesSilently | Words that I typed are in Zotero, or here, or I gave them up. A mark that I took back too. |
| DeleteIsKept | What I deleted goes from Zotero, or waits for it, or I took it back. |
| QuestionStays | The question "Deleted in Zotero" stays until I answer it. |
| NoSecondAnnotation | Zotero gets each annotation one time. |
| NobodyIsOverwritten | Nobody's newer text or delete goes before I saw it. |
| NoHalfMark | Zotero does not get a new annotation while I still type in its field. |
| OneCheck | One reason asks Zotero about my rights one time, not one time for each annotation. |
| AnswerIsTrue | After Zotero answered, "not allowed" is what my rights are. |
| EachSettlesOrAsks | Each annotation arrives or asks me, also while another one fails for ever. |
| LostIsRead | ZotLit finds out what happened to a request with no answer, also in a group that is read-only. |
| RightsFollow | What ZotLit knows follows my rights in the group. |

## Covered code

Paths are under `packages/annotations/src/`. The replay compares the first five files with the model in each run, so they need no sync commit.

| File | What the model describes |
| --- | --- |
| `core/unsent-annotation/model.ts` | `nextStep`, `hasQuestion`, `isCovered`, `shownFields` |
| `core/unsent-annotation/gestures.ts` | each gesture |
| `core/unsent-annotation/answers.ts` | `departed`, `answeredBy` (not `questionUpdatedByRow`: the model has no replica) |
| `core/unsent-annotation/rebase.ts` | `rebasedChange` |
| `core/unsent-annotation/delivery.ts` | `wordOf`, `nextTodo`, `touched`, `woken`, `told`, `checked`, `learned`, `isTurnedDown`, `turnedDownBeside` |
| `obsidian/annotation-repository/online/sender.ts` | the order of its steps: store the open request, send it, store the answer. A new key before a restore to a local Zotero (`NewKey`) |
| `obsidian/annotation-repository/online/annotation-requests.ts` | the read before each change and delete in a local Zotero (`readsFirst`) |

`packages/plugin-services/src/obsidian/library-source/online-access.ts` starts a new read of the access when a sync lists another version of the group: the actions `GroupChanges` and `Learn`.

## Run

```sh
mise run models -- UnsentDelivery                              # each config
node packages/annotations/scripts/replay-unsent-delivery.ts    # the model against the code
```

The replay reads the whole graph of each `live` config from TLC and takes the same steps with the TypeScript functions (`packages/annotations/scripts/unsent-delivery-world.ts`). It fails on a step that only one of them has, and prints the first three.

## After a change to covered code

1. Run the replay. No difference: the model still describes the code, and the promises hold.
2. A difference that you want: change the model, then run both commands. One indivisible step of the code stays one action.
3. A difference that you do not want is a defect of the change. The printed step shows where it starts.
4. Change a rule only for a promise that changed on purpose. Never weaken a rule to make a run pass.
5. A new rule needs a broken variant in `Faults` and a neg control that breaks it. Update [MANIFEST.md](../../../packages/annotations/models/MANIFEST.md) with each config.

A config that expects `breaks` and now holds has lost its ability to fail: find what made the rule unreachable before you change the Expected column.

## Scope

[scope.md](scope.md) gives the bounds and what the model leaves out: read it before you trust a pass.
