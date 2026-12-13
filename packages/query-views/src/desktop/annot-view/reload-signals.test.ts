import { expect, it } from "vitest";

import { sameAnnotViewState } from "@zotlit/annotations/obsidian/annot-view/model.ts";

import { revisionAffectsRows } from "#obsidian/query-view/datasets.ts";

it("keeps the load for the same view state and reruns Annotation rows for a database change", () => {
  const state = {
    followMode: "active-tab" as const,
    previousMode: "active-tab" as const,
    pinnedItemKey: null,
  };
  expect(sameAnnotViewState(state, { ...state })).toBe(true);
  expect(revisionAffectsRows("database", "annotations", undefined)).toBe(true);
});
