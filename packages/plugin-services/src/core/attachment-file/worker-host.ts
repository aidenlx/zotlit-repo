import type {
  AttachmentStore,
  Invalidation,
} from "#worker/attachment-file/store.ts";
import * as BrowserWorker from "@effect/platform-browser/BrowserWorker";
import { Effect, Layer, Option, Schema, Scope } from "effect";
import type { RpcClientError } from "effect/rpc";
import { RpcClient, RpcWorker } from "effect/rpc";

import { cannotFail } from "@zotlit/shared/cannot-fail";

import { storeFailed } from "#worker/attachment-file/file-store.ts";
import {
  AttachmentStoreInit,
  AttachmentStoreRpc,
  FileIdentitySchema,
  invalidationChannel,
} from "#worker/attachment-file/rpc.ts";
import { presenceOf, StoreFailed } from "#worker/attachment-file/store.ts";
import {
  InvalidCheck,
  reportCheck,
} from "#worker/attachment-file/verification.ts";

export type AttachmentStoreClient = RpcClient.FromGroup<
  typeof AttachmentStoreRpc,
  RpcClientError.RpcClientError
>;

export const ATTACHMENT_STORE_WORKER = "zotlit-attachment-store";

const CALLS_IN_FLIGHT = 1024;

const failed = (error: StoreFailed | RpcClientError.RpcClientError) =>
  error._tag === "StoreFailed"
    ? error
    : StoreFailed.make({
        message: `The attachment store Worker failed: ${error.message}`,
      });

export function storeOverClient(
  client: Effect.Effect<AttachmentStoreClient, StoreFailed>,
): AttachmentStore["Service"] {
  const call = <A>(
    run: (
      rpc: AttachmentStoreClient,
    ) => Effect.Effect<A, StoreFailed | RpcClientError.RpcClientError>,
  ) =>
    Effect.flatMap(client, (rpc) => run(rpc)).pipe(
      Effect.mapError((error) => failed(error)),
    );
  return {
    invalidations: new Set(),
    invalidate: Effect.fn("AttachmentStore.invalidate")((file, check) =>
      call((rpc) => rpc.Invalidate({ file, check })),
    ),
    find: Effect.fn("AttachmentStore.find")(function* (attachmentKey: string) {
      const found = yield* call((rpc) => rpc.Find({ attachmentKey }));
      return Option.fromNullishOr(found);
    }),
    open: Effect.fn("AttachmentStore.open")(function* (file, owner) {
      const ranges = yield* call((rpc) => rpc.Open({ file, owner }));
      return presenceOf(ranges);
    }),
    read: Effect.fn("AttachmentStore.read")(function* (
      file,
      offset: number,
      length: number,
    ) {
      const bytes = yield* call((rpc) => rpc.Read({ file, offset, length }));
      return Option.fromNullishOr(bytes);
    }),
    write: Effect.fn("AttachmentStore.write")(function* (
      file,
      offset: number,
      bytes: Uint8Array,
    ) {
      yield* call((rpc) => rpc.Write({ file, offset, bytes }));
    }),
    close: Effect.fn("AttachmentStore.close")(function* (file) {
      yield* call((rpc) => rpc.Close({ file }));
    }),
    drop: Effect.fn("AttachmentStore.drop")(function* (file, reason) {
      yield* call((rpc) => rpc.Drop({ file, corrupt: reason === "corrupt" }));
    }),
    evict: Effect.fn("AttachmentStore.evict")(function* (goal, guard) {
      return yield* call((rpc) => rpc.Evict({ goal, open: guard.open }));
    }),
    setKept: Effect.fn("AttachmentStore.setKept")((indexedKey, kept) =>
      call((rpc) => rpc.SetKept({ indexedKey, kept })),
    ),
    keptItems: call((rpc) => rpc.KeptItems()).pipe(
      Effect.withSpan("AttachmentStore.keptItems"),
    ),
    usage: call((rpc) => rpc.Usage()).pipe(
      Effect.withSpan("AttachmentStore.usage"),
    ),
    holdings: call((rpc) => rpc.Holdings()).pipe(
      Effect.withSpan("AttachmentStore.holdings"),
    ),
    begin: Effect.fn("AttachmentStore.begin")(function* (file, owner) {
      return yield* call((rpc) => rpc.Begin({ file, owner }));
    }),
    stage: Effect.fn("AttachmentStore.stage")(function* (
      part,
      offset: number,
      bytes: Uint8Array,
    ) {
      yield* call((rpc) => rpc.Stage({ part, offset, bytes }));
    }),
    commit: Effect.fn("AttachmentStore.commit")(function* (part) {
      yield* call((rpc) => rpc.Commit({ part }));
    }),
    discard: Effect.fn("AttachmentStore.discard")(function* (part) {
      yield* call((rpc) => rpc.Discard({ part }));
    }),
  };
}

const spawnClient = Effect.fnUntraced(function* (
  source: BlobPart,
  folder: readonly string[],
) {
  const url = yield* Effect.acquireRelease(
    Effect.sync(() =>
      URL.createObjectURL(new Blob([source], { type: "text/javascript" })),
    ),
    (url) => Effect.sync(() => URL.revokeObjectURL(url)),
  );
  const workers = new Set<Worker>();
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      for (const worker of workers) worker.terminate();
    }),
  );
  const protocol = yield* Layer.build(
    RpcClient.layerProtocolWorker({
      size: 1,
      concurrency: CALLS_IN_FLIGHT,
    }).pipe(
      Layer.provide(
        BrowserWorker.layer(() => {
          const worker = new Worker(url, { name: ATTACHMENT_STORE_WORKER });
          workers.add(worker);
          return worker;
        }),
      ),
      Layer.provide(
        RpcWorker.layerInitialMessage(
          AttachmentStoreInit,
          Effect.succeed({ folder }),
        ),
      ),
    ),
  ).pipe(
    cannotFail(
      "The Worker pool spawns its Worker in the background, so a spawn failure reaches the requests and not this build",
    ),
  );
  return yield* RpcClient.make(AttachmentStoreRpc, {
    disableTracing: true,
  }).pipe(Effect.provideContext(protocol));
});

/**
 * The AttachmentStore served by a Worker made from the code that `source`
 * gives, over the store folder at `folder`. The code is read and the Worker
 * starts on the first call; the Worker ends with the scope.
 */
export const connectAttachmentStore = Effect.fnUntraced(function* (
  source: Effect.Effect<BlobPart, StoreFailed>,
  folder: readonly string[],
) {
  const scope = yield* Effect.scope;
  const client = yield* Effect.cached(
    Effect.flatMap(source, (code) => spawnClient(code, folder)).pipe(
      Effect.provideService(Scope.Scope, scope),
    ),
  );
  const store = storeOverClient(client);
  const opened = yield* Effect.acquireRelease(
    Effect.try({
      try: () => invalidationChannel(`zotlit:${folder.join("/")}`),
      catch: storeFailed,
    }),
    (channel) => Effect.sync(() => channel.close()),
  ).pipe(Effect.option);
  if (Option.isNone(opened)) return store;
  const channel = opened.value;
  const broadcast: Invalidation = ({ md5, size }, check) =>
    channel.postMessage({ md5, size, check });
  store.invalidations.add(broadcast);
  const isFile = Schema.is(
    Schema.Struct({ ...FileIdentitySchema.fields, check: InvalidCheck }),
  );
  channel.onmessage = ({ data }: MessageEvent<unknown>) => {
    if (!isFile(data)) return;
    const listeners = new Set(store.invalidations);
    listeners.delete(broadcast);
    reportCheck(listeners, data, data.check);
  };
  return store;
});
