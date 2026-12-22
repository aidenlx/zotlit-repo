import type { ZoteroDatabase } from "#client/database.ts";
import type { ItemTag, Tag } from "#lib/zt-tag.ts";

import { readByKeys } from "./_shared.ts";
import { itemTags, libraryTagNames, tagNames } from "./sql/queries.gen.ts";

export function getTagsByItemIDs(
  db: ZoteroDatabase,
  itemIDs: readonly number[],
): ItemTag[] {
  const rows = readByKeys(db, itemIDs, {
    statement: (keys) => itemTags({ itemIDs: keys }),
    keyOf: (row) => row.itemID,
    sort: (a, b) => a.name.localeCompare(b.name),
  });
  const tags = new Map<number, Tag>(
    rows.map(({ tagID, name }) => [tagID, { tagID, name }]),
  );
  return rows.map((row) => ({
    itemID: row.itemID,
    tag: tags.get(row.tagID)!,
    type: row.type,
  }));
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
  return getTagsByItemIDs(db, [itemID]);
}

export function getAllTagNames(db: ZoteroDatabase): string[] {
  return namesInOrder(db.all(tagNames()));
}

export function getLibraryTagNames(
  db: ZoteroDatabase,
  libraryID: number,
): string[] {
  return namesInOrder(db.all(libraryTagNames({ libraryID })));
}

function namesInOrder(rows: readonly { name: string }[]): string[] {
  return rows.map((row) => row.name).sort((a, b) => a.localeCompare(b));
}
