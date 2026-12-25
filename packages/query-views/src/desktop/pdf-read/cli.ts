import type {
  AnswerRows,
  PdfFile,
  PdfReadCode,
  PdfReadDetails,
} from "#worker/pdf-read/contract.ts";
import type { PlaceRange, RangeFault } from "#worker/pdf-read/page-range.ts";
import { Effect, Layer, Option, Schema, Stream } from "effect";
import { pathToFileURL } from "node:url";

import {
  generatedOutline,
  PdfOutliner,
} from "@zotlit/annotations/desktop/pdf-text/outliner.ts";
import type { PdfTextState } from "@zotlit/annotations/obsidian/pdf-text/service.ts";
import { PdfTextReading } from "@zotlit/annotations/obsidian/pdf-text/service.ts";
import type { Annotation, Attachment } from "@zotlit/db";
import { annotationTypeToName, parseAnnotationPosition } from "@zotlit/db";
import { linkModeToName } from "@zotlit/db/domain";
import { ObsidianEnv } from "@zotlit/obsidian-kit/obsidian-env.ts";
import { VaultDiskOption } from "@zotlit/obsidian-kit/obsidian-vault-disk.ts";
import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import type { CliInput } from "@zotlit/obsidian-kit/worker/cli-input.ts";
import type { CliOutput } from "@zotlit/obsidian-kit/worker/cli-params.ts";
import {
  catchRejection,
  decodeCliParams,
} from "@zotlit/obsidian-kit/worker/cli-params.ts";
import { AttachmentResolver } from "@zotlit/plugin-services/obsidian/attachment-resolver/service.ts";
import { readSourceIdentity } from "@zotlit/plugin-services/obsidian/library-source/identity.ts";
import { readDisplayRef } from "@zotlit/zotero-reads/client/display-ref.ts";
import type { ZoteroReadsApi } from "@zotlit/zotero-reads/client/service.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type { PdfTextFacts } from "@zotlit/zotero-reads/contract/rpc.ts";

import { INLINE_MAX_BYTES } from "#worker/item-query/render.ts";
import {
  DEFAULT_READ_PAGES,
  failure,
  passageLink,
  PDF_READ_COMMAND,
  pdfReadFlags,
  pdfReadParams,
  rejection,
  success,
} from "#worker/pdf-read/contract.ts";
import { pageLabelRange, placeRange } from "#worker/pdf-read/page-range.ts";

class PdfReadRefusal extends Schema.TaggedError<
  PdfReadRefusal,
  { readonly brand: unique symbol }
>()("PdfReadRefusal", { answer: Schema.String }) {}

const refuse = (code: PdfReadCode, message: string, details?: PdfReadDetails) =>
  PdfReadRefusal.make({ answer: failure(code, message, details) });

const PDF_TYPE = "application/pdf";

const INDEX_WAIT = "5 seconds";

const isPdf = ({ contentType, linkMode }: Attachment): boolean =>
  contentType === PDF_TYPE &&
  (linkMode === null || linkModeToName(linkMode) !== "linked_url");

const pdfFile = ({ indexedKey, path }: Attachment): PdfFile => ({
  indexedKey,
  file:
    path
      ?.replace(/^(?:storage|attachments):/u, "")
      .split(/[/\\]/u)
      .at(-1) ?? null,
});

interface PdfSource {
  readonly attachment: Attachment;
  readonly annotation: Annotation | null;
}

const pdfOfPaper = Effect.fnUntraced(function* (
  snapshot: ZoteroReadsApi,
  key: string,
) {
  const item = (yield* snapshot.ItemsByIndexedKeys({ indexedKeys: [key] })).get(
    key,
  );
  if (item === undefined) return undefined;
  const attachments = yield* snapshot.AttachmentsOf({ itemIDs: [item.itemID] });
  const [pdf, ...others] = attachments.filter(isPdf);
  if (pdf === undefined)
    return yield* refuse("no-pdf", `The item '${key}' has no PDF.`);
  if (others.length > 0)
    return yield* refuse(
      "several-pdfs",
      `The item '${key}' has ${others.length + 1} PDFs.`,
      { pdfs: [pdf, ...others].map(pdfFile) },
    );
  return pdf;
});

const findPdf = Effect.fnUntraced(function* (
  snapshot: ZoteroReadsApi,
  indexedKey: string,
) {
  const missing = refuse(
    "key-not-found",
    `The library has no item, attachment or annotation with the key '${indexedKey}'.`,
  );
  const target = yield* snapshot.ItemType({ indexedKey });
  if (target === null) return yield* missing;
  let annotation: Annotation | null = null;
  let attachment: Attachment | undefined;
  if (target.itemType === "annotation") {
    const { libraryID, key } = target;
    const found = yield* snapshot.AnnotationSources({ libraryID, keys: [key] });
    annotation = found.annotations[0] ?? null;
    attachment = found.attachments[0];
  } else if (target.itemType === "attachment") {
    const found = yield* snapshot.AttachmentSources({
      attachmentKeys: [indexedKey],
    });
    attachment = found.attachments[0];
  } else {
    attachment = yield* pdfOfPaper(snapshot, indexedKey);
  }
  if (attachment === undefined) return yield* missing;
  if (!isPdf(attachment))
    return yield* refuse(
      "not-a-pdf",
      `The attachment '${attachment.indexedKey}' is not a PDF file.`,
    );
  const item = yield* readDisplayRef(snapshot, attachment.parentItemID);
  if (item === null)
    return yield* refuse(
      "pdf-without-paper",
      `The PDF '${attachment.indexedKey}' has no parent item.`,
    );
  return { attachment, annotation, item };
});

const stillReading = () =>
  refuse("still-reading", "The text of this PDF is not ready yet.");

/** For a PDF that has no stored text. */
function unread(
  state: PdfTextState | null,
  { fileMissing }: Extract<PdfTextFacts, { readonly _tag: "Unread" }>,
): PdfReadRefusal {
  switch (state?._tag) {
    case "Off":
      return refuse(
        "reading-off",
        "ZotLit has no text of this PDF, and it does not read PDFs in this vault.",
      );
    case "NoReader":
      return refuse(
        "reader-missing",
        "ZotLit has no text of this PDF, and it reads PDFs only with the plugin ZotLit Reader.",
      );
    case "On":
      return state.unread > 0 && !fileMissing
        ? stillReading()
        : refuse(
            "not-read",
            "ZotLit has no text of this PDF, because it did not find the file on this computer.",
          );
    default:
      return stillReading();
  }
}

const annotationPages = ({ position }: Annotation): PlaceRange | null => {
  const parsed = parseAnnotationPosition(position, PDF_TYPE);
  if (!("pageIndex" in parsed)) return null;
  const { pageIndex: first } = parsed;
  const goesOn =
    "nextPageRects" in parsed && parsed.nextPageRects !== undefined;
  return { first, end: first + (goesOn ? 2 : 1) };
};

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
  request: PdfReadRequest,
  { annotation }: PdfSource,
  pageLabels: readonly (string | null)[],
): Effect.Effect<PlaceRange, PdfReadRefusal> {
  const { pages, "pdf-pages": pdfPages } = request;
  const pageCount = pageLabels.length;
  const range =
    pages === undefined
      ? pdfPages === undefined
        ? ((annotation && annotationPages(annotation)) ?? {
            first: 0,
            end: Math.min(DEFAULT_READ_PAGES, pageCount),
          })
        : placeRange(pdfPages, pageCount)
      : pageLabelRange(pages, pageLabels);
  return "fault" in range
    ? rangeRefusal(
        range,
        pages === undefined ? "pdf-pages" : "pages",
        pageLabels,
      )
    : Effect.succeed(range);
}

type Reads = ZoteroReads["Service"]["reads"];

type ReadText = Extract<PdfTextFacts, { readonly _tag: "Read" }>;

const readOutline = Effect.fnUntraced(function* (
  reads: Reads,
  { itemID, indexedKey }: Attachment,
) {
  const native = yield* reads.PdfOutline({ itemID });
  if (native.length > 0) return { source: "native", entries: native } as const;
  const outliner = yield* PdfOutliner;
  const generated = yield* generatedOutline({ outliner, reads }, indexedKey);
  return {
    source: "generated",
    entries: generated.map(({ level, title, target: { pageIndex } }) => ({
      level,
      title,
      pageIndex,
    })),
  } as const;
});

const outlineRows = Effect.fnUntraced(function* (
  reads: Reads,
  { attachment }: PdfSource,
  {
    outline: asked,
    text,
  }: { readonly outline: string; readonly text: ReadText },
) {
  const { pageLabels, textPages } = text;
  const { source, entries } = yield* readOutline(reads, attachment);
  if (entries.length === 0)
    return yield* textPages === 0
      ? noText(text)
      : refuse(
          "no-outline",
          "This PDF has no bookmarks, and ZotLit could not make an outline of it.",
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
        pageLabel: pageIndex === null ? null : (pageLabels[pageIndex] ?? null),
      })),
  } satisfies AnswerRows & {
    readonly source: "native" | "generated";
  };
});

const pageRows = Effect.fnUntraced(function* (
  reads: Reads,
  source: PdfSource,
  {
    request,
    text,
  }: { readonly request: PdfReadRequest; readonly text: ReadText },
) {
  const { pageCount, pageLabels, textPages } = text;
  if (textPages === 0) return yield* noText(text);
  const range = yield* rangeOf(request, source, pageLabels);
  const pages = yield* reads.PdfPages({
    itemID: source.attachment.itemID,
    ...range,
    // A character has at least one byte, so this reads all that can fit.
    maxCharacters: INLINE_MAX_BYTES,
  });
  if (pages.length === 0) return yield* stillReading();
  return {
    name: "pages",
    range,
    count: pageCount,
    rows: pages.map(({ quality, blocks }, at) => ({
      pdfPage: range.first + at + 1,
      pageLabel: pageLabels[range.first + at] ?? null,
      quality,
      blocks: blocks.map(({ text: paragraph, anchor }) => ({
        text: paragraph,
        link: passageLink(anchor),
      })),
    })),
  } satisfies AnswerRows;
});

export const pdfReadHandler = Effect.gen(function* () {
  const zotero = yield* ZoteroReads;
  const reading = yield* PdfTextReading;
  const outliner = yield* PdfOutliner;
  const files = yield* AttachmentResolver;
  const env = yield* ObsidianEnv;
  const disk = yield* VaultDiskOption;

  return Effect.fn("PdfReadCli.answer")(
    function* (params: CliInput) {
      const request = yield* decodeCliParams(params, pdfReadParams, {
        command: PDF_READ_COMMAND,
      });
      const source = yield* Effect.scoped(
        Effect.flatMap(zotero.snapshot, (snapshot) =>
          findPdf(snapshot, request.key),
        ),
      );
      const { attachment, annotation, item } = source;
      const { itemID } = attachment;
      const facts = yield* zotero.reads.PdfTextFacts({ itemID });
      if (facts === null)
        return yield* refuse(
          "no-pdf-text",
          "ZotLit keeps no PDF text for the connected library source.",
        );
      if (facts._tag === "Unindexed") return yield* stillReading();
      if (facts._tag === "Unread") {
        const state = yield* Stream.runHead(reading.changes);
        return yield* unread(Option.getOrNull(state), facts);
      }
      const { pageCount, pageLabels } = facts;
      if (pageCount === 0)
        return yield* refuse(
          "unreadable-pdf",
          "ZotLit could not open this PDF.",
        );
      const { outline } = request;
      const rows = yield* outline === undefined
        ? pageRows(zotero.reads, source, { request, text: facts })
        : outlineRows(zotero.reads, source, { outline, text: facts });
      const found = yield* files.lookup(attachment.indexedKey, {
        wait: INDEX_WAIT,
      });
      const identity = yield* readSourceIdentity;
      const answerFacts = {
        identity: {
          vault: {
            name: env.vaultName,
            path: Option.match(disk, {
              onNone: () => "",
              onSome: ({ basePath }) => basePath,
            }),
          },
          source: identity,
        },
        item: { indexedKey: item.indexedKey, title: item.title },
        attachment: {
          ...pdfFile(attachment),
          url:
            found.kind === "resolved"
              ? pathToFileURL(found.absolutePath).href
              : null,
        },
        ...(annotation && {
          annotation: {
            indexedKey: annotation.indexedKey,
            type: annotationTypeToName(annotation.type),
            pageLabel: annotation.pageLabel,
            text: annotation.text,
            comment: annotation.comment,
          },
        }),
        pageLabels: labelSpan(pageLabels),
        pageCount,
        ...(rows.name === "outline" && {
          outlineSource: rows.source,
          outlineCount: rows.count,
        }),
      };
      return success(answerFacts, { key: attachment.indexedKey, ...rows });
    },
    Effect.catchTag("PdfReadRefusal", ({ answer }) => Effect.succeed(answer)),
    catchRejection(rejection),
    Effect.catch(({ message }) =>
      Effect.succeed(failure("source-unavailable", message)),
    ),
    Effect.provideService(ZoteroReads, zotero),
    Effect.provideService(PdfOutliner, outliner),
  );
});

export const layerPdfReadCli = Layer.effectDiscard(
  Effect.gen(function* () {
    const host = yield* PluginHost;
    host.registerCliCommand(PDF_READ_COMMAND, {
      description:
        "Read the outline of a PDF, the text of its pages, or an annotation with the text of its page, or of both pages when it goes on at the next page, as JSON; read zotlit:query-guide topic=read",
      flags: pdfReadFlags,
      handler: yield* pdfReadHandler,
    });
  }),
);
