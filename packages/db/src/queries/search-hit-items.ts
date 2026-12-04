import type { ZoteroDatabase } from "#client/database.ts";
import type { ItemBaseFieldName } from "#lib/zt-venue.ts";
import { sql } from "drizzle-orm";

import { formatIndexedKey } from "@zotlit/zotero-types/keys";

import { getBaseFieldTable } from "./_base-fields.ts";
import { CHILD_ITEM_TYPES } from "./_shared.ts";
import type { Creator, Item } from "./items.ts";

import {
  EMPTY_ITEM_BASE_FIELDS,
  ITEM_BASE_FIELDS,
  resolveVenue,
} from "#lib/zt-venue.ts";

const SHOWN_FIELDS = ["title", "date", "citationKey"] as const;

type ShownField = (typeof SHOWN_FIELDS)[number];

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

interface HitRow {
  readonly itemID: number;
  readonly libraryID: number;
  readonly itemTypeID: number;
  readonly groupID: number | null;
  readonly key: string;
  readonly typeName: string;
  readonly primaryCreatorType: string | null;
  readonly fields: string;
  readonly creators: string;
}

export function getSearchHitItems(
  db: ZoteroDatabase,
  itemIDs: readonly number[],
): SearchHitItem[] {
  if (itemIDs.length === 0) return [];
  const ids = JSON.stringify(itemIDs);
  const base = getBaseFieldTable(db, ITEM_BASE_FIELDS);
  const rows = db.all<HitRow>(
    sql`select i.itemID, i.libraryID, i.itemTypeID, i.key, t.typeName,
(select g.groupID from groups as g where g.libraryID = i.libraryID) as groupID,
(select c.creatorType from itemTypeCreatorTypes as p
join creatorTypes as c on c.creatorTypeID = p.creatorTypeID
where p.itemTypeID = i.itemTypeID and p.primaryField = 1 limit 1) as primaryCreatorType,
(select json_group_array(json_array(d.fieldID, f.fieldName, cast(v.value as text)))
from itemData as d join itemDataValues as v on v.valueID = d.valueID
left join (select fieldID, fieldName from fieldsCombined
where custom = 0 and fieldName in (select value from json_each(${JSON.stringify(SHOWN_FIELDS)}))) as f
on f.fieldID = d.fieldID
where d.itemID = i.itemID and (f.fieldID is not null
or d.fieldID in (select value from json_each(${JSON.stringify(base.fieldIDs)})))) as fields,
(select json_group_array(json_object('firstName', firstName, 'lastName', lastName,
'creatorType', creatorType, 'fieldMode', fieldMode))
from (select p.firstName, p.lastName, coalesce(r.creatorType, '') as creatorType,
coalesce(p.fieldMode, 0) as fieldMode
from itemCreators as c
left join creators as p on p.creatorID = c.creatorID
left join creatorTypes as r on r.creatorTypeID = c.creatorTypeID
where c.itemID = i.itemID order by c.orderIndex)) as creators
from json_each(${ids}) as j join items as i on i.itemID = j.value
join itemTypes as t on t.itemTypeID = i.itemTypeID
where t.typeName not in (select value from json_each(${JSON.stringify(CHILD_ITEM_TYPES)}))
and not exists (select 1 from deletedItems as x where x.itemID = i.itemID)
order by j.key`,
  );

  return rows.map((row) => {
    const itemTypeID = Number(row.itemTypeID);
    const fields: { itemType: string } & { [K in ShownField]?: string } = {
      itemType: row.typeName,
    };
    const baseFields: Record<ItemBaseFieldName, string | null> = {
      ...EMPTY_ITEM_BASE_FIELDS,
    };
    for (const [fieldID, shown, value] of JSON.parse(row.fields) as [
      number,
      ShownField | null,
      string | null,
    ][]) {
      if (value === null) continue;
      if (shown !== null) fields[shown] = value;
      const baseName = base.resolve(itemTypeID, fieldID);
      if (baseName) baseFields[baseName] = value;
    }
    return {
      itemID: Number(row.itemID),
      libraryID: Number(row.libraryID),
      key: row.key,
      indexedKey: formatIndexedKey(
        row.key,
        row.groupID === null ? null : Number(row.groupID),
      ),
      creators: JSON.parse(row.creators) as Creator[],
      primaryCreatorType: row.primaryCreatorType,
      fields,
      baseFields,
      venue: resolveVenue(baseFields),
    };
  });
}
