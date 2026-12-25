import type { PdfTextState } from "#obsidian/pdf-text/service.ts";
import { expect, it } from "@effect/vitest";
import { Effect, Layer, Queue, SubscriptionRef } from "effect";
import { deflateRawSync } from "node:zlib";
import type { TFile, View } from "obsidian";
import { beforeEach, vi } from "vitest";

import type {
  OutlineMessage,
  OutlineReply,
} from "@zotlit/pdf-outline/worker/protocol.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { AttachmentResolver } from "@zotlit/plugin-services/obsidian/attachment-resolver/service.ts";
import {
  acceptedPins,
  layerPackDevice,
  packDevice,
  packFile,
} from "@zotlit/plugin-services/obsidian/managed-binary/__fixtures__.ts";
import type {
  OfferedOutlineItem,
  PdfReader,
  ReaderDocument,
  ReaderExtension,
  ReaderHostContext,
  ReaderSourceContext,
} from "@zotlit/reader-api";
import type { ZoteroReadsApi } from "@zotlit/zotero-reads/client/service.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import { layerGeneratedOutlines } from "./generated-outline.ts";
import { layerPdfOutliner } from "./outliner.ts";

import { fakePdfEngine, fakeReaderApi } from "#__fixtures__/pdf-engine.ts";
import { PdfTextReading } from "#obsidian/pdf-text/service.ts";
import { layerReaderConnection } from "#obsidian/reader-connection/service.ts";

const KEY = "RVERSPDF";
const DONE: PdfTextState = {
  _tag: "On",
  searchable: 1,
  unindexed: 0,
  unread: 0,
  noText: 0,
  fileMissing: 0,
};
const MODEL = {
  "pdf-outline-runtime": new Uint8Array([1]),
  "pdf-outline-net": new Uint8Array([2]),
  "pdf-outline-tree": new Uint8Array([3]),
};

const EMPTY_WORKER = deflateRawSync("").toString("base64");

beforeEach(() => {
  vi.stubGlobal(
    "Worker",
    class {
      postMessage({ request, reply }: OutlineMessage) {
        reply.postMessage({
          ok: true,
          entries:
            request.kind === "outline"
              ? ENTRIES.slice(0, request.parts.length)
              : [],
          backend: { kind: "cpu" },
        } satisfies OutlineReply);
      }
      terminate() {}
    },
  );
  return () => vi.unstubAllGlobals();
});

const place = { pageIndex: 2, top: 700 };
const ENTRIES = [
  { title: "Rivers", level: 1, ...place },
  { title: "Depth", level: 3, ...place },
  { title: "Width", level: 2, ...place },
  { title: "Lakes", level: 1, ...place },
];
const TREE: OfferedOutlineItem[] = [
  {
    title: "Rivers",
    ...place,
    items: [
      { title: "Depth", ...place, items: [] },
      { title: "Width", ...place, items: [] },
    ],
  },
  { title: "Lakes", ...place, items: [] },
];

function openReader() {
  const document_ = stubService<ReaderDocument>("ReaderDocument", {
    current: () => true,
  });
  const offers = Effect.runSync(
    Queue.unbounded<readonly OfferedOutlineItem[] | null>(),
  );
  return {
    offer: Queue.take(offers),
    reader: stubService<PdfReader>("PdfReader", {
      document: { get: () => document_, subscribe: () => () => {} },
      offerOutline: (outline) => void Queue.offerUnsafe(offers, outline),
    }),
  };
}

const outlinesFixture = Effect.fnUntraced(function* ({
  withPack = true,
}: { readonly withPack?: boolean } = {}) {
  const pack = yield* Effect.promise(() => packFile(MODEL));
  const pins = yield* Effect.promise(() => acceptedPins(MODEL));
  const device = packDevice(withPack ? pack : null, "1.0.0", pins);
  const state = yield* SubscriptionRef.make<PdfTextState | null>(null);
  const asked = yield* Queue.unbounded<string>();
  const library = {
    read: false,
    textID: 1,
    headings: ENTRIES.length,
    entriesRead: 0,
  };
  let extension: ReaderExtension | undefined;
  yield* Layer.build(
    layerGeneratedOutlines.pipe(
      Layer.provide(layerPdfOutliner(() => EMPTY_WORKER)),
      Layer.provide([
        Layer.mock(ZoteroReads, {
          reads: stubService<ZoteroReadsApi>("reads", {
            UnoutlinedPdf: (({
              attachmentKey,
            }: {
              readonly attachmentKey: string;
            }) =>
              Effect.sync(() => {
                Queue.offerUnsafe(asked, attachmentKey);
                return library.read
                  ? { textID: library.textID, md5: "rivers" }
                  : null;
              })) as ZoteroReadsApi["UnoutlinedPdf"],
            PdfRecordParts: (() =>
              Effect.sync(() =>
                Array.from(
                  { length: library.headings },
                  () => new Uint8Array(),
                ),
              )) as ZoteroReadsApi["PdfRecordParts"],
          }),
        }),
        Layer.mock(PdfTextReading, { changes: SubscriptionRef.changes(state) }),
        Layer.mock(AttachmentResolver, {
          resolveFile: () =>
            Effect.succeed({
              kind: "resolved",
              attachmentKey: KEY,
              serverID: null,
              itemKey: null,
              openable: true,
            }),
        }),
        layerPackDevice({
          core: {
            ...device,
            open: (url) => {
              library.entriesRead++;
              return device.open(url);
            },
          },
        }),
        layerReaderConnection((handlers) => {
          handlers.onAccept({
            ...fakeReaderApi(
              fakePdfEngine(async () => {
                throw new Error("No document loads here");
              }),
            ),
            addExtension: (added) => {
              extension = added;
              return () => {};
            },
          });
          return () => {};
        }),
      ]),
    ),
  );
  const view = stubService<View>("View", {});
  return {
    library,
    asked: Queue.take(asked),
    readingMovesOn: SubscriptionRef.set(state, DONE),
    installPack: Effect.sync(() => {
      device.install(pack, "1.0.1");
      device.announce();
    }),
    openFile: () => {
      const opened = openReader();
      const attached = extension!.attach!({
        reader: opened.reader,
        host: stubService<ReaderHostContext>("host", {
          file: stubService<TFile>("TFile", {}),
          view,
        }),
        subpath: null,
      }) as Disposable;
      return { ...opened, close: () => attached[Symbol.dispose]() };
    },
    openSource: () => {
      const opened = openReader();
      extension!.attachSource!({
        reader: opened.reader,
        host: stubService<ReaderSourceContext>("host", {
          source: { key: KEY, name: "a.pdf", owner: "zotlit-attachment" },
          view,
        }),
        subpath: null,
      });
      return opened;
    },
  };
});

it.effect(
  "asks again after the reading of the PDFs moves on, reads the pack one time for two views, and takes the outline back at the close",
  Effect.fnUntraced(function* () {
    const outlines = yield* outlinesFixture();
    const file = outlines.openFile();
    const source = outlines.openSource();
    const asked = [yield* outlines.asked, yield* outlines.asked];
    expect(asked).toEqual([KEY, KEY]);
    expect(outlines.library.entriesRead).toBe(0);

    outlines.library.read = true;
    yield* outlines.readingMovesOn;
    const offered = [yield* file.offer, yield* source.offer];
    expect(offered).toEqual([TREE, TREE]);
    expect(outlines.library.entriesRead).toBe(Object.keys(MODEL).length);

    file.close();
    const last = yield* file.offer;
    expect(last).toBeNull();
  }),
);

it.effect(
  "offers nothing without the pack, and offers the outline after the pack comes",
  Effect.fnUntraced(function* () {
    const outlines = yield* outlinesFixture({ withPack: false });
    outlines.library.read = true;
    const file = outlines.openFile();
    yield* outlines.asked;
    yield* outlines.readingMovesOn;
    yield* outlines.asked;

    yield* outlines.installPack;
    yield* outlines.readingMovesOn;
    const first = yield* file.offer;
    expect(first).toEqual(TREE);
  }),
);

it.effect(
  "offers the new outline after the same PDF is read again",
  Effect.fnUntraced(function* () {
    const outlines = yield* outlinesFixture();
    Object.assign(outlines.library, { read: true, headings: 1 });
    const file = outlines.openFile();
    yield* outlines.readingMovesOn;
    const partial = yield* file.offer;
    expect(partial).toEqual([{ title: "Rivers", ...place, items: [] }]);

    Object.assign(outlines.library, { textID: 2, headings: ENTRIES.length });
    yield* outlines.readingMovesOn;
    const complete = yield* file.offer;
    expect(complete).toEqual(TREE);
  }),
);
