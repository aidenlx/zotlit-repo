import { Effect, FileSystem, Layer, Scope, Exit } from "effect";

import { effectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { buildRuntime } from "@zotlit/plugin-kernel/effect-layer.ts";

import { ExcerptQueueProbe, layerExcerptImage } from "#desktop/excerpt-image/layer.ts";
import type { ExcerptPdfQueue } from "#core/excerpt-image/pdf-queue.ts";
import { ExcerptImageService } from "#obsidian/excerpt-image/service.ts";
import type { ExcerptDeps } from "#desktop/excerpt-image/layer.ts";
import type { ExcerptRequest, ExcerptImageOperation } from "#obsidian/excerpt-image/service.ts";
import type { ExcerptOutcomeScope } from "#obsidian/excerpt-image/outcome-scope.ts";
import { layerReaderRefusingLoads } from "#__fixtures__/pdf-engine.ts";
import type { ReaderConnection } from "#obsidian/reader-connection/service.ts";

export class ExcerptImageFixture implements AsyncDisposable {
  readonly #stack = new AsyncDisposableStack();
  readonly #runtime;
  readonly #bridge;
  #service?: ExcerptImageService["Service"];
  #closing?: Promise<void>;
  #queue?: ExcerptPdfQueue;
  readonly ready;

  constructor(
    deps: ExcerptDeps = {},
    fs = Layer.succeed(FileSystem.FileSystem, FileSystem.makeNoop({})),
    engine: Layer.Layer<ReaderConnection> = layerReaderRefusingLoads,
  ) {
    const probe = Layer.succeed(ExcerptQueueProbe, { made: (queue) => { this.#queue = queue; } });
    this.#runtime = buildRuntime(layerExcerptImage(deps).pipe(Layer.provide([fs, engine, probe])), this.#stack);
    this.#bridge = this.#runtime.context().then(() => {
      this.#service = this.#runtime.runSync(ExcerptImageService);
      return effectBridge(this.#runtime);
    });
    this.ready = this.#bridge.then(() => {});
  }

  get tagged() {
    return this.#service ?? this.#runtime.runSync(ExcerptImageService);
  }
  get rendererDiagnostics() { return this.#service?.rendererDiagnostics; }
  get queueDiagnostics() { return this.tagged.queueDiagnostics; }
  async queueIdle() {
    await this.ready;
    return (await this.#bridge).runPromise(this.#queue!.idle);
  }
  async resolve(request: ExcerptRequest, signal?: AbortSignal) {
    const snapshot = structuredClone(request);
    await this.ready;
    return (await this.#bridge).runPromise(this.tagged.resolve(snapshot), { signal });
  }
  async stored(request: ExcerptRequest) {
    await this.ready;
    return (await this.#bridge).runPromise(this.tagged.stored(request));
  }
  async clear() {
    await this.ready;
    return (await this.#bridge).runPromise(this.tagged.clear);
  }
  operation(options: { outcomes?: ExcerptOutcomeScope } = {}) {
    const scope = Scope.makeUnsafe();
    const held = this.ready.then(async () => (await this.#bridge).runPromise(
      this.tagged.operation(options).pipe(Effect.provideService(Scope.Scope, scope)),
    ));
    let closed = false;
    return {
      resolve: async (request: ExcerptRequest, signal?: AbortSignal) => {
        if (closed) throw new Error("Excerpt operation ended");
        const operation: ExcerptImageOperation = await held;
        return (await this.#bridge).runPromise(operation.resolve(request), { signal });
      },
      [Symbol.asyncDispose]: async () => {
        if (closed) return;
        closed = true;
        await held;
        await this.#runtime.runPromise(Scope.close(scope, Exit.void));
      },
    };
  }
  [Symbol.asyncDispose]() {
    return this.#closing ??= this.ready.then(() => this.#stack.disposeAsync());
  }
}

export function effectImageResolver(source: Partial<Pick<ExcerptImageFixture, "resolve" | "operation">>) {
  return {
    resolve: (request: ExcerptRequest) => Effect.tryPromise((signal) => source.resolve!(request, signal)),
    operation: (options?: { outcomes?: ExcerptOutcomeScope }) => Effect.acquireDisposable(Effect.sync(() => source.operation!(options))).pipe(Effect.map((operation) => ({
      resolve: (request: ExcerptRequest) => Effect.tryPromise((signal) => operation.resolve(request, signal)),
    }))),
  } satisfies Pick<ExcerptImageService["Service"], "resolve" | "operation">;
}
