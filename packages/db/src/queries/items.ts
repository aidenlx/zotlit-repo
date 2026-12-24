import type { ZoteroDatabase } from "#client/database.ts";
import type { CreatorFieldMode } from "#lib/zt-creator.ts";
import type { ItemBaseFieldName, ItemBaseFields } from "#lib/zt-venue.ts";

import { parseJson } from "@zotlit/sqlite";
import type { ItemFields } from "@zotlit/zotero-types";
import { formatIndexedKey } from "@zotlit/zotero-types/keys";

import type { BaseFieldTable } from "./_base-fields.ts";
import { getBaseFieldTable } from "./_base-fields.ts";
import { fieldText, jsonList, readByKeys } from "./_shared.ts";
import type { ItemHydrationSizesRow } from "./sql/itemHydrationSizes.sql";
import { itemHydrationSizes as hydrationSizes } from "./sql/itemHydrationSizes.sql";
import type { ItemIDsByKeyRow } from "./sql/itemIDsByKey.sql";
import { itemIDsByKey } from "./sql/itemIDsByKey.sql";
import type { ItemsRow } from "./sql/items.sql";
import { items } from "./sql/items.sql";
import { itemTypeByKey } from "./sql/itemTypeByKey.sql";
import { workLabels } from "./sql/workLabels.sql";

import { readTimestamp } from "#lib/zt-timestamp.ts";
import {
  EMPTY_ITEM_BASE_FIELDS,
  ITEM_BASE_FIELDS,
  resolveVenue,
} from "#lib/zt-venue.ts";

export interface Creator {
  firstName: string | null;
  lastName: string | null;
  creatorType: string;
  fieldMode: CreatorFieldMode;
}

export interface BaseItem {
  itemID: number;
  libraryID: number;
  key: string;
  indexedKey: string;
  dateAdded: Temporal.Instant;
  dateModified: Temporal.Instant;
  creators: Creator[];
  primaryCreatorType: string | null;
  customFields: ReadonlyMap<string, string | null>;
}

export type Item = BaseItem & {
  fields: ItemFields;
  baseFields: ItemBaseFields;
  venue: string | null;
  groupID: number | null;
};

function toFields(
  row: ItemsRow,
  baseFieldTable: BaseFieldTable<ItemBaseFieldName>,
) {
  const namedProps: Record<string, string | null> = {};
  const customFields = new Map<string, string | null>();
  const baseFields: Record<ItemBaseFieldName, string | null> = {
    ...EMPTY_ITEM_BASE_FIELDS,
  };
  for (const { fieldID, name, custom, value: raw } of parseJson(row.fields)) {
    const value = fieldText(raw);
    if (custom === 1) {
      customFields.set(name, value);
    } else {
      namedProps[name] = value;
    }
    const baseName = baseFieldTable.resolve(row.itemTypeID, fieldID);
    if (baseName && value !== null) baseFields[baseName] = value;
  }
  return { namedProps, customFields, baseFields };
}

function toItem(
  row: ItemsRow,
  baseFieldTable: BaseFieldTable<ItemBaseFieldName>,
): Item {
  const { namedProps, customFields, baseFields } = toFields(
    row,
    baseFieldTable,
  );
  return {
    itemID: row.itemID,
    libraryID: row.libraryID,
    key: row.key,
    indexedKey: formatIndexedKey(row.key, row.groupID),
    groupID: row.groupID,
    dateAdded: readTimestamp(row.dateAdded),
    dateModified: readTimestamp(row.dateModified),
    creators: parseJson(row.creators),
    primaryCreatorType: row.primaryCreatorType,
    customFields,
    fields: { itemType: row.typeName, ...namedProps } as ItemFields,
    baseFields,
    venue: resolveVenue(baseFields),
  };
}

function toItems(db: ZoteroDatabase, rows: readonly ItemsRow[]): Item[] {
  if (rows.length === 0) return [];
  const baseFieldTable = getBaseFieldTable(db, ITEM_BASE_FIELDS);
  return rows.map((row) => toItem(row, baseFieldTable));
}

export function getItemsByID(
  db: ZoteroDatabase,
  itemIDs: readonly number[],
): Item[] {
  const rows = readByKeys(db, itemIDs, {
    statement: (list) => items({ itemIDs: list, libraryID: null, keys: "[]" }),
    keyOf: (row) => row.itemID,
  });
  return toItems(db, rows);
}

export function getItemsByKey(
  db: ZoteroDatabase,
  keys: readonly string[],
  { libraryID }: { libraryID: number },
): Item[] {
  const rows = readByKeys(db, keys, {
    statement: (list) => items({ itemIDs: "[]", libraryID, keys: list }),
    keyOf: (row) => row.key,
  });
  return toItems(db, rows);
}

export interface WorkLabelSource extends Pick<
  BaseItem,
  "libraryID" | "creators" | "primaryCreatorType"
> {
  title: string | null;
  shortTitle: string | null;
  date: string | null;
}

export function getWorkLabelSources(
  db: ZoteroDatabase,
  libraryID: number,
  keys: readonly string[],
): (WorkLabelSource & { key: string })[] {
  return db.all(workLabels({ libraryID, keys: jsonList(keys) })).map((row) => {
    const values = new Map(
      parseJson(row.fields).map(({ name, value }) => [name, fieldText(value)]),
    );
    return {
      key: row.key,
      libraryID: row.libraryID,
      creators: parseJson(row.creators),
      primaryCreatorType: row.primaryCreatorType,
      title: values.get("title") ?? null,
      shortTitle: values.get("shortTitle") ?? null,
      date: values.get("date") ?? null,
    };
  });
}

export function getItemTypeByKey(
  db: ZoteroDatabase,
  libraryID: number,
  key: string,
): string | null {
  return db.get(itemTypeByKey({ libraryID, key }))?.typeName ?? null;
}

export const getItemIDsByKey = (
  db: ZoteroDatabase,
  libraryID: number,
  keys: readonly string[],
): ItemIDsByKeyRow[] =>
  db.all(itemIDsByKey({ libraryID, keys: jsonList(keys) }));

export function itemHydrationSizes(
  db: ZoteroDatabase,
  libraryID: number,
  keys: readonly string[],
): ItemHydrationSizesRow[] {
  return db.all(hydrationSizes({ libraryID, keys: jsonList(keys) }));
}
