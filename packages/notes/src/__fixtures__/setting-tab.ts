import { Layer } from "effect";

import { settingTabHarness } from "@zotlit/plugin-services/__fixtures__/setting-tab-harness.ts";
import { unimplementedPlatformTabServices } from "@zotlit/plugin-services/__fixtures__/setting-tab-services.ts";
import { PackGate } from "@zotlit/plugin-shell/obsidian/pack-gate.ts";

import { layerUnreadViewServices } from "#__fixtures__/view-atoms.ts";
import { LinkNotes } from "#desktop/link-notes/service.ts";

export const unimplementedTabServices = Layer.mergeAll(
  Layer.mock(PackGate, {}),
  layerUnreadViewServices,
  unimplementedPlatformTabServices,
  Layer.mock(LinkNotes)({}),
);

export const { scopedSettingTab, rebuildingSettingTab, testSettingTab } =
  settingTabHarness(unimplementedTabServices);
