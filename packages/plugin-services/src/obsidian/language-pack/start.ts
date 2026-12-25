import { Effect, Layer } from "effect";
import type { App, PluginManifest } from "obsidian";

import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import { layerDeviceStorage } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import { layerObsidianEnv } from "@zotlit/obsidian-kit/obsidian-env.ts";
import type { RunningVersion } from "@zotlit/obsidian-kit/plugin-host.ts";
import { runtimeServices } from "@zotlit/plugin-kernel/effect-services.ts";

import type { LanguagePackIdentity, LanguagePackStartup } from "./service.ts";
import { startLanguagePack } from "./service.ts";

export function startI18n(
  {
    app,
    version,
    manifest,
  }: RunningVersion & {
    readonly app: App;
    readonly manifest: Pick<PluginManifest, "name">;
  },
  identity: LanguagePackIdentity,
): LanguagePackStartup {
  return Effect.runSyncWith(runtimeServices)(
    Effect.gen(function* () {
      const services = yield* Layer.build(
        Layer.merge(layerObsidianEnv, layerDeviceStorage),
      );
      return yield* startLanguagePack(identity, version, manifest.name).pipe(
        Effect.provideContext(services),
      );
    }).pipe(Effect.scoped, Effect.provideService(ObsidianApp, app)),
  );
}
