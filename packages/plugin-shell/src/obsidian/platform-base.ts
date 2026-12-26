import { logSettings } from "@zotlit/plugin-services/core/log/settings.ts";
import {
  decodeLogLevel,
  encodeLogLevel,
  LOG_LEVEL_KEY,
} from "@zotlit/plugin-services/obsidian/log/settings-rows.ts";

import { defineFeature } from "./feature.ts";
import { advancedPage } from "./setting-pages/advanced.ts";
import { settingCodec } from "./setting-tab/controls.ts";

export const platformBase = defineFeature({
  name: "platform",
  settings: [logSettings],
  settingTab: {
    entries: {
      advanced: (ctx) => [advancedPage(ctx)],
    },
    controls: [
      settingCodec(
        (key) => key === LOG_LEVEL_KEY,
        encodeLogLevel,
        decodeLogLevel,
      ),
    ],
  },
});
