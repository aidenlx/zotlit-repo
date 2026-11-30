// @vitest-environment happy-dom
import type { App, SettingDefinition, SettingTab } from "obsidian";
import { describe, expect, it, vi } from "vitest";

import type { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import type { SearchTarget } from "./guidance.ts";
import {
  openSearchTarget,
  renderSearchGuidance,
  searchGuidance,
} from "./guidance.ts";
import {
  ONLINE_STATUS_ROW,
  SEARCH_COMPONENT_ROW,
  SEARCH_INDEX_ROW,
} from "./search-component.ts";
import type { SearchState } from "./search-state.ts";

const tokenizer = (
  cause: Extract<SearchState, { _tag: "ComponentMissing" }>["cause"],
) =>
  ({ _tag: "ComponentMissing", component: "search-tokenizer", cause }) as const;

const engine = (
  cause: Extract<SearchState, { _tag: "ComponentMissing" }>["cause"],
) => ({ _tag: "ComponentMissing", component: "sqlite-engine", cause }) as const;

const settings = (row: string): SearchTarget => ({ kind: "setting", row });

describe("the guidance for the state of search", () => {
  it.each<[string, SearchState, () => string, SearchTarget | null]>([
    [
      "a build of the local index",
      { _tag: "Building", done: 3, total: 7 },
      () => m.item_search_index_building({ done: 3, total: 7 }),
      null,
    ],
    [
      "a first build of the online library",
      { _tag: "Building", done: 160, total: 400 },
      () => m.item_search_index_building({ done: 160, total: 400 }),
      null,
    ],
    [
      "an index that is not complete",
      { _tag: "Incomplete", problem: "disk I/O error" },
      () => m.item_search_index_incomplete_row(),
      settings(SEARCH_INDEX_ROW),
    ],
    [
      "an online library that does not run",
      { _tag: "Unavailable", problem: "The online library is starting" },
      () => m.item_search_unavailable(),
      settings(ONLINE_STATUS_ROW),
    ],
    [
      "no pack on desktop",
      tokenizer({ kind: "pack-absent" }),
      () => m.item_search_component_missing(),
      { kind: "pack-page" },
    ],
    [
      "an earlier pack",
      tokenizer({ kind: "pack-outdated" }),
      () => m.settings_resource_pack_status_pack_outdated(),
      { kind: "pack-page" },
    ],
    [
      "a damaged pack",
      tokenizer({ kind: "pack-damaged" }),
      () => m.settings_resource_pack_status_damaged(),
      { kind: "pack-page" },
    ],
    [
      "a pack newer than ZotLit reads",
      tokenizer({ kind: "plugin-outdated" }),
      () => m.settings_resource_pack_status_plugin_outdated(),
      { kind: "plugin-page" },
    ],
    [
      "a platform that this version of ZotLit does not support",
      tokenizer({ kind: "unsupported-platform", platform: "Linux riscv64" }),
      () =>
        m.settings_search_tokenizer_unsupported({ platform: "Linux riscv64" }),
      { kind: "plugin-page" },
    ],
    [
      "a Search Tokenizer that the system refused",
      tokenizer({ kind: "failed", detail: "library load disallowed" }),
      () => m.item_search_component_failed(),
      settings(SEARCH_COMPONENT_ROW),
    ],
    [
      "no pack on Mobile",
      engine({ kind: "pack-absent" }),
      () => m.item_search_component_missing(),
      { kind: "pack-page" },
    ],
    [
      "a pack on Mobile newer than ZotLit reads",
      engine({ kind: "plugin-outdated" }),
      () => m.settings_resource_pack_status_plugin_outdated(),
      { kind: "plugin-page" },
    ],
    [
      "a SQLite Engine that did not start on Mobile",
      engine({ kind: "failed", detail: "out of memory" }),
      () => m.item_search_engine_failed(),
      settings(ONLINE_STATUS_ROW),
    ],
  ])(
    "names %s and opens the place that repairs it",
    (...[, state, text, target]) => {
      const guidance = searchGuidance(state);
      expect(guidance?.text).toBe(text());
      expect(guidance?.action?.target ?? null).toEqual(target);
    },
  );

  it.each<[string, SearchState]>([
    ["an index that is ready", { _tag: "Ready", updating: false }],
    ["an index during a background update", { _tag: "Ready", updating: true }],
    ["an index that no search has opened yet", { _tag: "Idle" }],
  ])("gives no guidance for %s", (_, state) => {
    expect(searchGuidance(state)).toBeNull();
  });

  it("hands back the button of a guidance that has an action", () => {
    const guidance = searchGuidance({
      _tag: "Incomplete",
      problem: "disk I/O error",
    });

    const button = renderSearchGuidance(
      document.createElement("div"),
      guidance!,
    );

    expect(button?.textContent).toBe(m.item_search_component_open_settings());
  });

  it("hands back no button for a guidance that has no action", () => {
    const guidance = searchGuidance({ _tag: "Building", done: 3, total: 7 });

    expect(
      renderSearchGuidance(document.createElement("div"), guidance!),
    ).toBeNull();
  });

  it("opens ZotLit's settings at the row that a target names", () => {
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

    openSearchTarget(settings(SEARCH_COMPONENT_ROW), {
      app,
      manifest: stubService<PluginHost["Service"]["manifest"]>("Manifest", {
        id: "zotlit",
      }),
    });

    expect(shown).toHaveBeenCalledWith(tab, row);
  });

  it("opens ZotLit's own page in Community plugins for a target that asks to update ZotLit", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);

    openSearchTarget(
      { kind: "plugin-page" },
      stubService<PluginHost["Service"]>("PluginHost", {
        manifest: stubService<PluginHost["Service"]["manifest"]>("Manifest", {
          id: "zotlit",
        }),
      }),
    );

    expect(open).toHaveBeenCalledWith("obsidian://show-plugin?id=zotlit");
    open.mockRestore();
  });
});
