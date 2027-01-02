import { expect, it } from "@effect/vitest";
import { Effect, Exit, Fiber } from "effect";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, vi } from "vitest";

import {
  acceptedPins,
  packDevice,
  packFile,
} from "@zotlit/plugin-services/obsidian/managed-binary/__fixtures__/managed-binary.ts";

import { encodeWebpPixels } from "./webp-worker.ts";

import {
  builtModule,
  exported,
  floorOf,
  floorWorker,
} from "#scripts/__fixtures__/floor-worker.ts";
import { scriptRoot } from "#scripts/web-worker.ts";

const wasm = await readFile(
  new URL(
    "./webp_enc_simd.wasm",
    import.meta.resolve("@zotlit/jsquash-webp/package.json"),
  ),
);
const entries = { "webp-encoder-wasm": wasm };
const pins = await acceptedPins(entries);
const pack = await packFile(entries);
const pixels = (alpha = 255): ImageData => ({
  width: 8,
  height: 8,
  colorSpace: "srgb",
  data: new Uint8ClampedArray(256).fill(alpha),
});
afterEach(() => vi.unstubAllGlobals());

it.effect(
  "encodes in a fresh Worker, transfers the pixels and ends the thread",
  () =>
    Effect.gen(function* () {
      const module = yield* Effect.promise(() =>
        builtModule({
          ...scriptRoot("webp-encoder", {
            mode: "production",
            pack: undefined,
            scopes: [resolve(import.meta.dirname, "../worker")],
          }),
          form: "string",
        }),
      );
      const name = "webp-encoder-worker";
      const contents = {
        ...entries,
        [name]: new TextEncoder().encode(exported(module)),
      };
      const packed = yield* Effect.promise(() => packFile(contents));
      const accepted = yield* Effect.promise(() => acceptedPins(contents));
      const floor = floorOf([]);
      vi.stubGlobal("Worker", function (url: string) {
        return floorWorker(url, floor);
      });
      const image = pixels();
      const result = yield* encodeWebpPixels(
        packDevice(packed, undefined, accepted),
        { kind: "pack", entry: { name, ...accepted[name]! } },
        image,
      );
      yield* Effect.promise(() => floor.exited.promise);
      expect(image.data.byteLength).toBe(0);
      expect(new TextDecoder().decode(result.bytes.subarray(12, 16))).toBe(
        "VP8L",
      );
    }),
  30000,
);

const idle = { kind: "inline", text: "" } as const;
it.effect("terminates a pending encoder on cancellation", () =>
  Effect.gen(function* () {
    const started = Promise.withResolvers<void>();
    let stopped = false;
    vi.stubGlobal(
      "Worker",
      class extends EventTarget {
        constructor() {
          super();
          started.resolve();
        }
        terminate() {
          stopped = true;
        }
      },
    );
    const fiber = yield* encodeWebpPixels(
      packDevice(pack, undefined, pins),
      idle,
      pixels(),
    ).pipe(Effect.forkChild);
    yield* Effect.promise(() => started.promise);
    yield* Fiber.interrupt(fiber);
    expect(stopped).toBe(true);
  }),
);

it.effect(
  "refuses a lost canvas or missing codec before it starts a Worker",
  () =>
    Effect.gen(function* () {
      const worker = vi.fn();
      vi.stubGlobal("Worker", worker);
      const lost = yield* Effect.exit(
        encodeWebpPixels(packDevice(pack, undefined, pins), idle, pixels(0)),
      );
      const missing = yield* Effect.exit(
        encodeWebpPixels(packDevice(null, undefined, pins), idle, pixels()),
      );
      expect([
        Exit.isFailure(lost),
        Exit.isFailure(missing),
        worker.mock.calls.length,
      ]).toEqual([true, true, 0]);
    }),
);
