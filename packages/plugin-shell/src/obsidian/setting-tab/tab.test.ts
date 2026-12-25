import { Effect } from "effect";
import type { Plugin, SettingGroup, SettingGroupItem } from "obsidian";
import { Setting } from "obsidian";
import { describe, expect, it } from "vitest";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import type { SettingTabShape } from "@zotlit/plugin-services/obsidian/setting-tab/effect-tab.ts";

import { ShellSettingTab } from "./tab.ts";

import { defineFeature } from "#obsidian/feature.ts";

describe("the setting tab shell", () => {
  it("runs the effect of a row once each time the tab is shown, not at each render while it shows", () => {
    const runs: unknown[] = [];
    const reload = Effect.void;
    const feature = defineFeature({
      name: "test",
      settingTab: {
        entries: {
          row: (ctx) => [
            {
              id: "row",
              name: "row",
              render: () => ctx.whenShown("row", reload),
            },
          ],
        },
      },
    });
    const tab = new ShellSettingTab(
      stubService<Plugin>("Plugin", {
        app: stubService("App", {}),
        manifest: stubService("Manifest", {}),
      }),
      {
        version: "2.0.0",
        tab: stubService<SettingTabShape>("SettingTab", {
          run: (effect) => {
            runs.push(effect);
            return Promise.resolve();
          },
        }),
      },
      { features: [feature], order: { top: ["row"], pages: [] } },
    );
    const render = () => {
      const [row] = tab.getSettingDefinitions() as SettingGroupItem[];
      if (row !== undefined && "render" in row)
        row.render?.(
          new Setting(stubService<HTMLElement>("HTMLElement", {})),
          stubService<SettingGroup>("SettingGroup", {}),
        );
    };

    render();
    render();
    tab.hide();
    render();
    render();

    expect(runs).toEqual([reload, reload]);
  });

  it("keeps the rows of the other owners when one owner throws", () => {
    const row = (id: string) => [{ id, name: id }];
    const owner = defineFeature({
      name: "owner",
      settingTab: {
        entries: {
          broken: () => {
            throw new Error("The disk is full");
          },
          whole: (ctx) => [...row("whole"), ...ctx.slot("zotero.source")],
        },
        slots: {
          "zotero.source": () => {
            throw new Error("The library is locked");
          },
        },
      },
    });
    const tab = new ShellSettingTab(
      stubService<Plugin>("Plugin", {
        app: stubService("App", {}),
        manifest: stubService("Manifest", {}),
      }),
      {
        version: "2.0.0",
        tab: stubService<SettingTabShape>("SettingTab", {
          run: () => Promise.resolve(),
        }),
      },
      { features: [owner], order: { top: ["broken", "whole"], pages: [] } },
    );

    expect(tab.getSettingDefinitions()).toMatchObject([
      { id: "settings_failed:broken", desc: "The disk is full" },
      { id: "whole" },
      {
        id: "settings_failed:zotero.source:owner",
        desc: "The library is locked",
      },
      { type: "group" },
    ]);
  });
});
