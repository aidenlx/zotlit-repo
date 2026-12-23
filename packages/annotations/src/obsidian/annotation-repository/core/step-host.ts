import { Effect } from "effect";

import { autosaveDue, draftFor } from "./draft-store.ts";
import type { StepHost } from "./history-steps.ts";
import { holding, writeHolding } from "./lists.ts";
import type { AnnotationRecord } from "./model.ts";
import { DRAFT_FIELDS, proposedTags } from "./model.ts";
import type { CoreState } from "./state.ts";
import {
  command,
  createAnnotation,
  deleteAnnotation,
  discardConflict,
  firstHeldLockRefusal,
  patchColor,
  patchGeometry,
  writeBlocked,
  writeText,
} from "./writes.ts";

import {
  annotationTags,
  mergeTags,
  tagsPatch,
  TEXT_FIELDS,
} from "#obsidian/annotation-repository/write.ts";

export function stepHostOf(core: CoreState): StepHost {
  return {
    histories: core.histories,
    steppingAttachments: core.steppingAttachments,
    steppingWrites: core.steppingWrites,
    publish: core.publish,
    savePending: (attachmentKey) => savePending(core, attachmentKey),
    beingEdited: Effect.fnUntraced(function* (annotationKey) {
      for (const field of DRAFT_FIELDS)
        if (yield* draftFor(core, field, annotationKey)) return true;
      return false;
    }),
    blocked: (attachmentKey) => writeBlocked(core, attachmentKey),
    locked: (annotationKeys, kind) =>
      Effect.map(
        firstHeldLockRefusal(core, annotationKeys, kind),
        (locked) => locked?.failure.reason ?? null,
      ),
    held: (annotationKey) =>
      Effect.map(writeHolding(core, annotationKey), (held) =>
        held === "server-changed" ? undefined : held?.record,
      ),
    settled: (annotationKey) =>
      Effect.map(holding(core, annotationKey), (held) => held?.record),
    recolor: (annotationKey, color) => patchColor(core, annotationKey, color),
    writeText: (annotationKey, field, value) =>
      writeText(core, annotationKey, { field, value }),
    moveTo: (annotationKey, edit) =>
      patchGeometry(core, annotationKey, { edit, input: "pointer" }),
    changeTags: Effect.fnUntraced(function* (annotationKey, change) {
      let sent: AnnotationRecord | undefined;
      const outcome = yield* command(core, annotationKey, {
        write: "tags",
        request: (target, against) => {
          sent = against;
          return tagsPatch(target, mergeTags(annotationTags(against), change));
        },
        propose: (against) =>
          proposedTags(mergeTags(annotationTags(against), change)),
      });
      return { outcome, sent };
    }),
    erase: (annotationKey) => deleteAnnotation(core, annotationKey),
    restore: (attachmentKey, _annotationKey, draft) =>
      createAnnotation(core, attachmentKey, { draft }),
    discard: (annotationKey) => discardConflict(core, annotationKey),
  };
}

function savePending(core: CoreState, attachmentKey: string): boolean {
  if ((core.writesInFlight.get(attachmentKey) ?? 0) > 0) return true;
  for (const field of TEXT_FIELDS) {
    for (const draft of core.drafts[field].values()) {
      if (draft.attachmentKey !== attachmentKey) continue;
      if (autosaveDue(core, field, draft)) return true;
    }
  }
  return false;
}
