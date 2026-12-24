import type { ZoteroDatabase } from "#client/database.ts";
import type { PageFacts } from "#pdf-record/index.ts";
import type { UnitQuery, UnitRange } from "#search/unit-search.ts";

import type { PageLines } from "./page-text.ts";
import { pageBody, withNextPage, withPageBreak } from "./page-text.ts";
import { bestPages } from "./sql/bestPages.sql";
import { pagesAt } from "./sql/pagesAt.sql";
import { partsAt } from "./sql/partsAt.sql";
import type { PdfAttachment } from "./store.ts";

import { decodePages, partOfPage, RECORD_VERSION } from "#pdf-record/index.ts";
import { textMarks } from "#search/unit-marks.ts";

export interface PageRow extends PdfAttachment {
  readonly pageIndex: number;
  /** Of the file, with the pages that are no row. */
  readonly matchingPageCount: number;
}

/** The best pages of each file with a match, best first. A text of several attachments gives rows for each. */
export function matchingPages(
  db: ZoteroDatabase,
  sourceID: string,
  {
    match,
    attachmentIDs,
    pagesOfFile = Number.MAX_SAFE_INTEGER,
  }: {
    readonly match: string;
    readonly attachmentIDs: readonly number[] | null;
    readonly pagesOfFile?: number | undefined;
  },
): PageRow[] {
  const wanted = attachmentIDs && new Set(attachmentIDs);
  return db
    .all(
      bestPages({
        match,
        sourceID,
        pagesOfFile,
        itemIDs: attachmentIDs && JSON.stringify(attachmentIDs),
      }),
    )
    .filter(({ itemID }) => wanted?.has(itemID) ?? true);
}

export interface PageMarks {
  readonly printed: string | null;
  readonly fallback: string | null;
  readonly pageCount: number;
  /** The next page starts after a line break, or after a soft hyphen in a word. */
  readonly text: string;
  readonly ranges: readonly UnitRange[];
}

const placeOf = (textID: number, pageIndex: number) =>
  `${textID} ${partOfPage(pageIndex).part}`;

interface PageBodies {
  /** In the list of the caller. */
  readonly place: number;
  readonly printed: string | null;
  readonly fallback: string | null;
  readonly pageCount: number;
  readonly body: string;
  /** Empty after the last page. */
  readonly next: string;
}

/** No row for a page that the store no longer has, or has in a record of another version. */
export function pageBodies(
  db: ZoteroDatabase,
  sourceID: string,
  {
    pages,
    inflate,
  }: {
    readonly pages: readonly { itemID: number; pageIndex: number }[];
    readonly inflate: (data: Uint8Array) => string;
  },
): PageBodies[] {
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
  return rows.map(
    ({
      place,
      printed,
      fallback,
      pageCount,
      textID,
      pageIndex,
      lines,
      nextLines,
    }) => ({
      place,
      printed,
      fallback,
      pageCount,
      body: bodyOf(textID, pageIndex, lines),
      next: nextLines === null ? "" : bodyOf(textID, pageIndex + 1, nextLines),
    }),
  );
}

/** Null for a page that `pageBodies` does not have. */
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
  const rows = pageBodies(db, sourceID, { pages, inflate });
  const texts = rows.map(({ body, next }) => withNextPage(body, next));
  const ranges = textMarks(
    db,
    texts.map(({ text }) => text),
    query,
  );
  const marks = pages.map((): PageMarks | null => null);
  for (const [at, { place, printed, fallback, pageCount }] of rows.entries())
    marks[place] = {
      printed,
      fallback,
      pageCount,
      ...withPageBreak(texts[at]!, ranges[at]!),
    };
  return marks;
}
