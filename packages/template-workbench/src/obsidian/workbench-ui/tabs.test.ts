import { describe, expect, it } from "vitest";

import * as m from "@zotlit/plugin-messages/messages.ts";

import { enabledTabs, tabDisabled, tabLabel, tabsFor } from "./tabs.ts";

describe("Workbench document tabs", () => {
  it.each([
    ["citation", ["citation"], [m.workbench_tab_citation()]],
    ["partial", ["partial"], [m.workbench_tab_partial()]],
    [
      "profile",
      ["note", "properties", "annotation", "name", "match", "profile"],
      [
        m.workbench_tab_note(),
        m.workbench_tab_properties(),
        m.workbench_tab_annotation(),
        m.workbench_tab_name_and_folder(),
        m.workbench_tab_match(),
        m.workbench_tab_profile(),
      ],
    ],
  ] as const)("gives %s its exact tabs and labels", (kind, tabs, labels) => {
    expect(tabsFor(kind)).toEqual(tabs);
    expect(tabsFor(kind).map(tabLabel)).toEqual(labels);
  });

  it("keeps Match unavailable for Default even when invalid source has no manifest identity", () => {
    const tabs = tabsFor("profile");
    expect(enabledTabs(tabs, true)).not.toContain("match");
    expect(tabDisabled("match", { editor: true, defaultProfile: true })).toBe(
      true,
    );
    expect(tabDisabled("name", { editor: true, defaultProfile: true })).toBe(
      false,
    );
  });
});
