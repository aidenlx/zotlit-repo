import type { WebApiReadsConfig } from "#contract/rpc.ts";
import type {
  ReplicaWorkerInit,
  ZoteroReadsWeb,
} from "#contract/web-worker-rpc.ts";
import * as BrowserWorker from "@effect/platform-browser/BrowserWorker";
import type { Scope } from "effect";
import { Effect, Layer } from "effect";
import type { RpcClientError } from "effect/rpc";
import { RpcClient, RpcWorker } from "effect/rpc";

import { layerHostLogPort } from "@zotlit/plugin-kernel/worker/effect-log-port.ts";
import type { HttpPortSend } from "@zotlit/plugin-kernel/worker/http-port.ts";
import { layerHostHttpPort } from "@zotlit/plugin-kernel/worker/http-port.ts";
import type { AcceptedEntry } from "@zotlit/resource-pack/pins.ts";
import { acceptedTokenizerVersion } from "@zotlit/resource-pack/pins.ts";
import type { PackRead } from "@zotlit/resource-pack/reader.ts";
import { refusalStatus } from "@zotlit/resource-pack/status.ts";
import type { PackBinaryRefusal } from "@zotlit/resource-pack/status.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";
import { workerMemoryBudgetBytes } from "@zotlit/shared/worker-memory";
import { MAX_OBJECTS_PER_REQUEST } from "@zotlit/web-library";

import type { ClosingWorkers } from "./worker-host.ts";
import { terminateWhenClosed, watchWorkerClose } from "./worker-host.ts";

import { admitReads } from "#contract/admit-reads.ts";
import {
  ReplicaWorkerInitSchema,
  WebWorkerInitSchema,
  ZoteroReadsWeb as ZoteroReadsWebGroup,
} from "#contract/web-worker-rpc.ts";
import {
  SQLITE_ENGINE_ENTRY,
  FLOOR_PIECE_URL_GLOBAL,
} from "#contract/web-worker.ts";
import {
  REPLICA_WORKER,
  WORKER_REQUEST_CONCURRENCY,
} from "#contract/worker-signal.ts";

export interface WebWorkerPackLocation {
  readonly version: string;
  readonly url: string;
}

export interface WebWorkerPack {
  readonly locate: Effect.Effect<WebWorkerPackLocation | null>;
  accepted(name: string): Effect.Effect<AcceptedEntry>;
  readEntry(
    location: WebWorkerPackLocation,
    name: string,
  ): Effect.Effect<PackRead>;
}

export interface WebWorkerEngine {
  readonly wasm: Uint8Array<ArrayBuffer>;
  readonly tokenizerVersion: number;
}

export type WebWorkerWasm =
  | ({ readonly kind: "ready" } & WebWorkerEngine)
  | PackBinaryRefusal;

export interface WebWorkerCode {
  readonly source: Blob;
  readonly floor: Blob;
}

export function replicaDirectory(vaultId: string): string {
  return `/zotlit/${vaultId}`;
}

export const readWebWorkerWasm = Effect.fn("ZoteroReadsWeb.readWasm")(
  function* (pack: WebWorkerPack): Effect.fn.Return<WebWorkerWasm> {
    const location = yield* pack.locate;
    if (!location) return { kind: "pack-absent" };
    const engine = yield* pack.readEntry(location, SQLITE_ENGINE_ENTRY);
    if (!engine.ok) return refusalStatus(engine.failure);
    const accepted = yield* pack.accepted(SQLITE_ENGINE_ENTRY);
    return {
      kind: "ready",
      wasm: engine.bytes,
      tokenizerVersion: acceptedTokenizerVersion(accepted),
    };
  },
);

export const WEB_WORKER_NAME = "zotlit-zotero-reads-web";

export interface StartWebWorkerOptions {
  readonly config: WebApiReadsConfig;
  readonly budgetBytes?: number;
  readonly storage?: "opfs-sahpool" | "memory";
  readonly spawn?: (url: string) => Worker;
  /** Serves the `requests` port of a Worker root that sends its Web API requests through it. */
  readonly send?: HttpPortSend;
}

export interface StartReplicaWorkerOptions {
  readonly config: WebApiReadsConfig;
  readonly budgetBytes?: number;
  readonly replicaFolder: string;
  readonly searchTokenizer: ReplicaWorkerInit["searchTokenizer"];
  readonly spawn?: (url: string) => Worker;
  /** Serves the `requests` port of a Worker root that sends its Web API requests through it. */
  readonly send?: HttpPortSend;
}

const script = (parts: BlobPart[]) =>
  Effect.acquireRelease(
    Effect.sync(() =>
      URL.createObjectURL(new Blob(parts, { type: "text/javascript" })),
    ),
    (url) => Effect.sync(() => URL.revokeObjectURL(url)),
  );

interface WorkerPorts {
  readonly logs: MessagePort;
  readonly requests?: MessagePort;
}

const connectWebApiWorker = Effect.fnUntraced(function* (
  spawn: () => Worker,
  send: HttpPortSend | undefined,
  initialMessage: (ports: WorkerPorts) => Layer.Layer<RpcWorker.InitialMessage>,
): Effect.fn.Return<
  RpcClient.FromGroup<typeof ZoteroReadsWeb, RpcClientError.RpcClientError>,
  never,
  Scope.Scope
> {
  const workers: ClosingWorkers = new Map();
  yield* Effect.addFinalizer(() => terminateWhenClosed(workers));
  const logs = new MessageChannel();
  const requests = send && new MessageChannel();
  yield* Layer.build(
    Layer.merge(
      layerHostLogPort(logs.port1, {
        malformedMessage: "Ignored a malformed Zotero reads worker log record",
        category: ["zotero-reads"],
      }),
      requests
        ? layerHostHttpPort(requests.port1, send, ["zotero-reads"])
        : Layer.empty,
    ),
  );
  const protocol = yield* Layer.build(
    RpcClient.layerProtocolWorker({
      size: 1,
      concurrency: WORKER_REQUEST_CONCURRENCY,
    }).pipe(
      Layer.provide(
        BrowserWorker.layer(() => watchWorkerClose(workers, spawn())),
      ),
      Layer.provide(
        initialMessage({
          logs: logs.port2,
          ...(requests && { requests: requests.port2 }),
        }),
      ),
    ),
  ).pipe(
    cannotFail(
      "The Worker pool spawns its Worker in the background, so a spawn failure reaches the requests and not this build",
    ),
  );
  return yield* RpcClient.make(ZoteroReadsWebGroup).pipe(
    Effect.provideContext(protocol),
    Effect.map((client) => admitReads(client)),
  );
});

export const startWebWorker = Effect.fnUntraced(function* (
  ready: WebWorkerEngine & { readonly code: WebWorkerCode },
  {
    config,
    budgetBytes = workerMemoryBudgetBytes(),
    storage = "opfs-sahpool",
    spawn = (url) => new Worker(url, { name: WEB_WORKER_NAME }),
    send,
  }: StartWebWorkerOptions,
) {
  const floor = yield* script([ready.code.floor]);
  const url = yield* script([
    `self[${JSON.stringify(FLOOR_PIECE_URL_GLOBAL)}] = ${JSON.stringify(floor)};\n`,
    ready.code.source,
  ]);
  return yield* connectWebApiWorker(
    () => spawn(url),
    send,
    (ports) =>
      RpcWorker.layerInitialMessage(
        WebWorkerInitSchema,
        Effect.succeed({
          wasm: ready.wasm,
          tokenizerVersion: ready.tokenizerVersion,
          storage,
          config,
          budgetBytes,
          ...ports,
        }),
      ),
  );
});

export const startReplicaWorker = Effect.fnUntraced(function* (
  source: BlobPart,
  {
    config,
    budgetBytes = workerMemoryBudgetBytes(),
    replicaFolder,
    searchTokenizer,
    spawn = (url) => new Worker(url, { name: REPLICA_WORKER }),
    send,
  }: StartReplicaWorkerOptions,
) {
  const url = yield* script([source]);
  return yield* connectWebApiWorker(
    () => spawn(url),
    send,
    (ports) =>
      RpcWorker.layerInitialMessage(
        ReplicaWorkerInitSchema,
        Effect.succeed({
          replicaFolder,
          searchTokenizer,
          config,
          budgetBytes,
          objectsPerRequest: MAX_OBJECTS_PER_REQUEST,
          ...ports,
        }),
      ),
  );
});
