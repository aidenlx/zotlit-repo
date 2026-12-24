import type { ZoteroDatabase } from "#client/database.ts";

import { doiOf } from "./cited-work.ts";
import type { PageMarks } from "./page-search.ts";
import { pageBodies } from "./page-search.ts";
import { withWholeNextPage } from "./page-text.ts";
import type { CitingPdfsRow } from "./sql/citingPdfs.sql";
import { citingPdfs } from "./sql/citingPdfs.sql";

import { RECORD_VERSION } from "#pdf-record/index.ts";
import { getDoiSources } from "#queries/citable-items.ts";

export type CitingPdf = CitingPdfsRow;

/** By item ID, all the items of the same paper. A paper with one item has no entry. */
export type PaperCopies = ReadonlyMap<number, readonly number[]>;

/** Items with the same DOI are one paper. */
export function readPaperCopies(zotero: ZoteroDatabase): PaperCopies {
  const byDoi = Map.groupBy(getDoiSources(zotero), doiOf);
  byDoi.delete("");
  return new Map(
    [...byDoi.values()]
      .filter(({ length }) => length > 1)
      .flatMap((items) => {
        const itemIDs = items.map(({ itemID }) => itemID);
        return itemIDs.map((itemID) => [itemID, itemIDs] as const);
      }),
  );
}

export const copiesOf = (
  copies: PaperCopies,
  itemID: number,
): readonly number[] => copies.get(itemID) ?? [itemID];

/** The PDFs that cite one of these items, on a page that the store has, in the order of the PDF, then of the place in it. */
export const citingPdfsOf = (
  db: ZoteroDatabase,
  sourceID: string,
  citedItemIDs: readonly number[],
): CitingPdf[] =>
  db.all(
    citingPdfs({
      sourceID,
      version: RECORD_VERSION,
      citedItemIDs: JSON.stringify(citedItemIDs),
    }),
  );

export interface CitingPaperPdf extends CitingPdf {
  readonly paperID: number;
}

/**
 * The papers that cite each item, as one PDF of each paper: the first in the
 * order of `citingPdfsOf`. Papers that hold the same text are also copies of
 * one paper. A PDF that `paperOfPdf` leaves out counts for nothing.
 */
export function papersCiting(
  pdfs: readonly CitingPdf[],
  {
    paperOfPdf,
    copies,
  }: {
    readonly paperOfPdf: ReadonlyMap<number, number>;
    readonly copies: PaperCopies;
  },
): Map<number, CitingPaperPdf[]> {
  const firstCopy = (itemID: number) => copiesOf(copies, itemID)[0]!;
  const listed = pdfs.flatMap((pdf): CitingPaperPdf[] => {
    const paperID = paperOfPdf.get(pdf.itemID);
    return paperID === undefined ||
      firstCopy(paperID) === firstCopy(pdf.citedItemID)
      ? []
      : [{ ...pdf, paperID }];
  });
  const byCited = Map.groupBy(listed, ({ citedItemID }) =>
    firstCopy(citedItemID),
  );
  return new Map(
    Array.from(byCited).flatMap(([cited, citing]) => {
      const texts = new Set<number>();
      const papers: CitingPaperPdf[] = [];
      for (const own of Map.groupBy(citing, ({ paperID }) =>
        firstCopy(paperID),
      ).values()) {
        if (!own.some(({ textID }) => texts.has(textID))) papers.push(own[0]!);
        for (const { textID } of own) texts.add(textID);
      }
      return copiesOf(copies, cited).map((itemID) => [itemID, papers] as const);
    }),
  );
}

const CHARACTERS_BEFORE = 120;
const CHARACTERS_AFTER = 400;

/** The text around each citation. Null for a page that the store no longer has, or has in a record of another version. */
export function citationMarks(
  db: ZoteroDatabase,
  sourceID: string,
  {
    citations,
    inflate,
  }: {
    readonly citations: readonly CitingPdf[];
    readonly inflate: (data: Uint8Array) => string;
  },
): (PageMarks | null)[] {
  const marks = citations.map((): PageMarks | null => null);
  for (const { requestIndex, body, next, ...page } of pageBodies(db, sourceID, {
    pages: citations,
    inflate,
  })) {
    const { start, end } = citations[requestIndex]!;
    const from = Math.max(0, start - CHARACTERS_BEFORE);
    marks[requestIndex] = {
      ...page,
      text: withWholeNextPage(body, next).slice(from, end + CHARACTERS_AFTER),
      ranges: [[start - from, end - from]],
    };
  }
  return marks;
}
