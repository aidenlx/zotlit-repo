import type { PackName } from "#core/managed-binary/resource-pack.ts";
import { it } from "@effect/vitest";
import { Context, Effect, Fiber, Layer, Stream } from "effect";
import type { App, PluginManifest } from "obsidian";
import { Events } from "obsidian";
import { expect, vi } from "vitest";

import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { MemoryDeviceStorage } from "@zotlit/obsidian-kit/__fixtures__/obsidian-device-storage.ts";
import { MemoryVault } from "@zotlit/obsidian-kit/__fixtures__/obsidian-vault.ts";
import { testPluginHost } from "@zotlit/obsidian-kit/__fixtures__/plugin-host.ts";
import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import { layerDeviceStorageFrom } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import { layerVaultFrom } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import {
  layerResourcePackPlatform,
  ResourcePackPlatform,
} from "./pack-platform.ts";

import { PACKS } from "#core/managed-binary/resource-pack.ts";

const platformOf = Effect.fnUntraced(function* (prefix: string) {
  const events = new Events();
  const manifests: Record<string, PluginManifest> = {};
  const plugins = stubService<App["plugins"]>("Plugins", {
    manifests,
    on: events.on.bind(events),
    offref: events.offref.bind(events),
  });
  const source = new MemoryVault();
  const resourcePath = vi
    .spyOn(source.adapter, "getResourcePath")
    .mockImplementation((path) => `${prefix}${path}?mtime=42`);
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => resourcePath.mockRestore()),
  );
  const context = yield* Layer.build(
    layerResourcePackPlatform.pipe(
      Layer.provide([
        layerVaultFrom(source),
        Layer.succeed(ObsidianApp, stubService<App>("App", { plugins })),
        testNotifier().layer,
        layerDeviceStorageFrom(new MemoryDeviceStorage()),
        testPluginHost({ manifest: { id: "zotlit" } }).layer,
      ]),
    ),
  );
  return {
    packs: Context.get(context, ResourcePackPlatform),
    resourcePath,
    install: (pack: PackName, version: string) => {
      manifests[PACKS[pack].id] = stubService<PluginManifest>("Manifest", {
        dir: `.obsidian/plugins/${PACKS[pack].id}`,
        version,
      });
      events.trigger("changed");
    },
  };
});

it.effect.each(
  (["core", "pandoc"] as const).flatMap((pack) =>
    (["app://vault/", "capacitor://localhost/_capacitor_file_/"] as const).map(
      (prefix) => [pack, prefix] as const,
    ),
  ),
)("locates the %s pack under %s once Obsidian installs it", ([pack, prefix]) =>
  Effect.gen(function* () {
    const platform = yield* platformOf(prefix);
    const ports = platform.packs[pack];
    const before = yield* ports.locate;
    expect(before).toBeNull();

    const changed = yield* Effect.forkChild(Stream.runHead(ports.changes), {
      startImmediately: true,
    });
    platform.install(pack, "1.0.0");
    yield* Fiber.join(changed);

    const dir = `.obsidian/plugins/${PACKS[pack].id}`;
    const after = yield* ports.locate;
    expect(after).toEqual({
      version: "1.0.0",
      url: `${prefix}${dir}/main.js`,
    });
    expect(platform.resourcePath).toHaveBeenCalledWith(`${dir}/main.js`);
  }).pipe(Effect.scoped),
);

it.effect("tells a change of a pack only to the readers of that pack", () =>
  Effect.gen(function* () {
    const platform = yield* platformOf("app://vault/");
    const heard: (readonly [PackName, string | null])[] = [];
    const firstChange = (pack: PackName) => {
      const ports = platform.packs[pack];
      return Effect.forkChild(
        Stream.runForEach(Stream.take(ports.changes, 1), () =>
          Effect.map(ports.locate, (found) => {
            heard.push([pack, found?.version ?? null]);
          }),
        ),
        { startImmediately: true },
      );
    };
    const core = yield* firstChange("core");
    const pandoc = yield* firstChange("pandoc");

    platform.install("pandoc", "1.0.0");
    yield* Fiber.join(pandoc);
    platform.install("core", "2.0.0");
    yield* Fiber.join(core);

    expect(heard).toEqual([
      ["pandoc", "1.0.0"],
      ["core", "2.0.0"],
    ]);
  }).pipe(Effect.scoped),
);
