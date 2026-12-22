import type { ZoteroDatabase } from "#client/database.ts";

import { formatIndexedKey } from "@zotlit/zotero-types/keys";

import { fieldText, readByKeys } from "./_shared.ts";
import type { Item } from "./items.ts";
import { itemDisplayRefs } from "./sql/queries.gen.ts";

export type ItemRef = Pick<
  Item,
  "itemID" | "libraryID" | "key" | "groupID" | "indexedKey"
>;

export interface ItemDisplayRef extends ItemRef {
  title: string | null;
}

export function getItemRefByID(
  db: ZoteroDatabase,
  itemID: number,
): ItemRef | null {
  const ref = getItemDisplayRefByID(db, itemID);
  if (!ref) return null;
  const { title: _, ...itemRef } = ref;
  return itemRef;
}

export function getItemDisplayRefByID(
  db: ZoteroDatabase,
  itemID: number,
): ItemDisplayRef | null {
  return getItemDisplayRefsByIDs(db, [itemID]).get(itemID) ?? null;
}

export function getItemDisplayRefsByIDs(
  db: ZoteroDatabase,
  itemIDs: readonly number[],
): Map<number, ItemDisplayRef> {
  const rows = readByKeys(db, itemIDs, {
    statement: (list) => itemDisplayRefs({ itemIDs: list }),
    keyOf: (row) => row.itemID,
  });
  return new Map(
    rows.map((row) => [
      row.itemID,
      {
        ...row,
        indexedKey: formatIndexedKey(row.key, row.groupID),
        title: fieldText(row.title),
      },
    ]),
  );
}
