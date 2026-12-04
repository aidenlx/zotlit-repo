import { expect, it } from "vitest";

import type { ReleaseSnapshot } from "./release-data.ts";
import { hasReleaseFacts, hasRepoStats } from "./release-facts.ts";

const snapshot: ReleaseSnapshot = {
  obsidian: {
    stable: {
      version: "2.0.0",
      notesUrl: "notes",
      requires: "Obsidian ≥ 1.13.0",
    },
    "pre-release": null,
  },
  zotero: {
    stable: { empty: "not yet released" },
    "pre-release": { empty: "no pre-release available" },
  },
  companion: { stable: null, "pre-release": null },
};

it("counts a snapshot with a ledger entry as release facts", () => {
  expect(hasReleaseFacts(snapshot)).toBe(true);
});

it("counts a snapshot without a ledger entry or download as empty", () => {
  expect(
    hasReleaseFacts({
      ...snapshot,
      obsidian: { stable: null, "pre-release": null },
    }),
  ).toBe(false);
});

it("counts repo stats with no counter as empty", () => {
  expect(hasRepoStats({ stars: null, downloads: null })).toBe(false);
  expect(hasRepoStats({ stars: 3, downloads: null })).toBe(true);
});
