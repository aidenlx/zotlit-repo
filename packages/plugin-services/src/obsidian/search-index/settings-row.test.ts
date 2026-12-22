import type { SearchState } from "#obsidian/item-lookup/search-state.ts";
import { expect, it } from "vitest";

import { searchIndexLine } from "./settings-row.ts";

import { ONLINE_STATUS_ROW } from "#obsidian/item-lookup/search-component.ts";

it("gives the Search index row no button for an index that is ready, did not start or waits for a download, and keeps the button of the guidance", () => {
  const states: SearchState[] = [
    { _tag: "Ready", updating: false },
    { _tag: "Incomplete", problem: "disk I/O error" },
    { _tag: "AwaitingCopy", text: "10 of 20", syncing: true },
    { _tag: "Unavailable", problem: "The online library is starting" },
  ];
  expect(
    states.map((state) => searchIndexLine(state).action?.target ?? null),
  ).toEqual([null, null, null, { kind: "setting", row: ONLINE_STATUS_ROW }]);
});
