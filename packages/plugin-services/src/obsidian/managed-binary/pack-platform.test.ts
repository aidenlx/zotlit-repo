import type {
  PackName,
  RequiredPackName,
} from "#core/managed-binary/resource-pack.ts";
import { it } from "@effect/vitest";
import { Context, Effect, Fiber, Layer, Stream } from "effect";
import type { App, PluginManifest } from "obsidian";
import { Events } from "obsidian";
import { expect } from "vitest";

import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import {
  layerResourcePackPlatform,
  ResourcePackPlatform,
} from "./pack-platform.ts";

import { PACKS } from "#core/managed-binary/resource-pack.ts";

const platformOf = Effect.fnUntraced(function* (
  requiredPack: RequiredPackName = "core",
) {
  const events = new Events();
  const manifests: Record<string, PluginManifest> = {};
  const plugins = stubService<App["plugins"]>("Plugins", {
    manifests,
    on: events.on.bind(events),
    offref: events.offref.bind(events),
  });
  const app = stubService<App>("App", {
    plugins,
  });
  const context = yield* Layer.build(
    layerResourcePackPlatform(requiredPack).pipe(
      Layer.provide(Layer.succeed(ObsidianApp, app)),
    ),
  );
  return {
    packs: Context.get(context, ResourcePackPlatform),
    install: (pack: PackName, version: string) => {
      manifests[PACKS[pack].id] = stubService<PluginManifest>("Manifest", {
        dir: `.obsidian/plugins/${PACKS[pack].id}`,
        version,
      });
      events.trigger("changed");
    },
  };
});

it.effect.each(["core", "reader", "pandoc"] as const)(
  "locates the %s pack once Obsidian installs it",
  (pack) =>
    Effect.gen(function* () {
      const platform = yield* platformOf(pack === "pandoc" ? undefined : pack);
      const ports = platform.packs[pack === "pandoc" ? pack : "required"];
      const before = yield* ports.locate;
      expect(before).toBeNull();

      platform.install(pack, "1.0.0");

      const after = yield* ports.locate;
      expect(after).toEqual({
        version: "1.0.0",
        path: `.obsidian/plugins/${PACKS[pack].id}/main.js`,
      });
    }).pipe(Effect.scoped),
);

it.effect("tells the Pandoc engine only of a change of the Pandoc pack", () =>
  Effect.gen(function* () {
    const platform = yield* platformOf();
    const { changes, locate } = platform.packs.pandoc;
    const changed = yield* Effect.forkChild(
      Stream.runHead(Stream.mapEffect(changes, () => locate)),
      { startImmediately: true },
    );

    platform.install("core", "2.0.0");
    platform.install("pandoc", "1.0.0");

    const found = yield* Fiber.join(changed);
    expect(found).toMatchObject({ value: { version: "1.0.0" } });
  }).pipe(Effect.scoped),
);
