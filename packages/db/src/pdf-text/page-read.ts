import type { ZoteroDatabase } from "#client/database.ts";

import type { PageLabel } from "./page-label.ts";
import type { PageLines } from "./page-text.ts";
import { PAGE_RULES_VERSION, pageBodyWithBreaks } from "./page-text.ts";
import { labelsOf } from "./sql/labelsOf.sql";
import { linesIn } from "./sql/linesIn.sql";
import { partsAt } from "./sql/partsAt.sql";
import type { TextOfRow } from "./sql/textOf.sql";
import { textOf } from "./sql/textOf.sql";
import { PDF_TEXT_VERSION } from "./store.ts";

import { decodePages, partOfPage } from "#pdf-record/index.ts";

export type StoredText = TextOfRow;

/** Null for a PDF that is not read, or whose pages do not have the rules of this version yet. */
export const storedText = (
  db: ZoteroDatabase,
  sourceID: string,
  itemID: number,
): StoredText | null =>
  db.get(
    textOf({
      sourceID,
      itemID,
      version: PDF_TEXT_VERSION,
      rules: PAGE_RULES_VERSION,
    }),
  ) ?? null;

export const storedLabels = (
  db: ZoteroDatabase,
  { textID }: StoredText,
): PageLabel[] => db.all(labelsOf({ textID }));

/** Can give fewer pages than the range: it stops at the end of the part of the record that holds `first`. */
export function textsOfPart(
  db: ZoteroDatabase,
  { textID }: StoredText,
  {
    first,
    end,
    inflate,
  }: {
    readonly first: number;
    readonly end: number;
    readonly inflate: (data: Uint8Array) => string;
  },
): string[] {
  const { part, at } = partOfPage(first);
  const [row] = db.all(partsAt({ parts: JSON.stringify([[textID, part]]) }));
  if (row === undefined) return [];
  const pages = decodePages(inflate(row.data)).slice(at);
  return db
    .all(linesIn({ textID, first, end: Math.min(end, first + pages.length) }))
    .map(({ lines }, page) =>
      pageBodyWithBreaks(pages[page]!, JSON.parse(lines) as PageLines),
    );
}
