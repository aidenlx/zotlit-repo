import type { SliceSettings } from "#core/settings/slice.ts";
import { Schema } from "effect";

import { settingsSlice } from "#core/settings/slice.ts";

export const itemLookupSettings = settingsSlice(
  {
    "citation.show-citekey-in-suggester": Schema.Boolean,
  },
  { "citation.show-citekey-in-suggester": false },
);

declare module "#core/settings/schema.ts" {
  // oxlint-disable-next-line typescript/no-empty-object-type -- the slice adds its keys by declaration merging
  interface SettingsRegistry extends SliceSettings<typeof itemLookupSettings> {}
}
