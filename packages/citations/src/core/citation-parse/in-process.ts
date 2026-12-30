import type { IndexRequest } from "#worker/citation-index/index-store.ts";
import type { CitekeyStore } from "#worker/citation-index/store.ts";
import type { Scope } from "effect";
import { Effect, Layer, Stream } from "effect";
import type { RpcClientError, RpcGroup } from "effect/rpc";
import { RpcClient, RpcServer } from "effect/rpc";

import { makeInMemoryRpcProtocols } from "@zotlit/plugin-kernel/worker/effect-rpc-in-process.ts";

import type {
  CitationParseClient,
  ParseClient,
  ParseError as ParseClientError,
  ParseReply,
} from "./client.ts";
import {
  decodeElements,
  decodeWritten,
  decodeParseReply,
  ParseFailed,
  ParseSuperseded,
} from "./client.ts";

import { makeIndexStore } from "#worker/citation-index/index-store.ts";
import { layerParseHandlers } from "#worker/citation-parse/handlers.ts";
import { CitationParseRpc, ParseError } from "#worker/citation-parse/rpc.ts";

export type ParseRpcClient = RpcClient.RpcClient<
  RpcGroup.Rpcs<typeof CitationParseRpc>,
  RpcClientError.RpcClientError
>;

export const makeInProcessClient = Effect.fnUntraced(function* (
  openStore?: (appId: string) => Promise<CitekeyStore>,
): Effect.fn.Return<ParseRpcClient, never, Scope.Scope> {
  const protocols = yield* makeInMemoryRpcProtocols;
  const handlers = yield* Layer.build(layerParseHandlers(openStore));
  yield* RpcServer.make(CitationParseRpc, { disableTracing: true }).pipe(
    Effect.provideContext(handlers),
    Effect.provideService(RpcServer.Protocol, protocols.server),
    Effect.forkScoped,
  );
  return yield* RpcClient.make(CitationParseRpc, {
    disableTracing: true,
  }).pipe(Effect.provideService(RpcClient.Protocol, protocols.client));
});

export const inProcessParseClient: Pick<
  CitationParseClient,
  "parse" | "parseWritten" | "parseElements"
> = {
  parseElements: (texts) =>
    Effect.flatMap(makeInProcessClient(), (client) =>
      client.ParseElements({ texts }).pipe(
        Effect.mapBoth({
          onSuccess: (json) => decodeElements(json),
          onFailure: (error) => ParseFailed.make({ message: String(error) }),
        }),
      ),
    ).pipe(Effect.scoped),
  parseWritten: (texts) =>
    Effect.flatMap(makeInProcessClient(), (client) =>
      client.ParseWritten({ texts }).pipe(
        Effect.mapBoth({
          onSuccess: (json) => decodeWritten(json),
          onFailure: (error) => ParseFailed.make({ message: String(error) }),
        }),
      ),
    ).pipe(Effect.scoped),
  parse: (request, isCurrent) =>
    Effect.flatMap(makeInProcessClient(), (client) =>
      client.Parse(request).pipe(
        Effect.mapError((error) =>
          ParseFailed.make({ message: String(error) }),
        ),
        Effect.flatMap(
          (json): Effect.Effect<ParseReply, ParseFailed | ParseSuperseded> =>
            isCurrent && !isCurrent()
              ? Effect.fail(
                  ParseSuperseded.make({
                    path: request.path,
                    generation: request.generation,
                  }),
                )
              : Effect.try({
                  try: () => decodeParseReply(json),
                  catch: (error) =>
                    ParseFailed.make({ message: String(error) }),
                }),
        ),
      ),
    ).pipe(Effect.scoped),
};

export const makeLocalParseClient = Effect.fnUntraced(function* (
  parser: ParseClient,
  openStore: () => Promise<CitekeyStore>,
): Effect.fn.Return<CitationParseClient, never, Scope.Scope> {
  const failed = (error: { readonly message: string }) =>
    ParseFailed.make({ message: error.message });
  const scanFailures = new Map<IndexRequest, ParseClientError>();
  const store = yield* makeIndexStore(
    openStore,
    (request: IndexRequest) =>
      parser
        .parse({
          path: request.path,
          generation: request.generation,
          text: request.text,
        })
        .pipe(
          Effect.mapBoth({
            onSuccess: ({ record }) => record,
            onFailure: (error) => {
              scanFailures.set(request, error);
              return ParseError.make({ message: "Citation parse failed" });
            },
          }),
        ),
    () => Promise.resolve(),
  );
  const index = (request: IndexRequest) =>
    store.index(request).pipe(
      Effect.mapError((error) => scanFailures.get(request) ?? failed(error)),
      Effect.ensuring(Effect.sync(() => scanFailures.delete(request))),
    );
  return {
    parseElements: inProcessParseClient.parseElements,
    parseWritten: inProcessParseClient.parseWritten,
    parse: (request, isCurrent) => parser.parse(request, isCurrent),
    states: Stream.make({ state: "live" }),
    index: (_appId, request) => index(request),
    restore: () =>
      store.restore.pipe(Effect.mapError((error) => failed(error))),
    records: (_appId, paths) =>
      store.records(paths).pipe(Effect.mapError((error) => failed(error))),
    document: (_appId, path) =>
      store.document(path).pipe(Effect.mapError((error) => failed(error))),
    move: (_appId, oldPath, path) =>
      store.move(oldPath, path).pipe(Effect.mapError((error) => failed(error))),
    drop: (_appId, path) =>
      store.drop(path).pipe(Effect.mapError((error) => failed(error))),
    clear: () => store.clear.pipe(Effect.mapError((error) => failed(error))),
  };
});
