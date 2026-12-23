import type { PdfTextState } from "#obsidian/pdf-text/service.ts";
import { expect, it } from "@effect/vitest";
import { Effect, Layer, Queue, SubscriptionRef } from "effect";
import type { TFile, View } from "obsidian";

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
import type { GeneratedPdfOutline } from "@zotlit/zotero-reads/contract/rpc.ts";

import { layerGeneratedOutlines } from "./generated-outline.ts";

import { fakePdfEngine, fakeReaderApi } from "#__fixtures__/pdf-engine.ts";
import { PdfTextReading } from "#obsidian/pdf-text/service.ts";
import { layerReaderConnection } from "#obsidian/reader-connection/service.ts";

const KEY = "RVERSPDF";
const DONE: PdfTextState = {
  _tag: "Done",
  searchable: 1,
  noText: 0,
  unreadFileMissing: 0,
};
const MODEL = {
  "pdf-outline-runtime": new Uint8Array([1]),
  "pdf-outline-net": new Uint8Array([2]),
  "pdf-outline-tree": new Uint8Array([3]),
};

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
  let live = true;
  const document_ = stubService<ReaderDocument>("ReaderDocument", {
    current: () => live,
  });
  const offers = Effect.runSync(
    Queue.unbounded<readonly OfferedOutlineItem[] | null>(),
  );
  return {
    offer: Queue.take(offers),
    closeDocument: () => {
      live = false;
    },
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
  const worker = { read: false, hasModel: false, entriesRead: 0 };
  const answer = (): GeneratedPdfOutline =>
    !worker.read
      ? { _tag: "Unread" }
      : worker.hasModel
        ? { _tag: "Generated", entries: ENTRIES }
        : { _tag: "ModelNeeded" };
  let extension: ReaderExtension | undefined;
  yield* Layer.build(
    layerGeneratedOutlines.pipe(
      Layer.provide([
        Layer.mock(ZoteroReads, {
          reads: stubService<ZoteroReadsApi>("reads", {
            GeneratedPdfOutline: (({
              attachmentKey,
            }: {
              readonly attachmentKey: string;
            }) =>
              Effect.sync(() => {
                Queue.offerUnsafe(asked, attachmentKey);
                return answer();
              })) as ZoteroReadsApi["GeneratedPdfOutline"],
            LoadPdfOutlineModel: () =>
              Effect.sync(() => {
                worker.hasModel = true;
              }),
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
          ...device,
          open: (url) => {
            worker.entriesRead++;
            return device.open(url);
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
    worker,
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
    expect(outlines.worker.entriesRead).toBe(0);

    outlines.worker.read = true;
    yield* outlines.readingMovesOn;
    const offered = [yield* file.offer, yield* source.offer];
    expect(offered).toEqual([TREE, TREE]);
    expect(outlines.worker.entriesRead).toBe(Object.keys(MODEL).length);

    file.close();
    const last = yield* file.offer;
    expect(last).toBeNull();
  }),
);

it.effect(
  "offers nothing without the pack, and offers the outline after the pack comes",
  Effect.fnUntraced(function* () {
    const outlines = yield* outlinesFixture({ withPack: false });
    outlines.worker.read = true;
    const file = outlines.openFile();
    yield* outlines.asked;
    yield* outlines.readingMovesOn;
    yield* outlines.asked;
    expect(outlines.worker.hasModel).toBe(false);

    yield* outlines.installPack;
    yield* outlines.readingMovesOn;
    const first = yield* file.offer;
    expect(first).toEqual(TREE);
  }),
);

it.effect(
  "gives no outline to a document that closed before the answer came",
  Effect.fnUntraced(function* () {
    const outlines = yield* outlinesFixture();
    outlines.worker.read = true;
    const closed = outlines.openFile();
    closed.closeDocument();
    const open = outlines.openSource();
    yield* open.offer;
    closed.close();
    const first = yield* closed.offer;
    expect(first).toBeNull();
  }),
);
