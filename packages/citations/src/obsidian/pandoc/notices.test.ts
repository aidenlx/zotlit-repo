import { it } from "@effect/vitest";
import { Effect, Exit, Scope, Stream } from "effect";
import { describe, expect } from "vitest";

import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { testEvent } from "@zotlit/plugin-kernel/__fixtures__/event-stream.ts";

import { watchCitationStyleMissing } from "./notices.ts";
import type { BibliographyRenderState } from "./render-cache.ts";

function styleEvents(existing = false) {
  const event = testEvent<BibliographyRenderState>();
  const stateOf = (missingStyle: string | null): BibliographyRenderState => ({
    vaultPresentation: {} as BibliographyRenderState["vaultPresentation"],
    missingStyle,
  });
  const style = "http://www.zotero.org/styles/missing";
  return {
    cache: {
      changes: Stream.unwrap(
        Effect.sync(() =>
          event.stream.pipe(Stream.prepend([stateOf(existing ? style : null)])),
        ),
      ),
    },
    emit: (missingStyle: string | null = style) =>
      event.emit(stateOf(missingStyle)),
    hasListener: () => event.subscribers > 0,
  };
}

describe("watchCitationStyleMissing", () => {
  it.effect("hides its notice when the missing style is repaired", () =>
    Effect.gen(function* () {
      const events = styleEvents();
      const notifier = testNotifier();
      const showNotice = notifier.service.show("Style missing", {
        duration: 0,
      });
      const scope = yield* Scope.Scope;
      const watched = yield* Scope.fork(scope);
      yield* watchCitationStyleMissing(events.cache, showNotice).pipe(
        Scope.provide(watched),
      );

      events.emit();
      expect(notifier.notices).toMatchObject([{ hidden: false }]);
      events.emit(null);
      expect(notifier.notices).toMatchObject([{ hidden: true }]);
      events.emit();
      expect(notifier.notices).toMatchObject([
        { hidden: true },
        { hidden: false },
      ]);

      yield* Scope.close(watched, Exit.void);
    }),
  );
});
