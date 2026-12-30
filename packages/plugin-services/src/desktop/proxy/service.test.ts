import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { expect } from "vitest";

import { MemoryDeviceStorage } from "@zotlit/obsidian-kit/__fixtures__/obsidian-device-storage.ts";
import { layerDeviceStorageFrom } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";

import { layerProxySetting, ProxySetting } from "./service.ts";
import { PROXY_CONTROLS, proxyControl } from "./settings-rows.ts";

const layer = () =>
  layerProxySetting.pipe(
    Layer.provide(layerDeviceStorageFrom(new MemoryDeviceStorage())),
  );

const choice = ProxySetting.use((proxy) => proxy.choice);

it.effect(
  "keeps the system proxy until the custom address is complete, and the address while the proxy is off",
  () =>
    Effect.gen(function* () {
      const untouched = yield* choice;
      yield* proxyControl.write(PROXY_CONTROLS.mode, "custom");
      const noAddress = yield* choice;
      yield* proxyControl.write(PROXY_CONTROLS.address, "127.0.0.1:7890");
      const typed = yield* choice;
      yield* proxyControl.write(PROXY_CONTROLS.mode, "none");
      const off = yield* choice;
      const kept = yield* proxyControl.read(PROXY_CONTROLS.address);
      expect([untouched, noAddress, typed, off, kept]).toEqual([
        "system",
        "system",
        { origin: "http://127.0.0.1:7890" },
        "none",
        "127.0.0.1:7890",
      ]);
    }).pipe(Effect.provide(layer())),
);
