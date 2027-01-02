import { expect, it } from "@effect/vitest";
import { Effect } from "effect";

import { SCENARIO_LIBRARIES } from "@zotlit/db-testing/scenario";

import { scenarioDatabase } from "./__fixtures__/scenario-database.ts";
import {
  ItemQueryDatabase,
  readAnnotationScanPage,
  readAnnotationCandidateSet,
  readAnnotationCopies,
  readParentCandidateSet,
  readAnnotationUniverseRows,
  readAnnotationHydrateChunk,
  ItemQueryStatementObserver,
} from "./index.ts";

it.effect(
  "scans only live annotations of live files, with a paper or without one, across keyset pages",
  () =>
    Effect.gen(function* () {
      const scenario = yield* scenarioDatabase({ annotations: true });
      const run = <A, E>(effect: Effect.Effect<A, E, ItemQueryDatabase>) =>
        Effect.provideService(effect, ItemQueryDatabase, {
          client: scenario.db,
        });
      const rows = yield* run(
        readAnnotationScanPage({ libraryID: 1, afterItemID: 0 }),
      );
      expect(rows.map((row) => row.key)).toEqual([
        "ANN2HGHT",
        "ANN2UNDR",
        "ANN2NOTE",
        "ANN2IMAG",
        "ANN2INK2",
        "ANN2TEXT",
        "ANN2LINK",
        "ANL2IMAG",
        "ANL2INK2",
        "ANL2UNDR",
        "ANL2TEXT",
        "ANN2SOLO",
        "ANN2BAD2",
      ]);
      expect(
        rows.filter((row) => row.parent === null).map((row) => row.key),
      ).toEqual(["ANN2SOLO"]);
      expect(
        (yield* run(
          readAnnotationScanPage({
            libraryID: 1,
            afterItemID: rows[4]!.itemID,
            size: 2,
          }),
        )).map((row) => row.key),
      ).toEqual(["ANN2TEXT", "ANN2LINK"]);
      expect(
        (yield* run(
          readAnnotationScanPage({
            libraryID: SCENARIO_LIBRARIES.group.libraryID,
            afterItemID: 0,
          }),
        )).map((row) => row.key),
      ).toEqual(["ANN2GRUP"]);
      const excluded = scenario.sqlite
        .prepare(
          "select itemID from items where key in ('ANN2TRSH', 'ANN2DEAD', 'ANN2GONE', 'ANN2GRUP')",
        )
        .all() as { itemID: number }[];
      const annotationUniverseRows = yield* run(
        readAnnotationUniverseRows({
          libraryID: 1,
          itemIDs: [
            ...rows.map((row) => row.itemID),
            ...excluded.map((row) => row.itemID),
          ],
        }),
      );
      expect(annotationUniverseRows).toEqual(rows);
      const hydrated = yield* run(
        readAnnotationHydrateChunk({
          rows,
          details: true,
          tags: true,
        }),
      );
      expect(
        hydrated.get(rows.find((row) => row.key === "ANN2UNDR")!.itemID),
      ).toMatchObject({
        details: {
          text: "A <i>formatted</i> excerpt",
          comment: "<b>Comment</b>",
        },
        tags: ["method"],
      });
      expect(
        hydrated.get(rows.find((row) => row.key === "ANN2BAD2")!.itemID)
          ?.details?.position,
      ).toBe("invalid JSON");
    }),
);

it.effect(
  "runs one statement for each load the caller names, and none for an unnamed load",
  () =>
    Effect.gen(function* () {
      const scenario = yield* scenarioDatabase({ annotations: true });
      const readers: string[] = [];
      const run = <A, E>(effect: Effect.Effect<A, E, ItemQueryDatabase>) =>
        effect.pipe(
          Effect.provideService(ItemQueryDatabase, { client: scenario.db }),
          Effect.provideService(ItemQueryStatementObserver, (statement) => {
            if (statement.reader !== "layout") readers.push(statement.reader);
          }),
        );
      const rows = yield* run(
        readAnnotationScanPage({ libraryID: 1, afterItemID: 0 }),
      );
      readers.length = 0;
      const bare = yield* run(readAnnotationHydrateChunk({ rows }));
      expect(readers).toEqual([]);
      expect([...bare.values()]).toEqual(rows.map(() => ({})));
      expect([...bare.keys()]).toEqual(rows.map((row) => row.itemID));

      const tagged = yield* run(
        readAnnotationHydrateChunk({ rows, tags: true }),
      );
      expect(readers).toEqual(["annotation-tags"]);
      const tagless = rows.find((row) => row.key === "ANL2IMAG")!.itemID;
      expect(tagged.get(tagless)).toEqual({ tags: [] });

      readers.length = 0;
      yield* run(readAnnotationHydrateChunk({ rows, details: true }));
      expect(readers).toEqual(["annotation-details"]);
    }),
);

it.effect("applies a candidate limit after the parent join", () =>
  Effect.gen(function* () {
    const scenario = yield* scenarioDatabase({ annotations: true });
    const run = <A, E>(effect: Effect.Effect<A, E, ItemQueryDatabase>) =>
      Effect.provideService(effect, ItemQueryDatabase, {
        client: scenario.db,
      });
    const candidates = yield* run(
      readParentCandidateSet({
        relation: "annotation-item",
        budget: 3000,
        libraryID: 1,
        leaf: { kind: "key", key: "ART2FULL" },
        limit: 4,
      }),
    );
    expect(candidates.itemIDs).toHaveLength(4);
    const live = yield* run(
      readAnnotationUniverseRows({
        libraryID: 1,
        itemIDs: candidates.itemIDs,
      }),
    );
    expect(live.every((row) => row.parent?.key === "ART2FULL")).toBe(true);
    expect(
      (yield* run(
        readParentCandidateSet({
          relation: "annotation-item",
          budget: 3000,
          libraryID: SCENARIO_LIBRARIES.group.libraryID,
          leaf: { kind: "key", key: "ART2FULL" },
          limit: 4,
        }),
      )).itemIDs,
    ).toHaveLength(1);
  }),
);

it.effect.each([
  ["self", ["ANN2HGHT", "ANN2GRUP"], 1],
  ["item", ["ART2FULL"], 12],
  ["attachment", ["PDF2LIVE", "PDF2GRUP"], 6],
] as const)(
  "reads bounded Annotation key candidates through %s",
  ([target, keys, count]) =>
    Effect.gen(function* () {
      const scenario = yield* scenarioDatabase({ annotations: true });
      const run = <A, E>(effect: Effect.Effect<A, E, ItemQueryDatabase>) =>
        Effect.provideService(effect, ItemQueryDatabase, {
          client: scenario.db,
        });
      const read = (
        libraryID: number,
        limit: number,
        selected: readonly string[] = keys,
      ) => {
        const leaf = { kind: "keys" as const, keys: selected };
        return target === "self"
          ? readAnnotationCandidateSet({ libraryID, limit, leaf })
          : Effect.map(
              readParentCandidateSet({
                libraryID,
                limit,
                budget: 3000,
                leaf,
                relation:
                  target === "attachment"
                    ? "annotation-attachment"
                    : "annotation-item",
              }),
              (page) => page.itemIDs,
            );
      };
      const ids = yield* run(read(1, 100));
      const annotationUniverseRows = yield* run(
        readAnnotationUniverseRows({ libraryID: 1, itemIDs: ids }),
      );
      expect(annotationUniverseRows).toHaveLength(count);
      const groupIDs = yield* run(
        read(SCENARIO_LIBRARIES.group.libraryID, 100),
      );
      expect(groupIDs).toHaveLength(1);
      const limitedIDs = yield* run(read(1, 1));
      expect(limitedIDs).toHaveLength(1);
      const emptySelection = yield* run(read(1, 100, []));
      expect(emptySelection).toEqual([]);
    }),
);

it.effect(
  "gives the later one of two equal annotations of a row, but no equal annotation of another row or place",
  () =>
    Effect.gen(function* () {
      const { db, sqlite } = yield* scenarioDatabase({ annotations: true });
      const idOf = (key: string) =>
        Number(
          sqlite.prepare("select itemID from items where key = ?").get(key)!
            .itemID,
        );
      const [first, equal, elsewhere] = [
        "ANN2HGHT",
        "ANN2UNDR",
        "ANN2NOTE",
      ].map(idOf) as [number, number, number];
      sqlite.exec(`
        update itemAnnotations set type = 1, text = 'one passage', comment = null, position = '{"pageIndex":1}'
          where itemID in (${first}, ${equal}, ${elsewhere});
        update itemAnnotations set color = '#ff6666', comment = '' where itemID = ${equal};
        update itemAnnotations set position = '{"pageIndex":2}' where itemID = ${elsewhere};`);
      const copies = yield* readAnnotationCopies([
        [first, elsewhere, equal],
        [equal],
      ]).pipe(Effect.provideService(ItemQueryDatabase, { client: db }));
      expect(copies).toEqual([equal]);
    }),
);
