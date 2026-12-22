import { expect, it } from "@effect/vitest";
import { DateTime } from "effect";

import { otherFolderWords } from "./settings-rows.ts";
import type { StoredReplicaFolder } from "./stored-replica.ts";

const folder = (holds: StoredReplicaFolder["holds"]): StoredReplicaFolder => ({
  id: "removedvault0001",
  holds,
  bytes: 0,
  changed: DateTime.makeUnsafe("2026-09-03T10:30:00Z"),
});

it("asks to remove a folder that another vault may use, a gone vault's folder and a search index each with its own warning", () => {
  const contents = [
    otherFolderWords("other-folders", folder("library")).content,
    otherFolderWords("gone-vaults", folder("library")).content,
    otherFolderWords("gone-vaults", folder("search-index")).content,
  ];
  expect(new Set(contents).size).toBe(3);
});
