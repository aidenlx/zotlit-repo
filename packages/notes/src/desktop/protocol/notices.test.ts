import { it } from "@effect/vitest";
import { Effect, Exit } from "effect";
import { describe, expect } from "vitest";

import {
  noticeContentOf,
  testNotifier,
} from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";

import { showNoteLinkOutcome } from "./notices.ts";
import { NoteLinkOutcome } from "./outcome.ts";

import { InertTemplateError } from "#core/template/errors.ts";

describe.each(["UpdateMany", "UpdateAll"] as const)("%s preflight", (tag) => {
  it.effect("gives the cause of a failure or a way to help", () =>
    Effect.gen(function* () {
      const notifier = testNotifier();
      const failures = [
        InertTemplateError.make({ message: "Turn on the templates" }),
        new Error("preflight failed"),
      ];
      for (const failure of failures)
        yield* showNoteLinkOutcome(
          NoteLinkOutcome[tag]({ exit: Exit.die(failure) }),
          {},
        ).pipe(Effect.provideService(Notifier, notifier.service));

      const [inert, unexplained] = notifier.notices.map(({ messages }) =>
        noticeContentOf(messages[0]),
      );
      expect(inert?.lines).toEqual(["Turn on the templates"]);
      expect(unexplained?.actions).toHaveLength(1);
    }),
  );
});
