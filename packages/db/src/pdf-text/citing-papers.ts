import type { ZoteroDatabase } from "#client/database.ts";

import { doiOf } from "./cited-work.ts";
import type { CitedItemsRow } from "./sql/citedItems.sql";
import { citedItems } from "./sql/citedItems.sql";
import type { CitingPdfsRow } from "./sql/citingPdfs.sql";
import { citingPdfs } from "./sql/citingPdfs.sql";
import type { TextsOfPdfsRow } from "./sql/textsOfPdfs.sql";
import { textsOfPdfs } from "./sql/textsOfPdfs.sql";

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

/** What these PDFs cite, on a page that the store has, in the order of the cited items. */
export const citedItemsOf = (
  db: ZoteroDatabase,
  sourceID: string,
  pdfIDs: readonly number[],
): CitedItemsRow[] =>
  db.all(
    citedItems({
      sourceID,
      version: RECORD_VERSION,
      pdfIDs: JSON.stringify(pdfIDs),
    }),
  );

export const textsOfPdfsOf = (
  db: ZoteroDatabase,
  sourceID: string,
  pdfIDs: readonly number[],
): TextsOfPdfsRow[] =>
  db.all(
    textsOfPdfs({
      sourceID,
      version: RECORD_VERSION,
      pdfIDs: JSON.stringify(pdfIDs),
    }),
  );

/** One paper: the items with one DOI, or with a PDF of one text. */
export interface OnePaper<T> {
  readonly first: T;
  readonly itemIDs: readonly number[];
}

function onePerPaper<T>(
  entries: readonly T[],
  {
    copies,
    itemOf,
    textsOf,
  }: {
    readonly copies: PaperCopies;
    readonly itemOf: (entry: T) => number;
    readonly textsOf: (entry: T) => readonly number[];
  },
): OnePaper<T>[] {
  const byText = new Map<number, number[]>();
  const papers: { first: T; itemIDs: number[] }[] = [];
  for (const own of Map.groupBy(
    entries,
    (entry) => copiesOf(copies, itemOf(entry))[0]!,
  ).values()) {
    const first = own[0]!;
    const texts = own.flatMap(textsOf);
    const seen = texts.find((text) => byText.has(text));
    const itemIDs = seen === undefined ? [] : byText.get(seen)!;
    if (seen === undefined) papers.push({ first, itemIDs });
    itemIDs.push(...copiesOf(copies, itemOf(first)));
    for (const text of texts) if (!byText.has(text)) byText.set(text, itemIDs);
  }
  return papers;
}

export interface CitingPaperPdf extends CitingPdf {
  readonly paperID: number;
}

/** The papers that cite each item, each with its first PDF in the order of `citingPdfsOf`. A PDF that `paperOfPdf` leaves out counts for nothing. */
export function papersCiting(
  pdfs: readonly CitingPdf[],
  {
    paperOfPdf,
    copies,
  }: {
    readonly paperOfPdf: ReadonlyMap<number, number>;
    readonly copies: PaperCopies;
  },
): Map<number, OnePaper<CitingPaperPdf>[]> {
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
      const papers = onePerPaper(citing, {
        copies,
        itemOf: ({ paperID }) => paperID,
        textsOf: ({ textID }) => [textID],
      });
      return copiesOf(copies, cited).map((itemID) => [itemID, papers] as const);
    }),
  );
}

export function papersCitedBy(
  paperID: number,
  {
    cited,
    copies,
    textsOf,
  }: {
    readonly cited: readonly number[];
    readonly copies: PaperCopies;
    readonly textsOf: (itemID: number) => readonly number[];
  },
): OnePaper<number>[] {
  const own = copiesOf(copies, paperID);
  return onePerPaper(
    cited.filter((itemID) => !own.includes(itemID)),
    {
      copies,
      itemOf: (itemID) => itemID,
      textsOf: (itemID) => copiesOf(copies, itemID).flatMap(textsOf),
    },
  );
}

/** Papers by their item IDs, the item that shows first. */
export interface CitationPair {
  readonly citing: readonly number[];
  readonly cited: readonly number[];
}

/** For each pair, the citations of the second paper in the PDFs of the first, those of the item that shows before those of its copies. */
export function citationsOfPairs(
  pdfs: readonly CitingPdf[],
  {
    pairs,
    paperOfPdf,
    copies,
  }: {
    readonly pairs: readonly CitationPair[];
    readonly paperOfPdf: ReadonlyMap<number, number>;
    readonly copies: PaperCopies;
  },
): CitingPdf[][] {
  const itemsOf = (itemIDs: readonly number[]) => [
    ...new Set([
      ...itemIDs,
      ...itemIDs.flatMap((itemID) => copiesOf(copies, itemID)),
    ]),
  ];
  const byPaper = Map.groupBy(pdfs, ({ itemID }) => paperOfPdf.get(itemID));
  return pairs.map(({ citing, cited }) => {
    const wanted = new Set(itemsOf(cited));
    return itemsOf(citing).flatMap((paperID) =>
      (byPaper.get(paperID) ?? []).filter(({ citedItemID }) =>
        wanted.has(citedItemID),
      ),
    );
  });
}
