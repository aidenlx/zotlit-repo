// The tab service over the services this package's tab rows read, for their
// tests: the platform's stand-ins and this package's view services. A host's
// program registers more services, which these tests never read.
import { Layer } from "effect";

import { settingTabHarness } from "@zotlit/plugin-services/__fixtures__/setting-tab-harness.ts";
import { unimplementedPlatformTabServices } from "@zotlit/plugin-services/__fixtures__/setting-tab-services.ts";

import { layerUnreadViewServices } from "#__fixtures__/view-atoms.ts";
import { LinkNotes } from "#desktop/link-notes/service.ts";

/** Every service this package's tab rows read, with no member implemented. */
export const unimplementedTabServices = Layer.mergeAll(
  layerUnreadViewServices,
  unimplementedPlatformTabServices,
  Layer.mock(LinkNotes)({}),
);

export const { scopedSettingTab, rebuildingSettingTab, testSettingTab } =
  settingTabHarness(unimplementedTabServices);
