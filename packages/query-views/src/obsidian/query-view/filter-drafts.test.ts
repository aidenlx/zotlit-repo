import { expect, it } from "vitest";

import type { FilterDraft } from "@zotlit/template-workbench/obsidian/workbench-ui/index.tsx";

import { FilterDrafts } from "./filter-drafts.ts";

const draft = (): FilterDraft => ({
  kind: "group",
  match: "all",
  conditions: [],
});

it("gives an unfinished condition back only to the view that it was started in, and one of all views to each view", () => {
  const drafts = new FilterDrafts();
  const [ofAlpha, ofEveryView] = [draft(), draft()];
  drafts.of("Alpha").set("view", ofAlpha);
  drafts.of("Alpha").set("all", ofEveryView);
  expect(drafts.of("Beta").get("view")).toBeUndefined();
  expect(drafts.of("Beta").get("all")).toBe(ofEveryView);
  expect(drafts.of("Alpha").get("view")).toBe(ofAlpha);
});
