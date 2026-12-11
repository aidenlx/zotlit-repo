import type { DbUnavailable, WebApiReadsConfig } from "#contract/rpc.ts";
import type { Schema } from "effect";
import { Effect, FileSystem, Layer, Logger, Ref } from "effect";
import type { HttpClient } from "effect/http";
import { FetchHttpClient } from "effect/http";
import { RpcServer, RpcWorker } from "effect/rpc";

import {
  layerLibraryLogPort,
  makePortLogger,
} from "@zotlit/plugin-kernel/worker/effect-log-port.ts";
import {
  layerRequestPortHttpClient,
  RequestPort,
} from "@zotlit/plugin-kernel/worker/http-port.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";
import { workerMemoryBudgetBytes } from "@zotlit/shared/worker-memory";
import { MAX_CONCURRENT_REQUESTS } from "@zotlit/web-library";

import type { Connection } from "./connection.ts";
import type { QueryJobRunner } from "./handlers.ts";
import { handlersLayer } from "./handlers.ts";
import type { ItemSearch } from "./item-search.ts";
import type { ReplicaDriver } from "./replica-driver.ts";
import { sha256Hex } from "./snapshot/sha256.ts";
import { layerWebApiSource, WebLibrarySync } from "./web-api-source.ts";
import type { WorkerScope } from "./worker-launch.ts";
import { launchWorker } from "./worker-launch.ts";

import { ReplicaRequests, ZoteroReadsWeb } from "#contract/web-worker-rpc.ts";

export const layerAbsentFileSystem: Layer.Layer<FileSystem.FileSystem> =
  FileSystem.layerNoop({});

export const layerReplicaRequests = ReplicaRequests.toLayer(
  Effect.gen(function* () {
    const sync = yield* WebLibrarySync;
    return ReplicaRequests.of({
      SyncStatus: () => sync.status,
      RemoveReplica: () => sync.removeReplica,
      SyncProgress: () => sync.progress,
      StopSync: ({ syncId }) => sync.stopSync(syncId),
    });
  }),
);

/** Sends each Web API request to the window through the `requests` port, where `requestUrl` sends it with no CORS preflight. */
export const layerWebApiRequestPort = layerRequestPortHttpClient({
  concurrency: MAX_CONCURRENT_REQUESTS,
});

export interface WebRootOptions {
  readonly budgetBytes?: number;
  readonly httpClient?: Layer.Layer<HttpClient.HttpClient>;
  readonly queryJobs: QueryJobRunner;
}

type WebApiInit = Schema.Decoder<{
  readonly config: WebApiReadsConfig;
  readonly logs: MessagePort;
  readonly requests?: MessagePort;
  readonly budgetBytes?: number;
  readonly objectsPerRequest?: number;
}>;

export interface WebApiRoot<S extends WebApiInit> {
  readonly init: S;
  readonly driver: (
    init: S["Type"],
    budgetBytes: number,
  ) => Effect.Effect<ReplicaDriver, DbUnavailable>;
  readonly itemSearch: (
    init: S["Type"],
  ) => Layer.Layer<ItemSearch, never, Connection>;
}

export function serveWebApiReads<S extends WebApiInit>(
  scope: WorkerScope,
  root: WebApiRoot<S>,
  {
    budgetBytes: fallbackBudget = workerMemoryBudgetBytes(),
    httpClient = FetchHttpClient.layer,
    queryJobs,
  }: WebRootOptions,
): void {
  const handlers = Layer.unwrap(
    RpcWorker.initialMessage(root.init).pipe(
      cannotFail(
        "The host sends the initial message that this Worker's schema decodes, in the same build",
      ),
      Effect.map((init) => {
        const budgetBytes = init.budgetBytes ?? fallbackBudget;
        const level = Ref.makeUnsafe(init.config.logLevel);
        const source = layerWebApiSource({
          driver: root.driver(init, budgetBytes),
          budgetBytes,
          objectsPerRequest: init.objectsPerRequest,
          initial: init.config,
        }).pipe(
          Layer.provide(httpClient),
          Layer.provide(Layer.succeed(RequestPort, init.requests)),
        );
        return Layer.mergeAll(
          handlersLayer({
            budgetBytes,
            snapshotRevision: sha256Hex,
            applyLogLevel: (next) => Ref.set(level, next),
            queryJobs,
            itemSearch: root.itemSearch(init),
          }),
          layerReplicaRequests,
        ).pipe(
          Layer.provide(source),
          Layer.provide(Logger.layer([makePortLogger(init.logs, level)])),
          Layer.provide(layerLibraryLogPort),
          Layer.provide(layerAbsentFileSystem),
        );
      }),
    ),
  );
  launchWorker(
    scope,
    RpcServer.layer(ZoteroReadsWeb).pipe(Layer.provide(handlers)),
  );
}
