import type { ZoteroDatabase } from "#client/database.ts";
import type { ItemTag, Tag } from "#lib/zt-tag.ts";

import type { FindManyOptions } from "./_shared.ts";
import { defineQuery, defineKeyedQuery } from "./_shared.ts";

const itemTagOptions = {
  columns: { itemID: true, tagID: true, type: true },
  with: { tag: { columns: { tagID: true, name: true } } },
} satisfies FindManyOptions<"itemTags">;

const itemTagsByItemsQuery = defineKeyedQuery<number>()(
  (db, { contains }) =>
    db.query.itemTags.findMany({
      where: {
        RAW: (itemTag) => contains(itemTag.itemID),
        item: { deletedItem: false },
      },
      ...itemTagOptions,
    }),
  {
    keyOf: (row) => row.itemID,
    orderWithinKey: (a, b) => tagName(a).localeCompare(tagName(b)),
  },
);

function tagName(row: { tagID: number; tag: Tag | null }): string {
  if (!row.tag) {
    throw new Error(`Missing tag row for tagID ${row.tagID}`);
  }
  return row.tag.name;
}

export function getTagsByItemIDs(
  db: ZoteroDatabase,
  itemIDs: readonly number[],
): ItemTag[] {
  const rows = itemTagsByItemsQuery(db, itemIDs);
  const tagsByID = new Map<number, Tag>();
  return rows.map((row) => {
    const tag = tagsByID.get(row.tagID) ?? {
      tagID: row.tagID,
      name: tagName(row),
    };
    tagsByID.set(row.tagID, tag);
    return { itemID: row.itemID, tag, type: row.type };
  });
}

export function getItemTagsByIDs(
  db: ZoteroDatabase,
  itemIDs: readonly number[],
): ReadonlyMap<number, readonly ItemTag[]> {
  const tagsByItemID = Map.groupBy(
    getTagsByItemIDs(db, itemIDs),
    (tag) => tag.itemID,
  );
  return new Map(
    itemIDs.map((itemID) => [itemID, tagsByItemID.get(itemID) ?? []]),
  );
}

export function getItemTags(
  db: ZoteroDatabase,
  itemID: number,
): readonly ItemTag[] {
  return getItemTagsByIDs(db, [itemID]).get(itemID) ?? [];
}

const allTagNamesQuery = defineQuery<void>()((db) =>
  db.query.tags.findMany({ columns: { name: true } }),
);

export function getAllTagNames(db: ZoteroDatabase): string[] {
  return [
    ...new Set(
      allTagNamesQuery
        .prepared(db)
        .all()
        .map((row) => row.name),
    ),
  ].toSorted((a, b) => a.localeCompare(b));
}

const libraryTagNamesQuery = defineQuery<{ libraryID: number }>()(
  (db, { placeholder }) =>
    db.query.itemTags.findMany({
      where: {
        item: { libraryID: placeholder("libraryID"), deletedItem: false },
      },
      columns: {},
      with: { tag: { columns: { name: true } } },
    }),
);

export function getLibraryTagNames(
  db: ZoteroDatabase,
  libraryID: number,
): string[] {
  return [
    ...new Set(
      libraryTagNamesQuery
        .prepared(db)
        .all({ libraryID })
        .map((row) => row.tag.name),
    ),
  ].toSorted((a, b) => a.localeCompare(b));
}
