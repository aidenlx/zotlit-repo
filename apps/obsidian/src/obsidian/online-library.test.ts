// @vitest-environment happy-dom
import { it } from "@effect/vitest";
import { Effect, Layer, Queue } from "effect";
import { TestClock } from "effect/testing";
import { expect, vi } from "vitest";

import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { MemoryDeviceStorage } from "@zotlit/obsidian-kit/__fixtures__/obsidian-device-storage.ts";
import { MemoryWorkspace } from "@zotlit/obsidian-kit/__fixtures__/obsidian-workspace.ts";
import { testPluginHost } from "@zotlit/obsidian-kit/__fixtures__/plugin-host.ts";
import { layerDeviceStorageFrom } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import { layerWorkspaceFrom } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { layerBuiltGraph } from "@zotlit/plugin-kernel/__fixtures__/graph-built.ts";
import {
  acceptedPins,
  layerPackDevice,
  packDevice,
  packFile,
} from "@zotlit/plugin-services/obsidian/managed-binary/__fixtures__.ts";
import { PACK_COMPAT } from "@zotlit/resource-pack/format.ts";

import { onlineLibraryCapabilities } from "./online-library.ts";

const pinned = vi.hoisted(() => ({
  script: {
    kind: "pack" as const,
    entry: { name: "citation-parse-worker", version: "", sha256: "" },
  },
}));
vi.mock("virtual:citation-parse-worker", () => ({ default: pinned.script }));

const TEXT = new TextEncoder().encode("(() => {})();\n");
const ENTRY = { "citation-parse-worker": new Uint8Array(TEXT) };

it.effect(
  "starts the citation worker from a pack that Obsidian installs while a refused read of the old pack still runs",
  () =>
    Effect.gen(function* () {
      const spawned = yield* Queue.unbounded<void>();
      vi.stubGlobal(
        "Worker",
        class extends EventTarget {
          constructor() {
            super();
            Queue.offerUnsafe(spawned, undefined);
          }
          postMessage() {}
          terminate() {}
        },
      );
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => vi.unstubAllGlobals()),
      );
      const pins = yield* Effect.promise(() => acceptedPins(ENTRY));
      Object.assign(pinned.script.entry, pins["citation-parse-worker"]);
      const [outdated, current] = yield* Effect.promise(() =>
        Promise.all([packFile(ENTRY, PACK_COMPAT - 1), packFile(ENTRY)]),
      );
      const device = packDevice(outdated, "1.0.0", pins);
      let reads = 0;
      const parse: Layer.Layer<never> = onlineLibraryCapabilities.services.find(
        ({ name }) => name === "CitationParse",
      )!.layer;
      yield* Layer.build(
        parse.pipe(
          Layer.provide([
            layerPackDevice({
              core: {
                ...device,
                open: (url) => async (offset, length) => {
                  const bytes = await device.open(url)(offset, length);
                  if (++reads === 1) {
                    device.install(current, "1.1.0");
                    device.announce();
                  }
                  return bytes;
                },
              },
            }),
            testNotifier().layer,
            layerDeviceStorageFrom(new MemoryDeviceStorage()),
            testPluginHost({ manifest: { id: "zotlit" } }).layer,
            layerWorkspaceFrom(new MemoryWorkspace({ layoutReady: true })),
            layerBuiltGraph,
          ]),
        ),
      );
      const started = yield* Queue.take(spawned).pipe(
        Effect.timeoutOption("2 seconds"),
        TestClock.withLive,
      );
      expect(started._tag).toBe("Some");
    }).pipe(Effect.scoped),
);
