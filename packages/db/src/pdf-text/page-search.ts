import type { ZoteroDatabase } from "#client/database.ts";
import type { UnitQuery, UnitRange } from "#search/unit-search.ts";

import { pageBody, withNextPage } from "./page-text.ts";
import type { PdfTextPage } from "./record.ts";
import { decodePages, partOfPage } from "./record.ts";
import {
  filesWithPages,
  pageRanks,
  pageRanksIn,
  pagesAt,
  pageSpans,
  partsAt,
} from "./sql/queries.gen.ts";
import type { PdfAttachment } from "./store.ts";

import { textMarks } from "#search/unit-marks.ts";

export interface PageRow extends PdfAttachment {
  readonly pageIndex: number;
  readonly score: number;
}

export interface PageMatches {
  /** The index has more pages than the limit. */
  readonly more: boolean;
  /** The pages with the best first. A page of a file that several attachments have is there for each of them. */
  readonly rows: readonly PageRow[];
}

export function matchingPages(
  db: ZoteroDatabase,
  source: string,
  {
    match,
    limit,
    within,
  }: {
    readonly match: string;
    readonly limit: number;
    /** Only the files of these attachments, with no limit. */
    readonly within: readonly number[] | null;
  },
): PageMatches {
  const ranks =
    within === null
      ? db.all(pageRanks({ match, limit: limit + 1 }))
      : db
          .all(
            pageRanksIn({
              match,
              spans: JSON.stringify(
                db
                  .all(pageSpans({ source, itemIDs: JSON.stringify(within) }))
                  .map(({ first, last }) => [first, last]),
              ),
            }),
          )
          .toSorted((a, b) => a.rank - b.rank);
  const best = within === null ? ranks.slice(0, limit) : ranks;
  const wanted = within === null ? null : new Set(within);
  return {
    more: ranks.length > best.length,
    rows: db
      .all(
        filesWithPages({
          source,
          pageIDs: JSON.stringify(best.map(({ pageID }) => pageID)),
        }),
      )
      .filter(({ itemID }) => wanted?.has(itemID) ?? true)
      .map(({ place, ...row }) => ({ ...row, score: -best[place]!.rank })),
  };
}

export interface PageMarks {
  /** The page of the passage: the next one, when no match starts on the page of the hit. */
  readonly pageIndex: number;
  /** The number that the page prints. */
  readonly printed: string | null;
  /** The label of the page when it prints no number. */
  readonly other: string | null;
  readonly pageCount: number;
  readonly text: string;
  readonly ranges: readonly UnitRange[];
}

const placeOf = (textID: number, pageIndex: number) =>
  `${textID} ${partOfPage(pageIndex).part}`;

/** The text of each page with the ranges of the terms. Null for a page that the store no longer has. */
export function pageMarks(
  db: ZoteroDatabase,
  source: string,
  {
    pages,
    query,
    inflate,
  }: {
    readonly pages: readonly { itemID: number; pageIndex: number }[];
    readonly query: UnitQuery;
    readonly inflate: (data: Uint8Array) => string;
  },
): (PageMarks | null)[] {
  const rows = db.all(
    pagesAt({
      source,
      pages: JSON.stringify(
        pages.map(({ itemID, pageIndex }) => [itemID, pageIndex]),
      ),
    }),
  );
  const parts = new Map(
    db
      .all(
        partsAt({
          parts: JSON.stringify(
            rows.flatMap(({ textID, pageIndex }) =>
              [pageIndex, pageIndex + 1].map((page) => [
                textID,
                partOfPage(page).part,
              ]),
            ),
          ),
        }),
      )
      .map(({ textID, part, data }): [string, PdfTextPage[]] => [
        `${textID} ${part}`,
        decodePages([inflate(data)]),
      ]),
  );
  const bodyOf = (textID: number, pageIndex: number, furniture: string) =>
    pageBody(
      parts.get(placeOf(textID, pageIndex))![partOfPage(pageIndex).at]!,
      JSON.parse(furniture) as number[],
    );
  const texts = rows.map(({ textID, pageIndex, furniture, nextFurniture }) =>
    withNextPage(
      bodyOf(textID, pageIndex, furniture),
      nextFurniture === null
        ? ""
        : bodyOf(textID, pageIndex + 1, nextFurniture),
    ),
  );
  const ranges = textMarks(
    db,
    texts.map(({ text }) => text),
    query,
  );
  const marks = pages.map((): PageMarks | null => null);
  for (const [at, row] of rows.entries()) {
    const { text, own } = texts[at]!;
    const { pageCount } = row;
    const next = own + 1;
    marks[row.place] = ranges[at]!.some(([start]) => start < next)
      ? {
          pageIndex: row.pageIndex,
          printed: row.printed,
          other: row.other,
          pageCount,
          text,
          ranges: ranges[at]!,
        }
      : {
          pageIndex: row.pageIndex + 1,
          printed: row.nextPrinted,
          other: row.nextOther,
          pageCount,
          text: text.slice(next),
          ranges: ranges[at]!.map(([start, end]) => [start - next, end - next]),
        };
  }
  return marks;
}
