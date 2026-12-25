import { Context, Effect, Layer, Schema } from "effect";

import { ResourcePackPlatform } from "@zotlit/plugin-services/obsidian/managed-binary/pack-platform.ts";
import { packStatusSentence } from "@zotlit/plugin-services/obsidian/managed-binary/pack-row.ts";
import type { PackScript } from "@zotlit/resource-pack/script.ts";
import { PackBinaryRefusalSchema } from "@zotlit/zotero-reads/contract/rpc.ts";

/** The Resource Pack gave no `zotlit-cite.lua`; the message tells the researcher what to install or update. */
export class PandocFilterUnavailable extends Schema.TaggedError<
  PandocFilterUnavailable,
  { readonly brand: unique symbol }
>()("PandocFilterUnavailable", { status: PackBinaryRefusalSchema }) {
  override get message(): string {
    return packStatusSentence(this.status);
  }
}

/** The text of `zotlit-cite.lua`, the Lua filter of ZotLit, from the Resource Pack. */
export class PandocFilter extends Context.Service<
  PandocFilter,
  { readonly source: Effect.Effect<string, PandocFilterUnavailable> }
>()("zotlit/pandoc/PandocFilter") {}

export const layerPandocFilter = (script: PackScript) =>
  Layer.effect(
    PandocFilter,
    Effect.gen(function* () {
      const pack = yield* ResourcePackPlatform;
      return PandocFilter.of({
        source: pack.readScript(script).pipe(
          Effect.flatMap((blob) => Effect.promise(() => blob.text())),
          Effect.mapError(({ status }) =>
            PandocFilterUnavailable.make({ status }),
          ),
        ),
      });
    }),
  );

declare module "@zotlit/plugin-services/obsidian/setting-tab/effect-tab.ts" {
  interface SettingTabServiceRegistry {
    PandocFilter: PandocFilter;
  }
}
