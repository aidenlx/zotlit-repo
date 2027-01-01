import type { HoverAction } from "#core/citation-index/settings.ts";
import type { CitationPopoverShape } from "#obsidian/citation-popover/service.ts";
import { Context, Effect, Option, Stream } from "effect";
import type { App, SettingDefinitionGroup } from "obsidian";
import { afterEach, expect, it } from "vitest";

import {
  resetMockPlatform,
  setMockPlatform,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import type { SettingTabContext } from "@zotlit/plugin-services/obsidian/setting-tab/context.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";

import { citationsPageItems } from "./settings-page.ts";

import { testSettingTab } from "#__fixtures__/setting-tab.ts";
import { defaults } from "#__fixtures__/settings.ts";
import { CitationPopover } from "#obsidian/citation-popover/service.ts";

afterEach(() => resetMockPlatform());

const pageContext = ({
  hasPopover = true,
  action = "popover",
}: { hasPopover?: boolean; action?: HoverAction } = {}) =>
  stubService<SettingTabContext>("SettingTabContext", {
    tab: testSettingTab(
      Context.make(
        CitationPopover,
        hasPopover
          ? Option.some(
              stubService<CitationPopoverShape>("CitationPopover", {}),
            )
          : Option.none(),
      ).pipe(
        Context.add(
          PluginSettings,
          stubService<PluginSettings["Service"]>("PluginSettings", {
            current: Effect.succeed({
              ...defaults,
              "citation.hover-action": action,
            }),
            changes: Stream.empty,
          }),
        ),
      ),
    ).tab,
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

function hoverRows(options: Parameters<typeof pageContext>[0]) {
  const hover = citationsPageItems(pageContext(options)).find(
    ({ id }) => id === "settings_citation_hover",
  ) as SettingDefinitionGroup;
  const rows = hover.items ?? [];
  return {
    values: rows.flatMap((row) =>
      "control" in row && row.control?.type === "dropdown"
        ? Object.keys(row.control.options)
        : [],
    ),
    requireMod: rows.flatMap((row) =>
      typeof row.visible === "function" ? [row.visible()] : [],
    ),
  };
}

it("offers the popover and its modifier key on a host with a Citation Popover", () => {
  expect(hoverRows({ hasPopover: true, action: "popover" })).toEqual({
    values: ["off", "popover", "page-preview"],
    requireMod: [true],
  });
});

it.each([
  ["popover", ["off", "popover", "page-preview"]],
  ["off", ["off", "page-preview"]],
  ["page-preview", ["off", "page-preview"]],
] as const)(
  "with no Citation Popover and %s stored, offers the popover only as the stored value",
  (action, values) => {
    expect(hoverRows({ hasPopover: false, action })).toEqual({
      values,
      requireMod: [false],
    });
  },
);
