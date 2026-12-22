import type { ZoteroDatabase } from "#client/database.ts";

import type { Sql } from "@zotlit/sqlite";
import { sql } from "@zotlit/sqlite";

import { indexedItemCount } from "./sql/indexedItemCount.sql";
import type { IndexedItemRowsRow } from "./sql/indexedItemRows.sql";
import { indexedItemRows } from "./sql/indexedItemRows.sql";
import { itemIDBounds } from "./sql/itemIDBounds.sql";

export const INDEXED_FIELD_NAMES = [
  "title",
  "publicationTitle",
  "shortTitle",
  "court",
  "citationKey",
  "date",
  "language",
] as const;

export type IndexedItemScanRow = IndexedItemRowsRow;

export function getIndexedItemRowsRange(
  db: ZoteroDatabase,
  libraryID: number,
  { from, to }: ItemIDRange,
): IndexedItemScanRow[] {
  return db.all(indexedItemRows({ libraryID, from, to }));
}

const CHILD_ACTIVITY = {
  read: {
    parent: sql`a.parentItemID`,
    value: sql`a.lastRead * 1000`,
    from: sql`itemAttachments a
    where a.linkMode in (0, 1, 2, 3)
      and not exists (select 1 from deletedItems d where d.itemID = a.itemID)`,
  },
  note: {
    parent: sql`r.parentItemID`,
    value: sql`unixepoch(n.dateModified) * 1000`,
    from: sql`itemNotes r join items n on n.itemID = r.itemID
    where not exists (select 1 from deletedItems d where d.itemID = n.itemID)`,
  },
  annotation: {
    parent: sql`a.parentItemID`,
    value: sql`unixepoch(n.dateModified) * 1000`,
    from: sql`itemAttachments a
    join itemAnnotations r on r.parentItemID = a.itemID join items n on n.itemID = r.itemID
    where not exists (select 1 from deletedItems d where d.itemID = a.itemID)
      and not exists (select 1 from deletedItems d where d.itemID = n.itemID)`,
  },
} as const;

type ChildActivity = (typeof CHILD_ACTIVITY)[keyof typeof CHILD_ACTIVITY];

const ofItem = ({ parent, value, from }: ChildActivity, item: Sql) =>
  sql`select ${value} as activity from ${from} and ${parent} = ${item}.itemID`;

/** The time of the last activity on the item whose table alias is `item`, in milliseconds. */
export const zoteroActivity = (item: Sql) =>
  sql<number | null>`(select max(activity) from (
  select unixepoch(${item}.dateAdded) * 1000 as activity
  ${sql.join(
    Object.values(CHILD_ACTIVITY).map(
      (branch) => sql`union all ${ofItem(branch, item)}`,
    ),
    "\n  ",
  )}
))`;

export function getIndexedItemCount(db: ZoteroDatabase): number {
  return db.get(indexedItemCount())!.count;
}

export function getItemIDBounds(
  db: ZoteroDatabase,
  libraryID: number,
): { min: number; max: number } | null {
  const { min, max } = db.get(itemIDBounds({ libraryID }))!;
  return min === null || max === null ? null : { min, max };
}

export interface ItemIDRange {
  from: number;
  to: number;
}
