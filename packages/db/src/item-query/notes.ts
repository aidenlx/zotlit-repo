import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { Effect } from "effect";

import { cannotFail } from "@zotlit/shared/cannot-fail";

import type { IdSlot } from "./database.ts";
import { defineStatement, idSlots } from "./database.ts";
import { HYDRATE_CHUNK_SIZE } from "./hydrate-chunk.ts";
import { recordUniverse } from "./record-universe.ts";
import type { ScanRow } from "./scan-page.ts";
import { epochMilliseconds, SCAN_PAGE_SIZE } from "./scan-page.ts";

import { itemNotes, items, itemTypesCombined } from "#drizzle/schema.ts";

const parent = alias(items, "noteParent");

export interface NoteScanRow extends ScanRow {
  libraryID: number;
  title: string | null;
  parent: ScanRow;
}

const slots = idSlots(HYDRATE_CHUNK_SIZE);
const itemNotesStatement = defineStatement<
  Record<IdSlot, number | null> & {
    afterParentID: number;
    afterKey: string;
    afterItemID: number;
  }
>("item-notes")((db, { placeholder }) =>
  db
    .select({
      itemID: items.itemID,
      key: items.key,
      itemType: sql<string>`'note'`,
      dateAdded: epochMilliseconds(items.dateAdded),
      dateModified: epochMilliseconds(items.dateModified),
      libraryID: items.libraryID,
      title: itemNotes.title,
      parent: {
        itemID: parent.itemID,
        key: parent.key,
        itemType: itemTypesCombined.typeName,
        dateAdded: epochMilliseconds(parent.dateAdded),
        dateModified: epochMilliseconds(parent.dateModified),
      },
    })
    .from(parent)
    .crossJoin(itemTypesCombined)
    .crossJoin(itemNotes)
    .crossJoin(items)
    .where(
      and(
        inArray(
          parent.itemID,
          slots.names.map((name) => placeholder(name)),
        ),
        eq(itemTypesCombined.itemTypeID, parent.itemTypeID),
        eq(itemNotes.parentItemID, parent.itemID),
        eq(items.itemID, itemNotes.itemID),
        sql`(${parent.itemID}, ${items.key}, ${items.itemID}) > (${placeholder("afterParentID")}, ${placeholder("afterKey")}, ${placeholder("afterItemID")})`,
        ...recordUniverse(db, [items, parent], false),
      ),
    )
    .orderBy(asc(parent.itemID), asc(items.key), asc(items.itemID))
    .limit(SCAN_PAGE_SIZE),
);

export function readItemNotes(itemIDs: readonly number[], after?: NoteScanRow) {
  if (itemIDs.length > HYDRATE_CHUNK_SIZE)
    return cannotFail(
      `Item Query reads child notes in relation chunks of at most ${HYDRATE_CHUNK_SIZE} parent IDs`,
      new RangeError("A relation chunk holds at most 250 parent IDs."),
    );
  if (itemIDs.length === 0) return Effect.succeed([] as NoteScanRow[]);
  return itemNotesStatement.all({
    ...slots.bind(itemIDs),
    afterParentID: after?.parent.itemID ?? 0,
    afterKey: after?.key ?? "",
    afterItemID: after?.itemID ?? 0,
  });
}
