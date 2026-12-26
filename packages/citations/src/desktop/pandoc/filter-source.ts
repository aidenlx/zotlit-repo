import { Context, Effect, Layer } from "effect";

import type { PackEntryRefused } from "@zotlit/plugin-services/obsidian/managed-binary/pack-entry.ts";
import { makePackEntry } from "@zotlit/plugin-services/obsidian/managed-binary/pack-entry.ts";
import type { PackScript } from "@zotlit/resource-pack/script.ts";

/** The text of `zotlit-cite.lua`, the Lua filter of ZotLit. */
export class PandocFilter extends Context.Service<
  PandocFilter,
  { readonly source: Effect.Effect<string, PackEntryRefused> }
>()("zotlit/pandoc/PandocFilter") {}

export const layerPandocFilter = (script: PackScript) =>
  Layer.effect(
    PandocFilter,
    Effect.gen(function* () {
      const entry = yield* makePackEntry({
        pack: "core",
        source: script,
        label: "Pandoc filter",
      });
      return PandocFilter.of({
        source: Effect.map(entry.read, ({ bytes }) =>
          new TextDecoder().decode(bytes),
        ),
      });
    }),
  );

declare module "@zotlit/plugin-services/obsidian/setting-tab/effect-tab.ts" {
  interface SettingTabServiceRegistry {
    PandocFilter: PandocFilter;
  }
}
