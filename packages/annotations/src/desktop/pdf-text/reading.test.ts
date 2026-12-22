import type { PdfTextState } from "#obsidian/pdf-text/service.ts";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, PubSub, Stream } from "effect";
import { createHash } from "node:crypto";
import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { AttachmentResolver } from "@zotlit/plugin-services/obsidian/attachment-resolver/service.ts";
import type {
  DocumentProxy,
  HeadlessDocument,
  PdfPage,
} from "@zotlit/reader-api";
import type {
  ZoteroReadsApi,
  ZoteroReadsEvent,
} from "@zotlit/zotero-reads/client/service.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type {
  LibraryPdf,
  PdfTextFile,
} from "@zotlit/zotero-reads/contract/rpc.ts";

import { layerPdfTextReading } from "./reading.ts";

import { fakePdfEngine, layerReaderLoading } from "#__fixtures__/pdf-engine.ts";
import { PdfTextReading } from "#obsidian/pdf-text/service.ts";

const PDF = {
  itemID: 11,
  libraryID: 1,
  key: "PDF00001",
  indexedKey: "PDF00001",
};
const FILE = "paper.pdf";

const md5 = (words: string) => createHash("md5").update(words).digest("hex");

const onePage: HeadlessDocument = stubService<HeadlessDocument>("PDF", {
  proxy: stubService<DocumentProxy>("PDF proxy", {
    numPages: 1,
    getPageLabels: async () => null,
  }),
  page: async () =>
    stubService<PdfPage>("PDF page", {
      view: [0, 0, 600, 800],
      getTextContent: async () => ({
        items: [
          {
            str: "a",
            chars: [
              {
                c: "a",
                u: "a",
                rect: [100, 400, 106, 410],
                fontSize: 10,
                fontName: "Serif",
                rotation: 0,
                baseline: 400,
              },
            ],
          },
        ],
      }),
      cleanup: () => true,
    }),
  [Symbol.asyncDispose]: async () => {},
});

const readingFixture = Effect.fnUntraced(function* () {
  const root = yield* Effect.acquireRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), "zotlit-reading-"))),
    (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
  );
  const events = yield* PubSub.unbounded<ZoteroReadsEvent>();
  const library = { source: root, texts: new Set<string>(), opened: 0 };
  const files = new Map<string, PdfTextFile>();
  const reads = stubService<ZoteroReadsApi>("reads", {
    LibraryPdfs: (() =>
      Effect.sync((): LibraryPdf[] => {
        const file = files.get(library.source);
        return [
          {
            ...PDF,
            held: file
              ? {
                  size: file.size,
                  modifiedMs: file.modifiedMs,
                  searchable: true,
                }
              : null,
          },
        ];
      })) as ZoteroReadsApi["LibraryPdfs"],
    KeepPdfText: (({
      file,
      record,
    }: Parameters<ZoteroReadsApi["KeepPdfText"]>[0]) =>
      Effect.sync(() => {
        if (record !== undefined) library.texts.add(file.md5);
        if (!library.texts.has(file.md5)) return null;
        files.set(library.source, file);
        return {
          size: file.size,
          modifiedMs: file.modifiedMs,
          searchable: true,
        };
      })) as ZoteroReadsApi["KeepPdfText"],
    PdfTextProgress: () => Effect.void,
  });
  const context = yield* Layer.build(
    layerPdfTextReading.pipe(
      Layer.provide([
        Layer.succeed(
          ZoteroReads,
          stubService<ZoteroReads["Service"]>("ZoteroReads", {
            reads,
            events: Stream.fromPubSub(events),
          }),
        ),
        Layer.succeed(
          AttachmentResolver,
          stubService<AttachmentResolver["Service"]>("AttachmentResolver", {
            lookup: () =>
              Effect.sync(() => ({
                kind: "resolved",
                attachmentKey: PDF.indexedKey,
                serverID: null,
                itemKey: null,
                openable: true,
                absolutePath: join(library.source, FILE),
              })),
            resolutionsChanged: Stream.never,
          }),
        ),
        layerReaderLoading(
          fakePdfEngine(async () => {
            library.opened++;
            return onePage;
          }),
        ),
      ]),
    ),
  );
  const reading = yield* PdfTextReading.pipe(Effect.provideContext(context));
  const statesUntil = (done: (state: PdfTextState) => boolean) =>
    reading.changes.pipe(
      Stream.filter((state) => state !== null),
      Stream.takeUntil((state) => done(state)),
      Stream.runCollect,
    );
  const isRead = (words: string) =>
    statesUntil(
      ({ searchable }) =>
        searchable === 1 && files.get(library.source)?.md5 === md5(words),
    );
  return {
    root,
    library,
    isRead,
    refreshed: PubSub.publish(events, { _tag: "changed" }),
  };
});

describe("the reading of the PDFs after a change in one session", () => {
  it.effect("reads a file again that has new bytes at the same path", () =>
    Effect.gen(function* () {
      const { root, library, isRead, refreshed } = yield* readingFixture();
      yield* Effect.promise(() => writeFile(join(root, FILE), "old words"));
      yield* refreshed;
      yield* isRead("old words");

      yield* Effect.promise(() =>
        writeFile(join(root, FILE), "other new words"),
      );
      yield* refreshed;
      yield* isRead("other new words");

      expect(library.opened).toBe(2);
    }),
  );

  it.effect(
    "matches the PDFs of a moved data folder to their texts, and opens none again",
    () =>
      Effect.gen(function* () {
        const { root, library, isRead, refreshed } = yield* readingFixture();
        yield* Effect.promise(() => writeFile(join(root, FILE), "words"));
        yield* refreshed;
        yield* isRead("words");

        const moved = `${root}-moved`;
        yield* Effect.acquireRelease(
          Effect.promise(() => rename(root, moved)),
          () =>
            Effect.promise(() => rm(moved, { recursive: true, force: true })),
        );
        library.source = moved;
        yield* refreshed;
        yield* isRead("words");

        expect(library.opened).toBe(1);
      }),
  );
});
