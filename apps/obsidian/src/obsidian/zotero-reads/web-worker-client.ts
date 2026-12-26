import type { Scope } from "effect";
import { Context, Effect, Layer, Schema } from "effect";
import type { RpcClient, RpcClientError } from "effect/rpc";
import workerScript from "virtual:zotero-reads-web-worker";

import { ResourcePackPlatform } from "@zotlit/plugin-services/obsidian/managed-binary/pack-platform.ts";
import type { RequiredPackDamaged } from "@zotlit/plugin-services/obsidian/managed-binary/required-entry.ts";
import { requiredEntry } from "@zotlit/plugin-services/obsidian/managed-binary/required-entry.ts";
import { acceptedTokenizerVersion } from "@zotlit/resource-pack/pins.ts";
import type { StartWebWorkerOptions } from "@zotlit/zotero-reads/client/web-worker.ts";
import type { ZoteroReadsWeb } from "@zotlit/zotero-reads/contract/web-worker-rpc.ts";
import { SQLITE_ENGINE_ENTRY } from "@zotlit/zotero-reads/contract/web-worker.ts";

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
    start(
      options: StartWebWorkerOptions,
    ): Effect.Effect<
      RpcClient.FromGroup<typeof ZoteroReadsWeb, RpcClientError.RpcClientError>,
      WebWorkerCodeUnreadable | RequiredPackDamaged,
      Scope.Scope
    >;
  }
>()("zotlit/zotero-reads/ZoteroReadsWebWorker") {}

const loadWebWorker = () =>
  Promise.all([
    import("@zotlit/zotero-reads/client/web-worker.ts"),
    import("@zotlit/plugin-kernel/worker/embedded-text.ts"),
    import("virtual:floor-piece"),
  ]).then(async ([{ startWebWorker }, { inflateEmbedded }, floor]) => ({
    startWebWorker,
    floor: await inflateEmbedded(floor.default()),
  }));

export const layerZoteroReadsWebWorker = Layer.effect(
  ZoteroReadsWebWorker,
  Effect.gen(function* () {
    const { required } = yield* ResourcePackPlatform;
    const engine = requiredEntry(required, {
      source: SQLITE_ENGINE_ENTRY,
      label: "SQLite Engine",
      logCategory: ["zotero-reads"],
    });
    const script = requiredEntry(required, {
      source: workerScript,
      label: "online library worker",
      logCategory: ["zotero-reads"],
    });
    return ZoteroReadsWebWorker.of({
      start: Effect.fn("ZoteroReadsWebWorker.start")(function* (options) {
        const { bytes: wasm } = yield* engine;
        const { startWebWorker, floor } = yield* Effect.tryPromise({
          try: () => loadWebWorker(),
          catch: (cause) => WebWorkerCodeUnreadable.make({ cause }),
        });
        const { bytes: source } = yield* script;
        return yield* startWebWorker(
          {
            code: { source, floor },
            wasm,
            tokenizerVersion: acceptedTokenizerVersion(
              required.pin(SQLITE_ENGINE_ENTRY)!,
            ),
          },
          options,
        );
      }),
    });
  }),
);
