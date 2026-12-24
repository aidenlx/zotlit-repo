import type { ZoteroDatabase } from "#client/database.ts";

import { parseJson } from "@zotlit/sqlite";

import { fieldText, jsonList } from "./_shared.ts";
import { citableItemIDs } from "./sql/citableItemIDs.sql";
import { citableItems } from "./sql/citableItems.sql";
import { itemDois } from "./sql/itemDois.sql";
import { papersOfPdfs } from "./sql/papersOfPdfs.sql";

const CITABLE_FIELDS = [
  "title",
  "DOI",
  "url",
  "extra",
  "date",
  "publicationTitle",
  "journalAbbreviation",
  "volume",
  "pages",
  "archiveID",
] as const;

export interface CitableItem {
  readonly itemID: number;
  readonly itemType: string;
  readonly fields: Readonly<
    Partial<Record<(typeof CITABLE_FIELDS)[number], string>>
  >;
  /** Of all roles, in the order of the item. */
  readonly creators: readonly {
    readonly lastName: string;
    readonly firstName: string;
  }[];
}

/** In the order of their IDs. An item in the trash is left out. */
export const getCitableItemsOf = (
  db: ZoteroDatabase,
  itemIDs: readonly number[],
): CitableItem[] =>
  db
    .all(
      citableItems({
        itemIDs: jsonList(itemIDs),
        fieldNames: jsonList(CITABLE_FIELDS),
      }),
    )
    .map(({ itemID, itemType, fields, creators }) => ({
      itemID,
      itemType,
      fields: Object.fromEntries(
        parseJson(fields).map(({ name, value }) => [name, fieldText(value)]),
      ) as CitableItem["fields"],
      creators: parseJson(creators),
    }));

export const getCitableItems = (
  db: ZoteroDatabase,
  window: { readonly after: number; readonly limit: number },
): CitableItem[] =>
  getCitableItemsOf(
    db,
    db.all(citableItemIDs(window)).map(({ itemID }) => itemID),
  );

export interface ItemDoi {
  readonly itemID: number;
  readonly fields: Pick<CitableItem["fields"], "DOI" | "extra">;
}

export const getDoiSources = (db: ZoteroDatabase): ItemDoi[] =>
  db.all(itemDois()).map(({ itemID, DOI, extra }) => ({
    itemID,
    fields: { ...(DOI !== null && { DOI }), ...(extra !== null && { extra }) },
  }));

export const getPapersOfPdfs = (db: ZoteroDatabase): Map<number, number> =>
  new Map(
    db.all(papersOfPdfs()).map(({ itemID, paperID }) => [itemID, paperID]),
  );
