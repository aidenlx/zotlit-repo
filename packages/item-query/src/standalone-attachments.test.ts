import { Cause } from "effect";
import { expect, it } from "vitest";

import {
  openScenarioDatabase,
  SCENARIO_LIBRARIES,
} from "@zotlit/db-testing/scenario";
import { connectClient } from "@zotlit/db/client/node";

import { runEffect } from "./__fixtures__/test-helpers.ts";
import { ANNOTATIONS, ATTACHMENTS, collectQuery, ITEMS } from "./index.ts";

it.each([ITEMS, ATTACHMENTS, ANNOTATIONS])(
  "leaves a standalone file in the trash out of $id",
  async (dataset) => {
    using scenario = openScenarioDatabase(connectClient, { annotations: true });
    scenario.sqlite.exec(
      "insert into deletedItems (itemID) select itemID from items where key = 'PDF2SOLO'",
    );
    const { exit } = await runEffect(
      collectQuery(dataset, {
        libraries: Object.values(SCENARIO_LIBRARIES),
        fields: [],
        limit: null,
      }),
      { client: scenario.db },
    );
    if (exit._tag === "Failure") throw Cause.squash(exit.cause);
    const keys = exit.value.rows!.map(({ indexedKey }) => indexedKey);
    expect(keys.length).toBeGreaterThan(0);
    expect(keys).not.toContain("PDF2SOLO");
    expect(keys).not.toContain("ANN2SOLO");
  },
);
