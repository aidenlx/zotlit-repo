import type { OnlineLibraryStatus } from "#obsidian/library-source/status.ts";
// @vitest-environment happy-dom
import type { App, SettingDefinition, SettingTab } from "obsidian";
import { describe, expect, it, vi } from "vitest";

import type { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { DOWNLOADED_COPY, onlineStatus } from "./__fixtures__.ts";
import type { SearchTarget } from "./guidance.ts";
import {
  awaitingCopyOf,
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
      getElementForDefinition: () => undefined,
    });
    const shown = vi.fn();
    const app = stubService<App>("App", {
      setting: stubService<App["setting"]>("SettingsModal", {
        open: () => undefined,
        openTabById: (id: string) => (id === "zotlit" ? tab : null),
        navigateToSearchResult: () => undefined,
        scrollToDefinition: shown,
        getCurrentPageEl: () => undefined,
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

describe("the guidance while the online library has no downloaded copy", () => {
  it.each<[string, OnlineLibraryStatus, () => string, SearchTarget | null]>([
    [
      "a download that has counted its items",
      onlineStatus({
        syncing: true,
        syncId: 1,
        progress: { phase: "download", done: 68400, total: 99392 },
      }),
      () =>
        m.item_search_library_downloading({ done: "68400", total: "99392" }),
      null,
    ],
    [
      "a download that still counts its items",
      onlineStatus({
        syncing: true,
        syncId: 1,
        progress: { phase: "download", done: 400, total: null },
      }),
      () => m.settings_online_status_downloaded({ done: "400" }),
      null,
    ],
    [
      "the update after the download",
      onlineStatus({
        syncing: true,
        syncId: 1,
        progress: { phase: "apply", done: 40, total: 120 },
      }),
      () =>
        `${m.settings_online_status_applying({ done: "40", total: "120" })} ${m.settings_online_status_searches_wait()}`,
      null,
    ],
    [
      "a sync that starts",
      onlineStatus({ syncing: true, syncId: 1 }),
      () => m.settings_online_status_syncing(),
      null,
    ],
    [
      "a download that the researcher stopped",
      onlineStatus({ problem: { _tag: "stopped", message: "stopped" } }),
      () => m.settings_online_problem_stopped(),
      settings(ONLINE_STATUS_ROW),
    ],
    [
      "a download that failed",
      onlineStatus({ problem: { _tag: "network", message: "offline" } }),
      () => m.settings_online_problem_network(),
      settings(ONLINE_STATUS_ROW),
    ],
    [
      "an online library that has not synced yet",
      onlineStatus(),
      () => m.settings_online_status_never_synced(),
      settings(ONLINE_STATUS_ROW),
    ],
  ])(
    "shows the status of the online library for %s",
    (...[, status, text, target]) => {
      const waiting = awaitingCopyOf(status);
      expect(waiting).not.toBeNull();
      const guidance = searchGuidance(waiting!);
      expect(guidance?.text).toBe(text());
      expect(guidance?.action?.target ?? null).toEqual(target);
    },
  );

  it.each<[string, OnlineLibraryStatus]>([
    [
      "an online library with a downloaded copy",
      onlineStatus({
        ...DOWNLOADED_COPY,
        syncing: true,
        syncId: 2,
        progress: { phase: "download", done: 3, total: 9 },
      }),
    ],
    ["the Zotero database file", { kind: "file-source" }],
    ["an online library with no key", { kind: "no-key" }],
    ["an online library that starts", { kind: "starting" }],
  ])("leaves the guidance to the state of search for %s", (_, status) => {
    expect(awaitingCopyOf(status)).toBeNull();
  });
});
