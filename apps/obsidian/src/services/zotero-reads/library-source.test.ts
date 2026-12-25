import { it } from "@effect/vitest";
import { Context, Effect, Layer, Stream, SubscriptionRef } from "effect";
import { beforeAll, describe, expect, vi } from "vitest";

import { MemoryDeviceStorage } from "@zotlit/obsidian-kit/__fixtures__/obsidian-device-storage.ts";
import { layerDeviceStorageFrom } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import { ObsidianEnv } from "@zotlit/obsidian-kit/obsidian-env.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { databaseSettings } from "@zotlit/plugin-services/core/database/settings.ts";
import type { Settings } from "@zotlit/plugin-services/core/settings/schema.ts";
import { withReplicaRoot } from "@zotlit/plugin-services/obsidian/library-source/__fixtures__.ts";
import {
  layerWebLibrarySource,
  LibrarySource,
} from "@zotlit/plugin-services/obsidian/library-source/service.ts";
import type { WebStart } from "@zotlit/plugin-services/obsidian/library-source/service.ts";
import {
  LIBRARY_SOURCE_KEY,
  WEB_API_KEY_SECRET_KEY,
} from "@zotlit/plugin-services/obsidian/library-source/storage-keys.ts";
import { packDevice } from "@zotlit/plugin-services/obsidian/managed-binary/__fixtures__.ts";
import { ResourcePackPlatform } from "@zotlit/plugin-services/obsidian/managed-binary/pack-platform.ts";
import { resourcePackPorts } from "@zotlit/plugin-services/obsidian/managed-binary/pack-platform.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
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
} from "#obsidian/zotero-reads/web-worker-client.ts";
import {
  builtModule,
  exported,
  floorOf,
  floorWasm,
  floorWorker,
  ROOTS,
} from "#scripts/__fixtures__/floor-worker.ts";
import {
  PACK_PINS,
  SQLITE_ENGINE_PIN,
} from "#scripts/__fixtures__/pack-pins.ts";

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

const API_URL = "https://api.zotero.test";

async function pack(): Promise<WebWorkerPack> {
  const bytes = await floorWasm();
  const written = await writePack({
    entries: [
      {
        name: "sqlite-engine",
        bytes,
        sha256: await sha256Hex(bytes),
        upstreamVersion: SQLITE_ENGINE_PIN,
      },
    ],
  });
  return {
    locate: Effect.succeed({ version: "1.0.0", url: "app://pack/main.js" }),
    accepted: (name) => Effect.succeed({ name, ...PACK_PINS[name]! }),
    readEntry: (_location, name) =>
      Effect.promise(() =>
        readPackEntry(bytesRange(written), { name, ...PACK_PINS[name]! }),
      ),
  };
}

const eventually = <A, EChanged, ERead>(
  changed: Effect.Effect<unknown, EChanged>,
  read: Effect.Effect<A, ERead>,
  done: (value: A) => boolean,
) =>
  Effect.gen(function* () {
    for (;;) {
      const value = yield* Effect.option(read);
      if (value._tag === "Some" && done(value.value)) return value.value;
      yield* changed;
    }
  });

describe("the Zotero language through the online library", () => {
  it.effect(
    "stores 01/02/2020 by the setting's language and stores it again after a change of the setting",
    () =>
      Effect.gen(function* () {
        const scenario = yield* Effect.acquireDisposable(
          Effect.sync(() => openScenarioApi()),
        );
        const library = scenario.api.user;
        const [key] = [...library.items.entries()].find(
          ([, stored]) => typeof stored.data.date === "string",
        )!;
        library.updateItem(key, { date: "01/02/2020" });
        const device = new MemoryDeviceStorage();
        device.saveLocalStorage(LIBRARY_SOURCE_KEY, "web-api");
        device.saveLocalStorage(WEB_API_KEY_SECRET_KEY, "zotero-reading-key");
        const secrets = new Map([["zotero-reading-key", scenario.key]]);
        const packed = yield* Effect.promise(() => pack());

        const datesEffect = Effect.gen(function* () {
          const settings = yield* SubscriptionRef.make<Readonly<Settings>>({
            ...databaseSettings.defaults,
            "zotero.language": "en-GB",
            "log.level": "info",
          } as Readonly<Settings>);
          const worker = yield* Effect.provide(
            Effect.map(ZoteroReadsWebWorker, (service) => service),
            layerZoteroReadsWebWorker,
          );
          const startWeb = Effect.fn(function* (
            config: Parameters<typeof worker.start>[1]["config"],
          ) {
            const read = yield* worker.readWasm(packed);
            if (read.kind !== "ready") return read;
            const client = yield* worker.start(
              read,
              {
                config,
                storage: "memory",
                spawn: (url) => floorWorker(url, floorOf(), scenario.api),
                send: fakeRequestUrl(scenario.api),
              },
              resourcePackPorts(packDevice(null), {}),
            );
            return { kind: "ready", client } satisfies WebStart;
          }, cannotFail("The floor Worker of this test starts"));
          const context = yield* Layer.build(
            withReplicaRoot(layerWebLibrarySource)({
              startWeb,
              poolDirectory: Effect.succeed("/zotlit/language-test"),
              systemLanguage: Effect.succeed("en-US"),
              focused: Stream.make(true),
              input: Stream.never,
              webApiUrlOverride: Effect.succeed(API_URL),
              secrets: { getSecret: (id) => secrets.get(id) ?? null },
              removeStoredReplica: () => Effect.void,
              otherStoredReplicas: Effect.succeed({
                scope: "gone-vaults",
                folders: [],
              }),
              removeOtherStoredReplica: () => Effect.void,
              reload: Effect.void,
            }).pipe(
              Layer.provide([
                layerDeviceStorageFrom(device),
                Layer.mock(PluginSettings)({
                  current: SubscriptionRef.get(settings),
                  changes: SubscriptionRef.changes(settings),
                }),
                Layer.mock(ResourcePackPlatform)({
                  locate: Effect.succeed(null),
                  changes: Stream.never,
                }),
                Layer.succeed(
                  ObsidianEnv,
                  stubService<ObsidianEnv["Service"]>("ObsidianEnv", {
                    language: "en",
                  }),
                ),
              ]),
            ),
          );
          const source = Context.get(context, LibrarySource);
          const reads = source.reads;
          const changed = yield* Stream.toPull(reads.Changes());
          const storedDate = Effect.map(
            reads.ItemsByIndexedKeys({ indexedKeys: [key] }),
            (items) =>
              (items.get(key)?.fields as { date?: string } | undefined)?.date,
          );
          const british = yield* eventually(changed, storedDate, (date) =>
            Boolean(date),
          );
          yield* SubscriptionRef.update(settings, (current) => ({
            ...current,
            "zotero.language": "en-US",
          }));
          const american = yield* eventually(
            changed,
            storedDate,
            (date) => Boolean(date) && date !== british,
          );
          return { british, american };
        });
        const dates = yield* datesEffect;

        expect(dates.british).toBe("2020-02-01 01/02/2020");
        expect(dates.american).toBe("2020-01-02 01/02/2020");
      }).pipe(Effect.scoped),
    120_000,
  );
});
