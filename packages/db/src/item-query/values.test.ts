import { expect, it } from "@effect/vitest";
import { Effect } from "effect";

import { SCENARIO_LIBRARIES } from "@zotlit/db-testing/scenario";

import { scenarioDatabase } from "./__fixtures__.ts";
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
