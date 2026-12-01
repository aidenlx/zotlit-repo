import { it } from "@effect/vitest";
import { Effect, Redacted } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { makeKeyPauses } from "./key-pauses.ts";

const ADDRESS = "https://api.zotero.org";

describe("the key pauses of the Web API source", () => {
  it.effect(
    "keeps no entry for a key without a 429, keeps one while its deadline is ahead, and drops it when it is read after the deadline",
    () =>
      Effect.gen(function* () {
        const pauses = makeKeyPauses();
        const first = pauses.of(
          ADDRESS,
          Redacted.make("firstkey0000000000000000"),
        );
        const second = pauses.of(
          ADDRESS,
          Redacted.make("secondkey000000000000000"),
        );
        const untilResult = yield* first.until;
        expect(untilResult).toBe(0);
        const untilResult2 = yield* second.until;
        expect(untilResult2).toBe(0);
        expect(pauses.size()).toBe(0);

        const extend = yield* first.extend(60_000);
        expect(extend).toBe(60_000);
        expect(pauses.size()).toBe(1);
        const untilResult3 = yield* second.until;
        expect(untilResult3).toBe(0);
        const untilResult4 = yield* first.until;
        expect(untilResult4).toBe(60_000);

        yield* TestClock.adjust("60 seconds");
        const untilResult5 = yield* first.until;
        expect(untilResult5).toBe(0);
        expect(pauses.size()).toBe(0);
      }),
  );
});
