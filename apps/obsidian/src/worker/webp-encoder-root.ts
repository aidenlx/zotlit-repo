import * as BrowserWorkerRunner from "@effect/platform-browser/BrowserWorkerRunner";
import { Effect, Layer } from "effect";
import { RpcServer } from "effect/rpc";

import { encodeLossless } from "@zotlit/jsquash-webp/encoder";

import { WebpRpc } from "./webp-rpc.ts";

const handlers = WebpRpc.toLayer({
  Encode: ({ wasm, width, height, rgba }) =>
    Effect.tryPromise({
      try: () =>
        encodeLossless(wasm, {
          width,
          height,
          data: new Uint8ClampedArray(
            rgba.buffer,
            rgba.byteOffset,
            rgba.byteLength,
          ),
        }),
      catch: () => null,
    }).pipe(
      Effect.orElseSucceed(() => null),
      Effect.map((bytes) => (bytes ? Uint8Array.from(bytes) : null)),
    ),
});
RpcServer.layer(WebpRpc, { disableTracing: true }).pipe(
  Layer.provide(handlers),
  Layer.provide(
    RpcServer.layerProtocolWorkerRunner.pipe(
      Layer.provide(BrowserWorkerRunner.layer),
    ),
  ),
  Layer.launch,
  Effect.runFork,
);
