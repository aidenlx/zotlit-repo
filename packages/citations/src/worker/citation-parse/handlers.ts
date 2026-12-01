import type {
  IndexRequest,
  IndexStore,
} from "#worker/citation-index/index-store.ts";
import type { CitekeyStore } from "#worker/citation-index/store.ts";
import { Effect, Scope } from "effect";

import { CitationParseRpc, ParseError } from "./rpc.ts";

import { makeIndexStore } from "#worker/citation-index/index-store.ts";
import { scanNote } from "#worker/citation-index/scan-note.ts";
import { openCitekeyStore } from "#worker/citation-index/store.ts";

const scanIndex = (request: IndexRequest) =>
  Effect.try({
    try: () => scanNote(request.text, { indexOnly: true }),
    catch: (error) => ParseError.make({ message: String(error) }),
  });

export const layerParseHandlers = (
  openStore: (appId: string) => Promise<CitekeyStore> = openCitekeyStore,
) =>
  CitationParseRpc.toLayer(
    Effect.gen(function* () {
      const scope = yield* Effect.scope;
      const stores = new Map<string, IndexStore>();
      const storeOf = Effect.fnUntraced(function* (appId: string) {
        const known = stores.get(appId);
        if (known) return known;
        const made = yield* makeIndexStore(
          () => openStore(appId),
          scanIndex,
        ).pipe(Effect.provideService(Scope.Scope, scope));
        stores.set(appId, made);
        return made;
      });
      return CitationParseRpc.of({
        Parse: ({ path, generation, text, indexOnly }) =>
          Effect.try({
            try: () =>
              JSON.stringify({
                path,
                generation,
                record: scanNote(text, { indexOnly: indexOnly === true }),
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
        Move: ({ appId, oldPath, path }) =>
          Effect.flatMap(storeOf(appId), (store) => store.move(oldPath, path)),
        Drop: ({ appId, path }) =>
          Effect.flatMap(storeOf(appId), (store) => store.drop(path)),
        Clear: ({ appId }) =>
          Effect.flatMap(storeOf(appId), (store) => store.clear),
      });
    }),
  );
