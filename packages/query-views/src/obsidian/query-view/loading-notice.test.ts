import { describe, expect, it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";

import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { noticeText } from "@zotlit/obsidian-kit/notice.ts";

import { withLoadingNotice } from "./loading-notice.ts";

describe("withLoadingNotice", () => {
  it.effect(
    "shows that the rows are loading while a read takes long, and hides it when the read ends",
    () =>
      Effect.gen(function* () {
        const notifier = testNotifier();
        const read = yield* withLoadingNotice(
          Effect.as(Effect.sleep("2 seconds"), ["ITEMAAAA"]),
        ).pipe(Effect.provide(notifier.layer), Effect.forkChild);
        yield* TestClock.adjust("2 seconds");

        const rows = yield* Fiber.join(read);

        expect(rows).toEqual(["ITEMAAAA"]);
        expect(
          notifier.notices.map(({ messages, hidden }) => ({
            texts: messages.map(noticeText),
            hidden,
          })),
        ).toEqual([{ texts: ["Loading…"], hidden: true }]);
      }),
  );

  it.effect("shows no notice for a read that ends at once", () =>
    Effect.gen(function* () {
      const notifier = testNotifier();
      yield* withLoadingNotice(Effect.succeed([])).pipe(
        Effect.provide(notifier.layer),
      );
      yield* TestClock.adjust("1 second");

      expect(notifier.notices).toEqual([]);
    }),
  );
});
