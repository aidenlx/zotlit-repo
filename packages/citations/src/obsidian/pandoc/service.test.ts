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
import type { PackDevicePorts } from "@zotlit/plugin-services/obsidian/managed-binary/__fixtures__.ts";
import type { PackBinary } from "@zotlit/plugin-services/obsidian/managed-binary/pack-binary.ts";

import type { PreparedDocument } from "./engine.ts";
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

const CORE_BINARY: PackBinary<Disposable> = {
  pack: "core",
  id: "core-entry",
  label: "Core entry",
  logCategory: ["managed-binary", "core-entry"],
  createEngine: () => Promise.resolve({ [Symbol.dispose]: () => undefined }),
};

/** A Resource Pack from before the Pandoc pack: it still holds the Pandoc engine beside a core entry. */
const olderResourcePack = Effect.fnUntraced(function* () {
  const entries = {
    [PANDOC_ENGINE.id]: NOT_WASM,
    [CORE_BINARY.id]: NOT_WASM,
  };
  const file = yield* Effect.promise(() => packFile(entries));
  const pins = yield* Effect.promise(() => acceptedPins(entries));
  return { core: packDevice(file, "1.0.0", pins), pins };
});

function counted(device: PackDevicePorts) {
  const opened: string[] = [];
  return {
    opened,
    device: {
      ...device,
      open: (url: string) => {
        opened.push(url);
        return device.open(url);
      },
    },
  };
}

const fakeDocument: PreparedDocument = {
  citedIds: [],
  withCitedIds: () => fakeDocument,
};

describe("Pandoc Engine", () => {
  it.effect(
    "formats a reference with the binary of the pack",
    () =>
      Effect.gen(function* () {
        const file = yield* Effect.promise(() => readFile(WASM_PATH));
        const deviceResult = yield* device(new Uint8Array(file));
        const service = yield* packBinary(PANDOC_ENGINE, {
          pandoc: deviceResult,
        });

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
        const service = yield* packBinary(PANDOC_ENGINE, {
          pandoc: deviceResult,
        });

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

  it.effect(
    "starts and states where it stands with no read of a pack file",
    () =>
      Effect.gen(function* () {
        const { core: older, pins } = yield* olderResourcePack();
        const core = counted(older);
        const pandoc = counted(packDevice(null, "1.0.0", pins));
        const service = yield* packBinary(PANDOC_ENGINE, {
          core: core.device,
          pandoc: pandoc.device,
        });

        const current = yield* service.current;
        expect({ pack: service.pack, current }).toEqual({
          pack: "pandoc",
          current: { kind: "pack-absent" },
        });
        expect([...core.opened, ...pandoc.opened]).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "reads the engine only from the Pandoc pack, where the Resource Pack of an update still holds one",
    () =>
      Effect.gen(function* () {
        const { core, pins } = yield* olderResourcePack();
        const devices = {
          core,
          pandoc: packDevice(null, "1.0.0", pins),
        };
        const pandoc = yield* packBinary(PANDOC_ENGINE, devices);
        const coreEntry = yield* packBinary(CORE_BINARY, devices);

        const borrowed = yield* Effect.flip(pandoc.getEngine);
        expect({
          pandoc: { pack: pandoc.pack, status: yield* pandoc.check },
          borrow: borrowed.status,
          core: yield* coreEntry.check,
        }).toEqual({
          pandoc: { pack: "pandoc", status: { kind: "pack-absent" } },
          borrow: { kind: "pack-absent" },
          core: { kind: "ready", version: "1.0.0" },
        });
      }).pipe(Effect.scoped),
  );
});
