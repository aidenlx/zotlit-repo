import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect, vi } from "vitest";

import {
  acceptedPins,
  packBinary,
  packDevice,
  packFile,
} from "@zotlit/plugin-services/obsidian/managed-binary/__fixtures__/managed-binary.ts";

import { PANDOC_ENGINE } from "./service.ts";

import {
  readPandocBinary,
  spawnPandocInProcess,
} from "#__fixtures__/pandoc/export-engine.ts";

vi.stubGlobal("Worker", function () {
  return spawnPandocInProcess();
});

const NOT_WASM = new Uint8Array(new TextEncoder().encode("not wasm"));

const device = Effect.fnUntraced(function* (binary: Uint8Array<ArrayBuffer>) {
  const entries = {
    [PANDOC_ENGINE.id]: binary,
    "pandoc-export-worker": new Uint8Array(),
  };
  const packFileResult = yield* Effect.promise(() => packFile(entries));
  const acceptedPinsResult = yield* Effect.promise(() => acceptedPins(entries));
  return packDevice(packFileResult, "1.2.0", acceptedPinsResult);
});

describe("Pandoc Engine", () => {
  it.effect(
    "reads a document with the binary of the pack",
    () =>
      Effect.gen(function* () {
        const binary = yield* Effect.promise(() => readPandocBinary());
        const deviceResult = yield* device(binary);
        const service = yield* packBinary(PANDOC_ENGINE, deviceResult);

        const engine = (yield* service.getEngine)!;
        const document = yield* Effect.promise(() =>
          engine.prepareDocument({
            markdown: "Cited [@rivers2020].",
            resolveMap: { citations: {} },
          }),
        );

        expect(document.citedIds).toEqual(["rivers2020"]);
        const current = yield* service.current;
        expect(current).toEqual({
          kind: "ready",
          version: "1.2.0",
        });
      }).pipe(Effect.scoped),
    { timeout: 60_000 },
  );

  it.effect(
    "reads the pack for a status with no start of the engine, and fails the first borrow of a binary that does not start",
    () =>
      Effect.gen(function* () {
        const deviceResult = yield* device(NOT_WASM);
        const service = yield* packBinary(PANDOC_ENGINE, deviceResult);

        const checkResult = yield* service.check;
        expect(checkResult).toEqual({
          kind: "ready",
          version: "1.2.0",
        });
        yield* Effect.flip(service.getEngine);
        const current = yield* service.current;
        expect(current).toMatchObject({ kind: "failed" });
      }).pipe(Effect.scoped),
  );

  it.effect("starts with no read of the pack file", () =>
    Effect.gen(function* () {
      const file = yield* device(NOT_WASM);
      const opened: string[] = [];
      const service = yield* packBinary(PANDOC_ENGINE, {
        ...file,
        open: (path) => {
          opened.push(path);
          return file.open(path);
        },
      });

      const current = yield* service.current;
      expect(current).toBeNull();
      expect(opened).toEqual([]);
    }).pipe(Effect.scoped),
  );
});
