import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import type { App } from "obsidian";
import { expect, onTestFinished, vi } from "vitest";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import { MemoryDeviceStorage } from "./__fixtures__/obsidian-device-storage.ts";

import { ObsidianApp } from "#obsidian-app.ts";
import {
  DeviceStorage,
  layerDeviceStorage,
  layerDeviceStorageFrom,
} from "#obsidian-device-storage.ts";

it.effect("saves a value and loads it back", () =>
  Effect.gen(function* () {
    const source = new MemoryDeviceStorage();
    const storage = yield* DeviceStorage.pipe(
      Effect.provide(layerDeviceStorageFrom(source)),
    );
    const loadResult = yield* storage.load("key");
    expect(loadResult).toBeNull();
    const saved = { count: 1 };
    yield* storage.save("key", saved);
    saved.count = 2;
    expect(source.values.get("key")).toBe('{"count":1}');
    const loadResult2 = yield* storage.load("key");
    expect(loadResult2).toEqual({ count: 1 });
    yield* storage.save("key", null);
    expect(source.values.has("key")).toBe(false);
  }),
);

it.effect("lists only this vault's keys without the vault prefix", () =>
  Effect.gen(function* () {
    vi.stubGlobal("localStorage", {
      "research-pack": "pack contents",
      "research-consent": "accepted",
      "research2-pack": "another vault's pack contents",
      consent: "unscoped consent",
    });
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const app = stubService<App>("App", { appId: "research" });
    const storage = yield* DeviceStorage.pipe(
      Effect.provide(
        layerDeviceStorage.pipe(Layer.provide(Layer.succeed(ObsidianApp, app))),
      ),
    );
    const keys = yield* storage.keys;
    expect(keys).toEqual(["pack", "consent"]);
  }),
);

it.effect(
  "fails a throwing call with DeviceStorageError, keeping Obsidian's error",
  () =>
    Effect.gen(function* () {
      const thrown = new Error("Storage is full");
      const app = stubService<App>("App", {
        loadLocalStorage: () => {
          throw thrown;
        },
        saveLocalStorage: () => {
          throw thrown;
        },
      });
      const storage = yield* DeviceStorage.pipe(
        Effect.provide(
          layerDeviceStorage.pipe(
            Layer.provide(Layer.succeed(ObsidianApp, app)),
          ),
        ),
      );
      const load = yield* Effect.flip(Effect.asVoid(storage.load("key")));
      const save = yield* Effect.flip(storage.save("key", 1));
      expect([load.operation, load.key, load.message]).toEqual([
        "loadLocalStorage",
        "key",
        "Storage is full",
      ]);
      expect(load.cause).toBe(thrown);
      expect([save._tag, save.operation]).toEqual([
        "DeviceStorageError",
        "saveLocalStorage",
      ]);
    }),
);
