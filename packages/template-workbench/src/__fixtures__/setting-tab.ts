import { Layer } from "effect";

import { layerUnreadViewServices } from "@zotlit/notes/__fixtures__/view-atoms.ts";
import { LinkNotes } from "@zotlit/notes/desktop/link-notes/service.ts";
import { settingTabHarness } from "@zotlit/plugin-services/__fixtures__/setting-tab-harness.ts";
import { unimplementedPlatformTabServices } from "@zotlit/plugin-services/__fixtures__/setting-tab-services.ts";
import { PackGate } from "@zotlit/plugin-shell/obsidian/pack-gate.ts";

import { Customize } from "#desktop/view/customize.ts";

export const unimplementedTabServices = Layer.mergeAll(
  Layer.mock(PackGate, {}),
  layerUnreadViewServices,
  unimplementedPlatformTabServices,
  Layer.mock(Customize)({}),
  Layer.mock(LinkNotes)({}),
);

export const { scopedSettingTab, rebuildingSettingTab, testSettingTab } =
  settingTabHarness(unimplementedTabServices);
