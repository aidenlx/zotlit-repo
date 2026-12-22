import { it } from "@effect/vitest";
import { Effect, Exit } from "effect";
import { describe, expect } from "vitest";

import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";

import { showNoteLinkOutcome } from "./notices.ts";
import { NoteLinkOutcome } from "./outcome.ts";

describe.each(["UpdateMany", "UpdateAll"] as const)("%s preflight", (tag) => {
  it.effect("reports a failure before confirmation", () =>
    Effect.gen(function* () {
      const notifier = testNotifier();
      const exit = Exit.die(new Error("preflight failed"));

      yield* showNoteLinkOutcome(NoteLinkOutcome[tag]({ exit }), {}).pipe(
        Effect.provideService(Notifier, notifier.service),
      );

      expect(notifier.notices).toHaveLength(1);
    }),
  );
});
