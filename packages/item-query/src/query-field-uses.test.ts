import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  openScenarioDatabase,
  SCENARIO_LIBRARIES,
} from "@zotlit/db-testing/scenario";
import type { ScenarioDatabase } from "@zotlit/db-testing/scenario";
import { connectClient } from "@zotlit/db/client/node";
import type { NodeDatabaseClient } from "@zotlit/db/client/node";

import { runEffect } from "./__fixtures__/test-helpers.ts";
import type { ItemQueryRequest, QueryDataset } from "./index.ts";
import {
  ANNOTATIONS,
  collectQuery,
  ItemQueryFieldObserver,
  ITEMS,
} from "./index.ts";
import type { QueryFieldUses } from "./query-field-uses.ts";

let scenario: ScenarioDatabase<NodeDatabaseClient>;
beforeAll(() => {
  scenario = openScenarioDatabase(connectClient, { annotations: true });
});
afterAll(() => scenario.close());

async function usesOf(
  dataset: QueryDataset,
  request: Omit<ItemQueryRequest, "libraries">,
) {
  const seen: QueryFieldUses[] = [];
  await runEffect(
    collectQuery(dataset, {
      libraries: [SCENARIO_LIBRARIES.personal],
      ...request,
    }).pipe(
      Effect.provideService(ItemQueryFieldObserver, (uses) => {
        seen.push(uses);
      }),
    ),
    { client: scenario.db },
  );
  return seen;
}

describe("ItemQueryFieldObserver", () => {
  it.each<
    [
      name: string,
      query: readonly [QueryDataset, Omit<ItemQueryRequest, "libraries">],
      uses: QueryFieldUses,
    ]
  >([
    [
      "each field once, from every part of the filter",
      [
        ITEMS,
        {
          filter:
            'if(date.year > 2000, title.contains("a"), !tags.contains("b")) && creators.filter(value == title).length > 0',
          sort: [{ field: "date", direction: "desc" }],
        },
      ],
      { filter: ["date", "title", "tags", "creators"], sort: ["date"] },
    ],
    [
      "the default sort of a query with no sort",
      [ITEMS, {}],
      { filter: [], sort: ["dateModified"] },
    ],
    [
      "the field of a parent record by its path",
      [
        ANNOTATIONS,
        {
          filter: 'item.title.contains("a") && attachment.contentType != "b"',
          sort: [{ field: "item.title", direction: "asc" }],
        },
      ],
      {
        filter: ["item.title", "attachment.contentType"],
        sort: ["item.title"],
      },
    ],
    [
      "a Formula and a custom field as other",
      [
        ITEMS,
        {
          filter: 'formula.secretName > 1 && custom["secretField"] == "secret"',
          formulas: { secretName: "date.year" },
        },
      ],
      { filter: ["other"], sort: ["dateModified"] },
    ],
  ])("gives %s", async (_name, query, uses) => {
    expect(await usesOf(...query)).toEqual([uses]);
  });
});
