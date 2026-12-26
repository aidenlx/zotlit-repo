import { Layer } from "effect";

import { settingTabHarness } from "@zotlit/plugin-services/__fixtures__/setting-tab-harness.ts";
import { unimplementedPlatformTabServices } from "@zotlit/plugin-services/__fixtures__/setting-tab-services.ts";
import { PackGate } from "@zotlit/plugin-shell/obsidian/pack-gate.ts";

import { layerUnreadViewServices } from "#__fixtures__/view-atoms.ts";
import { PandocFilter } from "#desktop/pandoc/filter-source.ts";

export const unimplementedTabServices = Layer.mergeAll(
  layerUnreadViewServices,
  unimplementedPlatformTabServices,
  Layer.mock(PandocFilter, {}),
  Layer.mock(PackGate, {}),
);

export const { scopedSettingTab, rebuildingSettingTab, testSettingTab } =
  settingTabHarness(unimplementedTabServices);
