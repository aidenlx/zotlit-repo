import type { NodeDatabaseClient } from "#desktop/node-client.ts";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Exit } from "effect";

import type { ScenarioDatabase } from "@zotlit/db-testing/scenario";
import {
  openScenarioDatabase,
  SCENARIO_LIBRARIES,
} from "@zotlit/db-testing/scenario";

import { scenarioDatabase } from "./__fixtures__/scenario-database.ts";
import type { StatementRun } from "./database.ts";
import {
  ItemQueryDatabase,
  ItemQueryStatementObserver,
  readCandidateSet,
  readCollectionPaths,
  readFieldVocabulary,
  readHydrateChunk,
  readItemAttachments,
  readLibraryRowCount,
  readScanPage,
  readUniverseRows,
} from "./index.ts";

import { connectClient } from "#desktop/node-client.ts";

const { personal } = SCENARIO_LIBRARIES;

function observe<A, E>(
  scenario: ScenarioDatabase<NodeDatabaseClient>,
  effect: Effect.Effect<A, E, ItemQueryDatabase>,
) {
  const runs: StatementRun[] = [];
  return effect.pipe(
    Effect.provideService(ItemQueryStatementObserver, (run) => {
      runs.push(run);
    }),
    Effect.provideService(ItemQueryDatabase, { client: scenario.db }),
    Effect.map((value) => ({ value, runs })),
  );
}

describe("ItemQueryStatementObserver", () => {
  it.effect("reports each statement with its reader and the rows it read", () =>
    Effect.gen(function* () {
      const scenario = yield* scenarioDatabase();
      const { value, runs } = yield* observe(
        scenario,
        readScanPage({
          libraryID: personal.libraryID,
          afterItemID: 0,
          size: 4,
        }),
      );

      expect(runs.map((run) => run.reader)).toEqual([
        "layout",
        "layout",
        "scan-page",
      ]);
      expect(runs.at(-1)!.rows).toBe(value);
      expect(runs.at(-1)!.rows).toHaveLength(4);
      expect(runs.at(-1)!.statement.values.at(-1)).toBe(4);
    }),
  );

  it.effect("names the reader of every statement", () =>
    Effect.gen(function* () {
      const scenario = yield* scenarioDatabase();
      const { runs } = yield* observe(
        scenario,
        Effect.gen(function* () {
          const { libraryID } = personal;
          const page = yield* readScanPage({ libraryID, afterItemID: 0 });
          const itemIDs = page.map((row) => row.itemID);
          yield* readLibraryRowCount(libraryID);
          yield* readCandidateSet({
            libraryID,
            leaf: { kind: "key", key: page[0]!.key },
            limit: 2,
          });
          yield* readUniverseRows({ libraryID, itemIDs });
          const vocabulary = yield* readFieldVocabulary;
          const collectionPaths = yield* readCollectionPaths(personal);
          yield* readHydrateChunk({
            vocabulary,
            itemIDs,
            fields: { builtIn: ["title"], custom: [] },
            relations: ["creators", "tags", "collections"],
            collectionPaths,
          });
          yield* readItemAttachments(itemIDs);
        }),
      );

      expect(runs.map((run) => run.reader)).toEqual([
        "layout",
        "layout",
        "scan-page",
        "max-item-id",
        "library-row-count",
        "candidate-set",
        "universe-rows",
        "field-vocabulary",
        "field-vocabulary",
        "collection-paths",
        "hydrate-chunk",
        "hydrate-chunk",
        "hydrate-chunk",
        "hydrate-chunk",
        "item-attachments",
      ]);
    }),
  );

  it.effect("reports nothing for a statement that fails", () =>
    Effect.gen(function* () {
      const closed = openScenarioDatabase(connectClient);
      const client = closed.db;
      closed.close();
      const runs: StatementRun[] = [];

      const exit = yield* Effect.exit(
        readScanPage({ libraryID: personal.libraryID, afterItemID: 0 }).pipe(
          Effect.provideService(ItemQueryStatementObserver, (run) => {
            runs.push(run);
          }),
          Effect.provideService(ItemQueryDatabase, { client }),
        ),
      );

      expect(Exit.isFailure(exit)).toBe(true);
      expect(runs).toEqual([]);
    }),
  );
});
