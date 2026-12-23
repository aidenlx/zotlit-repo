import { Schema } from "effect";

import type { DecodeFault } from "@zotlit/item-query";
import {
  createRenderedCliDiagnostics,
  INVALID_ARGUMENT_HINT,
  SOURCE_UNAVAILABLE_HINT,
} from "@zotlit/obsidian-kit/worker/cli-diagnostic.ts";
import type { CliFlag } from "@zotlit/obsidian-kit/worker/cli-params.ts";
import {
  cliIndexedKey,
  cliOneOf,
  cliParams,
} from "@zotlit/obsidian-kit/worker/cli-params.ts";

import type { PageRange } from "./page-range.ts";

import { INLINE_MAX_BYTES } from "#worker/item-query/render.ts";

const CONTRACT_VERSION = 1;

export const PDF_READ_COMMAND = "zotlit:read";

/** With no range, the command gives this number of pages from the start. */
export const DEFAULT_READ_PAGES = 5;

export const pdfReadFlags = {
  key: {
    value: "<indexed-key>",
    description:
      "Indexed Key of a paper, of a PDF, or of an annotation in a PDF",
    required: true,
  },
  pages: {
    value: "<label|from-to>",
    description:
      "Pages by the page label that the paper prints, such as 702 or 702-705",
  },
  "pdf-pages": {
    value: "<n|from-to>",
    description: "Pages by their place in the file, where the first page is 1",
  },
} satisfies Record<string, CliFlag>;

const KEY_FORM =
  "Give the Indexed Key of a paper, of a PDF or of an annotation as key=<indexed-key>.";

export const pdfReadParams = cliParams(
  {
    key: Schema.String.check(cliIndexedKey(KEY_FORM)),
    pages: Schema.optionalKey(Schema.String),
    "pdf-pages": Schema.optionalKey(Schema.String),
  },
  { key: KEY_FORM },
).check(
  cliOneOf(["pages", "pdf-pages"], {
    many: "Give pages or pdf-pages, not both.",
  }),
);

const READING_SETTING =
  '"Read PDFs for search" in the ZotLit settings of this vault';

export const PDF_READ_HINTS = {
  "invalid-argument": INVALID_ARGUMENT_HINT,
  "source-unavailable": SOURCE_UNAVAILABLE_HINT,
  "key-not-found":
    "Take the key from the indexedKey of a row of zotlit:query. The key of a record in a group Library ends with g and the group ID.",
  "no-pdf":
    "List the files of the paper with zotlit:query from=attachments. ZotLit reads PDF files only.",
  "several-pdfs":
    "Run the command again with the key of one PDF of details.pdfs.",
  "not-a-pdf":
    "ZotLit reads PDF files only. The path field of zotlit:query from=attachments gives the file.",
  "pdf-without-paper":
    "Ask the user to give the PDF a parent item in Zotero. ZotLit reads only the PDFs of papers.",
  "reading-off": `Ask the user to turn on ${READING_SETTING}, then run the command again after ZotLit has read the PDF.`,
  "reader-missing": `Ask the user to install and turn on the plugin ZotLit Reader, and to turn on ${READING_SETTING}.`,
  "still-reading":
    "ZotLit reads the PDFs in the background. Run the command again in a minute.",
  "not-read":
    "Ask the user to download the file in Zotero, so that it is on this computer. ZotLit then reads it in the background.",
  "no-text":
    "The PDF is probably a scan, and ZotLit does not recognize text in images. Ask the user to run OCR on the file, or open the file from the path field of zotlit:query from=attachments.",
  "unreadable-pdf":
    "Ask the user to open the PDF in Zotero to see if the file is damaged or has a password.",
  "page-not-found":
    "Use a page label that the message names, or count from the first page of the file with pdf-pages=<n|from-to>.",
  "no-pdf-text":
    "Ask the user to select Zotero on this computer as the library source in Settings → Zotero → Library source, then run the command again.",
} as const;

export type PdfReadCode = keyof typeof PDF_READ_HINTS;

export interface PdfFile {
  readonly indexedKey: string;
  readonly file: string | null;
}

export type PdfReadDetails =
  | { readonly parameter: string }
  | { readonly pdfs: readonly PdfFile[] };

const { diagnostic, rejectionDiagnostic } = createRenderedCliDiagnostics<
  typeof PDF_READ_HINTS,
  PdfReadDetails
>(PDF_READ_HINTS, "invalid-argument");

const envelope = (tail: object): string =>
  JSON.stringify(
    { contractVersion: CONTRACT_VERSION, command: PDF_READ_COMMAND, ...tail },
    null,
    2,
  );

export const failure = (
  code: PdfReadCode,
  message: string,
  details?: PdfReadDetails,
): string =>
  envelope({ ok: false, diagnostic: diagnostic(code, message, details) });

export const rejection = (fault: DecodeFault): string =>
  envelope({ ok: false, diagnostic: rejectionDiagnostic(fault) });

export interface ReadPage {
  /** From 1. */
  readonly pdfPage: number;
  readonly pageLabel: string | null;
  readonly text: string;
}

const bytesOf = (text: string): number => new TextEncoder().encode(text).length;

/** The indent and the comma of a page in the answer. */
const PAGE_BYTES = 32;

/**
 * Gives as many of the pages as the inline limit takes, and at least one.
 * `truncated` and `continue` come before the pages, because the tool of an agent
 * can cut the end of a long output.
 */
export function success(
  {
    pages,
    range,
    pageCount,
    attachment,
    ...facts
  }: {
    readonly attachment: PdfFile;
    readonly pageCount: number;
    readonly pages: readonly ReadPage[];
    readonly range: PageRange;
  } & Readonly<Record<string, unknown>>,
  maxBytes: number = INLINE_MAX_BYTES,
): string {
  const answer = (count: number) => {
    const next = range.first + count;
    const truncated = next < range.end;
    const last = truncated
      ? range.end
      : Math.min(next + range.end - range.first, pageCount);
    return envelope({
      ok: true,
      ...facts,
      attachment,
      pageCount,
      truncated,
      continue:
        next < pageCount
          ? `key=${attachment.indexedKey} pdf-pages=${next + 1}${last > next + 1 ? `-${last}` : ""}`
          : null,
      pages: pages.slice(0, count),
    });
  };
  let room = maxBytes - bytesOf(answer(0));
  const over = pages.findIndex((page) => {
    room -= bytesOf(JSON.stringify(page, null, 2)) + PAGE_BYTES;
    return room < 0;
  });
  return answer(over === -1 ? pages.length : Math.max(over, 1));
}
