import type { Scope } from "effect";
import { Effect, Layer } from "effect";
import type { RpcClientError, RpcGroup } from "effect/rpc";
import { RpcClient, RpcServer } from "effect/rpc";

import { makeInMemoryRpcProtocols } from "@zotlit/plugin-kernel/worker/effect-rpc-in-process.ts";

import type { ParseClient } from "./client.ts";
import { decodeParseReply, ParseFailed } from "./client.ts";

import { layerParseHandlers } from "#worker/citation-parse/handlers.ts";
import { CitationParseRpc } from "#worker/citation-parse/rpc.ts";

export type ParseRpcClient = RpcClient.RpcClient<
  RpcGroup.Rpcs<typeof CitationParseRpc>,
  RpcClientError.RpcClientError
>;

export const makeInProcessClient = Effect.fnUntraced(
  function* (): Effect.fn.Return<ParseRpcClient, never, Scope.Scope> {
    const protocols = yield* makeInMemoryRpcProtocols;
    const handlers = yield* Layer.build(layerParseHandlers);
    yield* RpcServer.make(CitationParseRpc, { disableTracing: true }).pipe(
      Effect.provideContext(handlers),
      Effect.provideService(RpcServer.Protocol, protocols.server),
      Effect.forkScoped,
    );
    return yield* RpcClient.make(CitationParseRpc, {
      disableTracing: true,
    }).pipe(Effect.provideService(RpcClient.Protocol, protocols.client));
  },
);

export const inProcessParseClient: ParseClient = {
  parse: (request) =>
    Effect.flatMap(makeInProcessClient(), (client) =>
      client.Parse(request).pipe(
        Effect.mapError((error) =>
          ParseFailed.make({ message: String(error) }),
        ),
        Effect.flatMap((json) =>
          Effect.try({
            try: () => decodeParseReply(json),
            catch: (error) => ParseFailed.make({ message: String(error) }),
          }),
        ),
      ),
    ).pipe(Effect.scoped),
};
