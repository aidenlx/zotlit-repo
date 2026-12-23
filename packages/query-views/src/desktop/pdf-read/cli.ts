import type {
  PdfFile,
  PdfReadCode,
  PdfReadDetails,
} from "#worker/pdf-read/contract.ts";
import type { PageRange, RangeFault } from "#worker/pdf-read/page-range.ts";
import { Effect, Layer, Option, Schema, Stream } from "effect";

import type { PdfTextState } from "@zotlit/annotations/obsidian/pdf-text/service.ts";
import { PdfTextReading } from "@zotlit/annotations/obsidian/pdf-text/service.ts";
import type { Annotation, Attachment } from "@zotlit/db";
import { annotationTypeToName, parseAnnotationPosition } from "@zotlit/db";
import { linkModeToName } from "@zotlit/db/domain";
import type { CliCommandHandler } from "@zotlit/obsidian-kit/cli-command.ts";
import { ObsidianEnv } from "@zotlit/obsidian-kit/obsidian-env.ts";
import { VaultDiskOption } from "@zotlit/obsidian-kit/obsidian-vault-disk.ts";
import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import type { CliOutput } from "@zotlit/obsidian-kit/worker/cli-params.ts";
import {
  catchRejection,
  decodeCliParams,
} from "@zotlit/obsidian-kit/worker/cli-params.ts";
import { readSourceIdentity } from "@zotlit/plugin-services/obsidian/library-source/identity.ts";
import { readDisplayRef } from "@zotlit/zotero-reads/client/display-ref.ts";
import type { ZoteroReadsApi } from "@zotlit/zotero-reads/client/service.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import { INLINE_MAX_BYTES } from "#worker/item-query/render.ts";
import {
  DEFAULT_READ_PAGES,
  failure,
  PDF_READ_COMMAND,
  pdfReadFlags,
  pdfReadParams,
  rejection,
  success,
} from "#worker/pdf-read/contract.ts";
import { pageLabelRange, pdfPageRange } from "#worker/pdf-read/page-range.ts";

class PdfReadRefusal extends Schema.TaggedError<
  PdfReadRefusal,
  { readonly brand: unique symbol }
>()("PdfReadRefusal", { answer: Schema.String }) {}

const refuse = (code: PdfReadCode, message: string, details?: PdfReadDetails) =>
  PdfReadRefusal.make({ answer: failure(code, message, details) });

const PDF_TYPE = "application/pdf";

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

function unread(state: PdfTextState | null): PdfReadRefusal {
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
    case "Done":
      return refuse(
        "not-read",
        "ZotLit has no text of this PDF, because it did not find the file on this computer.",
      );
    default:
      return refuse("still-reading", "ZotLit has not read this PDF yet.");
  }
}

const annotationPages = ({ position }: Annotation): PageRange | null => {
  const parsed = parseAnnotationPosition(position, PDF_TYPE);
  if (!("pageIndex" in parsed)) return null;
  const { pageIndex: first } = parsed;
  const goesOn =
    "nextPageRects" in parsed && parsed.nextPageRects !== undefined;
  return { first, end: first + (goesOn ? 2 : 1) };
};

const labelSpan = (labels: readonly (string | null)[]) => {
  const known = labels.filter((label) => label !== null);
  return known.length === 0 ? null : { first: known[0]!, last: known.at(-1)! };
};

function rangeRefusal(
  { fault, asked }: RangeFault,
  parameter: "pages" | "pdf-pages",
  pageLabels: readonly (string | null)[],
): PdfReadRefusal {
  if (fault === "form")
    return refuse(
      "invalid-argument",
      `pdf-pages takes a page or a range that counts from 1, such as 3 or 3-5, not '${asked}'.`,
      { parameter },
    );
  if (fault === "order")
    return refuse("invalid-argument", `'${asked}' ends before it starts.`, {
      parameter,
    });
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

function rangeOf(
  request: CliOutput<typeof pdfReadParams>,
  { annotation }: PdfSource,
  pageLabels: readonly (string | null)[],
): Effect.Effect<PageRange, PdfReadRefusal> {
  const { pages, "pdf-pages": pdfPages } = request;
  const pageCount = pageLabels.length;
  const range =
    pages === undefined
      ? pdfPages === undefined
        ? ((annotation && annotationPages(annotation)) ?? {
            first: 0,
            end: Math.min(DEFAULT_READ_PAGES, pageCount),
          })
        : pdfPageRange(pdfPages, pageCount)
      : pageLabelRange(pages, pageLabels);
  return "fault" in range
    ? rangeRefusal(
        range,
        pages === undefined ? "pdf-pages" : "pages",
        pageLabels,
      )
    : Effect.succeed(range);
}

export const pdfReadHandler = Effect.gen(function* () {
  const zotero = yield* ZoteroReads;
  const reading = yield* PdfTextReading;
  const env = yield* ObsidianEnv;
  const disk = yield* VaultDiskOption;

  const answer: CliCommandHandler = Effect.fn("PdfReadCli.answer")(
    function* (params) {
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
      if (facts._tag === "Unread") {
        const state = yield* Stream.runHead(reading.changes);
        return yield* unread(Option.getOrNull(state));
      }
      const { pageCount, textPages, pageLabels } = facts;
      if (pageCount === 0)
        return yield* refuse(
          "unreadable-pdf",
          "ZotLit could not open this PDF.",
        );
      if (textPages === 0)
        return yield* refuse(
          "no-text",
          `The ${pageCount} pages of this PDF have no text.`,
        );
      const range = yield* rangeOf(request, source, pageLabels);
      const texts = yield* zotero.reads.PdfPageTexts({
        itemID,
        ...range,
        // A character has at least one byte, so this reads all that can fit.
        maxCharacters: INLINE_MAX_BYTES,
      });
      if (texts.length === 0) return yield* unread(null);
      const identity = yield* readSourceIdentity;
      return success({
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
        attachment: pdfFile(attachment),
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
        range,
        pages: texts.map((text, at) => ({
          pdfPage: range.first + at + 1,
          pageLabel: pageLabels[range.first + at] ?? null,
          text,
        })),
      });
    },
    Effect.catchTag("PdfReadRefusal", ({ answer }) => Effect.succeed(answer)),
    catchRejection(rejection),
    Effect.catch(({ message }) =>
      Effect.succeed(failure("source-unavailable", message)),
    ),
    Effect.provideService(ZoteroReads, zotero),
  );
  return answer;
});

export const layerPdfReadCli = Layer.effectDiscard(
  Effect.gen(function* () {
    const host = yield* PluginHost;
    host.registerCliCommand(PDF_READ_COMMAND, {
      description:
        "Read the text of pages of a PDF, or of the page of an annotation, as JSON; read zotlit:query-guide topic=read",
      flags: pdfReadFlags,
      handler: yield* pdfReadHandler,
    });
  }),
);
