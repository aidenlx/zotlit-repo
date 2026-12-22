import { it } from "@effect/vitest";
import { Effect, Redacted } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { retryDelayMs } from "@zotlit/shared/retry-delay";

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
        const secondPause = yield* second.until;
        expect(secondPause).toBe(0);
        expect(pauses.size()).toBe(0);

        yield* TestClock.adjust("5 seconds");
        const extend = yield* first.extend(retryDelayMs(60_000));
        expect(extend).toBe(65_000);
        expect(pauses.size()).toBe(1);
        const secondAfterExtend = yield* second.until;
        expect(secondAfterExtend).toBe(0);
        const firstExtended = yield* first.until;
        expect(firstExtended).toBe(65_000);

        yield* TestClock.adjust("60 seconds");
        const firstExpired = yield* first.until;
        expect(firstExpired).toBe(0);
        expect(pauses.size()).toBe(0);
      }),
  );
});
