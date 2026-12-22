import type { ZoteroDatabase } from "#client/database.ts";
import { sql } from "@zotlit/sqlite";

import type { CitekeyRow } from "#queries/citekey.ts";
import { getCitekeyWindow, getLastItemID } from "#queries/citekey.ts";
import {
  getIndexedItemRowsRange,
  zoteroActivity,
} from "#queries/index-items.ts";
import type { Item } from "#queries/items.ts";
import { getItemsByID } from "#queries/items.ts";

// Whole-Library reads for tests, made of the functions that product code calls.
// Product code reads a Library in windows of Item IDs.

export function readLibraryItemIDs(
  db: ZoteroDatabase,
  libraryID: number,
): number[] {
  return getIndexedItemRowsRange(db, libraryID, {
    from: 0,
    to: getLastItemID(db) + 1,
  }).map((row) => row.itemID);
}

export function readLibraryItems(
  db: ZoteroDatabase,
  libraryID: number,
): Item[] {
  return getItemsByID(db, readLibraryItemIDs(db, libraryID));
}

export function readLibraryCitekeys(
  db: ZoteroDatabase,
  libraryID: number,
): CitekeyRow[] {
  return getCitekeyWindow(db, {
    afterItemID: 0,
    throughItemID: getLastItemID(db),
  }).filter((row) => row.libraryID === libraryID);
}

/** The Last Activity that the library itself gives for each item, to compare with a stored one. */
export function readLastActivity(
  db: ZoteroDatabase,
  itemIDs: readonly number[],
): { itemID: number; key: string; lastActivity: number | null }[] {
  return db.all(
    sql`select i.itemID, i.key, ${zoteroActivity(sql.raw("i"))} as lastActivity
      from items as i where i.itemID in (select value from json_each(${JSON.stringify(itemIDs)}))`,
  );
}
