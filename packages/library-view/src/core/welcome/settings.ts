import { Schema } from "effect";

import { settingsSlice } from "@zotlit/plugin-services/core/settings/slice.ts";
import type { SliceSettings } from "@zotlit/plugin-services/core/settings/slice.ts";

export const welcomeSettings = settingsSlice(
  {
    "welcome.dismissed": Schema.Boolean,
    "welcome.requested": Schema.Boolean,
    "welcome.steps-shown": Schema.Boolean,
  },
  {
    "welcome.dismissed": false,
    "welcome.requested": false,
    "welcome.steps-shown": false,
  },
);

declare module "@zotlit/plugin-services/core/settings/schema.ts" {
  // oxlint-disable-next-line typescript/no-empty-object-type -- the slice adds its keys by declaration merging
  interface SettingsRegistry extends SliceSettings<typeof welcomeSettings> {}
}
