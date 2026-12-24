import type { ObsidianPlatform } from "#platform.ts";
import { Context, Effect, Layer } from "effect";
import { apiVersion, getLanguage } from "obsidian";

import type { OperatingSystem } from "@zotlit/shared/platform";

import { ObsidianApp } from "#obsidian-app.ts";
import { Platform } from "#platform.ts";

export class ObsidianEnv extends Context.Service<
  ObsidianEnv,
  {
    readonly platform: ObsidianPlatform;
    readonly os: OperatingSystem;
    readonly apiVersion: string;
    readonly language: string;
    readonly vaultName: string;
    /** Obsidian's internal id, which names the IndexedDB databases of this vault. */
    readonly appId: string;
    /** Read for each call, because the user can turn a core plugin on or off during the session. */
    corePluginEnabled(id: string): Effect.Effect<boolean>;
  }
>()("zotlit/obsidian/ObsidianEnv") {}

export const layerObsidianEnv: Layer.Layer<ObsidianEnv, never, ObsidianApp> =
  Layer.effect(
    ObsidianEnv,
    Effect.gen(function* () {
      const app = yield* ObsidianApp;
      return ObsidianEnv.of({
        platform: Platform,
        os: Platform.os,
        apiVersion,
        language: getLanguage(),
        vaultName: app.vault.getName(),
        appId: app.appId,
        corePluginEnabled: Effect.fn("ObsidianEnv.corePluginEnabled")((id) =>
          Effect.sync(() =>
            Boolean(app.internalPlugins.getEnabledPluginById(id)),
          ),
        ),
      });
    }),
  );
