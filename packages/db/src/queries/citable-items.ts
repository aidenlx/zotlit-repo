import type { ZoteroDatabase } from "#client/database.ts";

import { parseJson } from "@zotlit/sqlite";

import { fieldText, jsonList } from "./_shared.ts";
import { citableItems } from "./sql/citableItems.sql";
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

/** What a reference to a paper can print. */
export interface CitableItem {
  readonly itemID: number;
  readonly itemType: string;
  readonly fields: Readonly<
    Partial<Record<(typeof CITABLE_FIELDS)[number], string>>
  >;
  /** All roles, in the order of the item. */
  readonly creators: readonly {
    readonly lastName: string;
    readonly firstName: string;
  }[];
}

/** In the order of the IDs. */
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

export const getPapersOfPdfs = (db: ZoteroDatabase): Map<number, number> =>
  new Map(
    db.all(papersOfPdfs()).map(({ itemID, paperID }) => [itemID, paperID]),
  );
