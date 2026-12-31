import type { Scope } from "effect";
import { Effect, Layer, Option, Stream } from "effect";

import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import type { NoticeHandle } from "@zotlit/obsidian-kit/notifier.ts";
import { forkEach } from "@zotlit/plugin-kernel/effect-stream.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { CitationStyles } from "./citation-styles.ts";
import type { BibliographyRenderState } from "./render-cache.ts";
import { BibliographyRender } from "./render-cache.ts";

export const layerCitationStyleNotice = Layer.effectDiscard(
  Effect.gen(function* () {
    const { choose } = yield* CitationStyles;
    const renders = yield* BibliographyRender;
    yield* watchCitationStyleMissing(renders, showCitationStyleMissing(choose));
  }),
);

export function watchCitationStyleMissing<R>(
  renders: { readonly changes: Stream.Stream<BibliographyRenderState> },
  showNotice: Effect.Effect<NoticeHandle, never, R>,
): Effect.Effect<void, never, Scope.Scope | R> {
  return Effect.gen(function* () {
    let notice: NoticeHandle | null = null;
    yield* Effect.addFinalizer(() =>
      Effect.suspend(() => notice?.hide ?? Effect.void),
    );
    const missingStyles = renders.changes.pipe(
      Stream.map((state) => state.missingStyle),
      Stream.changes,
    );
    yield* forkEach(missingStyles, (missingStyle) =>
      Effect.gen(function* () {
        if (notice !== null) yield* notice.hide;
        notice = missingStyle === null ? null : yield* showNotice;
      }),
    );
  });
}

export const showCitationStyleMissing = Effect.fn(
  "CitationStyleNotice.showCitationStyleMissing",
)(function* (choose: CitationStyles["Service"]["choose"]) {
  const notifier = yield* Notifier;
  return yield* notifier.show(
    {
      title: m.notice_citation_style_missing(),
      actions: Option.toArray(choose).map((run) => ({
        label: m.notice_citation_style_missing_action(),
        run,
      })),
    },
    { duration: 0 },
  );
});
