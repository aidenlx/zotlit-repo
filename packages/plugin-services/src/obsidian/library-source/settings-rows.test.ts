import { expect, it } from "@effect/vitest";

import { otherFolderWarning } from "./settings-rows.ts";

it("picks the warning before a removal by the scope of the folder and what it holds", () => {
  expect([
    otherFolderWarning("other-folders", "library"),
    otherFolderWarning("gone-vaults", "library"),
    otherFolderWarning("other-folders", "search-index"),
    otherFolderWarning("gone-vaults", "search-index"),
  ]).toEqual(["shared", "gone-vault", "search-index", "search-index"]);
});
