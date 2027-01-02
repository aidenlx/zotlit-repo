import * as BrowserWorker from "@effect/platform-browser/BrowserWorker";
import { Effect, Layer } from "effect";
import { RpcClient } from "effect/rpc";

import { ExcerptImageError } from "@zotlit/annotations/core/excerpt-image/error.ts";
import { WEBP_FORMAT } from "@zotlit/annotations/core/excerpt-image/format.ts";
import { usableExcerptWebp } from "@zotlit/annotations/core/excerpt-image/webp.ts";
import type { RequiredPackPorts } from "@zotlit/plugin-services/obsidian/managed-binary/pack-platform.ts";
import { requiredEntry } from "@zotlit/plugin-services/obsidian/managed-binary/required-entry.ts";
import type { PackScript } from "@zotlit/resource-pack/script.ts";

import { WebpRpc } from "#worker/webp-rpc.ts";

const failed = (cause: unknown) =>
  ExcerptImageError.make({ message: "Lossless WebP encoding failed", cause });

const scriptUrl = (source: BlobPart) =>
  Effect.acquireRelease(
    Effect.try({
      try: () =>
        URL.createObjectURL(new Blob([source], { type: "text/javascript" })),
      catch: failed,
    }),
    (url) => Effect.sync(() => URL.revokeObjectURL(url)),
  );

export const encodeWebpPixels = Effect.fn("ExcerptImage.encodeWebpPixels")(
  function* (
    required: RequiredPackPorts,
    script: PackScript,
    image: ImageData,
  ) {
    if (image.data[3] === 0)
      return yield* ExcerptImageError.make({
        message: "Excerpt lost its pixels",
      });
    const source = yield* requiredEntry(required, {
      source: script,
      label: "WebP encoder",
    });
    const wasm = yield* requiredEntry(required, {
      source: "webp-encoder-wasm",
      label: "WebP encoder WASM",
    });
    const url = yield* scriptUrl(source.bytes);
    const workers = new Set<Worker>();
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        for (const worker of workers) worker.terminate();
      }),
    );
    const protocol = yield* Layer.build(
      RpcClient.layerProtocolWorker({ size: 1, concurrency: 1 }).pipe(
        Layer.provide(
          BrowserWorker.layer(() => {
            const worker = new Worker(url, { name: "ZotLit WebP" });
            workers.add(worker);
            return worker;
          }),
        ),
      ),
    ).pipe(Effect.mapError((cause) => failed(cause)));
    const client = yield* RpcClient.make(WebpRpc, {
      disableTracing: true,
    }).pipe(Effect.provideContext(protocol));
    const { width, height, data } = image;
    const bytes = yield* client
      .Encode({
        width,
        height,
        rgba: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
        wasm: wasm.bytes,
      })
      .pipe(Effect.mapError((cause) => failed(cause)));
    if (!bytes || !usableExcerptWebp(bytes, { width, height }))
      return yield* failed("Invalid lossless WebP crop");
    return { bytes, format: WEBP_FORMAT };
  },
  Effect.scoped,
);
