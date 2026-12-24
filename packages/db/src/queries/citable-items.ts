import type { ZoteroDatabase } from "#client/database.ts";

import { parseJson } from "@zotlit/sqlite";

import { fieldText, jsonList } from "./_shared.ts";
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

export const getCitableItems = (
  db: ZoteroDatabase,
  { after, limit }: { readonly after: number; readonly limit: number },
): CitableItem[] =>
  db
    .all(citableItems({ after, limit, fieldNames: jsonList(CITABLE_FIELDS) }))
    .map(({ itemID, itemType, fields, creators }) => ({
      itemID,
      itemType,
      fields: Object.fromEntries(
        parseJson(fields).map(({ name, value }) => [name, fieldText(value)]),
      ) as CitableItem["fields"],
      creators: parseJson(creators),
    }));

export interface ItemDoi {
  readonly itemID: number;
  readonly fields: Pick<CitableItem["fields"], "DOI" | "extra">;
}

/** The items that have a DOI field or a DOI in Extra. */
export const getItemDois = (db: ZoteroDatabase): ItemDoi[] =>
  db.all(itemDois()).map(({ itemID, DOI, extra }) => ({
    itemID,
    fields: { ...(DOI !== null && { DOI }), ...(extra !== null && { extra }) },
  }));

export const getPapersOfPdfs = (db: ZoteroDatabase): Map<number, number> =>
  new Map(
    db.all(papersOfPdfs()).map(({ itemID, paperID }) => [itemID, paperID]),
  );
