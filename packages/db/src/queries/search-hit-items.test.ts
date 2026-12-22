import { expect, it } from "vitest";

import { openScenarioDatabase } from "@zotlit/db-testing/scenario";
import { sql } from "@zotlit/sqlite";

import type { Item } from "./items.ts";
import { getItemsByID } from "./items.ts";
import type { SearchHitItem } from "./search-hit-items.ts";
import { getSearchHitItems } from "./search-hit-items.ts";

import { connectClient } from "#desktop/node-client.ts";

const shown = ({ fields, ...item }: Item): SearchHitItem => {
  const named: {
    itemType: string;
    title?: string | null;
    date?: string | null;
    citationKey?: string | null;
  } = fields;
  return {
    itemID: item.itemID,
    libraryID: item.libraryID,
    key: item.key,
    indexedKey: item.indexedKey,
    creators: item.creators,
    primaryCreatorType: item.primaryCreatorType,
    baseFields: item.baseFields,
    venue: item.venue,
    fields: {
      itemType: fields.itemType,
      ...(named.title != null && { title: named.title }),
      ...(named.date != null && { date: named.date }),
      ...(named.citationKey != null && { citationKey: named.citationKey }),
    },
  };
};

it("gives the shown part of each Item, in the order of the IDs, without child Items and the trash", () => {
  using scenario = openScenarioDatabase(connectClient);
  const { db } = scenario;
  const ids = db
    .all<{ itemID: number }>(sql`select itemID from items order by itemID desc`)
    .map((row) => Number(row.itemID));
  const items = getItemsByID(db, ids);
  expect(items.length).toBeGreaterThan(10);
  expect(items.length).toBeLessThan(ids.length);
  expect(items.some((item) => item.creators.length > 1)).toBe(true);
  expect(items.some((item) => item.venue !== null)).toBe(true);
  expect(items.some((item) => item.baseFields.volume !== null)).toBe(true);
  expect(items.some((item) => item.groupID !== null)).toBe(true);
  expect(getSearchHitItems(db, ids)).toEqual(items.map(shown));
  expect(getSearchHitItems(db, [])).toEqual([]);
});
