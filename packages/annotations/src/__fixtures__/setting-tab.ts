import { Layer } from "effect";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import { settingTabHarness } from "@zotlit/plugin-services/__fixtures__/setting-tab-harness.ts";
import { unimplementedPlatformTabServices } from "@zotlit/plugin-services/__fixtures__/setting-tab-services.ts";
import { ZoteroLocalApi } from "@zotlit/plugin-services/obsidian/zotero-local-api/service.ts";
import { PackGate } from "@zotlit/plugin-shell/obsidian/pack-gate.ts";

import { layerUnreadViewServices } from "#__fixtures__/view-atoms.ts";
import { ExcerptDisplays } from "#obsidian/excerpt-image/display.ts";
import { ExcerptImageService } from "#obsidian/excerpt-image/service.ts";
import { PdfTextSync } from "#obsidian/pdf-text/cloud-sync.ts";
import { PdfTextReading } from "#obsidian/pdf-text/service.ts";

export const unimplementedTabServices = Layer.mergeAll(
  Layer.mock(PackGate, {}),
  layerUnreadViewServices,
  unimplementedPlatformTabServices,
  Layer.mock(ZoteroLocalApi)({}),
  Layer.mock(PdfTextReading)({}),
  Layer.mock(PdfTextSync)({}),
  Layer.succeed(
    ExcerptImageService,
    stubService<ExcerptImageService["Service"]>("ExcerptImages", {}),
  ),
  Layer.succeed(
    ExcerptDisplays,
    stubService<ExcerptDisplays["Service"]>("ExcerptDisplays", {}),
  ),
);

export const { scopedSettingTab, rebuildingSettingTab, testSettingTab } =
  settingTabHarness(unimplementedTabServices);
