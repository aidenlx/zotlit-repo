import type { ZoteroDatabase } from "#client/database.ts";
import type { PageFacts } from "#pdf-record/index.ts";
import type { InsideMatch, UnitQuery, UnitRange } from "#search/unit-search.ts";

import { sql } from "@zotlit/sqlite";

import type { PageLines } from "./page-text.ts";
import { pageBody, withNextPage, withPageBreak } from "./page-text.ts";
import { bestPages } from "./sql/bestPages.sql";
import { pagesAt } from "./sql/pagesAt.sql";
import { partsAt } from "./sql/partsAt.sql";
import type { PdfAttachment } from "./store.ts";

import { decodePages, partOfPage, RECORD_VERSION } from "#pdf-record/index.ts";
import { insideRows } from "#search/inside-rows.ts";
import { PAGE_TEXTS } from "#search/text-index.ts";
import { textMarks } from "#search/unit-marks.ts";

export interface PageRow extends PdfAttachment {
  readonly pageIndex: number;
  /** Of the file, with the pages that are no row. */
  readonly matchingPageCount: number;
}

export interface PageScope {
  readonly attachmentIDs: readonly number[] | null;
  readonly pagesOfFile?: number | undefined;
}

/** The best pages of each file with a match, best first. A text of several attachments gives rows for each. */
export function matchingPages(
  db: ZoteroDatabase,
  sourceID: string,
  {
    match,
    attachmentIDs,
    pagesOfFile = Number.MAX_SAFE_INTEGER,
  }: PageScope & { readonly match: string },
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

/** The pages of the inside hits: first the file with the most of them, and in each file its first pages. An ends table gives no relevance. A page that the word index matches only in its seam is left out too, because the next page of the file is a hit of the first pass. */
export function insidePages(
  db: ZoteroDatabase,
  sourceID: string,
  {
    match,
    attachmentIDs,
    pagesOfFile,
  }: PageScope & { readonly match: InsideMatch },
): PageRow[] {
  const itemIDs = attachmentIDs && JSON.stringify(attachmentIDs);
  return db
    .all<PdfAttachment & { matchingPageCount: number; pages: string }>(
      sql`select f.itemID, f.libraryID, f.key, t.matchingPageCount, t.pages
        from (
          select u.textID, count(*) as matchingPageCount, json_group_array(u.pageIndex order by u.pageIndex) as pages
          from ${insideRows(PAGE_TEXTS, match)} as e cross join pageUnit as u on u.pageID = e.id
          group by u.textID) as t
        cross join pdfFile as f on f.textID = t.textID and f.sourceID = ${sourceID}
        where ${itemIDs} is null or f.itemID in (select value from json_each(${itemIDs}))
        order by t.matchingPageCount desc, f.itemID`,
    )
    .flatMap(({ pages, ...file }) =>
      (JSON.parse(pages) as number[])
        .slice(0, pagesOfFile)
        .map((pageIndex) => ({ ...file, pageIndex })),
    );
}

export interface PageMarks {
  readonly printed: string | null;
  readonly fallback: string | null;
  readonly pageCount: number;
  readonly md5: string;
  /** The next page starts after a line break, or after a soft hyphen in a word. */
  readonly text: string;
  /** The place of that break in `text`. */
  readonly end: number;
  readonly ranges: readonly UnitRange[];
}

const placeOf = (textID: number, pageIndex: number) =>
  `${textID} ${partOfPage(pageIndex).part}`;

interface PageBodies {
  readonly requestIndex: number;
  readonly printed: string | null;
  readonly fallback: string | null;
  readonly pageCount: number;
  readonly md5: string;
  readonly body: string;
  readonly next: string;
}

function pageBodies(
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
      md5,
      textID,
      pageIndex,
      lines,
      nextLines,
    }) => ({
      requestIndex: place,
      printed,
      fallback,
      pageCount,
      md5,
      body: bodyOf(textID, pageIndex, lines),
      next: nextLines === null ? "" : bodyOf(textID, pageIndex + 1, nextLines),
    }),
  );
}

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
  const rows = pageBodies(db, sourceID, { pages, inflate });
  const texts = rows.map(({ body, next }) => withNextPage(body, next));
  const ranges = textMarks(
    db,
    texts.map(({ text }) => text),
    query,
  );
  const marks = pages.map((): PageMarks | null => null);
  for (const [
    at,
    { requestIndex, printed, fallback, pageCount, md5 },
  ] of rows.entries())
    marks[requestIndex] = {
      printed,
      fallback,
      pageCount,
      md5,
      ...withPageBreak(texts[at]!, ranges[at]!),
    };
  return marks;
}
