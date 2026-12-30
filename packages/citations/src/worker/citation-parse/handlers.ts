import type {
  IndexRequest,
  IndexStore,
} from "#worker/citation-index/index-store.ts";
import type { CitekeyStore } from "#worker/citation-index/store.ts";
import { Effect, Scope, Stream } from "effect";

import { CitationParseRpc, ParseError } from "./rpc.ts";

import { documentStream } from "#worker/citation-index/document-chunks.ts";
import { makeIndexStore } from "#worker/citation-index/index-store.ts";
import { readWrittenCitation } from "#worker/citation-index/pandoc.ts";
import {
  deleteCitekeyStore,
  openRebuiltCitekeyStore,
} from "#worker/citation-index/rebuilt-store.ts";
import {
  scanNote,
  scanElement,
  scanForRendering,
} from "#worker/citation-index/scan-note.ts";

const scanIndex = (request: IndexRequest) =>
  Effect.try({
    try: () => scanNote(request.text),
    catch: (error) => ParseError.make({ message: String(error) }),
  });

export const layerParseHandlers = (
  openStore?: (appId: string) => Promise<CitekeyStore>,
) =>
  CitationParseRpc.toLayer(
    Effect.gen(function* () {
      const scope = yield* Effect.scope;
      const stores = new Map<string, IndexStore>();
      const storeOf = Effect.fnUntraced(function* (appId: string) {
        const known = stores.get(appId);
        if (known) return known;
        const made = yield* makeIndexStore(
          () => (openStore ?? openRebuiltCitekeyStore)(appId),
          scanIndex,
          () => deleteCitekeyStore(appId),
        ).pipe(Effect.provideService(Scope.Scope, scope));
        stores.set(appId, made);
        return made;
      });
      return CitationParseRpc.of({
        ParseElements: ({ texts }) =>
          Effect.try({
            try: () => JSON.stringify(texts.map(scanElement)),
            catch: (error) => ParseError.make({ message: String(error) }),
          }),
        ParseWritten: ({ texts }) =>
          Effect.try({
            try: () => JSON.stringify(texts.map(readWrittenCitation)),
            catch: (error) => ParseError.make({ message: String(error) }),
          }),
        Parse: ({ path, generation, text }) =>
          Effect.try({
            try: () =>
              JSON.stringify({
                path,
                generation,
                record: scanForRendering(text),
              }),
            catch: (error) => ParseError.make({ message: String(error) }),
          }),
        Index: ({ appId, ...request }) =>
          Effect.flatMap(storeOf(appId), (store) => store.index(request)),
        Restore: ({ appId }) =>
          Effect.flatMap(storeOf(appId), (store) =>
            Effect.map(store.restore, (restored) => JSON.stringify(restored)),
          ),
        Records: ({ appId, paths }) =>
          Effect.flatMap(storeOf(appId), (store) =>
            Effect.map(store.records(paths), (records) =>
              JSON.stringify(records),
            ),
          ),
        Document: ({ appId, path }) =>
          Stream.unwrap(
            Effect.flatMap(storeOf(appId), (store) =>
              Effect.map(store.document(path), (document) =>
                documentStream(document),
              ),
            ),
          ),
        Move: ({ appId, oldPath, path }) =>
          Effect.flatMap(storeOf(appId), (store) => store.move(oldPath, path)),
        Drop: ({ appId, path }) =>
          Effect.flatMap(storeOf(appId), (store) => store.drop(path)),
        Clear: ({ appId }) =>
          Effect.flatMap(storeOf(appId), (store) => store.clear),
      });
    }),
  );
