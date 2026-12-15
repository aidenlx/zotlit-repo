import { and, asc, eq, lte, notExists, sql } from "drizzle-orm";
import { Effect } from "effect";

import { readMaxItemID } from "./candidate-set.ts";
import { defineStatement, unindexed } from "./database.ts";

import { deletedItems, items, itemTags, tags } from "#drizzle/schema.ts";

const TAG_WINDOW_SIZE = 250;
const TAG_PAGE_SIZE = 1_000;
const AFTER_EACH_TAG = Number.MAX_SAFE_INTEGER;

const tagValuesStatement = defineStatement<{
  libraryID: number;
  afterItemID: number;
  afterTagID: number;
  throughItemID: number;
  limit: number;
}>("tag-values")((db, { placeholder }) =>
  db
    .select({
      itemID: itemTags.itemID,
      tagID: itemTags.tagID,
      name: tags.name,
      type: itemTags.type,
    })
    .from(itemTags)
    .innerJoin(items, eq(items.itemID, itemTags.itemID))
    .innerJoin(tags, eq(tags.tagID, itemTags.tagID))
    .where(
      and(
        sql`(${itemTags.itemID}, ${itemTags.tagID}) > (${placeholder("afterItemID")}, ${placeholder("afterTagID")})`,
        lte(itemTags.itemID, placeholder("throughItemID")),
        eq(unindexed(items.libraryID), placeholder("libraryID")),
        notExists(
          db
            .select({ itemID: deletedItems.itemID })
            .from(deletedItems)
            .where(eq(deletedItems.itemID, items.itemID)),
        ),
      ),
    )
    .orderBy(asc(itemTags.itemID), asc(itemTags.tagID))
    .limit(placeholder("limit")),
);

/** Each tag name and type of the Library once, read in windows of item IDs and pages of rows, so that no statement reads many rows. */
export const readTagValues = Effect.fnUntraced(function* (library: {
  libraryID: number;
}) {
  const maxItemID = yield* readMaxItemID;
  const values = new Map<string, { name: string; type: number }>();
  for (
    let windowStart = 0;
    windowStart < maxItemID;
    windowStart += TAG_WINDOW_SIZE
  ) {
    let after = { itemID: windowStart, tagID: AFTER_EACH_TAG };
    let full = true;
    while (full) {
      const rows = yield* tagValuesStatement.all({
        libraryID: library.libraryID,
        afterItemID: after.itemID,
        afterTagID: after.tagID,
        throughItemID: windowStart + TAG_WINDOW_SIZE,
        limit: TAG_PAGE_SIZE,
      });
      for (const { name, type } of rows)
        values.set(`${type}:${name}`, { name, type });
      full = rows.length === TAG_PAGE_SIZE;
      after = rows.at(-1) ?? after;
    }
  }
  return [...values.values()];
});
