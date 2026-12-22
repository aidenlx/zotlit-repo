import { describe, expect, it } from "vitest";

import { enabledTabs, tabDisabled, tabsFor } from "./tabs.ts";

describe("Workbench document tabs", () => {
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
