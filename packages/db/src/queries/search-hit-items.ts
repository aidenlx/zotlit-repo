import type { ZoteroDatabase } from "#client/database.ts";
import type { ItemBaseFieldName } from "#lib/zt-venue.ts";

import { parseJson } from "@zotlit/sqlite";
import { formatIndexedKey } from "@zotlit/zotero-types/keys";

import { getBaseFieldTable } from "./_base-fields.ts";
import type { Item } from "./items.ts";
import { searchHitItems } from "./sql/searchHitItems.sql";

import {
  EMPTY_ITEM_BASE_FIELDS,
  ITEM_BASE_FIELDS,
  resolveVenue,
} from "#lib/zt-venue.ts";

// The Name of Act of a statute, the Case Name of a case and the Subject of an email stand for its title.
const HIT_BASE_FIELDS = ["title", ...ITEM_BASE_FIELDS] as const;

type ShownField = "title" | "date" | "citationKey";

export type SearchHitItem = Pick<
  Item,
  | "itemID"
  | "libraryID"
  | "key"
  | "indexedKey"
  | "creators"
  | "primaryCreatorType"
  | "baseFields"
  | "venue"
> & {
  readonly fields: { readonly itemType: string } & {
    readonly [K in ShownField]?: string | null;
  };
};

export function getSearchHitItems(
  db: ZoteroDatabase,
  itemIDs: readonly number[],
): SearchHitItem[] {
  if (itemIDs.length === 0) return [];
  const base = getBaseFieldTable(db, HIT_BASE_FIELDS);
  const rows = db.all(
    searchHitItems({
      itemIDs: JSON.stringify(itemIDs),
      fieldIDs: JSON.stringify(base.fieldIDs),
    }),
  );
  return rows.map((row) => {
    const fields: { itemType: string } & { [K in ShownField]?: string } = {
      itemType: row.typeName,
    };
    const baseFields: Record<ItemBaseFieldName, string | null> = {
      ...EMPTY_ITEM_BASE_FIELDS,
    };
    for (const { fieldID, shown, value } of parseJson(row.fields)) {
      if (value === null) continue;
      if (shown !== null) fields[shown as ShownField] = value;
      const baseName = base.resolve(row.itemTypeID, fieldID);
      if (baseName === "title") fields.title = value;
      else if (baseName) baseFields[baseName] = value;
    }
    return {
      itemID: row.itemID,
      libraryID: row.libraryID,
      key: row.key,
      indexedKey: formatIndexedKey(row.key, row.groupID),
      creators: parseJson(row.creators),
      primaryCreatorType: row.primaryCreatorType,
      fields,
      baseFields,
      venue: resolveVenue(baseFields),
    };
  });
}
