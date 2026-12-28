import type { Layer } from "effect";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import type {
  ConnectHandlers,
  HeadlessDocument,
  PdfPage,
  ReaderApi,
} from "@zotlit/reader-api";

import { readerEngineId } from "#obsidian/excerpt-image/engine.ts";
import type { ReaderConnection } from "#obsidian/reader-connection/service.ts";
import { layerReaderConnection } from "#obsidian/reader-connection/service.ts";

const FIXTURE_PDFJS_BUILD = "fixture-build";
export const fakeReaderEngine = readerEngineId(FIXTURE_PDFJS_BUILD);

export interface FakePdfEngine {
  readonly load: ReaderApi["loadDocument"];
}

export function fakePdfEngine(load: ReaderApi["loadDocument"]): FakePdfEngine {
  return { load };
}

export function headlessDocument(
  page: (pageIndex: number) => Promise<object | null>,
  dispose: () => Promise<void>,
): HeadlessDocument {
  return stubService<HeadlessDocument>("HeadlessDocument", {
    page: page as (pageIndex: number) => Promise<PdfPage | null>,
    [Symbol.asyncDispose]: dispose,
  });
}

export function fakeReaderApi(
  engine: FakePdfEngine,
  pdfjsBuild: string = FIXTURE_PDFJS_BUILD,
): ReaderApi {
  return {
    pdfjsBuild,
    viewType: "zotlit-pdf",
    addExtension: () => () => {},
    open: async () => "file-missing",
    openSource: async () => null,
    openPending: async () => false,
    readerOf: () => null,
    loadDocument: (source, options) => engine.load(source, options),
    onClose: () => () => {},
    routeEmbeds: () => () => {},
    addSourceResolver: () => () => {},
    addressLinks: () => () => {},
  };
}

export function layerReaderLoading(
  engine: FakePdfEngine,
): Layer.Layer<ReaderConnection> {
  const api = fakeReaderApi(engine);
  return layerReaderConnection((handlers) => {
    handlers.onAccept(api);
    return () => {};
  });
}

export const layerReaderRefusingLoads: Layer.Layer<ReaderConnection> =
  layerReaderLoading(
    fakePdfEngine(async () => {
      throw new Error("PDF engine is not available in this test");
    }),
  );

export function switchableReader(api: ReaderApi) {
  const handlers = new Set<ConnectHandlers>();
  return {
    layer: layerReaderConnection((connect) => {
      handlers.add(connect);
      connect.onAbsent();
      return () => handlers.delete(connect);
    }),
    turnOn: () => {
      for (const connect of handlers) connect.onAccept(api);
    },
  };
}
