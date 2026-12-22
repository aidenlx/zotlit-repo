import { expect, it } from "@effect/vitest";
import { Effect } from "effect";

import {
  BULK_LIBRARY,
  SCENARIO_LIBRARIES,
  seedBulkLibrary,
} from "@zotlit/db-testing/scenario";

import { scenarioDatabase } from "./__fixtures__/scenario-database.ts";
import {
  ItemQueryDatabase,
  readCollectionPaths,
  readTagValues,
} from "./index.ts";

it.effect(
  "reads empty Collection paths and drops trashed Collections and their subtrees per Library",
  () =>
    Effect.gen(function* () {
      const scenario = yield* scenarioDatabase();
      scenario.sqlite
        .prepare(
          "insert into collections (collectionName, libraryID, key) values ('Empty', 1, 'EMPTYCL2')",
        )
        .run();
      const read = (library: { libraryID: number }) =>
        readCollectionPaths(library).pipe(
          Effect.provideService(ItemQueryDatabase, { client: scenario.db }),
          Effect.map((paths) =>
            [...paths.values()].map((path) => path.join("/")).sort(),
          ),
        );
      const personalPaths = yield* read(SCENARIO_LIBRARIES.personal);
      expect(personalPaths).toEqual([
        "Empty",
        "Teaching",
        "Teaching/Methods",
        "Thesis",
        "Thesis/Methods",
      ]);
      const groupPaths = yield* read(SCENARIO_LIBRARIES.group);
      expect(groupPaths).toEqual(["Methods"]);
    }),
);

it.effect(
  "reads each Tag name and type once per Library, excluding trashed items",
  () =>
    Effect.gen(function* () {
      const scenario = yield* scenarioDatabase();
      const read = (library: { libraryID: number }) =>
        readTagValues(library).pipe(
          Effect.provideService(ItemQueryDatabase, { client: scenario.db }),
        );
      const groupTags = yield* read(SCENARIO_LIBRARIES.group);
      expect(groupTags).toEqual(
        expect.arrayContaining([
          { name: "group-only", type: 0 },
          { name: "to-read", type: 0 },
        ]),
      );
      const personal = yield* read(SCENARIO_LIBRARIES.personal);
      expect(personal).toContainEqual({ name: "To-Read", type: 1 });
      expect(personal).not.toContainEqual({ name: "group-only", type: 0 });
      expect(personal.filter((tag) => tag.name === "tie")).toEqual([
        { name: "tie", type: 0 },
      ]);
      scenario.sqlite.exec(
        "insert into tags (name) values ('trash-only'); insert into itemTags (itemID, tagID, type) select itemID, last_insert_rowid(), 0 from deletedItems limit 1",
      );
      expect(
        (yield* read(SCENARIO_LIBRARIES.personal)).some(
          (tag) => tag.name === "trash-only",
        ),
      ).toBe(false);
    }),
);

it.effect(
  "reads each Tag of a Library whose items span many windows and hold more tags than one page",
  () =>
    Effect.gen(function* () {
      const scenario = yield* scenarioDatabase();
      const { sqlite } = scenario;
      seedBulkLibrary(sqlite, 1_200);
      const bulkItem = (where: string) =>
        (
          sqlite
            .prepare(
              `select itemID from items where libraryID = ? and ${where} order by itemID limit 1`,
            )
            .get(BULK_LIBRARY.libraryID) as { itemID: number }
        ).itemID;
      const tag = sqlite.prepare(
        "insert into itemTags (itemID, tagID, type) values (?, (select tagID from tags where name = ?), ?)",
      );
      const addTag = (itemID: number, name: string, type = 0) => {
        sqlite
          .prepare("insert or ignore into tags (name) values (?)")
          .run(name);
        tag.run(itemID, name, type);
      };
      const many = Array.from(
        { length: 1_500 },
        (_, index) => `many-${String(index).padStart(4, "0")}`,
      );
      for (const name of many) addTag(bulkItem("1 = 1"), name);
      addTag(bulkItem("itemID % 250 = 0"), "window-end");
      addTag(bulkItem("itemID % 250 = 1"), "window-start", 1);
      addTag(bulkItem("itemID = (select max(itemID) from items)"), "last");

      const values = yield* readTagValues(BULK_LIBRARY).pipe(
        Effect.provideService(ItemQueryDatabase, { client: scenario.db }),
      );

      expect(
        values.map(({ name, type }) => `${name}/${type}`).toSorted(),
      ).toEqual(
        [
          "bulk/0",
          "bulk-fifth/0",
          "last/0",
          ...many.map((name) => `${name}/0`),
          "window-end/0",
          "window-start/1",
        ].toSorted(),
      );
    }),
);
