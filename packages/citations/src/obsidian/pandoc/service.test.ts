import { it } from "@effect/vitest";
import { Effect } from "effect";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { describe, expect } from "vitest";

import {
  acceptedPins,
  packBinary,
  packDevice,
  packFile,
} from "@zotlit/plugin-services/obsidian/managed-binary/__fixtures__.ts";

import { PANDOC_ENGINE } from "./service.ts";

const WASM_PATH = join(
  dirname(createRequire(import.meta.url).resolve("pandoc-wasm")),
  "pandoc.wasm",
);

const NOT_WASM = new Uint8Array(new TextEncoder().encode("not wasm"));

const device = Effect.fnUntraced(function* (binary: Uint8Array<ArrayBuffer>) {
  const entries = { [PANDOC_ENGINE.id]: binary };
  const packFileResult = yield* Effect.promise(() => packFile(entries));
  const acceptedPinsResult = yield* Effect.promise(() => acceptedPins(entries));
  return packDevice(packFileResult, "1.2.0", acceptedPinsResult);
});

describe("Pandoc Engine", () => {
  it.effect(
    "formats a reference with the binary of the pack",
    () =>
      Effect.gen(function* () {
        const file = yield* Effect.promise(() => readFile(WASM_PATH));
        const deviceResult = yield* device(new Uint8Array(file));
        const service = yield* packBinary(PANDOC_ENGINE, deviceResult);

        const engine = (yield* service.getEngine)!;
        const entries = yield* Effect.promise(() =>
          engine.renderBibliography({
            items: [
              {
                id: "rivers2020",
                type: "book",
                title: "Rivers of the world",
                author: [{ family: "Lee", given: "Ann" }],
                issued: { "date-parts": [[2020]] },
              },
            ],
          }),
        );

        expect(entries.map(({ id }) => id)).toEqual(["rivers2020"]);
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
