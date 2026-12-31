import type { Contributed } from "#/core/extensions/contribution.ts";
import type { ListPanel } from "#/core/shell/list-tabs.ts";
import { expect, it } from "vitest";

import { listTabs, openTab, tabAtKey } from "#/core/shell/list-tabs.ts";
import { nothingContributed } from "#/core/state/atoms.ts";

const contributed: Contributed = {
  ...nothingContributed,
  "sidebar-tab": [
    {
      contributionId: 1,
      extension: "zotlit",
      order: 0,
      value: {
        id: "annotations",
        icon: "highlighter",
        name: "Annotations",
        key: "m",
        content: { mount: () => ({ saveAndUnmount: () => Promise.resolve() }) },
        thumbnailMarks: [],
      },
    },
  ],
};
const tabs = listTabs(contributed);
const opened = (panel: ListPanel, from = tabs) => openTab(from, panel).panel;

it("puts the tabs of the extensions after Pages and Contents", () => {
  expect(tabs.map(({ panel }) => panel)).toEqual([
    "thumbnails",
    "outline",
    "zotlit:annotations",
  ]);
});

it("opens the first tab in place of a stored one whose extension is not there", () => {
  expect(opened("zotlit:annotations")).toBe("zotlit:annotations");
  const alone = listTabs(nothingContributed);
  expect(opened("zotlit:annotations", alone)).toBe("thumbnails");
  expect(opened("outline", alone)).toBe("outline");
});

it("finds a tab by its key", () => {
  const at = (key: string) => tabAtKey(tabs, key)?.panel;
  expect(["p", "t", "m", "x"].map(at)).toEqual([
    "thumbnails",
    "outline",
    "zotlit:annotations",
    undefined,
  ]);
});
