import * as BrowserWorker from "@effect/platform-browser/BrowserWorker";
import type { Scope } from "effect";
import { Effect, Layer } from "effect";
import type { RpcClientError } from "effect/rpc";
import { RpcClient, RpcWorker } from "effect/rpc";

import { cannotFail } from "@zotlit/shared/cannot-fail";

import {
  CitationEngineInit,
  CitationEngineRpc,
} from "#worker/citation-engine/rpc.ts";

export type CitationWorkerClient = RpcClient.FromGroup<
  typeof CitationEngineRpc,
  RpcClientError.RpcClientError
>;

export interface CitationWorkerOptions {
  readonly source: BlobPart;
  /** The bytes move to the worker. */
  readonly module: Uint8Array<ArrayBuffer>;
  readonly spawn?: ((url: string) => Worker) | undefined;
}

export const startCitationWorker = Effect.fnUntraced(function* ({
  source,
  module,
  spawn = (url) => new Worker(url, { name: "zotlit-citation-engine" }),
}: CitationWorkerOptions): Effect.fn.Return<
  CitationWorkerClient,
  never,
  Scope.Scope
> {
  const url = yield* Effect.acquireRelease(
    Effect.sync(() =>
      URL.createObjectURL(new Blob([source], { type: "text/javascript" })),
    ),
    (made) => Effect.sync(() => URL.revokeObjectURL(made)),
  );
  const worker = yield* Effect.acquireRelease(
    Effect.sync(() => spawn(url)),
    (started) => Effect.sync(() => started.terminate()),
  );
  const protocol = yield* Layer.build(
    RpcClient.layerProtocolWorker({ size: 1, concurrency: 1 }).pipe(
      Layer.provide(BrowserWorker.layer(() => worker)),
      Layer.provide(
        RpcWorker.layerInitialMessage(
          CitationEngineInit,
          Effect.succeed({ module }),
        ),
      ),
    ),
  ).pipe(
    cannotFail(
      "The Worker pool spawns its Worker in the background, so a spawn failure reaches the requests and not this build",
    ),
  );
  return yield* RpcClient.make(CitationEngineRpc, {
    disableTracing: true,
  }).pipe(Effect.provideContext(protocol));
});
