import type { PdfTextState } from "#obsidian/pdf-text/service.ts";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, PubSub, Stream } from "effect";
import { createHash } from "node:crypto";
import { mkdtemp, rename, rm, utimes, writeFile } from "node:fs/promises";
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

import { fakePdfEngine, fakeReaderApi } from "#__fixtures__/pdf-engine.ts";
import { PdfTextReading } from "#obsidian/pdf-text/service.ts";
import { layerReaderConnection } from "#obsidian/reader-connection/service.ts";

const PDF = {
  itemID: 11,
  libraryID: 1,
  key: "PDF00001",
  indexedKey: "PDF00001",
};
const FILE = "paper.pdf";

const md5 = (words: string) => createHash("md5").update(words).digest("hex");

const onePage = {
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
  current: () => true,
  [Symbol.asyncDispose]: async () => {},
} satisfies Partial<HeadlessDocument>;

const pageFails = async () => {
  throw new Error("The page is broken");
};

/** A pass that reads at the same time sees the old file or the new one, not a part of it. */
async function replaceFile(root: string, words: string, seconds = 1000) {
  const next = join(root, "next.pdf");
  await writeFile(next, words);
  await utimes(next, seconds, seconds);
  await rename(next, join(root, FILE));
}

const readingFixture = Effect.fnUntraced(function* ({
  words,
  withReader = true,
  page = {},
}: {
  /** The words of the PDF at the start of the reading. */
  readonly words: string;
  readonly withReader?: boolean;
  readonly page?: Partial<HeadlessDocument>;
}) {
  const root = yield* Effect.acquireRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), "zotlit-reading-"))),
    (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
  );
  yield* Effect.promise(() => replaceFile(root, words));
  const events = yield* PubSub.unbounded<ZoteroReadsEvent>();
  const library = { source: root, opened: 0, calls: new Set<string>() };
  const texts = new Map<string, boolean>();
  const files = new Map<string, PdfTextFile>();
  const heldText = () => {
    const file = files.get(library.source);
    return file === undefined
      ? null
      : {
          size: file.size,
          modifiedMs: file.modifiedMs,
          searchable: texts.get(file.md5)!,
        };
  };
  const answer = <A>(call: string, run: () => A) =>
    Effect.sync(() => {
      library.calls.add(call);
      return run();
    });
  const reads = stubService<ZoteroReadsApi>("reads", {
    StoredPdfTexts: (() =>
      answer(
        "StoredPdfTexts",
        () => files.size > 0,
      )) as ZoteroReadsApi["StoredPdfTexts"],
    LibraryPdfs: (() =>
      answer("LibraryPdfs", (): LibraryPdf[] => [
        { ...PDF, held: heldText() },
      ])) as ZoteroReadsApi["LibraryPdfs"],
    KeepPdfText: (({
      file,
      record,
    }: Parameters<ZoteroReadsApi["KeepPdfText"]>[0]) =>
      answer("KeepPdfText", () => {
        if (record !== undefined) texts.set(file.md5, record.textPages > 0);
        if (!texts.has(file.md5)) return null;
        files.set(library.source, file);
        return heldText();
      })) as ZoteroReadsApi["KeepPdfText"],
    PdfTextProgress: () => answer("PdfTextProgress", () => {}),
  });
  const api = fakeReaderApi(
    fakePdfEngine(async () => {
      library.opened++;
      return stubService<HeadlessDocument>("PDF", { ...onePage, ...page });
    }),
  );
  let connect = () => {};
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
        layerReaderConnection((handlers) => {
          connect = () => handlers.onAccept(api);
          if (withReader) connect();
          return () => {};
        }),
      ]),
    ),
  );
  const reading = yield* PdfTextReading.pipe(Effect.provideContext(context));
  const waitFor = (done: (state: PdfTextState) => boolean) =>
    reading.changes.pipe(
      Stream.filter((state) => state !== null),
      Stream.filter((state) => done(state)),
      Stream.runHead,
    );
  return {
    root,
    library,
    kept: () => files.get(library.source),
    waitFor,
    isRead: (words: string) =>
      waitFor(
        (state) =>
          state._tag === "Done" &&
          files.get(library.source)?.md5 === md5(words),
      ),
    connectReader: Effect.sync(() => connect()),
    refreshed: PubSub.publish(events, { _tag: "changed" }),
  };
});

describe("the reading of the PDFs", () => {
  it.effect(
    "reads a file again that has a new time and the same size, or a new size and the same time",
    () =>
      Effect.gen(function* () {
        const { root, library, isRead, refreshed } = yield* readingFixture({
          words: "old words",
        });
        yield* isRead("old words");
        for (const words of ["new words", "more new words"]) {
          yield* Effect.promise(() => replaceFile(root, words, 2000));
          yield* refreshed;
          yield* isRead(words);
        }

        expect(library.opened).toBe(3);
      }),
  );

  it.effect(
    "reads a PDF that differs from an earlier one only after its first MiB",
    () =>
      Effect.gen(function* () {
        const start = "x".repeat(2 ** 20);
        const { root, library, kept, waitFor, refreshed } =
          yield* readingFixture({ words: `${start}one` });
        const keptSize = (size: number) =>
          waitFor((state) => state._tag === "Done" && kept()?.size === size);
        yield* keptSize(start.length + 3);

        yield* Effect.promise(() => replaceFile(root, `${start}another`));
        yield* refreshed;
        yield* keptSize(start.length + 7);

        expect(library.opened).toBe(2);
      }),
  );

  it.effect(
    "matches the PDFs of a moved data folder to their texts, and opens none again",
    () =>
      Effect.gen(function* () {
        const { root, library, isRead, refreshed } = yield* readingFixture({
          words: "words",
        });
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

  it.effect(
    "opens a PDF with a broken page one time, but one that closed with the Reader again",
    () =>
      Effect.gen(function* () {
        const openedInTwoPasses = Effect.fnUntraced(function* (
          current: boolean,
        ) {
          const { library, waitFor, refreshed } = yield* readingFixture({
            words: "words",
            page: { page: pageFails, current: () => current },
          });
          const listed = waitFor(
            (state) =>
              state._tag === "Done" &&
              state.noText === 1 &&
              library.calls.has("LibraryPdfs"),
          );
          yield* listed;
          library.calls.clear();
          yield* refreshed;
          yield* listed;
          return library.opened;
        });
        const broken = yield* openedInTwoPasses(true);
        const closed = yield* openedInTwoPasses(false);
        expect({ broken, closed }).toEqual({ broken: 1, closed: 2 });
      }),
  );

  it.effect("lists no PDF before ZotLit Reader connects", () =>
    Effect.gen(function* () {
      const { library, waitFor, isRead, connectReader, refreshed } =
        yield* readingFixture({ words: "words", withReader: false });
      yield* waitFor((state) => state._tag === "NoReader");
      yield* refreshed;
      yield* Effect.yieldNow;
      expect([...library.calls]).toEqual(["StoredPdfTexts"]);

      yield* connectReader;
      yield* isRead("words");
      expect(library.opened).toBe(1);
    }),
  );
});
