import { Context, Effect, Layer } from "effect";

import type { CorePackDamaged } from "@zotlit/plugin-services/obsidian/managed-binary/core-entry.ts";
import { coreEntry } from "@zotlit/plugin-services/obsidian/managed-binary/core-entry.ts";
import { ResourcePackPlatform } from "@zotlit/plugin-services/obsidian/managed-binary/pack-platform.ts";
import type { PackScript } from "@zotlit/resource-pack/script.ts";

/** The text of `zotlit-cite.lua`, the Lua filter of ZotLit. */
export class PandocFilter extends Context.Service<
  PandocFilter,
  { readonly source: Effect.Effect<string, CorePackDamaged> }
>()("zotlit/pandoc/PandocFilter") {}

export const layerPandocFilter = (script: PackScript) =>
  Layer.effect(
    PandocFilter,
    Effect.gen(function* () {
      const { core } = yield* ResourcePackPlatform;
      return PandocFilter.of({
        source: Effect.map(
          coreEntry(core, { source: script, label: "Pandoc filter" }),
          ({ bytes }) => new TextDecoder().decode(bytes),
        ),
      });
    }),
  );

declare module "@zotlit/plugin-services/obsidian/setting-tab/effect-tab.ts" {
  interface SettingTabServiceRegistry {
    PandocFilter: PandocFilter;
  }
}
