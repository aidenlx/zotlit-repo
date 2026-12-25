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
import type {
  DurableAnchor,
  PageQualityStatus,
  PdfLocator,
} from "@zotlit/shared/anchor";
import { formatAnchorSubpath } from "@zotlit/shared/anchor-link";

import type { PlaceRange } from "./page-range.ts";

import { INLINE_MAX_BYTES } from "#worker/item-query/render.ts";

const CONTRACT_VERSION = 1;

export const PDF_READ_COMMAND = "zotlit:read";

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
  outline: {
    value: "<all|from-to>",
    description:
      "The outline of the PDF in place of its text (its bookmarks, or one that ZotLit makes): all entries, or a range that counts from 1",
  },
} satisfies Record<string, CliFlag>;

const KEY_FORM =
  "Give the Indexed Key of a paper, of a PDF or of an annotation as key=<indexed-key>.";

export const pdfReadParams = cliParams(
  {
    key: Schema.String.check(cliIndexedKey(KEY_FORM)),
    pages: Schema.optionalKey(Schema.String),
    "pdf-pages": Schema.optionalKey(Schema.String),
    outline: Schema.optionalKey(Schema.String),
  },
  { key: KEY_FORM },
).check(
  cliOneOf(["pages", "pdf-pages", "outline"], {
    many: "Give only one of pages, pdf-pages and outline.",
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
  "no-outline":
    "Read the first pages: run the command again with no range. A book often has a table of contents there, and pages=<label|from-to> takes its page numbers.",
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
  readonly quality: PageQualityStatus;
  readonly blocks: readonly {
    readonly text: string;
    /** Goes after the URL of the file. */
    readonly link: string;
  }[];
}

const ENCODED_NON_ASCII = /(?:%[89A-F][\dA-F])+/gu;

export const passageLink = (anchor: DurableAnchor<PdfLocator>): string =>
  formatAnchorSubpath(anchor).replaceAll(ENCODED_NON_ASCII, (codes) =>
    decodeURIComponent(codes),
  );

export interface OutlineEntry {
  /** From 1. */
  readonly level: number;
  readonly title: string;
  /** From 1. Null, as the label, for an entry that leads to no page of the file. */
  readonly pdfPage: number | null;
  readonly pageLabel: string | null;
}

export interface AnswerRows {
  readonly name: "pages" | "outline";
  readonly range: PlaceRange;
  /** All pages of the file, or all entries of its outline. */
  readonly count: number;
  /** From the start of the range, and maybe not up to its end. */
  readonly rows: readonly (ReadPage | OutlineEntry)[];
}

const CONTINUE_PARAMETER = { pages: "pdf-pages", outline: "outline" } as const;

const bytesOf = (text: string): number => new TextEncoder().encode(text).length;

/**
 * Gives at least one row, also above the limit, so that `continue` moves on.
 * `truncated` and `continue` come before the rows, because the tool of an agent
 * can cut the end of a long output.
 */
export function success(
  facts: Readonly<Record<string, unknown>>,
  {
    key,
    name,
    range,
    count,
    rows,
  }: AnswerRows & {
    /** Of the PDF, also when the request has the key of its paper or of an annotation. */
    readonly key: string;
  },
  maxBytes: number = INLINE_MAX_BYTES,
): string {
  const answer = (given: number) => {
    const next = range.first + given;
    const truncated = next < range.end;
    const last = truncated
      ? range.end
      : Math.min(next + range.end - range.first, count);
    return envelope({
      ok: true,
      ...facts,
      truncated,
      continue:
        next < count
          ? `key=${key} ${CONTINUE_PARAMETER[name]}=${next + 1}${last > next + 1 ? `-${last}` : ""}`
          : null,
      [name]: rows.slice(0, given),
    });
  };
  let room = maxBytes - bytesOf(answer(0));
  const over = rows.findIndex((row) => {
    room -= bytesOf(JSON.stringify({ [name]: [row] }, null, 2));
    return room < 0;
  });
  return answer(over === -1 ? rows.length : Math.max(over, 1));
}
