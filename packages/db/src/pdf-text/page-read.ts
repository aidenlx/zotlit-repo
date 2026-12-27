import type { ZoteroDatabase } from "#client/database.ts";
import type { PageFacts } from "#pdf-record/index.ts";

import type { LogicalPage } from "@zotlit/shared/document-view";

import type { PageLabel } from "./page-label.ts";
import { decodeShownPages } from "./page-source.ts";
import type { PageLines } from "./page-text.ts";
import { PAGE_RULES_VERSION } from "./page-text.ts";
import { pageView } from "./page-view.ts";
import { labelsOf } from "./sql/labelsOf.sql";
import { linesIn } from "./sql/linesIn.sql";
import { partsAt } from "./sql/partsAt.sql";
import { partsOf } from "./sql/partsOf.sql";
import type { TextOfRow } from "./sql/textOf.sql";
import { textOf } from "./sql/textOf.sql";

import {
  decodeRecord,
  DOCUMENT_PART,
  partOfPage,
  RECORD_VERSION,
} from "#pdf-record/index.ts";

export type StoredText = TextOfRow;

/** Null for a PDF that is not read. The pages of an unindexed text do not have the rules of this version yet. */
export const storedText = (
  db: ZoteroDatabase,
  sourceID: string,
  itemID: number,
): StoredText | null =>
  db.get(
    textOf({
      sourceID,
      itemID,
      version: RECORD_VERSION,
      rules: PAGE_RULES_VERSION,
    }),
  ) ?? null;

export const storedLabels = (
  db: ZoteroDatabase,
  { textID }: Pick<StoredText, "textID">,
): PageLabel[] => db.all(labelsOf({ textID }));

export interface OutlineRow {
  readonly title: string;
  /** From 1. */
  readonly level: number;
  /** Null: the entry leads to no page of the file. */
  readonly pageIndex: number | null;
}

/** Some publishers write U+0092 for a space, and other control characters inside words. */
const titleOf = (title: string): string =>
  title
    .replaceAll(/[^\P{Cc}\s\u0092]/gu, "")
    .replaceAll(/[\s\u0092]+/gu, " ")
    .trim();

/** In the order of the file, a parent before its children. */
export function storedOutline(
  db: ZoteroDatabase,
  { textID, pageCount }: StoredText,
  inflate: (data: Uint8Array) => string,
): OutlineRow[] {
  const [row] = db.all(
    partsAt({ parts: JSON.stringify([[textID, DOCUMENT_PART]]) }),
  );
  if (row === undefined) return [];
  const rows: OutlineRow[] = [];
  for (const { title, parent, target } of decodeRecord([inflate(row.data)])
    .outline)
    rows.push({
      title: titleOf(title),
      level: parent === null ? 1 : rows[parent]!.level + 1,
      pageIndex:
        target !== null && target.page < pageCount ? target.page : null,
    });
  return rows;
}

export const storedParts = (
  db: ZoteroDatabase,
  textID: number,
): Uint8Array<ArrayBuffer>[] =>
  db
    .all(partsOf({ textID }))
    .map(({ data }) => data as Uint8Array<ArrayBuffer>);

interface PageRange {
  readonly first: number;
  readonly end: number;
  readonly inflate: (data: Uint8Array) => string;
}

interface StoredPage {
  readonly page: PageFacts;
  readonly lines: PageLines;
}

/** Can give fewer pages than the range: it stops at the end of the part of the record that holds `first`. */
function pagesOfPart(
  db: ZoteroDatabase,
  { textID }: Pick<StoredText, "textID">,
  { first, end, inflate }: PageRange,
): StoredPage[] {
  const { part, at } = partOfPage(first);
  const [row] = db.all(partsAt({ parts: JSON.stringify([[textID, part]]) }));
  if (row === undefined) return [];
  const pages = decodeShownPages(inflate(row.data)).slice(at);
  return db
    .all(linesIn({ textID, first, end: Math.min(end, first + pages.length) }))
    .map(({ lines }, page) => ({
      page: pages[page]!,
      lines: JSON.parse(lines) as PageLines,
    }));
}

export const viewsOfPart = (
  db: ZoteroDatabase,
  text: StoredText,
  range: PageRange,
): LogicalPage[] =>
  pagesOfPart(db, text, range).map((page, at) =>
    pageView(page, { pageIndex: range.first + at, md5: text.md5 }),
  );

/** Gives fewer than `pageCount` when another window deletes the text. */
export function* mapPagesInSteps<Result>(
  db: ZoteroDatabase,
  { textID, pageCount }: Pick<StoredText, "textID" | "pageCount">,
  {
    inflate,
    use,
  }: {
    readonly inflate: PageRange["inflate"];
    readonly use: (page: StoredPage) => Result;
  },
): Generator<void, Result[]> {
  const results: Result[] = [];
  while (results.length < pageCount) {
    yield;
    const part = { first: results.length, end: pageCount, inflate };
    const pages = pagesOfPart(db, { textID }, part);
    if (pages.length === 0) break;
    results.push(...pages.map(use));
  }
  return results;
}
