import { Effect, Layer } from "effect";

import { excerptSummaryText } from "@zotlit/annotations/obsidian/excerpt-image/summary-notice.ts";
import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { forkEach } from "@zotlit/plugin-kernel/effect-stream.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { eventPayloads, NoteFeature } from "#obsidian/note-feature/service.ts";

export const layerNoteFeatureNotices: Layer.Layer<
  never,
  never,
  NoteFeature | Notifier
> = Layer.effectDiscard(
  Effect.gen(function* () {
    const { changes } = yield* NoteFeature;
    const notifier = yield* Notifier;
    yield* forkEach(
      eventPayloads(changes, "excerpt-images-reported"),
      (summary) => notifier.show(excerptSummaryText(summary)),
    );
    yield* forkEach(
      eventPayloads(changes, "frontmatter-eval-failed"),
      ({ fields }) =>
        notifier.show(
          m.notice_frontmatter_eval_failed({ fields: fields.join(", ") }),
        ),
    );
  }),
);
