import type { ZoteroDatabase } from "#client/database.ts";

import type { PageMarks } from "./page-search.ts";
import { pageBodies } from "./page-search.ts";
import { withWholeNextPage } from "./page-text.ts";
import type { CitingPdfsRow } from "./sql/citingPdfs.sql";
import { citingPdfs } from "./sql/citingPdfs.sql";

import { RECORD_VERSION } from "#pdf-record/index.ts";

export type CitingPdf = CitingPdfsRow;

/** The PDFs that cite each of these items, on a page that the store has. */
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
 * The papers that cite each item, as one PDF of each paper. Papers that hold
 * the same text are copies of one paper. A PDF that `paperOfPdf` leaves out
 * counts for nothing.
 */
export function papersCiting(
  pdfs: readonly CitingPdf[],
  paperOfPdf: ReadonlyMap<number, number>,
): Map<number, CitingPaperPdf[]> {
  const listed = pdfs.flatMap((pdf): CitingPaperPdf[] => {
    const paperID = paperOfPdf.get(pdf.itemID);
    return paperID === undefined ? [] : [{ ...pdf, paperID }];
  });
  const byCited = Map.groupBy(listed, ({ citedItemID }) => citedItemID);
  return new Map(
    Array.from(byCited, ([citedItemID, citing]) => {
      const texts = new Set<number>();
      const papers: CitingPaperPdf[] = [];
      for (const own of Map.groupBy(
        citing,
        ({ paperID }) => paperID,
      ).values()) {
        if (!own.some(({ textID }) => texts.has(textID))) papers.push(own[0]!);
        for (const { textID } of own) texts.add(textID);
      }
      return [citedItemID, papers];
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
