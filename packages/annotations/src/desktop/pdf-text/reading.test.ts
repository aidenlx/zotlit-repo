import type { PdfTextState } from "#obsidian/pdf-text/service.ts";
import { describe, expect, it, vi } from "@effect/vitest";
import { Effect, Layer, Option, PubSub, Queue, Stream } from "effect";
import { TestClock } from "effect/testing";
import { createHash } from "node:crypto";
import { mkdtemp, rename, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { forkEach } from "@zotlit/plugin-kernel/effect-stream.ts";
import { settingsFeed } from "@zotlit/plugin-services/__fixtures__/settings.ts";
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
import { defaults } from "#__fixtures__/settings.ts";
import { PdfTextReading } from "#obsidian/pdf-text/service.ts";
import { layerReaderConnection } from "#obsidian/reader-connection/service.ts";

const pdfOf = (itemID: number) => {
  const key = `PDF000${itemID}`;
  return { itemID, libraryID: 1, key, indexedKey: key };
};
const PDF = pdfOf(11);
const fileOf = (key: string) => `${key}.pdf`;

const md5 = (words: string) => createHash("md5").update(words).digest("hex");

const onePage = async () =>
  stubService<PdfPage>("PDF page", {
    view: [0, 0, 600, 800],
    rotate: 0,
    userUnit: 1,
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
              renderingMode: 0,
              rise: 0,
            },
          ],
        },
      ],
    }),
    getStructTree: async () => null,
    getAnnotations: async () => [],
    cleanup: () => true,
  });

const documentOf = (
  getPage: DocumentProxy["getPage"],
  current: () => boolean,
) =>
  stubService<HeadlessDocument>("PDF", {
    proxy: stubService<DocumentProxy>("PDF proxy", {
      numPages: 1,
      getPage,
      getPageLabels: async () => null,
      getMarkInfo: async () => null,
      getOutline: async () => null,
    }),
    current,
    [Symbol.asyncDispose]: async () => {},
  });

const pageFails = async () => {
  throw new Error("The page is broken");
};

/** A pass that reads at the same time sees the old file or the new one, not a part of it. */
async function replaceFile(
  root: string,
  words: string,
  { key = PDF.key, seconds = 1000 } = {},
) {
  const next = join(root, "next.pdf");
  await writeFile(next, words);
  await utimes(next, seconds, seconds);
  await rename(next, join(root, fileOf(key)));
}

const readingFixture = Effect.fnUntraced(function* ({
  words,
  withReader = true,
  getPage = onePage,
  current = () => true,
  pdfs = [PDF],
}: {
  readonly words: string;
  readonly withReader?: boolean;
  readonly getPage?: DocumentProxy["getPage"];
  readonly current?: () => boolean;
  readonly pdfs?: readonly (typeof PDF)[];
}) {
  const root = yield* Effect.acquireRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), "zotlit-reading-"))),
    (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
  );
  for (const { key } of pdfs)
    yield* Effect.promise(() =>
      replaceFile(root, pdfs.length === 1 ? words : words + key, { key }),
    );
  const events = yield* PubSub.unbounded<ZoteroReadsEvent>();
  let focused = false;
  const vaultWindow = Object.assign(new EventTarget(), {
    document: { hasFocus: () => focused, visibilityState: "visible" },
  });
  vi.stubGlobal("window", vaultWindow);
  vi.stubGlobal("activeWindow", vaultWindow);
  const library = {
    source: root,
    opened: 0,
    listed: false,
    whenOpened: () => {},
    waiting: 0,
    calls: new Set<string>(),
  };
  const looks = yield* Queue.unbounded<void>();
  const settings = settingsFeed(defaults);
  const texts = new Map<string, boolean>();
  const files = new Map<string, PdfTextFile>();
  const placeOf = (key: string) => join(library.source, fileOf(key));
  const heldText = (key: string) => {
    const file = files.get(placeOf(key));
    return file === undefined
      ? null
      : {
          size: file.size,
          modifiedMs: file.modifiedMs,
          searchable: texts.get(file.md5)!,
        };
  };
  const forgetTexts = () => {
    texts.clear();
    files.clear();
  };
  const answer = <A>(call: string, run: () => A) =>
    Effect.sync(() => {
      library.calls.add(call);
      return run();
    });
  const reads = stubService<ZoteroReadsApi>("reads", {
    StoredPdfTexts: (() =>
      answer("StoredPdfTexts", () => {
        Queue.offerUnsafe(looks, undefined);
        const { waiting } = library;
        return { searchable: files.size - waiting, waiting };
      })) as ZoteroReadsApi["StoredPdfTexts"],
    LibraryPdfs: (() =>
      answer("LibraryPdfs", (): LibraryPdf[] => {
        library.listed = true;
        return pdfs.map((pdf) => ({ ...pdf, held: heldText(pdf.key) }));
      })) as ZoteroReadsApi["LibraryPdfs"],
    KeepPdfText: (({
      file,
      record,
    }: Parameters<ZoteroReadsApi["KeepPdfText"]>[0]) =>
      answer("KeepPdfText", () => {
        if (!library.listed) return null;
        if (record !== undefined) texts.set(file.md5, record.textPages > 0);
        if (!texts.has(file.md5)) return null;
        files.set(placeOf(file.key), file);
        return heldText(file.key);
      })) as ZoteroReadsApi["KeepPdfText"],
    PdfTextProgress: (() =>
      answer(
        "PdfTextProgress",
        () => library.waiting,
      )) as ZoteroReadsApi["PdfTextProgress"],
    PdfTextBytes: (() => Effect.succeed(0)) as ZoteroReadsApi["PdfTextBytes"],
    DeletePdfTexts: () =>
      answer("DeletePdfTexts", () => {
        library.listed = false;
        forgetTexts();
      }),
  });
  const api = fakeReaderApi(
    fakePdfEngine(async () => {
      library.opened++;
      library.whenOpened();
      return documentOf(getPage, current);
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
            lookup: (indexedKey) =>
              Effect.sync(() => ({
                kind: "resolved",
                attachmentKey: indexedKey,
                serverID: null,
                itemKey: null,
                openable: true,
                absolutePath: placeOf(indexedKey),
              })),
            resolutionsChanged: Stream.never,
          }),
        ),
        settings.layer,
        Layer.mock(Workspace, {
          changes: Stream.never,
          windows: Effect.succeed([]),
        }),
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
    reading,
    looksForTexts: Queue.take(looks),
    settings,
    kept: () => files.get(placeOf(PDF.key)),
    storedCount: () => files.size,
    waitFor,
    isRead: (words: string) =>
      waitFor(
        (state) =>
          state._tag === "Done" &&
          files.get(placeOf(PDF.key))?.md5 === md5(words),
      ),
    connectReader: Effect.sync(() => connect()),
    refreshed: PubSub.publish(events, { _tag: "changed" }),
    focusWindow: Effect.sync(() => {
      focused = true;
      vaultWindow.dispatchEvent(new Event("focus"));
    }),
    deleteTextsInOtherVault: Effect.sync(forgetTexts),
    addTextFromOtherVault: Effect.sync(() => {
      const { itemID, libraryID, key } = PDF;
      const stamp = { size: 1, modifiedMs: 1, md5: "other" };
      texts.set(stamp.md5, true);
      files.set(placeOf(key), { itemID, libraryID, key, ...stamp });
    }),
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
          yield* Effect.promise(() =>
            replaceFile(root, words, { seconds: 2000 }),
          );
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
            getPage: pageFails,
            current: () => current,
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

  it.effect(
    "stops after the PDF that it reads when it is turned off, and then reads each of the others one time",
    () =>
      Effect.gen(function* () {
        const { library, settings, waitFor, connectReader } =
          yield* readingFixture({
            words: "words of ",
            withReader: false,
            pdfs: [pdfOf(11), pdfOf(12), pdfOf(13)],
          });
        library.whenOpened = () =>
          settings.update({ "search.read-pdfs": false });
        yield* connectReader;
        const off = yield* waitFor((state) => state._tag === "Off");
        expect(Option.getOrThrow(off)).toEqual({ _tag: "Off", searchable: 1 });
        expect(library.opened).toBe(1);

        library.whenOpened = () => {};
        settings.update({ "search.read-pdfs": true });
        yield* waitFor(
          (state) => state._tag === "Done" && state.searchable === 3,
        );
        expect(library.opened).toBe(3);
      }),
  );

  it.effect(
    "deletes the texts while it reads a PDF, says so before the end of that PDF, and reads each PDF again only when it is turned on",
    () =>
      Effect.gen(function* () {
        const secondOpens = Promise.withResolvers<void>();
        const getPage = () => {
          if (library.opened !== 2) return onePage();
          secondOpens.resolve();
          return new Promise<never>(() => {});
        };
        const { library, reading, settings, waitFor, connectReader } =
          yield* readingFixture({
            words: "words of ",
            withReader: false,
            getPage,
            pdfs: [pdfOf(11), pdfOf(12), pdfOf(13)],
          });
        yield* connectReader;
        yield* Effect.promise(() => secondOpens.promise);
        yield* reading.deleteTexts;
        const off = yield* waitFor((state) => state._tag === "Off");
        expect(Option.getOrThrow(off)).toEqual({
          _tag: "Off",
          searchable: 0,
        });
        expect(library.opened).toBe(2);

        settings.update({ "search.read-pdfs": true });
        yield* waitFor(
          (state) => state._tag === "Done" && state.searchable === 3,
        );
        expect(library.opened).toBe(5);
      }),
  );

  it.effect(
    "reads a PDF at the focus of a window after its missing file is there again",
    () =>
      Effect.gen(function* () {
        const { root, waitFor, isRead, connectReader, focusWindow } =
          yield* readingFixture({ words: "words", withReader: false });
        yield* Effect.promise(() => rm(join(root, fileOf(PDF.key))));
        yield* connectReader;
        yield* waitFor(
          (state) => state._tag === "Done" && state.unreadFileMissing === 1,
        );
        yield* Effect.promise(() => replaceFile(root, "words"));
        yield* focusWindow;
        yield* isRead("words");
      }),
  );

  it.effect(
    "in a vault that reads, reads the PDFs again at the focus of a window after another vault deleted the texts",
    () =>
      Effect.gen(function* () {
        const { library, isRead, deleteTextsInOtherVault, focusWindow } =
          yield* readingFixture({ words: "words" });
        yield* isRead("words");
        yield* deleteTextsInOtherVault;
        yield* focusWindow;
        yield* isRead("words");
        expect(library.opened).toBe(2);
      }),
  );

  it.effect(
    "in a vault that is still reading, also reads the PDFs again whose texts another vault deleted, after the focus of a window",
    () =>
      Effect.gen(function* () {
        const secondOpens = Promise.withResolvers<void>();
        const secondGoesOn = Promise.withResolvers<void>();
        const getPage = async () => {
          if (library.opened === 2) {
            secondOpens.resolve();
            await secondGoesOn.promise;
          }
          return onePage();
        };
        const {
          library,
          storedCount,
          waitFor,
          connectReader,
          deleteTextsInOtherVault,
          focusWindow,
        } = yield* readingFixture({
          words: "words of ",
          withReader: false,
          getPage,
          pdfs: [pdfOf(11), pdfOf(12), pdfOf(13)],
        });
        yield* connectReader;
        yield* Effect.promise(() => secondOpens.promise);
        yield* deleteTextsInOtherVault;
        yield* focusWindow;
        secondGoesOn.resolve();
        const done = yield* waitFor((state) => state._tag === "Done");
        expect(Option.getOrThrow(done)).toMatchObject({ searchable: 3 });
        expect(storedCount()).toBe(3);
        expect(library.opened).toBe(4);
      }),
  );

  it.effect(
    "in a vault that does not read, finds the texts of another vault at the focus of a window, and tells only a new answer",
    () =>
      Effect.gen(function* () {
        const {
          reading,
          looksForTexts,
          waitFor,
          refreshed,
          addTextFromOtherVault,
          focusWindow,
        } = yield* readingFixture({ words: "words", withReader: false });
        yield* looksForTexts;
        yield* waitFor((state) => state._tag === "NoReader");
        const told: (PdfTextState | null)[] = [];
        yield* forkEach(reading.changes, (state) => void told.push(state));

        yield* refreshed;
        yield* looksForTexts;
        yield* addTextFromOtherVault;
        yield* focusWindow;
        yield* waitFor((state) => state.searchable === 1);

        expect(told).toEqual([
          { _tag: "NoReader", searchable: 0 },
          { _tag: "NoReader", searchable: 1 },
        ]);
      }),
  );

  it.effect.each([true, false])(
    "counts a text as searchable only when its pages are indexed, with the reading on: %s",
    (on) =>
      Effect.gen(function* () {
        const { library, settings, waitFor, isRead, refreshed } =
          yield* readingFixture({ words: "words" });
        yield* isRead("words");
        library.waiting = 1;
        settings.update({ "search.read-pdfs": on });
        yield* refreshed;
        const during = yield* waitFor((state) => state._tag === "Preparing");
        library.waiting = 0;
        yield* TestClock.adjust("3 seconds");
        const after = yield* waitFor((state) => state._tag !== "Preparing");

        const none = { noText: 0, unreadFileMissing: 0 };
        expect([during, after].map(Option.getOrThrow)).toEqual([
          { _tag: "Preparing", waiting: 1, searchable: 0, ...none },
          on
            ? { _tag: "Done", searchable: 1, ...none }
            : { _tag: "Off", searchable: 1 },
        ]);
      }),
  );

  it.effect(
    "lists no PDF before ZotLit Reader connects, or while the reading is off",
    () =>
      Effect.gen(function* () {
        const { library, settings, waitFor, isRead, connectReader, refreshed } =
          yield* readingFixture({ words: "words", withReader: false });
        yield* waitFor((state) => state._tag === "NoReader");
        yield* refreshed;
        yield* Effect.yieldNow;
        settings.update({ "search.read-pdfs": false });
        yield* connectReader;
        yield* waitFor((state) => state._tag === "Off");
        expect([...library.calls]).toEqual(["StoredPdfTexts"]);

        settings.update({ "search.read-pdfs": true });
        yield* isRead("words");
        expect(library.opened).toBe(1);
      }),
  );
});
