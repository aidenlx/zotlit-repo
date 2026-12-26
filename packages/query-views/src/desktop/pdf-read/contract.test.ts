import { it } from "@effect/vitest";
import { Context, Effect, Layer } from "effect";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "vitest";

import { encodeRecord } from "@zotlit/db/pdf-record";
import { cliInput } from "@zotlit/obsidian-kit/worker/cli-input.ts";
import { fileConfig } from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import { layerPdfTexts } from "@zotlit/zotero-reads/desktop/pdf-texts.ts";

import { FIXTURE_LIBRARY } from "#__fixtures__/item-query/search-scenario.ts";
import {
  CONTRACT_PDFS,
  CONTRACT_READS,
  POSITION_PAST_END,
  textPagesOf,
} from "#__fixtures__/pdf-read-contract.ts";
import { layerPdfScenario } from "#__fixtures__/pdf-read.ts";
import { pdfReadHandler } from "#desktop/pdf-read/cli.ts";

const KEYS = {
  paper: "PDF2LIVE",
  scan: "PDF2GRUPg4815",
  annotationPastEnd: "ANN2INK2",
};

it.effect.skipIf(FIXTURE_LIBRARY === null)(
  "zotlit:read gives the pages and the bookmarks of the contract from the text store of the desktop",
  () =>
    Effect.gen(function* () {
      const { path } = yield* Effect.acquireDisposable(
        Effect.sync(() => mkdtempDisposableSync(join(tmpdir(), "pdf-read-"))),
      );
      const services = yield* Layer.build(
        layerPdfScenario({
          positionsByKey: { [KEYS.annotationPastEnd]: POSITION_PAST_END },
          pdfTexts: layerPdfTexts({
            ...fileConfig("/zotero.sqlite", null),
            searchIndex: {
              library: FIXTURE_LIBRARY!,
              version: 1,
              path: join(path, "items.sqlite"),
              pdfTextPath: join(path, "pdf-text.sqlite"),
            },
          }),
        }),
      );
      const { reads } = Context.get(services, ZoteroReads);
      const library = (yield* reads.LibraryPdfs())!;
      const read = yield* Effect.provideContext(pdfReadHandler, services);
      for (const [name, { md5, record }] of Object.entries(CONTRACT_PDFS)) {
        const { itemID, key, libraryID } = library.find(
          ({ indexedKey }) => indexedKey === KEYS[name as keyof typeof KEYS],
        )!;
        yield* reads.KeepPdfText({
          file: { itemID, key, libraryID, size: 10, modifiedMs: 5, md5 },
          record: {
            parts: encodeRecord(record),
            pageCount: record.pages.length,
            textPages: textPagesOf(record),
          },
        });
      }
      for (const { of, args, answer } of CONTRACT_READS) {
        const text = yield* read(cliInput({ key: KEYS[of], ...args }));
        expect(JSON.parse(text), of).toMatchObject(answer);
      }
    }),
);
