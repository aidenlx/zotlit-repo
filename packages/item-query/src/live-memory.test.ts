import { Cause, Effect, Exit } from "effect";
import { expect, it } from "vitest";

import {
  BULK_LIBRARY,
  openScenarioDatabase,
  seedBulkLibrary,
} from "@zotlit/db-testing/scenario";
import { connectClient } from "@zotlit/db/client/node";

import { runEffect } from "./__fixtures__/test-helpers.ts";
import {
  collectQuery,
  consumeQuery,
  ItemQueryMemoryLimit,
  ITEMS,
} from "./index.ts";

const libraries = [BULK_LIBRARY];

it("keeps collected formulas charged across writes and releases streamed rows", async () => {
  using scenario = openScenarioDatabase(connectClient);
  seedBulkLibrary(scenario.sqlite, 20);
  const request = {
    libraries,
    fields: ["formula.text"],
    formulas: { text: "key.repeat(100)" },
    limit: 20,
  };
  const options = {
    client: scenario.db,
    tuning: { memoryBytes: 32768, hydrateChunkSize: 1 },
  };
  const collected = await runEffect(collectQuery(ITEMS, request), options);
  expect(
    Exit.isFailure(collected.exit) && Cause.squash(collected.exit.cause),
  ).toBeInstanceOf(ItemQueryMemoryLimit);
  let written = 0;
  const streamed = await runEffect(
    consumeQuery(ITEMS, request, () =>
      Effect.succeed({
        write: (rows) =>
          Effect.sync(() => {
            written += rows.length;
          }),
        end: Effect.sync(() => written),
      }),
    ),
    options,
  );
  expect(streamed.exit).toEqual(Exit.succeed(20));
});
