// @vitest-environment happy-dom
import { Context, Effect, Stream } from "effect";
import type {
  App,
  SettingDefinitionItem,
  SettingTab,
  SettingsModal,
} from "obsidian";
import { expect, it, vi } from "vitest";

import { PandocEngine } from "@zotlit/citations/obsidian/pandoc/service.ts";
import { revealSetting } from "@zotlit/obsidian-kit/open-settings.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { LocalServer } from "@zotlit/plugin-services/core/local-server/service.ts";
import { AttachmentImport } from "@zotlit/plugin-services/desktop/attachment-import/service.ts";
import { ItemLookup } from "@zotlit/plugin-services/obsidian/item-lookup/service.ts";
import { LanguagePack } from "@zotlit/plugin-services/obsidian/language-pack/service.ts";
import { LibraryScope } from "@zotlit/plugin-services/obsidian/library-scope/service.ts";
import type { SettingTabContext } from "@zotlit/plugin-services/obsidian/setting-tab/context.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import {
  settingDefinitions,
  settingTabContext,
} from "@zotlit/plugin-shell/obsidian/setting-tab/tab.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";

import { profileRowServices, testSettingTab } from "./__fixtures__.ts";

import { features } from "#features.ts";
import { host } from "#host.ts";
import { mobileFeatures } from "#obsidian/mobile/features.ts";
import { mobileHost } from "#obsidian/mobile/host.ts";
import { defaults } from "#obsidian/settings/schema.ts";

function ctx(): SettingTabContext {
  return stubService<SettingTabContext>("SettingTabContext", {
    tab: testSettingTab(
      profileRowServices().pipe(
        Context.add(
          LibraryScope,
          LibraryScope.of({
            state: cannotFail(
              "The id test reads no Library Scope",
              "state was read",
            ),
            changes: Stream.empty,
            current: Effect.succeed(null),
            settled: Effect.void,
            effective: Effect.succeed({ mode: "all" }),
            invalid: Effect.succeed(false),
            libraries: Effect.succeed([]),
            libraryRows: Effect.succeed(null),
            resolveLibraries: () =>
              cannotFail(
                "The id test resolves no Library Scope",
                "resolveLibraries was called",
              ),
          }),
        ),
        Context.add(
          PandocEngine,
          stubService<PandocEngine["Service"]>("PandocEngine", {
            current: Effect.succeed({ kind: "pack-absent" }),
            changes: Stream.empty,
          }),
        ),
        Context.add(
          LanguagePack,
          stubService<LanguagePack["Service"]>("LanguagePack", {
            situation: Effect.succeed({ kind: "unavailable" }),
            plugin: "ZotLit",
            endonym: "English",
          }),
        ),
        Context.add(
          PluginSettings,
          stubService<PluginSettings["Service"]>("PluginSettings", {
            current: Effect.succeed(defaults),
            changes: Stream.empty,
          }),
        ),
        Context.add(
          LocalServer,
          stubService<LocalServer["Service"]>("LocalServer", {
            effectivePort: Effect.succeed(null),
            effectivePortChanges: Stream.empty,
          }),
        ),
        Context.add(
          AttachmentImport,
          stubService<AttachmentImport["Service"]>("AttachmentImport", {
            approvedFolders: Effect.succeed([]),
          }),
        ),
        Context.add(
          ItemLookup,
          stubService<ItemLookup["Service"]>("ItemLookup", {
            stateChanges: Stream.empty,
          }),
        ),
      ),
    ).tab,
    app: stubService<SettingTabContext["app"]>("App", {
      vault: stubService<SettingTabContext["app"]["vault"]>("Vault", {
        getFileByPath: () => null,
        adapter: stubService<SettingTabContext["app"]["vault"]["adapter"]>(
          "DataAdapter",
          {},
        ),
      }),
      internalPlugins: stubService<SettingTabContext["app"]["internalPlugins"]>(
        "InternalPlugins",
        { getEnabledPluginById: () => null },
      ),
      loadLocalStorage: () => null,
      saveLocalStorage: () => {},
    }),
    manifest: stubService<SettingTabContext["manifest"]>("PluginManifest", {
      version: "0.0.0",
      dir: "plugins/zotlit",
    }),
  });
}

function check(label: string, items: readonly SettingDefinitionItem[]): void {
  const seen = new Map<string, number>();
  items.forEach((item, index) => {
    const id = (item as { id?: string }).id;
    expect(id, `${label}: item ${index} missing id`).toBeTruthy();
    const prior = seen.get(id!);
    expect(
      prior,
      `${label}: duplicate id "${id}" at ${prior} and ${index}`,
    ).toBeUndefined();
    seen.set(id!, index);
    visited += 1;
  });

  for (const item of items) {
    if (!("type" in item)) continue;
    const group = item;
    if (group.items) {
      check(`${label} > ${group.type}:${item.id}`, group.items);
    }
  }
}

function realTree(c: SettingTabContext): SettingDefinitionItem[] {
  return settingDefinitions(
    settingTabContext(c, c, features),
    features,
    host.settingTab,
  );
}

let visited = 0;

it("every setting definition carries an id unique among its siblings", () => {
  check("root", realTree(ctx()));
  expect(visited).toBeGreaterThan(100);
});

function outline(items: readonly SettingDefinitionItem[], depth = 0): string[] {
  return items.flatMap((item) => [
    `${"  ".repeat(depth)}${(item as { id?: string }).id}`,
    ...("type" in item && item.items ? outline(item.items, depth + 1) : []),
  ]);
}

it("places every page and row of the composed tab in its order", () => {
  expect(outline(realTree(ctx())).join("\n")).toMatchSnapshot();
});

function mobileTree(c: SettingTabContext): SettingDefinitionItem[] {
  return settingDefinitions(
    settingTabContext(c, c, mobileFeatures),
    mobileFeatures,
    mobileHost.settingTab,
  );
}

it("places every page and row of the Mobile tab in its order", () => {
  expect(outline(mobileTree(ctx())).join("\n")).toMatchSnapshot();
});

it("shows the local server rows on desktop only, where a local server runs", () => {
  const group = "settings_advanced_local_server";
  expect(outline(realTree(ctx())).map((id) => id.trim())).toContain(group);
  expect(outline(mobileTree(ctx())).map((id) => id.trim())).not.toContain(
    group,
  );
});

const TAB_ID = "zotlit";

const DEEP_LINKED_ROWS = [
  ["settings_zotero_editing", "services/plugin-runtime.ts"],
  ["settings_citation_references_style", "zt-main.ts, views/references"],
  ["settings_library_scope", "zt-main.ts"],
  ["settings_citation_engine", "views/references/register.ts"],
  ["settings_search_tokenizer", "the index line of the Search View"],
  ["settings_online_status", "the index line of the Search View"],
  ["settings_search_index", "the index line of the Search View"],
] as const;

it.each(DEEP_LINKED_ROWS)(
  "the deep link to %s reaches a row the tab renders (%s)",
  (settingId) => {
    const tab = stubService<SettingTab>("SettingTab", {
      id: TAB_ID,
      settingItems: realTree(ctx()),
      getElementForDefinition: () => undefined,
    });
    const setting = {
      open: vi.fn(),
      openTabById: vi.fn(() => tab),
      navigateToSearchResult: vi.fn(),
      scrollToDefinition: vi.fn(),
      getCurrentPageEl: () => undefined,
    };

    const app = stubService<App>("App", {
      setting: stubService<SettingsModal>("SettingsModal", setting),
    });
    revealSetting(app, TAB_ID, settingId);

    expect(setting.scrollToDefinition).toHaveBeenCalledOnce();
    expect(setting.scrollToDefinition.mock.calls[0]![1]).toMatchObject({
      id: settingId,
    });
  },
);

const SETTINGS_WORD =
  /(?<![\p{L}\p{N}_])(?:settings|options)(?![\p{L}\p{N}_])/iu;

function groupHeadings(items: readonly SettingDefinitionItem[]): string[] {
  return items.flatMap((item) =>
    "type" in item
      ? [
          ...(item.type !== "page" && item.heading ? [item.heading] : []),
          ...(item.items ? groupHeadings(item.items) : []),
        ]
      : [],
  );
}

it.each([
  ["desktop", realTree],
  ["Mobile", mobileTree],
] as const)(
  "names each group heading of the %s tab by its subject",
  (_, tree) => {
    for (const heading of groupHeadings(tree(ctx()))) {
      const subject = heading.trim().toLowerCase();
      expect(
        SETTINGS_WORD.test(heading) ||
          subject === "general" ||
          subject === "zotlit",
        `Heading "${heading}": name its subject, as "Advanced"; leave out "settings", "options", "General" and the plugin name.`,
      ).toBe(false);
    }
  },
);
