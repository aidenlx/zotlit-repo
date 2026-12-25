import type { App } from "obsidian";
import { afterEach, expect, it } from "vitest";

import {
  resetMockPlatform,
  setMockPlatform,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import type { SettingTabContext } from "@zotlit/plugin-services/obsidian/setting-tab/context.ts";

import { citationsPageItems } from "./settings-page.ts";

import { testSettingTab } from "#__fixtures__/setting-tab.ts";

afterEach(() => resetMockPlatform());

const pageContext = () =>
  stubService<SettingTabContext>("SettingTabContext", {
    tab: testSettingTab().tab,
    app: stubService<App>("App", {
      internalPlugins: stubService<App["internalPlugins"]>("InternalPlugins", {
        getEnabledPluginById: () => null,
      }),
    }),
    slot: () => [],
  });

it.each([
  [true, false],
  [false, true],
])("with a phone %s, offers the hover settings %s", (isPhone, offered) => {
  setMockPlatform({ isPhone });
  const ids = citationsPageItems(pageContext()).map(({ id }) => id);
  expect(ids).toContain("settings_citation_editor");
  expect(ids.includes("settings_citation_hover")).toBe(offered);
});

it.each([
  [true, false],
  [false, true],
])(
  "on a mobile device %s, offers the Pandoc engine row %s, as ZotLit Pandoc Pack is for desktop only",
  (isMobile, offered) => {
    setMockPlatform({ isMobile });
    const references = citationsPageItems(pageContext()).find(
      ({ id }) => id === "settings_citation_references",
    );
    const ids =
      references && "items" in references
        ? (references.items ?? []).map(({ id }) => id)
        : [];
    expect(ids).toContain("settings_citation_locale");
    expect(ids.includes("settings_citation_engine")).toBe(offered);
  },
);
