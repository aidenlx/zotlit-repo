import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import type { App } from "obsidian";
import { afterEach, expect, vi } from "vitest";

import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { MemoryDeviceStorage } from "@zotlit/obsidian-kit/__fixtures__/obsidian-device-storage.ts";
import { testPluginHost } from "@zotlit/obsidian-kit/__fixtures__/plugin-host.ts";
import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import { layerDeviceStorageFrom } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import { layerAttachmentStore } from "./service.ts";

import {
  layerPackDevice,
  packDevice,
} from "#obsidian/managed-binary/__fixtures__.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

it.effect("starts no Worker when the layer builds", () =>
  Effect.gen(function* () {
    let spawned = 0;
    vi.stubGlobal(
      "Worker",
      class {
        constructor() {
          spawned++;
        }
      },
    );
    yield* Layer.build(
      layerAttachmentStore({ kind: "inline", text: "" }).pipe(
        Layer.provide([
          Layer.succeed(
            ObsidianApp,
            stubService<App>("App", { appId: "0123456789abcdef" }),
          ),
          layerPackDevice(packDevice(null)),
          testNotifier().layer,
          layerDeviceStorageFrom(new MemoryDeviceStorage()),
          testPluginHost({ manifest: { id: "zotlit" } }).layer,
        ]),
      ),
    );
    yield* Effect.yieldNow;
    expect(spawned).toBe(0);
  }),
);
