import { Effect, Layer, Option, Stream } from "effect";
import { pathToFileURL } from "node:url";

import {
  generatedOutline,
  PdfOutliner,
} from "@zotlit/annotations/desktop/pdf-text/outliner.ts";
import type { PdfTextState } from "@zotlit/annotations/obsidian/pdf-text/service.ts";
import { PdfTextReading } from "@zotlit/annotations/obsidian/pdf-text/service.ts";
import { ObsidianEnv } from "@zotlit/obsidian-kit/obsidian-env.ts";
import { VaultDiskOption } from "@zotlit/obsidian-kit/obsidian-vault-disk.ts";
import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import type { CliInput } from "@zotlit/obsidian-kit/worker/cli-input.ts";
import { AttachmentResolver } from "@zotlit/plugin-services/obsidian/attachment-resolver/service.ts";
import { readSourceIdentity } from "@zotlit/plugin-services/obsidian/library-source/identity.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type { PdfTextFacts } from "@zotlit/zotero-reads/contract/rpc.ts";

import { makePdfRead, stillReading } from "#worker/pdf-read/answer.ts";
import {
  PDF_READ_COMMAND,
  pdfReadFlags,
  PdfReadRefusal,
} from "#worker/pdf-read/contract.ts";

const INDEX_WAIT = "5 seconds";

function unread(
  facts: Extract<PdfTextFacts, { readonly _tag: "Unread" }> | null,
  state: PdfTextState | null,
): PdfReadRefusal {
  if (facts === null)
    return PdfReadRefusal.make({
      code: "no-pdf-text",
      message: "ZotLit keeps no PDF text for the connected library source.",
    });
  const why =
    facts.file === "changed"
      ? "The file of this PDF changed after ZotLit read it"
      : "ZotLit has no text of this PDF";
  switch (state?._tag) {
    case "Off":
      return PdfReadRefusal.make({
        code: "reading-off",
        message: `${why}, and ZotLit does not read PDFs in this vault.`,
      });
    case "NoReader":
      return PdfReadRefusal.make({
        code: "reader-missing",
        message: `${why}, and ZotLit reads PDFs only with the plugin ZotLit Reader.`,
      });
    case "On":
      return facts.file === "changed" ||
        (facts.file === "unread" && state.unread > 0)
        ? stillReading()
        : PdfReadRefusal.make({
            code: "not-read",
            message:
              "ZotLit has no text of this PDF, because it did not find the file on this computer.",
          });
    default:
      return stillReading();
  }
}

export const pdfReadHandler = Effect.gen(function* () {
  const zotero = yield* ZoteroReads;
  const reading = yield* PdfTextReading;
  const outliner = yield* PdfOutliner;
  const files = yield* AttachmentResolver;
  const env = yield* ObsidianEnv;
  const disk = yield* VaultDiskOption;
  const { reads } = zotero;

  const read = makePdfRead({
    name: "plugin",
    target: (indexedKey) => reads.PdfTarget({ indexedKey }),
    facts: (itemID) => reads.PdfTextFacts({ itemID }),
    pages: reads.PdfPages,
    bookmarks: (itemID) => reads.PdfOutline({ itemID }),
    makeOutline: ({ indexedKey }) =>
      Effect.map(generatedOutline({ outliner, reads }, indexedKey), (nodes) =>
        nodes.map(({ level, title, target: { pageIndex } }) => ({
          level,
          title,
          pageIndex,
        })),
      ),
    unread: (facts) =>
      Effect.map(Stream.runHead(reading.changes), (state) =>
        unread(facts, Option.getOrNull(state)),
      ),
    identity: Effect.map(readSourceIdentity, (source) => ({
      vault: {
        name: env.vaultName,
        path: Option.match(disk, {
          onNone: () => "",
          onSome: ({ basePath }) => basePath,
        }),
      },
      source,
    })),
    urlOf: ({ indexedKey }) =>
      Effect.map(files.lookup(indexedKey, { wait: INDEX_WAIT }), (found) =>
        found.kind === "resolved"
          ? pathToFileURL(found.absolutePath).href
          : null,
      ),
  });

  return (params: CliInput) =>
    Effect.provideService(read(params), ZoteroReads, zotero);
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
