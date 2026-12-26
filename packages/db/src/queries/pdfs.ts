import type { ZoteroDatabase } from "#client/database.ts";
import type { HitCondition } from "#search/hit-condition.ts";

import { sql } from "@zotlit/sqlite";
import { formatIndexedKey } from "@zotlit/zotero-types/keys";

import { getAccountUserID } from "./account.ts";
import { pagesOfPapers } from "./sql/pagesOfPapers.sql";
import { pdfAttachments } from "./sql/pdfAttachments.sql";
import { pdfsByKey } from "./sql/pdfsByKey.sql";
import { pdfsInZotero } from "./sql/pdfsInZotero.sql";
import type { PdfsOfPapersRow } from "./sql/pdfsOfPapers.sql";
import { pdfsOfPapers } from "./sql/pdfsOfPapers.sql";

import { hitHolds } from "#search/hit-condition.ts";

export interface PdfAttachmentRow {
  readonly itemID: number;
  readonly libraryID: number;
  readonly key: string;
  readonly indexedKey: string;
}

/** The PDFs that have a paper: the annotated ones first, then the newest. */
export const getPdfAttachments = (db: ZoteroDatabase): PdfAttachmentRow[] =>
  db.all(pdfAttachments()).map(({ groupID, ...row }) => ({
    ...row,
    indexedKey: formatIndexedKey(row.key, groupID),
  }));

export interface PdfInZotero {
  readonly library: { readonly type: "user" | "group"; readonly id: number };
  readonly key: string;
  readonly md5: string;
}

export function findPdfAttachments(
  db: ZoteroDatabase,
  pdfs: readonly PdfInZotero[],
): (Omit<PdfAttachmentRow, "indexedKey"> | null)[] {
  const rows = new Map(
    db
      .all(
        pdfsByKey({ pdfs: JSON.stringify(pdfs), userID: getAccountUserID(db) }),
      )
      .map(({ position, ...row }) => [position, row]),
  );
  return pdfs.map((_pdf, at) => rows.get(at) ?? null);
}

/**
 * The PDFs that still have a paper, with the ID of their library at zotero.org,
 * the newest first. A database that never synced has no ID for My Library.
 */
export const getPdfsInZotero = (
  db: ZoteroDatabase,
  pdfs: readonly { readonly itemID: number; readonly key: string }[],
): {
  readonly itemID: number;
  readonly key: string;
  readonly library: PdfInZotero["library"] | null;
}[] =>
  db
    .all(
      pdfsInZotero({
        pdfs: JSON.stringify(pdfs.map(({ itemID, key }) => ({ itemID, key }))),
        userID: getAccountUserID(db),
      }),
    )
    .map(({ itemID, key, libraryType, libraryID }) => ({
      itemID,
      key,
      library:
        libraryID === null
          ? null
          : { type: libraryType === "group" ? "group" : "user", id: libraryID },
    }));

export const getPdfsOfPapers = (
  db: ZoteroDatabase,
  paperIDs: readonly number[],
): PdfsOfPapersRow[] =>
  db.all(pdfsOfPapers({ paperIDs: JSON.stringify(paperIDs) }));

export const getPagesOfPapers = (
  db: ZoteroDatabase,
  attachmentIDs: readonly number[],
): Map<number, string> =>
  new Map(
    db
      .all(pagesOfPapers({ itemIDs: JSON.stringify(attachmentIDs) }))
      .map(({ itemID, pages }) => [itemID, String(pages)]),
  );

/** An attachment in the trash, or with its paper in the trash, has none. */
export function getPapersOfHits(
  db: ZoteroDatabase,
  {
    attachments,
    libraryIDs,
    hit,
  }: {
    readonly attachments: readonly {
      readonly itemID: number;
      readonly key: string;
    }[];
    readonly libraryIDs: readonly number[];
    readonly hit: HitCondition | null;
  },
): Map<number, number> {
  return new Map(
    db
      .all<{ itemID: number; paperID: number }>(
        sql`select a.itemID, a.parentItemID as paperID
          from json_each(${JSON.stringify(attachments.map(({ itemID, key }) => [itemID, key]))}) as j
          cross join items as i on i.itemID = j.value ->> 0 and i.key = j.value ->> 1
          cross join itemAttachments as a on a.itemID = i.itemID
          where i.libraryID in (select value from json_each(${JSON.stringify(libraryIDs)}))
            and a.parentItemID is not null
            and not exists (select 1 from deletedItems as d where d.itemID in (a.itemID, a.parentItemID))
            and ${hitHolds(hit, { unit: sql`a.itemID`, attachment: null, paper: sql`a.parentItemID`, color: null })}`,
      )
      .map(({ itemID, paperID }) => [itemID, paperID]),
  );
}
