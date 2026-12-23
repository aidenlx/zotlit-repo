import type { ZoteroDatabase } from "#client/database.ts";
import type { PageFacts } from "#pdf-record/index.ts";
import type { UnitQuery, UnitRange } from "#search/unit-search.ts";

import type { PageLines } from "./page-text.ts";
import { pageBody, withNextPage, withPageBreak } from "./page-text.ts";
import { filesWithPages } from "./sql/filesWithPages.sql";
import { pageRanks } from "./sql/pageRanks.sql";
import { pageRanksIn } from "./sql/pageRanksIn.sql";
import { pagesAt } from "./sql/pagesAt.sql";
import { partsAt } from "./sql/partsAt.sql";
import type { PdfAttachment } from "./store.ts";

import { decodePages, partOfPage, RECORD_VERSION } from "#pdf-record/index.ts";
import { textMarks } from "#search/unit-marks.ts";

export interface PageRow extends PdfAttachment {
  readonly pageIndex: number;
  readonly score: number;
}

export interface PageMatches {
  readonly hasMore: boolean;
  /** Best first. A file of several attachments gives a row for each. */
  readonly rows: readonly PageRow[];
}

export function matchingPages(
  db: ZoteroDatabase,
  sourceID: string,
  {
    match,
    limit,
    attachmentIDs,
  }: {
    readonly match: string;
    readonly limit: number;
    readonly attachmentIDs: readonly number[] | null;
  },
): PageMatches {
  const search = { match, sourceID, limit: limit + 1 };
  const ranks = db.all(
    attachmentIDs === null
      ? pageRanks(search)
      : pageRanksIn({
          ...search,
          itemIDs: JSON.stringify(attachmentIDs),
        }),
  );
  const best = ranks.slice(0, limit);
  const wanted = attachmentIDs === null ? null : new Set(attachmentIDs);
  return {
    hasMore: ranks.length > best.length,
    rows: db
      .all(
        filesWithPages({
          sourceID,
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
  readonly printed: string | null;
  readonly fallback: string | null;
  readonly pageCount: number;
  /** The next page starts after a line break, or after a soft hyphen in a word. */
  readonly text: string;
  readonly ranges: readonly UnitRange[];
}

const placeOf = (textID: number, pageIndex: number) =>
  `${textID} ${partOfPage(pageIndex).part}`;

/** Null for a page that the store no longer has, or has in a record of another version. */
export function pageMarks(
  db: ZoteroDatabase,
  sourceID: string,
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
      sourceID,
      version: RECORD_VERSION,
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
      .map(({ textID, part, data }): [string, PageFacts[]] => [
        `${textID} ${part}`,
        decodePages(inflate(data)),
      ]),
  );
  const bodyOf = (textID: number, pageIndex: number, lines: string) =>
    pageBody(
      parts.get(placeOf(textID, pageIndex))![partOfPage(pageIndex).at]!,
      JSON.parse(lines) as PageLines,
    );
  const texts = rows.map(({ textID, pageIndex, lines, nextLines }) =>
    withNextPage(
      bodyOf(textID, pageIndex, lines),
      nextLines === null ? "" : bodyOf(textID, pageIndex + 1, nextLines),
    ),
  );
  const ranges = textMarks(
    db,
    texts.map(({ text }) => text),
    query,
  );
  const marks = pages.map((): PageMarks | null => null);
  for (const [at, row] of rows.entries()) {
    const { text, nextStart } = texts[at]!;
    const { pageCount } = row;
    const onPage =
      ranges[at]!.length === 0 ||
      ranges[at]!.some(([start]) => start < nextStart);
    marks[row.place] = onPage
      ? {
          pageIndex: row.pageIndex,
          printed: row.printed,
          fallback: row.fallback,
          pageCount,
          ...withPageBreak(texts[at]!, ranges[at]!),
        }
      : {
          pageIndex: row.pageIndex + 1,
          printed: row.nextPrinted,
          fallback: row.nextFallback,
          pageCount,
          text: text.slice(nextStart),
          ranges: ranges[at]!.map(([start, end]) => [
            start - nextStart,
            end - nextStart,
          ]),
        };
  }
  return marks;
}
