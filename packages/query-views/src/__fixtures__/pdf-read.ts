import { Effect, Layer, Option, Stream } from "effect";

import type { PdfTextState } from "@zotlit/annotations/obsidian/pdf-text/service.ts";
import { PdfTextReading } from "@zotlit/annotations/obsidian/pdf-text/service.ts";
import { openScenarioDatabase } from "@zotlit/db-testing/scenario";
import { connectClient } from "@zotlit/db/client/node";
import { ObsidianEnv } from "@zotlit/obsidian-kit/obsidian-env.ts";
import { VaultDiskOption } from "@zotlit/obsidian-kit/obsidian-vault-disk.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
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

export interface PdfScenario {
  readonly facts?: PdfTextFacts;
  readonly state?: PdfTextState | null;
  readonly outline?: PdfOutlineEntry[];
}

/** The services that `zotlit:read` reads, over the scenario library. */
export const layerPdfScenario = ({
  facts = PAPER,
  state = null,
  outline = OUTLINE,
}: PdfScenario = {}) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const { db } = yield* Effect.acquireDisposable(
        Effect.sync(() =>
          openScenarioDatabase(connectClient, { annotations: true }),
        ),
      );
      const client = inProcessClient(layerRcRef(sharedClientOpener(db)), {
        pdfTexts: Layer.mock(PdfTexts, {
          facts: () => Effect.succeed(facts),
          outline: () => Effect.succeed(outline),
          pageTexts: ({ first, end }) =>
            Effect.succeed(
              Array.from(
                { length: end - first },
                (_, at) => `Text ${first + at + 1}.`,
              ),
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
      );
    }),
  );

export const pdfReadOf = (scenario?: PdfScenario) =>
  Effect.flatMap(Layer.build(layerPdfScenario(scenario)), (services) =>
    Effect.provideContext(pdfReadHandler, services),
  );
