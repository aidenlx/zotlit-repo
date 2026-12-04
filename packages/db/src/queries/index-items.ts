import type { ZoteroDatabase } from "#client/database.ts";
import type { CreatorFieldMode } from "#lib/zt-creator.ts";
import type { SQL } from "drizzle-orm";
import { and, count, eq, inArray, isNull, notInArray, sql } from "drizzle-orm";
import type { AnySQLiteTable } from "drizzle-orm/sqlite-core";

import { formatIndexedKey } from "@zotlit/zotero-types/keys";

import type { BaseFieldTable } from "./_base-fields.ts";
import { getBaseFieldTable } from "./_base-fields.ts";
import type { FindManyOptions, QueryRow } from "./_shared.ts";
import { CHILD_ITEM_TYPES, defineQuery, defineKeyedQuery } from "./_shared.ts";
import { libraryGroupID } from "./libraries.ts";

import { deletedItems, items, itemTypes, libraries } from "#drizzle/schema.ts";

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

function indexedItemRelations(indexedFieldIDs: readonly number[]) {
  return {
    columns: {
      itemID: true,
      libraryID: true,
      key: true,
      dateModified: true,
      itemTypeID: true,
    },
    extras: { groupID: (item) => libraryGroupID(item.libraryID) },
    with: {
      itemType: {
        columns: { typeName: true },
        with: {
          itemTypeCreatorTypes: {
            columns: { creatorTypeID: true },
            where: { primaryField: { eq: 1 } },
            limit: 1,
          },
        },
      },
      itemData: {
        columns: { fieldID: true },
        where: { fieldID: { in: [...indexedFieldIDs] } },
        with: {
          itemDataValue: { columns: { value: true } },
        },
      },
      itemCreators: {
        columns: { creatorTypeID: true },
        orderBy: { orderIndex: "asc" },
        with: {
          creator: {
            columns: { firstName: true, lastName: true, fieldMode: true },
          },
        },
      },
    },
  } satisfies FindManyOptions<"items">;
}

const indexedItemsQuery = defineQuery<{ libraryID: number }>()(
  (db, { placeholder }, args: { indexedFieldIDs: readonly number[] }) =>
    db.query.items.findMany({
      where: {
        libraryID: placeholder("libraryID"),
        itemType: { typeName: { notIn: [...CHILD_ITEM_TYPES] } },
        deletedItem: false,
      },
      ...indexedItemRelations(args.indexedFieldIDs),
      orderBy: { dateModified: "desc" },
    }),
);

const indexedItemIDsByLibraryQuery = defineQuery<{ libraryID: number }>()(
  (db, { placeholder }) =>
    db.query.items.findMany({
      where: {
        libraryID: placeholder("libraryID"),
        itemType: { typeName: { notIn: [...CHILD_ITEM_TYPES] } },
        deletedItem: false,
      },
      columns: { itemID: true },
      orderBy: { dateModified: "desc" },
    }),
);

const indexedItemRowsRangeQuery = defineQuery<{
  libraryID: number;
  from: number;
  to: number;
}>()((db, { placeholder }) =>
  db.query.items.findMany({
    where: {
      RAW: (item) =>
        sql`+${item.libraryID} = ${placeholder("libraryID")}
          and ${item.itemID} >= ${placeholder("from")}
          and ${item.itemID} < ${placeholder("to")}`,
      itemType: { typeName: { notIn: [...CHILD_ITEM_TYPES] } },
      deletedItem: false,
    },
    columns: { itemID: true, key: true },
    extras: { dateModified: (item) => sql<string>`${item.dateModified}` },
    orderBy: { itemID: "asc" },
  }),
);

export type IndexedItemScanRow = QueryRow<typeof indexedItemRowsRangeQuery>;

export function getIndexedItemRowsRange(
  db: ZoteroDatabase,
  libraryID: number,
  { from, to }: ItemIDRange,
): IndexedItemScanRow[] {
  return indexedItemRowsRangeQuery.prepared(db).all({ libraryID, from, to });
}

const indexedItemsByIdsQuery = defineKeyedQuery<number>()(
  (
    db,
    { contains },
    args: {
      indexedFieldIDs: readonly number[];
    },
  ) =>
    db.query.items.findMany({
      where: {
        RAW: (item) => contains(item.itemID),
        itemType: { typeName: { notIn: [...CHILD_ITEM_TYPES] } },
        deletedItem: false,
      },
      ...indexedItemRelations(args.indexedFieldIDs),
    }),
  { keyOf: (row) => row.itemID },
);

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

const ofItem = (
  { parent, value, from }: ChildActivity,
  item: SQL | AnySQLiteTable,
) =>
  sql`select ${value} as activity from ${from} and ${parent} = ${item}."itemID"`;

export const zoteroActivity = (item: SQL | AnySQLiteTable) =>
  sql<number | null>`(select max(activity) from (
  select unixepoch(${item}."dateAdded") * 1000 as activity
  ${sql.join(
    Object.values(CHILD_ACTIVITY).map(
      (branch) => sql`union all ${ofItem(branch, item)}`,
    ),
    sql`\n  `,
  )}
))`.mapWith(Number);

export const activitySignals = (item: SQL | AnySQLiteTable) => {
  const newest = (branch: ChildActivity) =>
    sql<
      number | null
    >`(select max(activity) from (${ofItem(branch, item)}))`.mapWith(Number);
  return {
    added: sql<number | null>`unixepoch(${item}."dateAdded") * 1000`.mapWith(
      Number,
    ),
    read: newest(CHILD_ACTIVITY.read),
    note: newest(CHILD_ACTIVITY.note),
    annotation: newest(CHILD_ACTIVITY.annotation),
  };
};

const activityByIDs = defineKeyedQuery<number>()(
  (db, { contains }) =>
    db
      .select({ itemID: items.itemID, lastActivity: zoteroActivity(items) })
      .from(items)
      .where(contains(items.itemID)),
  { keyOf: (row) => row.itemID },
);

type IndexedItemRow = QueryRow<typeof indexedItemsQuery>;

export function getIndexedItemsByLibrary(
  db: ZoteroDatabase,
  libraryID: number,
): IndexedItem[] {
  const table = getBaseFieldTable(db, INDEXED_FIELD_NAMES);
  const rows = indexedItemsQuery
    .prepared(db, { indexedFieldIDs: table.fieldIDs })
    .all({ libraryID });
  const activity = new Map(
    activityByIDs(
      db,
      rows.map((row) => row.itemID),
    ).map((row) => [row.itemID, row.lastActivity]),
  );
  return rows.map((row) =>
    toIndexedItem(
      { ...row, lastActivity: activity.get(row.itemID) ?? null },
      table,
    ),
  );
}

export function getIndexedItemIDsByLibrary(
  db: ZoteroDatabase,
  libraryID: number,
): number[] {
  return indexedItemIDsByLibraryQuery
    .prepared(db)
    .all({ libraryID })
    .map((row) => row.itemID);
}

export function getIndexedItemsByID(
  db: ZoteroDatabase,
  itemIDs: readonly number[],
): IndexedItem[] {
  if (itemIDs.length === 0) return [];
  const table = getBaseFieldTable(db, INDEXED_FIELD_NAMES);
  const activity = new Map(
    activityByIDs(db, itemIDs).map((row) => [row.itemID, row.lastActivity]),
  );
  return indexedItemsByIdsQuery(db, itemIDs, {
    args: { indexedFieldIDs: table.fieldIDs },
  }).map((row) =>
    toIndexedItem(
      { ...row, lastActivity: activity.get(row.itemID) ?? null },
      table,
    ),
  );
}

const indexedItemCountQuery = defineQuery<void>()((db) =>
  db
    .select({ count: count() })
    .from(items)
    .innerJoin(itemTypes, eq(itemTypes.itemTypeID, items.itemTypeID))
    .innerJoin(libraries, eq(libraries.libraryID, items.libraryID))
    .leftJoin(deletedItems, eq(deletedItems.itemID, items.itemID))
    .where(
      and(
        inArray(libraries.type, ["user", "group"]),
        notInArray(itemTypes.typeName, [...CHILD_ITEM_TYPES]),
        isNull(deletedItems.itemID),
      ),
    ),
);

export function getIndexedItemCount(db: ZoteroDatabase): number {
  return indexedItemCountQuery.prepared(db).get()?.count ?? 0;
}

const itemIDBoundsQuery = defineQuery<{ libraryID: number }>()(
  (db, { placeholder }) =>
    db
      .select({
        min: sql<number | null>`min(${items.itemID})`.mapWith(Number),
        max: sql<number | null>`max(${items.itemID})`.mapWith(Number),
      })
      .from(items)
      .where(eq(items.libraryID, placeholder("libraryID"))),
);

export function getItemIDBounds(
  db: ZoteroDatabase,
  libraryID: number,
): { min: number; max: number } | null {
  const row = itemIDBoundsQuery.prepared(db).get({ libraryID });
  if (row?.min == null || row.max == null) return null;
  return { min: row.min, max: row.max };
}

export interface ItemIDRange {
  from: number;
  to: number;
}

function toIndexedItem(
  row: IndexedItemRow & { lastActivity: number | null },
  table: BaseFieldTable<IndexedFieldName>,
): IndexedItem {
  const item: IndexedItem = {
    itemID: row.itemID,
    libraryID: row.libraryID,
    key: row.key,
    indexedKey: formatIndexedKey(row.key, row.groupID),
    dateModified: row.dateModified,
    lastActivity: row.lastActivity,
    itemType: row.itemType.typeName ?? "",
    primaryCreator: null,
    creators: [],
    language: null,
    title: null,
    publicationTitle: null,
    shortTitle: null,
    court: null,
    citationKey: null,
    date: null,
  };

  for (const data of row.itemData) {
    const name = table.resolve(row.itemTypeID, data.fieldID);
    if (!name) continue;
    item[name] = data.itemDataValue?.value ?? null;
  }

  const primaryTypeID =
    row.itemType.itemTypeCreatorTypes[0]?.creatorTypeID ?? null;
  const creators: IndexedCreator[] = [];
  let primaryCreator: IndexedCreator | null = null;
  for (const ic of row.itemCreators) {
    const creator: IndexedCreator = {
      firstName: ic.creator?.firstName ?? null,
      lastName: ic.creator?.lastName ?? null,
      fieldMode: ic.creator?.fieldMode ?? 0,
    };
    creators.push(creator);
    if (
      !primaryCreator &&
      primaryTypeID != null &&
      ic.creatorTypeID === primaryTypeID
    ) {
      primaryCreator = creator;
    }
  }
  item.creators = creators;
  item.primaryCreator = primaryCreator;
  return item;
}
