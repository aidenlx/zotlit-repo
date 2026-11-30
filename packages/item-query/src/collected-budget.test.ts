import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";

import { ItemQueryDatabase } from "@zotlit/db/item-query";

import { admitCollectedQuery } from "./query.ts";

it.effect(
  "measures the projected pages before building a complete view",
  () => {
    let opened = 0;
    const make = () => {
      opened++;
      return { write: () => Effect.void, end: Effect.succeed("complete") };
    };
    const verify = Effect.gen(function* () {
      const huge = yield* Effect.result(
        admitCollectedQuery({ returnedCount: 100_000 }, make),
      );
      expect(huge._tag).toBe("Failure");
      const measured = yield* admitCollectedQuery({ returnedCount: 2 }, make);
      yield* measured.write([
        { indexedKey: "AAAA2222", values: { title: "sample" } },
      ]);
      const rejected = yield* Effect.result(
        measured.write([
          { indexedKey: "BBBB2222", values: { title: "x".repeat(2_200_000) } },
        ]),
      );
      expect(rejected._tag).toBe("Failure");
      expect(opened).toBe(0);
      const small = yield* admitCollectedQuery({ returnedCount: 1 }, make);
      yield* small.write([
        { indexedKey: "AAAA2222", values: { title: "sample" } },
      ]);
      expect(yield* small.end).toBe("complete");
      expect(opened).toBe(1);
    });
    return verify.pipe(
      Effect.provideService(ItemQueryDatabase, {
        get client(): never {
          throw Error("unexpected read");
        },
        budgetBytes: 32768,
      }),
    );
  },
);

it.effect("collects a complete local rich view with no replica budget", () => {
  const rows = Array.from({ length: 5493 }, (_, i) => ({
    indexedKey: String(i),
    values: { title: "a".repeat(3000) },
  }));
  const verify = Effect.gen(function* () {
    let written = 0;
    const view = yield* admitCollectedQuery(
      { returnedCount: rows.length },
      () => ({
        write: (page) =>
          Effect.sync(() => {
            written += page.length;
          }),
        end: Effect.sync(() => written),
      }),
    );
    yield* view.write(rows);
    expect(yield* view.end).toBe(5493);
  });
  const database = {
    get client(): never {
      throw Error("unexpected read");
    },
  };
  return Effect.gen(function* () {
    yield* verify.pipe(Effect.provideService(ItemQueryDatabase, database));
    const refusal = yield* Effect.flip(verify).pipe(
      Effect.provideService(ItemQueryDatabase, {
        get client(): never {
          throw Error("unexpected read");
        },
        budgetBytes: 32 * 1024 ** 2,
      }),
    );
    expect(refusal._tag).toBe("ItemQueryResultTooLarge");
  });
});
