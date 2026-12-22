import type { OnlineLibraryStatus } from "#obsidian/library-source/status.ts";
import type { App, SettingDefinition, SettingTab } from "obsidian";
import { describe, expect, it, vi } from "vitest";

import type { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import { DOWNLOADED_COPY, onlineStatus } from "./__fixtures__.ts";
import type { SearchTarget } from "./guidance.ts";
import {
  awaitingCopyOf,
  openSearchTarget,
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

const settings = (row: string): SearchTarget => ({ kind: "setting", row });

describe("the guidance for the state of search", () => {
  it.each<[string, SearchState, SearchTarget | null]>([
    ["a build of the index", { _tag: "Building", done: 3, total: 7 }, null],
    [
      "an index that is not complete",
      { _tag: "Incomplete", problem: "disk I/O error" },
      settings(SEARCH_INDEX_ROW),
    ],
    [
      "an online library that does not run",
      { _tag: "Unavailable", problem: "The online library is starting" },
      settings(ONLINE_STATUS_ROW),
    ],
    [
      "an earlier pack",
      tokenizer({ kind: "pack-outdated" }),
      { kind: "pack-page" },
    ],
    [
      "a pack newer than ZotLit reads",
      tokenizer({ kind: "plugin-outdated" }),
      { kind: "plugin-page" },
    ],
    [
      "a platform that this version of ZotLit does not support",
      tokenizer({ kind: "unsupported-platform", platform: "Linux riscv64" }),
      { kind: "plugin-page" },
    ],
    [
      "a Search Tokenizer that the system refused",
      tokenizer({ kind: "failed", detail: "library load disallowed" }),
      settings(SEARCH_COMPONENT_ROW),
    ],
    [
      "a SQLite Engine that did not start on Mobile",
      {
        _tag: "ComponentMissing",
        component: "sqlite-engine",
        cause: { kind: "failed", detail: "out of memory" },
      },
      settings(ONLINE_STATUS_ROW),
    ],
  ])("opens the place that repairs %s", (_, state, target) => {
    const guidance = searchGuidance(state);
    expect(guidance).not.toBeNull();
    expect(guidance?.action?.target ?? null).toEqual(target);
  });

  it.each<[string, SearchState]>([
    ["an index during a background update", { _tag: "Ready", updating: true }],
    ["an index that no search has opened yet", { _tag: "Idle" }],
  ])("gives no guidance for %s", (_, state) => {
    expect(searchGuidance(state)).toBeNull();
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
});

describe("the guidance while the online library has no downloaded copy", () => {
  it.each<[string, OnlineLibraryStatus, SearchTarget | null]>([
    [
      "a download that has counted its items",
      onlineStatus({
        syncing: true,
        syncId: 1,
        progress: { phase: "download", done: 68400, total: 99392 },
      }),
      null,
    ],
    [
      "the update after the download",
      onlineStatus({
        syncing: true,
        syncId: 1,
        progress: { phase: "apply", done: 40, total: 120 },
      }),
      null,
    ],
    [
      "a download that still counts its items",
      onlineStatus({
        syncing: true,
        syncId: 1,
        progress: { phase: "download", done: 400, total: null },
      }),
      null,
    ],
    ["a sync that starts", onlineStatus({ syncing: true, syncId: 1 }), null],
    [
      "a download that the researcher stopped",
      onlineStatus({ problem: { _tag: "stopped", message: "stopped" } }),
      settings(ONLINE_STATUS_ROW),
    ],
    [
      "an online library that has not synced yet",
      onlineStatus(),
      settings(ONLINE_STATUS_ROW),
    ],
    [
      "a download that failed",
      onlineStatus({ problem: { _tag: "network", message: "offline" } }),
      settings(ONLINE_STATUS_ROW),
    ],
  ])("shows the status of the online library for %s", (_, status, target) => {
    const waiting = awaitingCopyOf(status);
    expect(waiting).not.toBeNull();
    const guidance = searchGuidance(waiting!);
    expect(guidance).not.toBeNull();
    expect(guidance?.action?.target ?? null).toEqual(target);
  });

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
