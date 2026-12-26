import type { Scope } from "effect";
import { Context, Effect, Layer, Schema } from "effect";
import type { RpcClient, RpcClientError } from "effect/rpc";
import workerScript from "virtual:zotero-reads-web-worker";

import type { PackEntryRefused } from "@zotlit/plugin-services/obsidian/managed-binary/pack-entry.ts";
import { makePackEntry } from "@zotlit/plugin-services/obsidian/managed-binary/pack-entry.ts";
import { ResourcePackPlatform } from "@zotlit/plugin-services/obsidian/managed-binary/pack-platform.ts";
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
      WebWorkerCodeUnreadable | PackEntryRefused,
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
    const { core } = yield* ResourcePackPlatform;
    const engine = yield* makePackEntry({
      pack: "core",
      source: SQLITE_ENGINE_ENTRY,
      label: "SQLite Engine",
      logCategory: ["zotero-reads"],
    });
    const script = yield* makePackEntry({
      pack: "core",
      source: workerScript,
      label: "online library worker",
      logCategory: ["zotero-reads"],
    });
    return ZoteroReadsWebWorker.of({
      start: Effect.fn("ZoteroReadsWebWorker.start")(function* (options) {
        const { bytes: wasm } = yield* engine.read;
        const { startWebWorker, floor } = yield* Effect.tryPromise({
          try: () => loadWebWorker(),
          catch: (cause) => WebWorkerCodeUnreadable.make({ cause }),
        });
        const { bytes: source } = yield* script.read;
        return yield* startWebWorker(
          {
            code: { source, floor },
            wasm,
            tokenizerVersion: acceptedTokenizerVersion(
              core.pin(SQLITE_ENGINE_ENTRY)!,
            ),
          },
          options,
        );
      }),
    });
  }),
);
