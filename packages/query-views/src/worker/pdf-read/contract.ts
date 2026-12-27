import type { HostName } from "#worker/item-query/advice.ts";
import type { QueryIdentity } from "#worker/item-query/contract.ts";
import { Record, Schema, Struct } from "effect";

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
import { PdfFileSchema } from "@zotlit/zotero-reads/contract/rpc.ts";
import type { PdfTarget } from "@zotlit/zotero-reads/contract/rpc.ts";
import type { SourceIdentity } from "@zotlit/zotero-reads/contract/source-identity.ts";

import type { PlaceRange } from "./page-range.ts";
import { WITHOUT_RUN_IN } from "./page-range.ts";

import {
  INLINE_MAX_BYTES,
  READING_SETTING,
  TEXT_SYNC_SETTING,
} from "#worker/item-query/render.ts";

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

const SHARED_HINTS = {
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
};

export const PDF_READ_HINTS = {
  plugin: {
    ...SHARED_HINTS,
    "reader-missing": `Ask the user to install and turn on the plugin ZotLit Reader, and to turn on ${READING_SETTING}.`,
    "no-pdf-text":
      "Ask the user to select Zotero on this computer as the library source in Settings → Zotero → Library source, then run the command again.",
  },
  cloud: {
    ...SHARED_HINTS,
    "source-unavailable": "Run the command again in a minute.",
    "not-a-pdf": "ZotLit reads PDF files only.",
    "reading-off": `Ask the user to turn on ${TEXT_SYNC_SETTING} Run the command again after ZotLit has uploaded the text of the PDFs.`,
    "still-reading":
      "ZotLit Cloud prepares the text in the background. Run the command again in a minute.",
    "not-read":
      'ZotLit reads a PDF on a computer of the user and then uploads its text. Ask the user to open Obsidian on the computer that has the PDF, and to check that "Read PDFs for search" is on in the ZotLit settings there.',
    "no-text":
      "The PDF is probably a scan, and ZotLit does not recognize text in images. Ask the user to run OCR on the file.",
  },
};

type Pdf = Extract<PdfTarget, { readonly _tag: "Pdf" }>;
export type PdfFile = Pdf["pdf"];

const pdfReadDetails = Schema.Union([
  Schema.Struct({ parameter: Schema.String }),
  Schema.Struct({ pdfs: Schema.Array(PdfFileSchema) }),
]);

export class PdfReadRefusal extends Schema.TaggedError<
  PdfReadRefusal,
  { readonly brand: unique symbol }
>()("PdfReadRefusal", {
  code: Schema.Literals(Struct.keys(PDF_READ_HINTS.plugin)),
  message: Schema.String,
  details: Schema.optionalKey(pdfReadDetails),
}) {}

const DIAGNOSTICS = Record.map(PDF_READ_HINTS, (hints) =>
  createRenderedCliDiagnostics<
    Readonly<Record<string, string>>,
    typeof pdfReadDetails.Type
  >(hints, "invalid-argument"),
);

const envelope = (tail: object): string =>
  JSON.stringify(
    { contractVersion: CONTRACT_VERSION, command: PDF_READ_COMMAND, ...tail },
    null,
    2,
  );

export const pdfReadFailure = (diagnostic: object): string =>
  envelope({ ok: false, diagnostic });

export const failure = (
  host: HostName,
  { code, message, details }: PdfReadRefusal,
): string =>
  pdfReadFailure(DIAGNOSTICS[host].diagnostic(code, message, details));

export const rejection = (host: HostName, fault: DecodeFault): string =>
  pdfReadFailure(DIAGNOSTICS[host].rejectionDiagnostic(fault));

export interface ReadPage {
  /** From 1. */
  readonly pdfPage: number;
  readonly pageLabel: string | null;
  readonly quality: PageQualityStatus;
  readonly continuesEarlierBlock?: true;
  readonly blocks: readonly {
    readonly continuesEarlierPage?: true;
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

export interface PdfReadFacts {
  readonly identity: {
    readonly vault: QueryIdentity["vault"];
    readonly source: SourceIdentity | null;
  };
  readonly item: Pdf["paper"];
  readonly attachment: PdfFile & {
    /** Null: this host does not know where the file is. */
    readonly url: string | null;
  };
  readonly annotation?: Omit<NonNullable<Pdf["annotation"]>, "pages">;
  readonly pageLabels: {
    readonly first: string;
    readonly last: string;
  } | null;
  readonly pageCount: number;
  /** Only in an answer to `outline`. */
  readonly outlineSource?: "native" | "generated";
  readonly outlineCount?: number;
}

export interface AnswerRows {
  readonly name: "pages" | "outline";
  readonly range: PlaceRange;
  /** All pages of the file, or all entries of its outline. */
  readonly count: number;
  /** From the start of the range, and maybe not up to its end. */
  readonly rows: readonly (ReadPage | OutlineEntry)[];
}

const CONTINUE = {
  pages: { parameter: "pdf-pages", ending: WITHOUT_RUN_IN },
  outline: { parameter: "outline", ending: "" },
} as const;

const bytesOf = (text: string): number => new TextEncoder().encode(text).length;

/**
 * Gives at least one row, also above the limit, so that `continue` moves on.
 * `truncated` and `continue` come before the rows, because the tool of an agent
 * can cut the end of a long output.
 */
export function success(
  facts: Partial<PdfReadFacts>,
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
  const { parameter, ending } = CONTINUE[name];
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
          ? `key=${key} ${parameter}=${next + 1}${last > next + 1 ? `-${last}` : ""}${ending}`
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
