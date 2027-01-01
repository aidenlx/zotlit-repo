import { Effect, Layer } from "effect";
import type { EventRef } from "obsidian";

import { effectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { buildRuntime } from "@zotlit/plugin-kernel/effect-layer.ts";
import { QueryClients } from "@zotlit/plugin-services/core/query-client/service.ts";

import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import { layerReaderRefusingLoads } from "#__fixtures__/pdf-engine.ts";
import type { ReaderConnection } from "#obsidian/reader-connection/service.ts";
import { ExcerptDisplays, layerExcerptDisplays } from "#obsidian/excerpt-image/display.ts";
import { excerptKey } from "#obsidian/excerpt-image/key.ts";
import type { ExcerptRequest } from "#obsidian/excerpt-image/contract.ts";
import { ExcerptImageService } from "#obsidian/excerpt-image/service.ts";
import type { AvailableExcerpt, ExcerptOutcome } from "#obsidian/excerpt-image/service.ts";

type Plugins = ObsidianApp["Service"]["plugins"];

export const layerDisplayReaderHost = (
  reader: Layer.Layer<ReaderConnection> = layerReaderRefusingLoads,
  enablePluginAndSave: Plugins["enablePluginAndSave"] = async () => false,
) => {
  const plugins = stubService<Plugins>("Plugins", {
    manifests: {},
    on: () => stubService<EventRef>("EventRef", {}),
    offref: () => {},
    enablePluginAndSave,
  });
  return Layer.merge(reader, Layer.succeed(ObsidianApp, stubService<ObsidianApp["Service"]>("App", { plugins })));
};

export class ExcerptDisplayFixture implements AsyncDisposable {
  readonly #stack = new AsyncDisposableStack();
  readonly #bridge;
  readonly service;
  readonly ready = Promise.resolve();

  constructor(deps: {
    queries: Pick<QueryClients["Service"], "client" | "invalidate" | "peek" | "read" | "watch">;
    resolve: (request: ExcerptRequest, signal?: AbortSignal) => Promise<ExcerptOutcome>;
    stored: (request: ExcerptRequest) => Promise<AvailableExcerpt | null>;
    reader?: Layer.Layer<ReaderConnection>;
    enablePluginAndSave?: Plugins["enablePluginAndSave"];
  }) {
    const images = Layer.mock(ExcerptImageService, {
      rendererDiagnostics: undefined,
      queueDiagnostics: { admitted: 0, rendering: 0, queued: 0, checking: 0, awaiting: 0 },
      resolve: (request) => Effect.promise((signal) => deps.resolve(request, signal)),
      stored: (request) => Effect.promise(() => deps.stored(request)),
      key: excerptKey,
    });
    const runtime = buildRuntime(layerExcerptDisplays.pipe(Layer.provide(Layer.mergeAll(
      Layer.mock(QueryClients, deps.queries),
      images.pipe(Layer.provideMerge(layerDisplayReaderHost(deps.reader, deps.enablePluginAndSave))),
    ))), this.#stack);
    this.#bridge = effectBridge(runtime);
    this.service = runtime.runSync(ExcerptDisplays);
  }
  open() { return this.#bridge.runSync(this.service.open); }
  clear() { this.#bridge.runAndForget(this.service.clear); }
  refresh() { this.#bridge.runAndForget(this.service.refresh); }
  revalidate(request: ExcerptRequest) { this.#bridge.runAndForget(this.service.revalidate(request)); }
  revalidated(request: ExcerptRequest): Promise<void> {
    return this.#bridge.runPromise(Effect.andThen(this.service.revalidate(request), this.service.settled));
  }
  settled(): Promise<void> { return this.#bridge.runPromise(this.service.settled); }
  [Symbol.asyncDispose]() { return this.#stack.disposeAsync(); }
}
