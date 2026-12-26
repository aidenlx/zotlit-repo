import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect, it as vitestIt, onTestFinished, vi } from "vitest";

import { MemoryDeviceStorage } from "./__fixtures__/obsidian-device-storage.ts";

import {
  allVaultsStorage,
  DeviceStorage,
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
    const afterSave = yield* storage.load("key");
    expect(afterSave).toEqual({ count: 1 });
    yield* storage.save("key", null);
    expect(source.values.has("key")).toBe(false);
  }),
);

vitestIt(
  "gives each vault the values that another vault saved, and only the keys of its namespace",
  () => {
    const values: Record<string, string> = { "research-pack": "pack contents" };
    vi.stubGlobal(
      "localStorage",
      Object.assign(
        Object.create({
          getItem: (key: string) => values[key] ?? null,
          setItem(this: Record<string, string>, key: string, value: string) {
            values[key] = value;
            this[key] = value;
          },
          removeItem(this: Record<string, string>, key: string) {
            delete values[key];
            delete this[key];
          },
        }) as Record<string, string>,
        values,
      ),
    );
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const fromOneVault = allVaultsStorage("sign-in:");
    const fromAnotherVault = allVaultsStorage("sign-in:");

    fromOneVault.set("1", "route");

    expect(values["sign-in:1"]).toBe("route");
    expect(fromAnotherVault.get("1")).toBe("route");
    expect(fromAnotherVault.keys()).toEqual(["1"]);
    expect(fromAnotherVault.get("research-pack")).toBeNull();
    fromAnotherVault.remove("research-pack");
    fromAnotherVault.remove("1");
    expect(fromOneVault.keys()).toEqual([]);
    expect(values).toEqual({ "research-pack": "pack contents" });
  },
);
