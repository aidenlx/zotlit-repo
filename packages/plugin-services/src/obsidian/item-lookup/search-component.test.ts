import { expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import type { App, SettingDefinition, SettingTab } from "obsidian";
import { vi } from "vitest";

import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { MemoryDeviceStorage } from "@zotlit/obsidian-kit/__fixtures__/obsidian-device-storage.ts";
import { testPluginHost } from "@zotlit/obsidian-kit/__fixtures__/plugin-host.ts";
import { layerDeviceStorageFrom } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import {
  missingComponent,
  SEARCH_COMPONENT_ROW,
  SEARCH_INDEX_ROW,
  SearchComponent,
} from "./search-component.ts";

it.effect(
  "opens ZotLit's settings at the Search component row when the search component did not start",
  () =>
    Effect.gen(function* () {
      const row: SettingDefinition = {
        id: SEARCH_COMPONENT_ROW,
        name: "Search component",
      };
      const tab = stubService<SettingTab>("SettingTab", {
        settingItems: [
          {
            type: "page",
            id: "settings_page_zotero",
            name: "Zotero",
            items: [row],
          },
        ],
      });
      const shown = vi.fn();
      const app = stubService<App>("App", {
        setting: stubService<App["setting"]>("SettingsModal", {
          open: () => undefined,
          openTabById: (id: string) => (id === "zotlit" ? tab : null),
          navigateToSearchResult: () => undefined,
          scrollToDefinition: shown,
        }),
      });
      const need = yield* missingComponent.pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeed(
              SearchComponent,
              SearchComponent.of({
                missing: Effect.succeed({
                  kind: "failed",
                  detail: "library load disallowed by system policy",
                } as const),
                indexRow: SEARCH_INDEX_ROW,
              }),
            ),
            testNotifier().layer,
            layerDeviceStorageFrom(new MemoryDeviceStorage()),
            testPluginHost({ app, manifest: { id: "zotlit" } }).layer,
          ),
        ),
      );
      const missing = yield* need.need;

      missing?.open();

      expect(shown).toHaveBeenCalledWith(tab, row);
    }),
);
