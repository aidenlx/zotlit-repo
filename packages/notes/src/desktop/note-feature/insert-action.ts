import { Effect, Schema } from "effect";

import type {
  AnnotationInsertOutcome,
  AnnotationInsertRequest,
  AnnotationSnapshot,
} from "@zotlit/annotations/obsidian/annot-view/note-actions.ts";
import { AnnotationRepository } from "@zotlit/annotations/obsidian/annotation-repository/service.ts";
import type { AnnotationRecord } from "@zotlit/annotations/obsidian/annotation-repository/service.ts";
import { annotationMarkupFields } from "@zotlit/db";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { ZoteroFilesRefused } from "@zotlit/plugin-services/core/zotero-files/refusal.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import { UseLedger } from "@zotlit/plugin-services/obsidian/use-ledger/service.ts";

import { prepareAnnotationInsert } from "./insert-annotation.ts";

import {
  plainTemplateError,
  removedTemplateField,
} from "#core/template/errors.ts";
import { operationFailure } from "#obsidian/note-feature/update-single.ts";
import { ProfileAnnotationError } from "#obsidian/template/service.ts";

export const commitAnnotation = Effect.fn("AnnotationNoteActions.insert")(
  function* (options: AnnotationInsertRequest) {
    const { target, notePath, placement } = options;
    const preparation = Effect.gen(function* () {
      let annotation: AnnotationRecord;
      let snapshot: AnnotationSnapshot;
      if ("hit" in options) {
        const { dataDir } = yield* (yield* ZoteroPref).current;
        const { attachmentKey } = options.hit;
        const repository = yield* AnnotationRepository;
        // A change of Zotero during the read drops a list that nothing holds.
        const list = yield* Effect.acquireDisposable(
          repository.hold([attachmentKey]),
        ).pipe(Effect.andThen(repository.read(attachmentKey)), Effect.scoped);
        const found = list?.annotations.find(
          ({ key }) => key === options.hit.key,
        );
        if (!list || !found) return null;
        annotation = found;
        snapshot = { source: list.source, sourceScope: dataDir };
      } else {
        ({ annotation, snapshot } = options);
      }
      const result = yield* prepareAnnotationInsert({
        annotation,
        source: snapshot.source!,
        sourceScope: snapshot.sourceScope!,
        notePath,
        valid: target.valid,
      }).pipe(
        Effect.map((text) => ({ kind: "prepared" as const, text })),
        Effect.catch((cause) =>
          Effect.succeed({
            kind: "error" as const,
            error: plainTemplateError(cause),
          }),
        ),
      );
      return { annotation, result };
    });
    const prepared = yield* preparation;
    if (!target.valid()) return { kind: "cancelled" } as const;
    if (!prepared) return { kind: "unavailable" } as const;
    const { annotation, result } = prepared;
    const { text } = annotationMarkupFields(annotation);
    const landPlainText = () => text !== null && target.commit(text, placement);
    let outcome: AnnotationInsertOutcome;
    if (result.kind === "error") {
      const { error } = result;
      if (Schema.is(ProfileAnnotationError)(error))
        outcome = {
          kind: "profile-error",
          error,
          landed: landPlainText(),
        };
      else if (Schema.is(ZoteroFilesRefused)(error))
        outcome = { kind: "refused", error };
      else {
        yield* Effect.logWarning("Annotation insert failed").pipe(
          Effect.annotateLogs({ annotationKey: annotation.key, error }),
        );
        outcome = {
          kind: "failed",
          notice:
            removedTemplateField(error) &&
            operationFailure(m.annot_view_insert_failed(), error),
        };
      }
    } else if (result.text === null) {
      outcome =
        text === null
          ? { kind: "source-unavailable" }
          : { kind: "fallback", landed: landPlainText() };
    } else {
      outcome = target.commit(result.text, placement)
        ? { kind: "inserted" }
        : { kind: "cancelled" };
    }
    if (
      "hit" in options &&
      (outcome.kind === "inserted" ||
        ((outcome.kind === "fallback" || outcome.kind === "profile-error") &&
          outcome.landed))
    )
      yield* (yield* UseLedger).record(options.hit.itemKey, "cited");
    return outcome;
  },
  withLogCategory("views", "annot-view"),
);
