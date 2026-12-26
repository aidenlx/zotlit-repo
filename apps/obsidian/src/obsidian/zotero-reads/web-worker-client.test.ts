import type { Scope } from "effect";
import { Effect, Layer } from "effect";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { layerPackDevice } from "@zotlit/plugin-services/obsidian/managed-binary/__fixtures__.ts";
import type { PackDevicePorts } from "@zotlit/plugin-services/obsidian/managed-binary/__fixtures__.ts";
import { fakeRequestUrl } from "@zotlit/web-library/fake-zotero-api";
import { openScenarioApi } from "@zotlit/web-library/fake-zotero-api/scenario";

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
import { engineDevice } from "#scripts/__fixtures__/pack-pins.ts";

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

const run = <A, E>(
  core: PackDevicePorts,
  effect: Effect.Effect<A, E, ZoteroReadsWebWorker | Scope.Scope>,
) =>
  Effect.runPromise(
    Effect.scoped(effect).pipe(
      Effect.provide(
        layerZoteroReadsWebWorker.pipe(
          Layer.provide(layerPackDevice({ core })),
        ),
      ),
    ),
  );

describe("ZoteroReadsWebWorker", () => {
  it("starts the Worker with the pinned SQLite Engine of the Resource Pack and the deflated texts of main.js", async () => {
    using scenario = openScenarioApi();
    const libraries = await run(
      await engineDevice(await floorWasm()),
      Effect.gen(function* () {
        const service = yield* ZoteroReadsWebWorker;
        const reads = yield* service.start({
          config: floorConfig(scenario.key, "https://api.zotero.test"),
          storage: "memory",
          spawn: (url) => floorWorker(url, floorOf(), scenario.api),
          send: fakeRequestUrl(scenario.api),
        });
        yield* reads.Refresh();
        return yield* reads.Libraries({});
      }),
    );
    expect(libraries.length).toBeGreaterThan(1);
  }, 60_000);

  const refusedStart = Effect.gen(function* () {
    const service = yield* ZoteroReadsWebWorker;
    return yield* Effect.flip(
      service.start({
        config: floorConfig("unusedkey000000000000000", "http://127.0.0.1:9"),
        send: fakeRequestUrl({ handle: fetch }),
      }),
    );
  });

  it("refuses the start with an outdated pack for an older engine than the one ZotLit accepts", async () => {
    const error = await run(
      await engineDevice((await floorWasm()).slice(1), "0.9.0"),
      refusedStart,
    );
    expect(error).toMatchObject({
      _tag: "PackEntryRefused",
      status: { kind: "pack-outdated" },
    });
  });

  it("fails the start with a typed error when the floor piece of main.js does not inflate", async () => {
    const floor = texts.floor;
    texts.floor = "bm90IGRlZmxhdGVk";
    try {
      const error = await run(
        await engineDevice(await floorWasm()),
        refusedStart,
      );
      expect(error._tag).toBe("WebWorkerCodeUnreadable");
    } finally {
      texts.floor = floor;
    }
  });
});
