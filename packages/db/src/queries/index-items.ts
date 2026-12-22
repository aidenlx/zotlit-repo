import type { ZoteroDatabase } from "#client/database.ts";
import type { CreatorFieldMode } from "#lib/zt-creator.ts";

import type { JsonText, Sql } from "@zotlit/sqlite";
import { parseJson, sql } from "@zotlit/sqlite";
import { formatIndexedKey } from "@zotlit/zotero-types/keys";

import type { BaseFieldTable } from "./_base-fields.ts";
import { getBaseFieldTable } from "./_base-fields.ts";
import { fieldText, jsonList, readByKeys } from "./_shared.ts";
import type { IndexedItemRowsRow } from "./sql/queries.gen.ts";
import {
  indexedItemCount,
  indexedItemIDs,
  indexedItemRows,
  itemIDBounds,
} from "./sql/queries.gen.ts";

import { readTimestamp } from "#lib/zt-timestamp.ts";

export interface IndexedCreator {
  firstName: string | null;
  lastName: string | null;
  fieldMode: CreatorFieldMode;
}

export interface IndexedItem {
  itemID: number;
  libraryID: number;
  key: string;
  indexedKey: string;
  dateModified: Temporal.Instant;
  lastActivity: number | null;
  itemType: string;
  primaryCreator: IndexedCreator | null;
  creators: readonly IndexedCreator[];
  language: string | null;
  title: string | null;
  publicationTitle: string | null;
  shortTitle: string | null;
  court: string | null;
  citationKey: string | null;
  date: string | null;
}

export const INDEXED_FIELD_NAMES = [
  "title",
  "publicationTitle",
  "shortTitle",
  "court",
  "citationKey",
  "date",
  "language",
] as const;

type IndexedFieldName = (typeof INDEXED_FIELD_NAMES)[number];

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

interface IndexedItemRow {
  itemID: number;
  libraryID: number;
  key: string;
  dateModified: string;
  itemTypeID: number;
  typeName: string;
  groupID: number | null;
  primaryTypeID: number | null;
  fields: JsonText<{ fieldID: number; value: unknown }[]>;
  creators: JsonText<(IndexedCreator & { typeID: number })[]>;
  lastActivity: number | null;
}

export function getIndexedItemsByLibrary(
  db: ZoteroDatabase,
  libraryID: number,
): IndexedItem[] {
  return getIndexedItemsByID(db, getIndexedItemIDsByLibrary(db, libraryID));
}

export function getIndexedItemIDsByLibrary(
  db: ZoteroDatabase,
  libraryID: number,
): number[] {
  return db.all(indexedItemIDs({ libraryID })).map((row) => row.itemID);
}

export function getIndexedItemsByID(
  db: ZoteroDatabase,
  itemIDs: readonly number[],
): IndexedItem[] {
  if (itemIDs.length === 0) return [];
  const table = getBaseFieldTable(db, INDEXED_FIELD_NAMES);
  const statement = (list: string) =>
    sql<IndexedItemRow>`select i.itemID, i.libraryID, i.key, i.dateModified, i.itemTypeID, y.typeName,
  (select groupID from groups where libraryID = i.libraryID) as groupID,
  (select creatorTypeID from itemTypeCreatorTypes
    where itemTypeID = i.itemTypeID and primaryField = 1 limit 1) as primaryTypeID,
  (select json_group_array(json_object('fieldID', t.fieldID,
      'value', case typeof(v.value) when 'integer' then cast(v.value as text) else v.value end))
    from itemData as t left join itemDataValues as v on v.valueID = t.valueID
    where t.itemID = i.itemID
      and t.fieldID in (select value from json_each(${jsonList(table.fieldIDs)}))) as fields,
  (select json_group_array(json_object('firstName', p.firstName, 'lastName', p.lastName,
      'fieldMode', coalesce(p.fieldMode, 0), 'typeID', c.creatorTypeID) order by c.orderIndex)
    from itemCreators as c left join creators as p on p.creatorID = c.creatorID
    where c.itemID = i.itemID) as creators,
  ${zoteroActivity(sql.raw("i"))} as lastActivity
from items as i join itemTypes as y on y.itemTypeID = i.itemTypeID
where i.itemID in (select value from json_each(${list}))
  and y.typeName not in ('attachment', 'note', 'annotation')
  and not exists (select 1 from deletedItems as d where d.itemID = i.itemID)`;
  return readByKeys(db, itemIDs, {
    statement,
    keyOf: (row) => row.itemID,
  }).map((row) => toIndexedItem(row, table));
}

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

function toIndexedItem(
  row: IndexedItemRow,
  table: BaseFieldTable<IndexedFieldName>,
): IndexedItem {
  const creators = parseJson(row.creators).map(({ typeID, ...creator }) => ({
    creator,
    primary: typeID === row.primaryTypeID,
  }));
  const item: IndexedItem = {
    itemID: row.itemID,
    libraryID: row.libraryID,
    key: row.key,
    indexedKey: formatIndexedKey(row.key, row.groupID),
    dateModified: readTimestamp(row.dateModified),
    lastActivity: row.lastActivity,
    itemType: row.typeName,
    primaryCreator: creators.find(({ primary }) => primary)?.creator ?? null,
    creators: creators.map(({ creator }) => creator),
    language: null,
    title: null,
    publicationTitle: null,
    shortTitle: null,
    court: null,
    citationKey: null,
    date: null,
  };
  for (const { fieldID, value } of parseJson(row.fields)) {
    const name = table.resolve(row.itemTypeID, fieldID);
    if (name) item[name] = fieldText(value);
  }
  return item;
}
