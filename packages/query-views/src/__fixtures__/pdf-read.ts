import { resolve } from "node:path";

import { Effect, Layer, Option, Stream } from "effect";

import { PdfOutliner } from "@zotlit/annotations/desktop/pdf-text/outliner.ts";
import type { PdfTextState } from "@zotlit/annotations/obsidian/pdf-text/service.ts";
import { PdfTextReading } from "@zotlit/annotations/obsidian/pdf-text/service.ts";
import { openScenarioDatabase } from "@zotlit/db-testing/scenario";
import { connectClient } from "@zotlit/db/client/node";
import { ObsidianEnv } from "@zotlit/obsidian-kit/obsidian-env.ts";
import { VaultDiskOption } from "@zotlit/obsidian-kit/obsidian-vault-disk.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { AttachmentResolver } from "@zotlit/plugin-services/obsidian/attachment-resolver/service.ts";
import type { LogicalPage, OutlineNode } from "@zotlit/shared/document-view";
import {
  inProcessClient,
  sharedClientOpener,
} from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import { layerZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type {
  PdfOutlineEntry,
  PdfTextFacts,
} from "@zotlit/zotero-reads/contract/rpc.ts";
import { layerRcRef } from "@zotlit/zotero-reads/worker/connection.ts";
import type { PdfTextsLayer } from "@zotlit/zotero-reads/worker/pdf-texts.ts";
import { PdfTexts } from "@zotlit/zotero-reads/worker/pdf-texts.ts";

import { pdfReadHandler } from "#desktop/pdf-read/cli.ts";

const PAPER: PdfTextFacts = {
  _tag: "Read",
  pageCount: 12,
  textPages: 12,
  pageLabels: Array.from({ length: 12 }, (_, at) => `${at + 702}`),
};

const OUTLINE: PdfOutlineEntry[] = [
  { title: "Methods", level: 1, pageIndex: 1 },
  { title: "Sample", level: 2, pageIndex: 2 },
  { title: "Supplement", level: 1, pageIndex: null },
];

const PDF_MD5 = "0123456789abcdef0123456789abcdef";

const PAGES = Array.from({ length: 12 }, (_, pageIndex): LogicalPage => {
  const text = `The rats of page ${pageIndex + 1} (n = 4) slept.`;
  return {
    quality: "read",
    blocks: [
      {
        text,
        anchor: {
          exact: text,
          prefix: "",
          suffix: "",
          hint: { kind: "pdf", pageIndex, at: 0, md5: PDF_MD5 },
        },
      },
    ],
  };
});

export interface PdfScenario {
  readonly facts?: PdfTextFacts;
  readonly state?: PdfTextState | null;
  readonly outline?: PdfOutlineEntry[];
  readonly generated?: readonly OutlineNode[] | null;
  readonly pages?: readonly LogicalPage[];
  /** The position of each annotation with one of these keys. */
  readonly positions?: Readonly<Record<string, string>>;
  /** In place of `facts`, `outline` and `pages`. */
  readonly pdfTexts?: PdfTextsLayer;
}

export const layerPdfScenario = ({
  facts = PAPER,
  state = null,
  outline = OUTLINE,
  generated = null,
  pages = PAGES,
  positions = {},
  pdfTexts,
}: PdfScenario = {}) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const { db, sqlite } = yield* Effect.acquireDisposable(
        Effect.sync(() =>
          openScenarioDatabase(connectClient, { annotations: true }),
        ),
      );
      const move = sqlite.prepare(
        "update itemAnnotations set position = ? where itemID in (select itemID from items where key = ?)",
      );
      for (const [key, position] of Object.entries(positions))
        move.run(position, key);
      const client = inProcessClient(layerRcRef(sharedClientOpener(db)), {
        pdfTexts:
          pdfTexts ??
          Layer.mock(PdfTexts, {
            changes: Stream.empty,
            facts: () => Effect.succeed(facts),
            outline: () => Effect.succeed(outline),
            pages: ({ first, end }) => Effect.succeed(pages.slice(first, end)),
            unoutlined: () =>
              Effect.succeed(
                outline.length === 0 ? { textID: 1, md5: PDF_MD5 } : null,
              ),
          }),
      });
      return Layer.mergeAll(
        layerZoteroReads(client),
        Layer.mock(PdfTextReading, { changes: Stream.make(state) }),
        Layer.succeed(
          ObsidianEnv,
          stubService<ObsidianEnv["Service"]>("ObsidianEnv", {
            vaultName: "Research",
          }),
        ),
        Layer.succeed(VaultDiskOption, Option.none()),
        Layer.succeed(PdfOutliner, {
          generate: () => Effect.succeed(generated),
        }),
        Layer.mock(AttachmentResolver, {
          lookup: (attachmentKey) =>
            Effect.succeed({
              kind: "resolved",
              attachmentKey,
              serverID: null,
              itemKey: null,
              openable: true,
              absolutePath: PDF_PATH,
            }),
        }),
      );
    }),
  );

export const PDF_PATH = resolve("/Zotero/storage/PDF2LIVE/exact.pdf");

export const pdfReadOf = (scenario?: PdfScenario) =>
  Effect.flatMap(Layer.build(layerPdfScenario(scenario)), (services) =>
    Effect.provideContext(pdfReadHandler, services),
  );
