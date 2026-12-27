import type { HostName } from "#worker/item-query/advice.ts";
import { Effect, Schema, Struct } from "effect";

import type { CliInput } from "@zotlit/obsidian-kit/worker/cli-input.ts";
import type { CliOutput } from "@zotlit/obsidian-kit/worker/cli-params.ts";
import {
  catchRejection,
  decodeCliParams,
} from "@zotlit/obsidian-kit/worker/cli-params.ts";
import type { LogicalPage } from "@zotlit/shared/document-view";
import type {
  PdfOutlineEntry,
  PdfPagesRequest,
  PdfTarget,
  PdfTextFacts,
} from "@zotlit/zotero-reads/contract/rpc.ts";

import type { AnswerRows, PdfFile, PdfReadFacts } from "./contract.ts";
import {
  DEFAULT_READ_PAGES,
  failure,
  passageLink,
  PDF_READ_COMMAND,
  pdfReadParams,
  PdfReadRefusal,
  rejection,
  success,
} from "./contract.ts";
import type { PlaceRange, RangeFault } from "./page-range.ts";
import { pageLabelRange, placeRange, UNREAD } from "./page-range.ts";

import { INLINE_MAX_BYTES } from "#worker/item-query/render.ts";

type Unread = Extract<PdfTextFacts, { readonly _tag: "Unread" }>;
type ReadText = Extract<PdfTextFacts, { readonly _tag: "Read" }>;

export interface PdfReadHost<E, R> {
  readonly name: HostName;
  readonly target: (indexedKey: string) => Effect.Effect<PdfTarget, E, R>;
  readonly facts: (itemID: number) => Effect.Effect<PdfTextFacts, E, R>;
  readonly pages: (
    request: PdfPagesRequest,
  ) => Effect.Effect<readonly LogicalPage[], E, R>;
  readonly bookmarks: (
    itemID: number,
  ) => Effect.Effect<readonly PdfOutlineEntry[], E, R>;
  readonly makeOutline?: (
    pdf: PdfFile,
  ) => Effect.Effect<readonly PdfOutlineEntry[], E, R>;
  readonly unread: (
    facts: Unread | null,
  ) => Effect.Effect<PdfReadRefusal, never, R>;
  readonly identity: Effect.Effect<PdfReadFacts["identity"], E, R>;
  readonly urlOf: (pdf: PdfFile) => Effect.Effect<string | null, E, R>;
}

const isRefusal = Schema.is(PdfReadRefusal);

const refuse = (
  code: PdfReadRefusal["code"],
  message: string,
  details?: PdfReadRefusal["details"],
) => PdfReadRefusal.make({ code, message, ...(details && { details }) });

export const stillReading = () =>
  refuse("still-reading", "The text of this PDF is not ready yet.");

function pdfOf(
  target: PdfTarget,
  key: string,
): Effect.Effect<Extract<PdfTarget, { _tag: "Pdf" }>, PdfReadRefusal> {
  switch (target._tag) {
    case "Pdf":
      return Effect.succeed(target);
    case "NoRecord":
      return refuse(
        "key-not-found",
        `The library has no item, attachment or annotation with the key '${key}'.`,
      );
    case "NoPdf":
      return refuse("no-pdf", `The item '${key}' has no PDF.`);
    case "SeveralPdfs": {
      const { pdfs } = target;
      return refuse(
        "several-pdfs",
        `The item '${key}' has ${pdfs.length} PDFs.`,
        { pdfs },
      );
    }
    case "NotAPdf":
      return refuse(
        "not-a-pdf",
        `The attachment '${target.indexedKey}' is not a PDF file.`,
      );
    case "NoPaper":
      return refuse(
        "pdf-without-paper",
        `The PDF '${target.indexedKey}' has no parent item.`,
      );
  }
}

const noText = ({ pageCount }: ReadText) =>
  refuse("no-text", `The ${pageCount} pages of this PDF have no text.`);

const labelSpan = (labels: readonly (string | null)[]) => {
  const known = labels.filter((label) => label !== null);
  return known.length === 0 ? null : { first: known[0]!, last: known.at(-1)! };
};

function rangeRefusal(
  { fault, asked }: RangeFault,
  parameter: "pages" | "pdf-pages" | "outline",
  pageLabels: readonly (string | null)[],
): PdfReadRefusal {
  if (fault === "form")
    return refuse(
      "invalid-argument",
      parameter === "outline"
        ? `outline takes all, or a range of entries that counts from 1, such as 1-100, not '${asked}'.`
        : `pdf-pages takes a page or a range that counts from 1, such as 3 or 3-5, not '${asked}'.`,
      { parameter },
    );
  if (fault === "order")
    return refuse("invalid-argument", `'${asked}' ends before it starts.`, {
      parameter,
    });
  if (parameter === "outline")
    return refuse(
      "invalid-argument",
      `The outline has no entry ${asked}. Use outline=all.`,
      { parameter },
    );
  const count = `The PDF has ${pageLabels.length} pages`;
  if (parameter === "pdf-pages")
    return refuse("page-not-found", `${count} and no page ${asked}.`);
  const labels = labelSpan(pageLabels);
  return refuse(
    "page-not-found",
    labels === null
      ? `${count}, and ZotLit knows no page label of them.`
      : `${count} with the page labels ${labels.first} to ${labels.last}, and no page label '${asked}'.`,
  );
}

type PdfReadRequest = CliOutput<typeof pdfReadParams>;

function rangeOf(
  { pages, "pdf-pages": pdfPages }: PdfReadRequest,
  annotated: PlaceRange | null,
  pageLabels: readonly (string | null)[],
): Effect.Effect<PlaceRange, PdfReadRefusal> {
  const pageCount = pageLabels.length;
  const places =
    pdfPages ?? (annotated && `${annotated.first + 1}-${annotated.end}`);
  const range =
    pages !== undefined
      ? pageLabelRange(pages, pageLabels)
      : places === null
        ? { first: 0, end: Math.min(DEFAULT_READ_PAGES, pageCount) }
        : placeRange(places, pageCount);
  return "fault" in range
    ? rangeRefusal(
        range,
        pages === undefined ? "pdf-pages" : "pages",
        pageLabels,
      )
    : Effect.succeed(range);
}

export function makePdfRead<E extends { readonly message: string }, R>(
  host: PdfReadHost<E, R>,
) {
  const readOutline = Effect.fnUntraced(function* (
    itemID: number,
    pdf: PdfFile,
  ) {
    const native = yield* host.bookmarks(itemID);
    if (native.length > 0 || host.makeOutline === undefined)
      return { source: "native", entries: native } as const;
    const entries = yield* host.makeOutline(pdf);
    return { source: "generated", entries } as const;
  });

  const outlineRows = Effect.fnUntraced(function* (
    asked: string,
    { itemID, pdf }: Extract<PdfTarget, { _tag: "Pdf" }>,
    text: ReadText,
  ) {
    const { pageLabels, textPages } = text;
    const { source, entries } = yield* readOutline(itemID, pdf);
    if (entries.length === 0)
      return yield* textPages === 0
        ? noText(text)
        : refuse(
            "no-outline",
            host.makeOutline === undefined
              ? "This PDF has no bookmarks."
              : "This PDF has no bookmarks, and ZotLit could not make an outline of it.",
          );
    const range = placeRange(asked === "all" ? "1-" : asked, entries.length);
    if ("fault" in range)
      return yield* rangeRefusal(range, "outline", pageLabels);
    return {
      name: "outline",
      source,
      range,
      count: entries.length,
      rows: entries
        .slice(range.first, range.end)
        .map(({ level, title, pageIndex }) => ({
          level,
          title,
          pdfPage: pageIndex === null ? null : pageIndex + 1,
          pageLabel:
            pageIndex === null ? null : (pageLabels[pageIndex] ?? null),
        })),
    } satisfies AnswerRows & { readonly source: "native" | "generated" };
  });

  const pageRows = Effect.fnUntraced(function* (
    request: PdfReadRequest,
    { itemID, annotation }: Extract<PdfTarget, { _tag: "Pdf" }>,
    text: ReadText,
  ) {
    const { pageCount, pageLabels, textPages } = text;
    if (textPages === 0) return yield* noText(text);
    const { "pdf-pages": pdfPages } = request;
    const isUnread = pdfPages?.endsWith(UNREAD) === true;
    const range = yield* rangeOf(
      isUnread
        ? { ...request, "pdf-pages": pdfPages.slice(0, -UNREAD.length) }
        : request,
      annotation?.pages ?? null,
      pageLabels,
    );
    const pages = yield* host.pages({
      itemID,
      ...range,
      // A character has at least one byte, so this reads all that can fit.
      maxCharacters: INLINE_MAX_BYTES,
      withRunIn: !isUnread,
    });
    if (pages.length === 0) return yield* stillReading();
    return {
      name: "pages",
      range,
      count: pageCount,
      rows: pages.map(({ quality, continuesEarlierBlock, blocks }, at) => ({
        pdfPage: range.first + at + 1,
        pageLabel: pageLabels[range.first + at] ?? null,
        quality,
        ...(continuesEarlierBlock && { continuesEarlierBlock }),
        blocks: blocks.map(
          ({ continuesEarlierPage, text: paragraph, anchor }) => ({
            ...(continuesEarlierPage && { continuesEarlierPage }),
            text: paragraph,
            link: passageLink(anchor),
          }),
        ),
      })),
    } satisfies AnswerRows;
  });

  return Effect.fn("PdfRead.answer")(
    function* (params: CliInput) {
      const request = yield* decodeCliParams(params, pdfReadParams, {
        command: PDF_READ_COMMAND,
      });
      const target = yield* Effect.flatMap(host.target(request.key), (found) =>
        pdfOf(found, request.key),
      );
      const { itemID, pdf, paper, annotation } = target;
      const text = yield* host.facts(itemID);
      if (text === null || text._tag === "Unread")
        return yield* yield* host.unread(text);
      if (text._tag === "Unindexed") return yield* stillReading();
      const { pageCount, pageLabels } = text;
      if (pageCount === 0)
        return yield* refuse(
          "unreadable-pdf",
          "ZotLit could not open this PDF.",
        );
      const { outline } = request;
      const rows = yield* outline === undefined
        ? pageRows(request, target, text)
        : outlineRows(outline, target, text);
      const facts: PdfReadFacts = {
        identity: yield* host.identity,
        item: paper,
        attachment: { ...pdf, url: yield* host.urlOf(pdf) },
        ...(annotation && {
          annotation: Struct.omit(annotation, ["pages"]),
        }),
        pageLabels: labelSpan(pageLabels),
        pageCount,
        ...(rows.name === "outline" && {
          outlineSource: rows.source,
          outlineCount: rows.count,
        }),
      };
      return success(facts, { key: pdf.indexedKey, ...rows });
    },
    catchRejection((fault) => rejection(host.name, fault)),
    Effect.catch((error) =>
      Effect.succeed(
        failure(
          host.name,
          isRefusal(error)
            ? error
            : refuse("source-unavailable", error.message),
        ),
      ),
    ),
  );
}
