import { expect, it } from "@effect/vitest";
import { Effect, Exit } from "effect";

import { encodeExcerptImage } from "./encode.ts";

import { fakeCanvas } from "#__fixtures__/excerpt-image/canvas.ts";
import { redPng } from "#__fixtures__/excerpt-image/png.ts";
import { chromiumLosslessWebp } from "#__fixtures__/excerpt-image/webp.ts";

const encode = (bytes: Uint8Array, width = 8) =>
  encodeExcerptImage(
    fakeCanvas({
      width,
      height: 8,
      getContext: () => ({}),
      toBlob: (done) => done(new Blob([Uint8Array.from(bytes)])),
    }),
  );

it.effect(
  "accepts the lossless Chromium crop and rejects a PNG fallback or the wrong size",
  () =>
    Effect.gen(function* () {
      const image = yield* encode(chromiumLosslessWebp);
      const png = yield* Effect.exit(encode(redPng));
      const wrong = yield* Effect.exit(encode(chromiumLosslessWebp, 7));
      expect(image.bytes).toEqual(chromiumLosslessWebp);
      expect(Exit.isFailure(png)).toBe(true);
      expect(Exit.isFailure(wrong)).toBe(true);
    }),
);
