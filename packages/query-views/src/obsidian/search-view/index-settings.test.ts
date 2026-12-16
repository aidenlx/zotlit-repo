import { expect, it } from "vitest";

import { indexLineRow } from "./index-settings.ts";

it("opens the settings row that says why an index is unavailable, and no row for an index that works", () => {
  expect(
    (["search-tokenizer", "sqlite-engine", "index"] as const).map((reason) =>
      indexLineRow({ _tag: "Unavailable", reason }),
    ),
  ).toEqual([
    "settings_search_tokenizer",
    "settings_online_status",
    "settings_search_index",
  ]);
  expect(indexLineRow({ _tag: "Building", done: 1, total: 9 })).toBeNull();
  expect(indexLineRow({ _tag: "Updating" })).toBeNull();
  expect(indexLineRow({ _tag: "Cut", cut: { cause: "matches" } })).toBeNull();
});
