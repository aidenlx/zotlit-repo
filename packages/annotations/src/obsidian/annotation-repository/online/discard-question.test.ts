import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";

import type {
  DiscardConfirmation,
  DiscardQuestion,
} from "./discard-question.ts";
import { askToDiscard } from "./discard-question.ts";

const ONE_ANNOTATION = {
  kind: "annotation",
  title: "Not in Zotero",
  name: "worth quoting",
  reason: "The PDF is gone",
  words: [{ text: null, comment: "worth quoting", tags: [] }],
  connectLabel: "Connect again",
} satisfies DiscardQuestion;

const ALL_CHANGES = {
  kind: "target",
  title: "2 changes",
  changes: [
    { edits: "Comment: mine", quote: "this process" },
    { edits: "Color: Red", quote: "Note · Page 3" },
  ],
  words: [],
} satisfies DiscardQuestion;

const CONNECT = ONE_ANNOTATION.connectLabel;

function answering(press: "discard" | "connect" | "cancel") {
  const shown: DiscardConfirmation[] = [];
  const ask = askToDiscard((confirmation) =>
    Effect.sync(() => {
      shown.push(confirmation);
      if (press === "connect")
        confirmation.beside?.find(({ label }) => label === CONNECT)?.run();
      return press === "discard";
    }),
  );
  return { ask, shown };
}

it.effect(
  "discards for the discard button alone, connects for the button to connect, which closes the question, and keeps the work for a cancel",
  () =>
    Effect.gen(function* () {
      const answers = yield* Effect.forEach(
        ["discard", "connect", "cancel"] as const,
        (press) => answering(press).ask(ONE_ANNOTATION),
        { concurrency: 1 },
      );

      expect(answers).toEqual(["discard", "connect", "keep"]);

      const { ask, shown } = answering("connect");
      yield* ask(ONE_ANNOTATION);
      expect(shown[0]!.beside).toContainEqual(
        expect.objectContaining({ label: CONNECT, closes: true }),
      );
    }),
);

it.effect("names the one annotation and says why Zotero does not have it", () =>
  Effect.gen(function* () {
    const { ask, shown } = answering("cancel");
    yield* ask(ONE_ANNOTATION);

    expect(shown).toMatchObject([
      {
        content: {
          lines: [ONE_ANNOTATION.name, ONE_ANNOTATION.reason],
          changes: [],
        },
      },
    ]);
  }),
);

it.effect("lists each change of the Zotero that is given up", () =>
  Effect.gen(function* () {
    const { ask, shown } = answering("cancel");
    yield* ask(ALL_CHANGES);

    expect(shown).toMatchObject([
      { content: { changes: ALL_CHANGES.changes } },
    ]);
  }),
);
