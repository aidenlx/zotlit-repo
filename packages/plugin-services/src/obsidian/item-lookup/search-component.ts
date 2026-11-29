import type { Stream } from "effect";
import { Context, Effect, Layer } from "effect";

import type { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import type { DeviceStorage } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import { revealSetting } from "@zotlit/obsidian-kit/open-settings.ts";
import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import type { PackBinaryStatus } from "@zotlit/resource-pack/status.ts";

import { packNotice } from "#obsidian/managed-binary/pack-notice.ts";
import { openPackStatusPage } from "#obsidian/managed-binary/pack-row.ts";

export const SEARCH_COMPONENT_ROW = "settings_search_tokenizer";
export const SEARCH_INDEX_ROW = "settings_search_index";

export class SearchComponent extends Context.Service<
  SearchComponent,
  {
    readonly missing: Effect.Effect<PackBinaryStatus | null>;
    readonly indexRow: string;
    readonly changes?: Stream.Stream<unknown>;
  }
>()("zotlit/item-lookup/SearchComponent") {}

export const layerSearchComponentInEngine = Layer.succeed(
  SearchComponent,
  SearchComponent.of({
    missing: Effect.succeed(null),
    indexRow: SEARCH_INDEX_ROW,
  }),
);

export interface MissingComponent {
  readonly status: PackBinaryStatus;
  readonly open: () => void;
}

export interface IndexBuilding {
  readonly done: number;
  readonly total: number;
}

export interface IndexIncomplete {
  readonly incomplete: string;
  readonly open: () => void;
}

export type IndexNotice = IndexBuilding | IndexIncomplete;

export type SearchNotice = MissingComponent | IndexNotice;

export const isIndexBuilding = (notice: object): notice is IndexBuilding =>
  "total" in notice;

export const isIndexIncomplete = (notice: object): notice is IndexIncomplete =>
  "incomplete" in notice;

export const incompleteIndex: Effect.Effect<
  (detail: string) => IndexIncomplete,
  never,
  SearchComponent | PluginHost
> = Effect.gen(function* () {
  const { indexRow } = yield* SearchComponent;
  const host = yield* PluginHost;
  return (detail) => ({
    incomplete: detail,
    open: () => {
      revealSetting(host.app, host.manifest.id, indexRow);
    },
  });
});

export interface ComponentNeed {
  readonly status: Effect.Effect<PackBinaryStatus | null>;
  readonly need: Effect.Effect<MissingComponent | null>;
}

export const missingComponent: Effect.Effect<
  ComponentNeed,
  never,
  SearchComponent | DeviceStorage | Notifier | PluginHost
> = Effect.map(
  Effect.context<SearchComponent | DeviceStorage | Notifier | PluginHost>(),
  (services) => ({
    status: Effect.flatMap(
      SearchComponent,
      (component) => component.missing,
    ).pipe(Effect.provide(services)),
    need: Effect.gen(function* () {
      const status = yield* (yield* SearchComponent).missing;
      if (status === null) return null;
      yield* packNotice(status);
      const host = yield* PluginHost;
      return {
        status,
        open:
          status.kind === "failed"
            ? () => {
                revealSetting(host.app, host.manifest.id, SEARCH_COMPONENT_ROW);
              }
            : () => {
                openPackStatusPage(status, host.manifest.id);
              },
      } satisfies MissingComponent;
    }).pipe(Effect.provide(services), Effect.withSpan("SearchComponent.need")),
  }),
);
