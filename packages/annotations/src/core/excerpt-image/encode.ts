import { Effect } from "effect";

import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";

import { ExcerptImageError } from "./error.ts";
import { detectExcerptImageFormat, PNG_FORMAT, WEBP_FORMAT } from "./format.ts";
import { usableExcerptWebp } from "./webp.ts";

const logged = withLogCategory("excerpt-image");

export const encodeExcerptImage = Effect.fn("ExcerptImage.encode")(function* (
  canvas: HTMLCanvasElement,
) {
  const arrayBuffer = yield* Effect.tryPromise({
    try: () =>
      new Promise<Blob>((resolve, reject) =>
        canvas.toBlob(
          (encoded) =>
            encoded
              ? resolve(encoded)
              : reject(new Error("Excerpt encoding failed")),
          "image/webp",
          1,
        ),
      ),
    catch: (cause) =>
      ExcerptImageError.make({ message: "Excerpt encoding failed", cause }),
  }).pipe(
    Effect.flatMap((blob) =>
      Effect.tryPromise({
        try: () => blob.arrayBuffer(),
        catch: (cause) =>
          ExcerptImageError.make({
            message: "Excerpt bytes unreadable",
            cause,
          }),
      }),
    ),
  );
  const bytes = new Uint8Array(arrayBuffer);
  if (usableExcerptWebp(bytes, { width: canvas.width, height: canvas.height }))
    return { bytes, format: WEBP_FORMAT };
  if (detectExcerptImageFormat(bytes) === PNG_FORMAT) {
    yield* Effect.logDebug(
      "Canvas has no lossless WebP encoder; the excerpt stays PNG",
    ).pipe(
      Effect.annotateLogs({
        bytes: bytes.byteLength,
        width: canvas.width,
        height: canvas.height,
      }),
    );
    return { bytes, format: PNG_FORMAT };
  }
  return yield* ExcerptImageError.make({
    message: "Canvas produced an unsupported image payload",
  });
}, logged);
