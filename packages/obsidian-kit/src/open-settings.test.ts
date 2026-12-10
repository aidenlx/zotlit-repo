import type {
  App,
  SettingDefinition,
  SettingDefinitionItem,
  SettingDefinitionPage,
  SettingTab,
  SettingsModal,
} from "obsidian";
import { describe, expect, it, vi } from "vitest";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import {
  openSettingsTab,
  revealSetting,
  showsSettingsTab,
} from "./open-settings.ts";

const TAB_ID = "zotlit";

const style: SettingDefinition = {
  id: "citation_references_style",
  name: "Citation and references style",
};
const engine: SettingDefinition = {
  id: "citation_engine",
  name: "Pandoc engine",
};
const logLevel: SettingDefinition = {
  id: "log_level",
  name: "Log level",
};
const approvedFolder: SettingDefinition = {
  id: "settings_attachment_approved_folder",
  name: "Approved folder",
};

const settingItems: SettingDefinitionItem[] = [
  logLevel,
  {
    type: "group",
    id: "settings_pages",
    items: [
      {
        type: "page",
        id: "settings_page_citations",
        name: "Citations",
        items: [
          {
            type: "group",
            id: "settings_citation_references",
            heading: "References",
            items: [style, engine],
          },
        ],
      },
      {
        type: "page",
        id: "settings_page_attachments",
        name: "Attachments",
        items: [
          {
            type: "page",
            id: "settings_attachment_approved",
            name: "Approved folders",
            items: [approvedFolder],
          },
        ],
      },
    ],
  },
];

function createSettingsModal(items = settingItems) {
  const tab = stubService<SettingTab>("SettingTab", {
    id: TAB_ID,
    settingItems: items,
  });
  const setting = {
    open: vi.fn(),
    openTabById: vi.fn((id: string) => (id === TAB_ID ? tab : null)),
    navigateToSearchResult: vi.fn<SettingsModal["navigateToSearchResult"]>(),
    scrollToDefinition: vi.fn(),
  };
  return {
    app: stubService<App>("App", {
      setting: stubService<SettingsModal>("SettingsModal", setting),
    }),
    setting,
    tab,
  };
}

// Transcribes Obsidian's private path resolution. Verify a change to that
// behavior in the running app.
function resolvePage(
  items: SettingDefinitionItem[],
  pagePath: readonly string[],
): SettingDefinitionPage | null {
  const [head, ...rest] = pagePath;
  if (head === undefined) return null;
  for (const item of items) {
    if (!("type" in item)) continue;
    if (item.type === "page") {
      if (item.id !== head) continue;
      if (rest.length === 0) return item;
      return item.items ? resolvePage(item.items, rest) : null;
    }
    const hit =
      "items" in item && item.items && resolvePage(item.items, pagePath);
    if (hit != null && hit !== false) return hit;
  }
  return null;
}

function pagePathOf(
  setting: ReturnType<typeof createSettingsModal>["setting"],
): string[] {
  const [group] = setting.navigateToSearchResult.mock.calls[0]!;
  return group.pagePath;
}

describe("openSettingsTab", () => {
  it("opens the tab and descends the page path", () => {
    const { app, setting, tab } = createSettingsModal();

    openSettingsTab(app, TAB_ID, [
      "settings_page_attachments",
      "settings_attachment_approved",
    ]);

    expect(setting.open).toHaveBeenCalledOnce();
    expect(setting.openTabById).toHaveBeenCalledExactlyOnceWith(TAB_ID);
    expect(setting.navigateToSearchResult).toHaveBeenCalledExactlyOnceWith({
      tab,
      pagePath: ["settings_page_attachments", "settings_attachment_approved"],
    });
    expect(resolvePage(settingItems, pagePathOf(setting))?.id).toBe(
      "settings_attachment_approved",
    );
  });

  it("opens the tab alone with an empty path", () => {
    const { app, setting } = createSettingsModal();

    openSettingsTab(app, TAB_ID);

    expect(setting.open).toHaveBeenCalledOnce();
    expect(setting.navigateToSearchResult).not.toHaveBeenCalled();
  });

  it("opens the modal alone when the tab id is unknown", () => {
    const { app, setting } = createSettingsModal();

    openSettingsTab(app, "not-installed", ["settings_page_citations"]);

    expect(setting.open).toHaveBeenCalledOnce();
    expect(setting.navigateToSearchResult).not.toHaveBeenCalled();
  });
});

describe("revealSetting", () => {
  it("opens the tab, descends to the row's page, and flashes the row", () => {
    const { app, setting, tab } = createSettingsModal();

    revealSetting(app, TAB_ID, style.id);

    expect(setting.open).toHaveBeenCalledOnce();
    expect(setting.openTabById).toHaveBeenCalledExactlyOnceWith(TAB_ID);
    expect(setting.navigateToSearchResult).toHaveBeenCalledExactlyOnceWith({
      tab,
      pagePath: ["settings_page_citations"],
    });
    expect(setting.scrollToDefinition).toHaveBeenCalledExactlyOnceWith(
      tab,
      style,
    );
    expect(
      setting.navigateToSearchResult.mock.invocationCallOrder[0]!,
    ).toBeLessThan(setting.scrollToDefinition.mock.invocationCallOrder[0]!);
  });

  it("names every page down to a row nested two pages deep", () => {
    const { app, setting } = createSettingsModal();

    revealSetting(app, TAB_ID, approvedFolder.id);

    expect(pagePathOf(setting)).toStrictEqual([
      "settings_page_attachments",
      "settings_attachment_approved",
    ]);
  });

  it("reveals a row at the tab root with no page to descend", () => {
    const { app, setting, tab } = createSettingsModal();

    revealSetting(app, TAB_ID, logLevel.id);

    expect(setting.navigateToSearchResult).toHaveBeenCalledExactlyOnceWith({
      tab,
      pagePath: [],
    });
    expect(setting.scrollToDefinition).toHaveBeenCalledExactlyOnceWith(
      tab,
      logLevel,
    );
  });

  it("leaves the modal on the tab when no row carries the id", () => {
    const { app, setting } = createSettingsModal();

    revealSetting(app, TAB_ID, "a_row_this_tab_never_renders");

    expect(setting.open).toHaveBeenCalledOnce();
    expect(setting.navigateToSearchResult).not.toHaveBeenCalled();
    expect(setting.scrollToDefinition).not.toHaveBeenCalled();
  });

  it("opens the modal alone when the tab id is unknown", () => {
    const { app, setting } = createSettingsModal();

    revealSetting(app, "not-installed", style.id);

    expect(setting.open).toHaveBeenCalledOnce();
    expect(setting.navigateToSearchResult).not.toHaveBeenCalled();
    expect(setting.scrollToDefinition).not.toHaveBeenCalled();
  });
});

describe("showsSettingsTab", () => {
  it.each([
    ["the settings show the tab", true, TAB_ID, true],
    ["the settings show another tab", true, "editor", false],
    ["the settings show no tab", true, null, false],
    ["the settings are closed on the tab", false, TAB_ID, false],
  ] as const)("is %s: %s", (...[, isOpen, activeId, expected]) => {
    const app = stubService<App>("App", {
      setting: stubService<SettingsModal>("SettingsModal", {
        isOpen,
        activeTab:
          activeId === null
            ? null
            : stubService<SettingTab>("SettingTab", { id: activeId }),
      }),
    });
    expect(showsSettingsTab(app, TAB_ID)).toBe(expected);
  });
});
