import type { NodeDatabaseClient } from "#desktop/node-client.ts";
import { Effect } from "effect";
import { expect, it } from "vitest";

import type { ScenarioDatabase } from "@zotlit/db-testing/scenario";
import {
  BULK_LIBRARY,
  openScenarioDatabase,
  seedBulkAnnotations,
  seedBulkAttachments,
  seedBulkLibrary,
} from "@zotlit/db-testing/scenario";

import {
  ITEM_ID_WINDOW_SIZE,
  ItemQueryDatabase,
  readAllAnnotationsRowCount,
  readAttachmentRowCount,
  readLibraryRowCount,
  readMaxItemID,
} from "./index.ts";

import { connectClient } from "#desktop/node-client.ts";

function runOk<A, E>(
  scenario: ScenarioDatabase<NodeDatabaseClient>,
  effect: Effect.Effect<A, E, ItemQueryDatabase>,
): A {
  const exit = Effect.runSyncExit(
    Effect.provideService(effect, ItemQueryDatabase, { client: scenario.db }),
  );
  if (exit._tag === "Failure") throw new Error(String(exit.cause));
  return exit.value;
}

it("counts the rows of every Item ID window of a Library", () => {
  using scenario = openScenarioDatabase(connectClient);
  seedBulkLibrary(scenario.sqlite, 4_501);
  seedBulkAttachments(scenario.sqlite, 4_501);
  seedBulkAnnotations(scenario.sqlite, 6_001);
  const { libraryID } = BULK_LIBRARY;
  expect(runOk(scenario, readMaxItemID)).toBeGreaterThan(
    5 * ITEM_ID_WINDOW_SIZE,
  );
  const count = (sql: string) =>
    (scenario.sqlite.prepare(sql).get(libraryID) as { rows: number }).rows;
  const live = "i.itemID not in (select itemID from deletedItems)";

  expect(runOk(scenario, readLibraryRowCount(libraryID))).toBe(
    count("select count(*) as rows from items where libraryID = ?"),
  );
  expect(runOk(scenario, readAttachmentRowCount(libraryID))).toBe(
    count(
      `select count(*) as rows from itemAttachments a join items i on i.itemID = a.itemID where i.libraryID = ? and ${live}`,
    ),
  );
  expect(runOk(scenario, readAllAnnotationsRowCount)).toBeGreaterThanOrEqual(
    count(
      `select count(*) as rows from itemAnnotations a join items i on i.itemID = a.itemID where i.libraryID = ? and ${live}`,
    ),
  );
});
