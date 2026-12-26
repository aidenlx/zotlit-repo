import { Effect } from "effect";
import { inflateRawSync } from "node:zlib";

import type { ZoteroDatabase } from "@zotlit/db";
import { CLOUD_SOURCE } from "@zotlit/db/pdf-text";
import { foundNothing, NO_PDF_TEXT } from "@zotlit/item-query";
import type { SearchIndexState } from "@zotlit/item-query";
import type { OpenPdfTexts } from "@zotlit/zotero-reads/worker/pdf-texts-core.ts";
import { makePdfTextsCore } from "@zotlit/zotero-reads/worker/pdf-texts-core.ts";
import type { PdfTexts } from "@zotlit/zotero-reads/worker/pdf-texts.ts";
import { NO_PAGE_MARKS } from "@zotlit/zotero-reads/worker/pdf-texts.ts";

import { PDF_PART_BYTES } from "./limits.ts";

export const inflatePart = (part: Uint8Array): string =>
  inflateRawSync(part, { maxOutputLength: PDF_PART_BYTES }).toString("utf8");

/**
 * Why a read has no PDF text. `off`: the sync of PDF texts is off. `none`: the copy has no text yet, or the read asked for none.
 * `busy`: the texts have no item IDs of the library copy that the read got.
 */
export type NoPdfTexts = "off" | "none" | "busy";

export type PdfTextsToRead = OpenPdfTexts | NoPdfTexts;

const PAGES_WITHOUT_TEXTS: Readonly<Record<NoPdfTexts, SearchIndexState>> = {
  off: NO_PDF_TEXT,
  none: { _tag: "Ready", updating: false },
  busy: { _tag: "Ready", updating: true },
};

export const readPdfTexts = (library: ZoteroDatabase, texts: PdfTextsToRead) =>
  makePdfTextsCore({
    borrow: Effect.succeed(library),
    store: Effect.succeed(typeof texts === "string" ? null : texts),
    sourceIDOf: () => Effect.succeed(CLOUD_SOURCE),
    inflate: inflatePart,
    reading: () => "elsewhere",
  });

export const searchPdfTexts = (
  library: ZoteroDatabase,
  texts: PdfTextsToRead,
): Pick<PdfTexts["Service"], "find" | "marks"> =>
  typeof texts === "string"
    ? {
        find: Effect.fn("PdfTextReads.none.find")(({ kinds }) =>
          Effect.succeed(foundNothing(kinds, PAGES_WITHOUT_TEXTS[texts])),
        ),
        marks: Effect.fn("PdfTextReads.none.marks")(({ units }) =>
          Effect.succeed(units.map(() => NO_PAGE_MARKS)),
        ),
      }
    : readPdfTexts(library, texts);
