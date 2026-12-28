import type { ZoteroDatabase } from "#client/database.ts";
import type { PageFacts } from "#pdf-record/index.ts";
import type { InsideMatch, UnitQuery, UnitRange } from "#search/unit-search.ts";

import type { PageQualityStatus } from "@zotlit/shared/anchor";
import type { LeftOutLine } from "@zotlit/shared/anchor-quote";
import { leftOutIn } from "@zotlit/shared/anchor-quote";
import { sentencesOf } from "@zotlit/shared/sentence";
import { foldedKey } from "@zotlit/shared/text-norm";
import { sql } from "@zotlit/sqlite";

import type { LoosePhrase, PhraseParts } from "./loose-phrase.ts";
import { loosePhrases, placesOfPhrase } from "./loose-phrase.ts";
import { qualityOfPage } from "./page-quality.ts";
import { decodeShownPages } from "./page-source.ts";
import type {
  BodyWithNext,
  PageLines,
  PageText,
  PageWithLines,
} from "./page-text.ts";
import {
  pageBody,
  pagesOverPageEnd,
  withNextPage,
  withPageBreak,
} from "./page-text.ts";
import type { PaperText } from "./paper-text.ts";
import { leftOutOfPaper, paperText } from "./paper-text.ts";
import { bestPages } from "./sql/bestPages.sql";
import { pagesAt } from "./sql/pagesAt.sql";
import { pagesWithParts } from "./sql/pagesWithParts.sql";
import { partsAt } from "./sql/partsAt.sql";
import type { PdfAttachment } from "./store.ts";

import { partOfPage, RECORD_VERSION } from "#pdf-record/index.ts";
import { insideRows } from "#search/inside-rows.ts";
import { PAGE_TEXTS } from "#search/text-index.ts";
import { mergedRanges, textMarks } from "#search/unit-marks.ts";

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
          from ${insideRows(PAGE_TEXTS, match)} as e cross join pageUnit as u indexed by pageUnitPlaces on u.pageID = e.id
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

export const MOST_PAGES_WITH_PARTS = 64;

/** The pages that can hold the phrase with other spaces or hyphens, those with the most parts of it first. A text of several attachments gives rows for each. */
export function pagesLikePhrase(
  db: ZoteroDatabase,
  sourceID: string,
  {
    phrase: { otherGroups, excluded },
    step: { parts, least },
    known,
    attachmentIDs,
    libraryIDs,
  }: Pick<PageScope, "attachmentIDs"> & {
    readonly phrase: LoosePhrase;
    readonly step: PhraseParts;
    /** The match of the pages that the search has already. */
    readonly known: string | null;
    readonly libraryIDs: readonly number[];
  },
): Omit<PageRow, "matchingPageCount">[] {
  return db.all(
    pagesWithParts({
      sourceID,
      parts: JSON.stringify(parts),
      least,
      others: otherGroups,
      excluded,
      known,
      itemIDs: attachmentIDs && JSON.stringify(attachmentIDs),
      libraryIDs: JSON.stringify(libraryIDs),
      limit: MOST_PAGES_WITH_PARTS,
    }),
  );
}

/** The pages where the phrase starts. */
export function pagesWithPhrase<Page extends PageAt>(
  db: ZoteroDatabase,
  sourceID: string,
  {
    pages,
    phrase,
    inflate,
  }: {
    readonly pages: readonly Page[];
    readonly phrase: LoosePhrase;
    readonly inflate: (data: Uint8Array) => string;
  },
): Page[] {
  const held = new Set(
    pageBodies(db, sourceID, { pages, inflate })
      .filter(({ readings }) =>
        readings.some(({ body, next }) => {
          const { text, nextStart } = withNextPage(body, next);
          return placesOfPhrase(text, phrase.text).some(
            ([start]) => start < nextStart,
          );
        }),
      )
      .map(({ requestIndex }) => requestIndex),
  );
  return pages.filter((_, at) => held.has(at));
}

export interface PageMarks {
  readonly quality: PageQualityStatus;
  readonly printed: string | null;
  readonly fallback: string | null;
  readonly pageCount: number;
  readonly md5: string;
  /** The next page starts after a line break, or after a soft hyphen in a word. */
  readonly text: string;
  /** The place of that break in `text`. */
  readonly end: number;
  readonly ranges: readonly UnitRange[];
  /** The sentences with a part of `ranges`, in order, as offsets in `text` and then `rest`. */
  readonly sentences: readonly UnitRange[];
  /** What follows `text` on the next page. Empty when no range goes on there. */
  readonly rest: string;
  readonly leftOut: readonly LeftOutLine[];
  /** The `foldedKey` of the pages in the stored part of the page, with their running heads. */
  readonly nearby: string;
}

const placeOf = (textID: number, pageIndex: number) =>
  `${textID} ${partOfPage(pageIndex).part}`;

type PageAt = Pick<PageRow, "itemID" | "pageIndex">;

interface PageBodies {
  readonly requestIndex: number;
  readonly printed: string | null;
  readonly fallback: string | null;
  readonly pageCount: number;
  readonly md5: string;
  readonly part: readonly PageFacts[];
  readonly readings:
    | readonly [asPrinted: PageReading]
    | readonly [asPrinted: PageReading, overPageEnd: PageReading];
}

interface PageReading extends BodyWithNext {
  readonly pages: readonly PageWithLines[];
}

const readingOf = (
  page: PageWithLines,
  next: PageWithLines | null,
): PageReading => ({
  body: pageBody(page.page, page.lines),
  next: next === null ? "" : pageBody(next.page, next.lines),
  pages: next === null ? [page] : [page, next],
});

function pageBodies(
  db: ZoteroDatabase,
  sourceID: string,
  {
    pages,
    inflate,
  }: {
    readonly pages: readonly PageAt[];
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
        decodeShownPages(inflate(data)),
      ]),
  );
  const pageOf = (
    textID: number,
    pageIndex: number,
    lines: string,
  ): PageWithLines => ({
    page: parts.get(placeOf(textID, pageIndex))![partOfPage(pageIndex).at]!,
    lines: JSON.parse(lines) as PageLines,
  });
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
    }) => {
      const page = pageOf(textID, pageIndex, lines);
      const next =
        nextLines === null ? null : pageOf(textID, pageIndex + 1, nextLines);
      const over = next && pagesOverPageEnd(page, next);
      const asPrinted = readingOf(page, next);
      return {
        requestIndex: place,
        printed,
        fallback,
        pageCount,
        md5,
        part: parts.get(placeOf(textID, pageIndex))!,
        readings: over === null ? [asPrinted] : [asPrinted, readingOf(...over)],
      };
    },
  );
}

function besideRanges(
  paper: PaperText,
  { text, end, ranges }: Pick<PageMarks, "text" | "end" | "ranges">,
): Pick<PageMarks, "sentences" | "rest" | "leftOut"> {
  const goesOn = (ranges.at(-1)?.[1] ?? 0) > end;
  const rest = goesOn ? paper.text.slice(text.length) : "";
  return {
    sentences: sentencesOf(paper)
      .filter((sentence) =>
        ranges.some(
          ([start, end]) => start < sentence.end && end > sentence.start,
        ),
      )
      .map(({ start, end }): UnitRange => [start, end]),
    rest,
    leftOut: leftOutIn(leftOutOfPaper(paper), [0, text.length + rest.length]),
  };
}

function pageRanges(
  db: ZoteroDatabase,
  texts: readonly string[],
  query: UnitQuery,
): UnitRange[][] {
  let ranges = textMarks(db, texts, query);
  for (const { phrase, text } of loosePhrases(query)) {
    const asTyped = textMarks(db, texts, { ...query, positive: [[phrase]] });
    ranges = ranges.map((found, at) =>
      asTyped[at]!.length > 0
        ? found
        : mergedRanges([...found, ...placesOfPhrase(texts[at]!, text)]),
    );
  }
  return ranges;
}

const nearbyText = (part: readonly PageFacts[]): string =>
  foldedKey(
    part
      .flatMap((page) =>
        page.status === "read" ? page.lines.map(({ text }) => text) : [],
      )
      .join("\n"),
  );

const hasRangeOverPageEnd = ({
  text: { nextStart },
  ranges,
}: {
  readonly text: PageText;
  readonly ranges: readonly UnitRange[];
}): boolean =>
  ranges.some(([start, end]) => start < nextStart && end > nextStart);

/** Null for a page that the store no longer has, or has in a record of another version. */
export function pageMarks(
  db: ZoteroDatabase,
  sourceID: string,
  {
    pages,
    query,
    inflate,
  }: {
    readonly pages: readonly PageAt[];
    readonly query: UnitQuery;
    readonly inflate: (data: Uint8Array) => string;
  },
): (PageMarks | null)[] {
  const rows = pageBodies(db, sourceID, { pages, inflate });
  const readings = rows.flatMap((row, at) =>
    row.readings.map(({ body, next, pages }) => ({
      at,
      pages,
      text: withNextPage(body, next),
    })),
  );
  const ranges = pageRanges(
    db,
    readings.map(({ text }) => text.text),
    query,
  );
  const readingsOfRow = Map.groupBy(
    readings.map((reading, at) => ({ ...reading, ranges: ranges[at]! })),
    ({ at }) => at,
  );
  const nearbyOfPart = new Map(
    [...new Set(rows.map(({ part }) => part))].map((part) => [
      part,
      nearbyText(part),
    ]),
  );
  const marks = pages.map((): PageMarks | null => null);
  for (const [
    at,
    { requestIndex, printed, fallback, pageCount, md5, part },
  ] of rows.entries()) {
    const [asPrinted, over] = readingsOfRow.get(at)!;
    const shown = over && hasRangeOverPageEnd(over) ? over : asPrinted!;
    const marked = withPageBreak(shown.text, shown.ranges);
    const { page, lines } = asPrinted!.pages[0]!;
    marks[requestIndex] = {
      quality: qualityOfPage(page, lines),
      printed,
      fallback,
      pageCount,
      md5,
      ...marked,
      ...besideRanges(paperText(shown.pages), marked),
      nearby: nearbyOfPart.get(part)!,
    };
  }
  return marks;
}
