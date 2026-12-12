import type { Scope } from "effect";
import { Context, Effect, Layer, Schema } from "effect";
import type { RpcClient, RpcClientError } from "effect/rpc";

import type {
  StartWebWorkerOptions,
  WebWorkerEngine,
  WebWorkerPack,
  WebWorkerWasm,
} from "@zotlit/zotero-reads/client/web-worker.ts";
import type { ZoteroReadsWeb } from "@zotlit/zotero-reads/contract/web-worker-rpc.ts";

export class WebWorkerCodeUnreadable extends Schema.TaggedError<
  WebWorkerCodeUnreadable,
  { readonly brand: unique symbol }
>()("WebWorkerCodeUnreadable", {
  cause: Schema.optionalKey(Schema.UndefinedOr(Schema.Defect())),
}) {
  override get message(): string {
    return "The code of the online library Worker in main.js does not load";
  }
}

export class ZoteroReadsWebWorker extends Context.Service<
  ZoteroReadsWebWorker,
  {
    readWasm(pack: WebWorkerPack): Effect.Effect<WebWorkerWasm>;
    start(
      engine: WebWorkerEngine,
      options: StartWebWorkerOptions,
    ): Effect.Effect<
      RpcClient.FromGroup<typeof ZoteroReadsWeb, RpcClientError.RpcClientError>,
      WebWorkerCodeUnreadable,
      Scope.Scope
    >;
  }
>()("zotlit/zotero-reads/ZoteroReadsWebWorker") {}

const loadWebWorker = () =>
  Promise.all([
    import("@zotlit/zotero-reads/client/web-worker.ts"),
    import("@zotlit/plugin-kernel/worker/embedded-text.ts"),
    import("virtual:zotero-reads-web-worker"),
    import("virtual:floor-piece"),
  ]).then(async ([{ startWebWorker }, { inflateEmbedded }, source, floor]) => ({
    startWebWorker,
    code: {
      source: await inflateEmbedded(source.default()),
      floor: await inflateEmbedded(floor.default()),
    },
  }));

export const layerZoteroReadsWebWorker = Layer.succeed(
  ZoteroReadsWebWorker,
  ZoteroReadsWebWorker.of({
    readWasm: Effect.fn("ZoteroReadsWebWorker.readWasm")(function* (pack) {
      const { readWebWorkerWasm } = yield* Effect.promise(
        () => import("@zotlit/zotero-reads/client/web-worker.ts"),
      );
      return yield* readWebWorkerWasm(pack);
    }),
    start: Effect.fn("ZoteroReadsWebWorker.start")(function* (engine, options) {
      const { startWebWorker, code } = yield* Effect.tryPromise({
        try: () => loadWebWorker(),
        catch: (cause) => WebWorkerCodeUnreadable.make({ cause }),
      });
      return yield* startWebWorker({ code, ...engine }, options);
    }),
  }),
);
