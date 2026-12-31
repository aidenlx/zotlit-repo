import { Effect, Layer, Option } from "effect";

import { AnnotationNoteActions } from "@zotlit/annotations/obsidian/annot-view/note-actions.ts";
import type { AnnotationRepository } from "@zotlit/annotations/obsidian/annotation-repository/service.ts";
import type { UseLedger } from "@zotlit/plugin-services/obsidian/use-ledger/service.ts";

import { renderAnnotationCitation } from "./annotation-citation.ts";
import type { NoteCitationServices } from "./citations-handle.ts";
import { commitAnnotation } from "./insert-action.ts";

import { inertCitationAnswer } from "#obsidian/note-feature/annotation-citation.ts";

export const layerAnnotationNoteActions: Layer.Layer<
  AnnotationNoteActions,
  never,
  NoteCitationServices | AnnotationRepository | UseLedger
> = Layer.effect(
  AnnotationNoteActions,
  Effect.gen(function* () {
    const context = yield* Effect.context<
      NoteCitationServices | AnnotationRepository | UseLedger
    >();
    return AnnotationNoteActions.of({
      citation: Effect.fn("AnnotationNoteActions.citation")((key) =>
        inertCitationAnswer(renderAnnotationCitation(key)).pipe(
          Effect.provideContext(context),
        ),
      ),
      insert: Option.some(
        Effect.fn("AnnotationNoteActions.insert")((options) =>
          commitAnnotation(options).pipe(Effect.provideContext(context)),
        ),
      ),
    });
  }),
);
