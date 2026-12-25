import type { Scope } from "effect";
import { Effect } from "effect";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { packDevice } from "@zotlit/plugin-services/obsidian/managed-binary/__fixtures__.ts";
import { resourcePackPorts } from "@zotlit/plugin-services/obsidian/managed-binary/pack-platform.ts";
import { bytesRange, readPackEntry } from "@zotlit/resource-pack/reader.ts";
import { sha256Hex } from "@zotlit/resource-pack/sha256.ts";
import { writePack } from "@zotlit/resource-pack/writer.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";
import { fakeRequestUrl } from "@zotlit/web-library/fake-zotero-api";
import { openScenarioApi } from "@zotlit/web-library/fake-zotero-api/scenario";
import type { WebWorkerPack } from "@zotlit/zotero-reads/client/web-worker.ts";

import {
  layerZoteroReadsWebWorker,
  ZoteroReadsWebWorker,
} from "./web-worker-client.ts";

import {
  builtModule,
  exported,
  floorConfig,
  floorOf,
  floorWasm,
  floorWorker,
  ROOTS,
} from "#scripts/__fixtures__/floor-worker.ts";
import {
  PACK_PINS,
  SQLITE_ENGINE_PIN,
} from "#scripts/__fixtures__/pack-pins.ts";

const INLINE_PACK = resourcePackPorts(packDevice(null), {});

const texts = vi.hoisted(() => ({
  worker: { kind: "inline" as const, text: "" },
  floor: "",
}));
vi.mock("virtual:zotero-reads-web-worker", () => ({ default: texts.worker }));
vi.mock("virtual:floor-piece", () => ({ default: () => texts.floor }));

beforeAll(async () => {
  const [root, piece] = ROOTS;
  const [worker, floor] = await Promise.all(
    [{ ...root!, form: "string" as const }, piece!].map(async (built) =>
      exported(await builtModule(built)),
    ),
  );
  texts.worker.text = worker!;
  texts.floor = floor!;
}, 120_000);

async function packWithEngine(
  version: string,
  bytes: Uint8Array<ArrayBuffer>,
): Promise<WebWorkerPack> {
  const pack = await writePack({
    entries: [
      {
        name: "sqlite-engine",
        bytes,
        sha256: await sha256Hex(bytes),
        upstreamVersion: version,
      },
    ],
  });
  return {
    locate: Effect.succeed({ version: "1.0.0", url: "app://pack/main.js" }),
    accepted: (name) => Effect.succeed({ name, ...PACK_PINS[name]! }),
    readEntry: (_location, name) =>
      Effect.promise(() =>
        readPackEntry(bytesRange(pack), { name, ...PACK_PINS[name]! }),
      ),
  };
}

const run = <A, E>(
  effect: Effect.Effect<A, E, ZoteroReadsWebWorker | Scope.Scope>,
) =>
  Effect.runPromise(
    Effect.scoped(effect).pipe(Effect.provide(layerZoteroReadsWebWorker)),
  );

describe("ZoteroReadsWebWorker", () => {
  it("reads the wasm of the Resource Pack's pinned SQLite engine and starts the Worker from the deflated texts of main.js", async () => {
    using scenario = openScenarioApi();
    const libraries = await run(
      Effect.gen(function* () {
        const service = yield* ZoteroReadsWebWorker;
        const packWithEngineResult = yield* Effect.promise(async () =>
          packWithEngine(SQLITE_ENGINE_PIN, await floorWasm()),
        );
        const read = yield* service.readWasm(packWithEngineResult);
        if (read.kind !== "ready")
          return yield* cannotFail(
            "The pack carries the pinned engine, so its wasm reads",
            read.kind,
          );
        const reads = yield* service.start(
          read,
          {
            config: floorConfig(scenario.key, "https://api.zotero.test"),
            storage: "memory",
            spawn: (url) => floorWorker(url, floorOf(), scenario.api),
            send: fakeRequestUrl(scenario.api),
          },
          INLINE_PACK,
        );
        yield* reads.Refresh();
        return yield* reads.Libraries({});
      }),
    );
    expect(libraries.length).toBeGreaterThan(1);
  }, 60_000);

  it("states that the pack is outdated for an older engine than the one ZotLit accepts", async () => {
    const read = await run(
      Effect.gen(function* () {
        const service = yield* ZoteroReadsWebWorker;
        const packWithEngineResult = yield* Effect.promise(async () =>
          packWithEngine("0.9.0", (await floorWasm()).slice(1)),
        );
        return yield* service.readWasm(packWithEngineResult);
      }),
    );
    expect(read).toEqual({ kind: "pack-outdated" });
  });

  it("fails the start with a typed error when the floor piece of main.js does not inflate", async () => {
    const floor = texts.floor;
    texts.floor = "bm90IGRlZmxhdGVk";
    try {
      const error = await run(
        Effect.gen(function* () {
          const service = yield* ZoteroReadsWebWorker;
          return yield* Effect.flip(
            service.start(
              { wasm: new Uint8Array(), tokenizerVersion: 1 },
              {
                config: floorConfig(
                  "unusedkey000000000000000",
                  "http://127.0.0.1:9",
                ),
                send: fakeRequestUrl({ handle: fetch }),
              },
              INLINE_PACK,
            ),
          );
        }),
      );
      expect(error._tag).toBe("WebWorkerCodeUnreadable");
    } finally {
      texts.floor = floor;
    }
  });
});
