import type { SearchState } from "#obsidian/item-lookup/search-state.ts";
import { describe, expect, it } from "vitest";

import * as m from "@zotlit/plugin-messages/messages.ts";

import { searchIndexLine } from "./settings-row.ts";

import { ONLINE_STATUS_ROW } from "#obsidian/item-lookup/search-component.ts";

describe("the line of the Search index row", () => {
  it.each<[string, SearchState, () => string]>([
    [
      "an index that no search has opened yet",
      { _tag: "Idle" },
      () => m.settings_search_index_checking(),
    ],
    [
      "an index that is ready",
      { _tag: "Ready", updating: false },
      () => m.settings_search_index_ready(),
    ],
    [
      "an index that did not start",
      { _tag: "Incomplete", problem: "disk I/O error" },
      () =>
        m.settings_resource_pack_status_failed({ detail: "disk I/O error" }),
    ],
    [
      "a build of the index",
      { _tag: "Building", done: 160, total: 400 },
      () => m.item_search_index_building({ done: 160, total: 400 }),
    ],
    [
      "an online library that has no downloaded copy yet",
      {
        _tag: "AwaitingCopy",
        text: m.item_search_library_downloading({ done: "10", total: "20" }),
        syncing: true,
      },
      () => m.settings_search_index_waits_for_download(),
    ],
  ])("says the sentence for %s with no button", (_, state, text) => {
    expect(searchIndexLine(state)).toEqual({ text: text(), action: null });
  });

  it("keeps the button that opens another row", () => {
    expect(
      searchIndexLine({
        _tag: "Unavailable",
        problem: "The online library is starting",
      }),
    ).toEqual({
      text: m.item_search_unavailable(),
      action: {
        label: m.item_search_component_open_settings(),
        target: { kind: "setting", row: ONLINE_STATUS_ROW },
      },
    });
  });

  it("keeps the button that opens the page of the pack", () => {
    expect(
      searchIndexLine({
        _tag: "ComponentMissing",
        component: "search-tokenizer",
        cause: { kind: "pack-absent" },
      }),
    ).toEqual({
      text: m.item_search_component_missing(),
      action: {
        label: m.settings_resource_pack_open(),
        target: { kind: "pack-page" },
      },
    });
  });
});
