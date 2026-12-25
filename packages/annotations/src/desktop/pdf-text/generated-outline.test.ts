import type { PdfTextState } from "#obsidian/pdf-text/service.ts";
import { expect, it } from "@effect/vitest";
import { Effect, Layer, Queue, SubscriptionRef } from "effect";
import type { TFile, View } from "obsidian";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { AttachmentResolver } from "@zotlit/plugin-services/obsidian/attachment-resolver/service.ts";
import type {
  OfferedOutlineItem,
  PdfReader,
  ReaderDocument,
  ReaderExtension,
  ReaderHostContext,
  ReaderSourceContext,
} from "@zotlit/reader-api";
import type { OutlineNode } from "@zotlit/shared/document-view";
import type { ZoteroReadsApi } from "@zotlit/zotero-reads/client/service.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import { layerGeneratedOutlines } from "./generated-outline.ts";
import { PdfOutliner } from "./outliner.ts";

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

const place = { pageIndex: 2, top: 700 };
const target = { kind: "pdf", ...place } as const;
const NODES: readonly OutlineNode[] = [
  { title: "Rivers", level: 1, target },
  { title: "Depth", level: 3, target },
  { title: "Width", level: 2, target },
  { title: "Lakes", level: 1, target },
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
  withModel = true,
}: { readonly withModel?: boolean } = {}) {
  const state = yield* SubscriptionRef.make<PdfTextState | null>(null);
  const asked = yield* Queue.unbounded<string>();
  const library = {
    read: false,
    textID: 1,
    headings: NODES.length,
    hasModel: withModel,
  };
  let extension: ReaderExtension | undefined;
  yield* Layer.build(
    layerGeneratedOutlines.pipe(
      Layer.provide([
        Layer.succeed(PdfOutliner, {
          generate: (_key, source) =>
            Effect.map(source, ({ length }) =>
              library.hasModel ? NODES.slice(0, length) : null,
            ),
        }),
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
  "asks again after the reading of the PDFs moves on, and takes the outline back at the close",
  Effect.fnUntraced(function* () {
    const outlines = yield* outlinesFixture();
    const file = outlines.openFile();
    const source = outlines.openSource();
    const asked = [yield* outlines.asked, yield* outlines.asked];
    expect(asked).toEqual([KEY, KEY]);

    outlines.library.read = true;
    yield* outlines.readingMovesOn;
    const offered = [yield* file.offer, yield* source.offer];
    expect(offered).toEqual([TREE, TREE]);

    file.close();
    const last = yield* file.offer;
    expect(last).toBeNull();
  }),
);

it.effect(
  "offers nothing without a model, and offers the outline after the model comes",
  Effect.fnUntraced(function* () {
    const outlines = yield* outlinesFixture({ withModel: false });
    outlines.library.read = true;
    const file = outlines.openFile();
    yield* outlines.asked;
    yield* outlines.readingMovesOn;
    yield* outlines.asked;

    outlines.library.hasModel = true;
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

    Object.assign(outlines.library, { textID: 2, headings: NODES.length });
    yield* outlines.readingMovesOn;
    const complete = yield* file.offer;
    expect(complete).toEqual(TREE);
  }),
);
