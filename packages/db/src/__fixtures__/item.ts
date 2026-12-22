import { FIELD_ALIASES } from "@zotlit/zotero-types";
import type { ItemFields } from "@zotlit/zotero-types";

import { USER_LIBRARY_ID } from "#lib/constants.ts";
import type { ItemBaseFieldName, ItemBaseFields } from "#lib/zt-venue.ts";
import {
  EMPTY_ITEM_BASE_FIELDS,
  ITEM_BASE_FIELDS,
  resolveVenue,
} from "#lib/zt-venue.ts";
import type { BaseItem, Item } from "#queries/items.ts";

export function itemBaseFields(fields: ItemFields): ItemBaseFields {
  const tracked = new Set<string>(ITEM_BASE_FIELDS);
  const resolved: Record<ItemBaseFieldName, string | null> = {
    ...EMPTY_ITEM_BASE_FIELDS,
  };
  const entries: [string, unknown][] = Object.entries(fields);
  for (const [name, value] of entries) {
    const baseName = FIELD_ALIASES[name] ?? name;
    if (!tracked.has(baseName) || typeof value !== "string") continue;
    resolved[baseName as ItemBaseFieldName] = value;
  }
  return resolved;
}

export function makeItem(
  fields: { itemType: string } & Record<string, string | null>,
  base?: Partial<BaseItem>,
): Item {
  const baseFields = itemBaseFields(fields as ItemFields);
  return {
    itemID: 1,
    libraryID: USER_LIBRARY_ID,
    key: "XMPLITM3",
    indexedKey: "XMPLITM3",
    dateAdded: Temporal.Instant.from("2024-01-15T10:00:00Z"),
    dateModified: Temporal.Instant.from("2024-01-15T10:00:00Z"),
    creators: [
      {
        firstName: "David",
        lastName: "Hensher",
        creatorType: "author",
        fieldMode: 0,
      },
    ],
    primaryCreatorType: "author",
    customFields: new Map(),
    groupID: null,
    ...base,
    fields: fields as ItemFields,
    baseFields,
    venue: resolveVenue(baseFields),
  };
}
