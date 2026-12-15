import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";

import { ItemQueryDatabase } from "@zotlit/db/item-query";

import { admitCollectedQuery } from "./query.ts";

function unreadDatabase(budgetBytes?: number) {
  return {
    get client(): never {
      throw Error("unexpected read");
    },
    ...(budgetBytes === undefined ? {} : { budgetBytes }),
  };
}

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
      const end = yield* small.end;
      expect(end).toBe("complete");
      expect(opened).toBe(1);
    });
    return verify.pipe(
      Effect.provideService(ItemQueryDatabase, unreadDatabase(32768)),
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
    const end = yield* view.end;
    expect(end).toBe(5493);
  });
  return Effect.gen(function* () {
    yield* verify.pipe(
      Effect.provideService(ItemQueryDatabase, unreadDatabase()),
    );
    const refusal = yield* Effect.flip(verify).pipe(
      Effect.provideService(ItemQueryDatabase, unreadDatabase(32 * 1024 ** 2)),
    );
    expect(refusal._tag).toBe("ItemQueryResultTooLarge");
  });
});

const ONLINE = unreadDatabase(32 * 1024 ** 2);

function collectFrom(
  rows: readonly { indexedKey: string; values: { title: string } }[],
  from: number,
) {
  return Effect.gen(function* () {
    const view = yield* admitCollectedQuery(
      { returnedCount: rows.length, truncated: false },
      (admitted) => {
        const kept: string[] = [];
        return {
          write: (page) =>
            Effect.sync(() => {
              for (const row of page) kept.push(row.indexedKey);
            }),
          end: Effect.sync(() => ({ admitted, kept })),
        };
      },
      from,
    );
    for (let at = 0; at < rows.length; at += 500) {
      const page = rows.slice(at, at + 500);
      const [start, end] = view.take?.(page.length) ?? [0, page.length];
      if (start < end) yield* view.write(page.slice(start, end));
    }
    return yield* view.end;
  }).pipe(Effect.provideService(ItemQueryDatabase, ONLINE));
}

const LARGE = Array.from({ length: 5493 }, (_, i) => ({
  indexedKey: String(i),
  values: { title: "a".repeat(3000) },
}));

it.effect(
  "keeps the first rows that fit and counts them when the view asks for its first rows",
  () =>
    Effect.gen(function* () {
      const { admitted, kept } = yield* collectFrom(LARGE, 0);
      expect(kept.length).toBeGreaterThan(0);
      expect(kept.length).toBeLessThan(LARGE.length);
      expect(kept).toEqual(
        LARGE.slice(0, kept.length).map((row) => row.indexedKey),
      );
      expect(admitted).toEqual({
        returnedCount: kept.length,
        truncated: true,
        overflowed: true,
      });
    }),
);

it.effect(
  "reads the rest of a result in parts that join into every row in order",
  () =>
    Effect.gen(function* () {
      const read: string[] = [];
      let parts = 0;
      while (parts < 10) {
        const { admitted, kept } = yield* collectFrom(LARGE, read.length);
        parts++;
        expect(admitted.returnedCount).toBe(kept.length);
        read.push(...kept);
        if (!("overflowed" in admitted)) break;
      }
      expect(parts).toBeGreaterThan(1);
      expect(read).toEqual(LARGE.map((row) => row.indexedKey));
    }),
);

it.effect(
  "refuses a part whose first row alone is larger than the allowance, rather than keep no row",
  () =>
    Effect.gen(function* () {
      const rows = [
        { indexedKey: "AAAA2222", values: { title: "x".repeat(2_200_000) } },
        { indexedKey: "BBBB2222", values: { title: "sample" } },
      ];
      const refusal = yield* Effect.flip(collectFrom(rows, 0));
      expect(refusal).toMatchObject({
        _tag: "ItemQueryResultTooLarge",
        reason: "row",
      });
      const { kept } = yield* collectFrom(rows, 1);
      expect(kept).toEqual(["BBBB2222"]);
    }),
);
