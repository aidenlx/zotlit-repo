import { Effect, Exit, Option, Schema } from "effect";
import { describe, expect, it } from "vitest";

import {
  openScenarioDatabase,
  SCENARIO_LIBRARIES,
} from "@zotlit/db-testing/scenario";
import type { NodeDatabaseClient } from "@zotlit/db/client/node";
import { connectClient } from "@zotlit/db/client/node";
import type { ItemQueryDatabase } from "@zotlit/db/item-query";
import { formatIndexedKey } from "@zotlit/zotero-types/keys";

import { runEffect, TEST_NOW } from "./__fixtures__/test-helpers.ts";
import {
  collectQuery,
  ITEMS,
  planItemFilter,
  queryItemFrom,
  queryItemSeedSchema,
} from "./index.ts";
import { readQueryItemSeed } from "./index.ts";

const CLOCK = { now: Temporal.Instant.from(TEST_NOW), timeZone: "UTC" };

describe("readQueryItemSeed", () => {
  it.each(
    Object.keys(SCENARIO_LIBRARIES) as (keyof typeof SCENARIO_LIBRARIES)[],
  )(
    "keeps every value the Items filter reads, in the %s Library",
    async (name) => {
      using scenario = openScenarioDatabase(connectClient);
      const library = SCENARIO_LIBRARIES[name];
      const rows = scenario.sqlite
        .prepare("select itemID from items where libraryID = ?")
        .all(library.libraryID) as { itemID: number }[];
      const seeded = await run(
        Effect.forEach(
          rows,
          ({ itemID }) => readQueryItemSeed({ itemID, ...library }),
          { concurrency: 1 },
        ),
        scenario.db,
      );
      const seeds = seeded.flatMap((seed) => (seed ? [seed] : []));
      expect(seeds.length).toBeGreaterThan(0);
      expect(seeds.length).toBeLessThan(rows.length);
      for (const seed of seeds)
        expect(Schema.decodeSync(queryItemSeedSchema)(seed)).toEqual(seed);
      for (const filter of FILTERS) {
        const planned = planItemFilter(filter);
        if (!("matches" in planned)) throw new Error(planned.message);
        const inMemory = seeds
          .filter((seed) => planned.matches(queryItemFrom(seed), CLOCK))
          .map((seed) => formatIndexedKey(seed.scan.key, seed.groupID))
          .toSorted();
        const queried = await run(
          collectQuery(ITEMS, { libraries: [library], filter, fields: [] }),
          scenario.db,
        );
        expect(
          (queried.rows ?? []).map(({ indexedKey }) => indexedKey).toSorted(),
          filter,
        ).toEqual(inMemory);
      }
    },
  );
});

describe("queryItemSeedSchema", () => {
  it("rejects a creator whose field mode is neither 0 nor 1", () => {
    const seed = {
      scan: {
        itemID: 1,
        key: "ABCD2345",
        itemType: "book",
        dateAdded: null,
        dateModified: null,
      },
      groupID: null,
      fields: {},
      custom: {},
      customFieldNames: [],
      creators: [
        {
          firstName: "Ada",
          lastName: "Lovelace",
          fieldMode: 2,
          creatorType: "author",
          primary: true,
        },
      ],
      tags: [],
      collections: [],
    };
    expect(Schema.decodeUnknownOption(queryItemSeedSchema)(seed)).toEqual(
      Option.none(),
    );
  });
});

const FILTERS = [
  'itemType == "book"',
  'itemType != "journalArticle"',
  "tags.isEmpty()",
  "tags.length > 1",
  "collections.isEmpty()",
  "collections.length > 0",
  'title.contains("the")',
  "creators.length > 1",
  'firstAuthor.fullName.startsWith("S")',
  "date.year < 2015",
  "dateAdded < today()",
  'library == "personal"',
  "abstractNote.isEmpty()",
  "!url.isEmpty()",
];

async function run<A, E>(
  effect: Effect.Effect<A, E, ItemQueryDatabase>,
  client: NodeDatabaseClient,
): Promise<A> {
  const { exit } = await runEffect(effect, { client });
  if (!Exit.isSuccess(exit)) throw new Error(String(exit.cause));
  return exit.value;
}
