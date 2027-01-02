import type { Scope } from "effect";
import { Context, Effect, FiberSet, Layer } from "effect";

export interface ServerRequest {
  /** Zotero reads a header name without its case. */
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly data: unknown;
}

export interface ServerAnswer {
  readonly status: number;
  readonly json?: string;
}

export class ZoteroServer extends Context.Service<
  ZoteroServer,
  {
    /**
     * Answers `POST` with JSON on the local HTTP server of Zotero, which
     * refuses the requests of web pages itself.
     */
    readonly post: (
      path: string,
      answer: (request: ServerRequest) => Effect.Effect<ServerAnswer>,
    ) => Effect.Effect<void, never, Scope.Scope>;
  }
>()("zotlit/zotero/ZoteroServer") {}

export const layerZoteroServer = Layer.succeed(ZoteroServer, {
  post: Effect.fnUntraced(function* (
    path: string,
    answer: (request: ServerRequest) => Effect.Effect<ServerAnswer>,
  ) {
    const run = yield* FiberSet.makeRuntimePromise();
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        Zotero.Server.Endpoints[path] = class {
          readonly supportedMethods = ["POST"];
          readonly supportedDataTypes = ["application/json"];
          async init(
            request: ServerRequest,
          ): Promise<number | [number, string, string]> {
            const { status, json } = await run(answer(request));
            return json === undefined
              ? status
              : [status, "application/json", json];
          }
        };
      }),
      () =>
        Effect.sync(() => {
          delete Zotero.Server.Endpoints[path];
        }),
    );
  }),
});
