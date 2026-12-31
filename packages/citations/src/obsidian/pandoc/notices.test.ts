import { it } from "@effect/vitest";
import { Effect, Exit, Option, Scope, Stream } from "effect";
import { describe, expect, vi } from "vitest";

import {
  noticeContentOf,
  testNotifier,
} from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { testEvent } from "@zotlit/plugin-kernel/__fixtures__/event-stream.ts";

import {
  showCitationStyleMissing,
  watchCitationStyleMissing,
} from "./notices.ts";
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

describe("showCitationStyleMissing", () => {
  const actionsOf = (choose: Option.Option<() => void>) =>
    Effect.gen(function* () {
      const notifier = testNotifier();
      yield* showCitationStyleMissing(choose).pipe(
        Effect.provide(notifier.layer),
      );
      return noticeContentOf(notifier.notices[0]?.messages[0]).actions;
    });

  it.effect("takes the user to the choice of a style", () =>
    Effect.gen(function* () {
      const choose = vi.fn();
      const actions = yield* actionsOf(Option.some(choose));
      expect(actions).toHaveLength(1);
      actions![0]!.run();
      expect(choose).toHaveBeenCalledOnce();
    }),
  );

  it.effect("offers no action on a host with no choice of a style", () =>
    Effect.gen(function* () {
      const actions = yield* actionsOf(Option.none());
      expect(actions).toEqual([]);
    }),
  );
});
