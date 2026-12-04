import type { SliceSettings } from "#core/settings/slice.ts";
import { Schema } from "effect";

import { ZOTERO_LOCALES } from "@zotlit/zotero-compat";

import { settingsSlice } from "#core/settings/slice.ts";

const zoteroReadMode = Schema.Literals([
  "auto",
  "reflink",
  "copy",
  "immutable",
]);
export type ZoteroReadMode = typeof zoteroReadMode.Type;

export const AUTOMATIC_ZOTERO_LANGUAGE = "auto";

export const databaseSettings = settingsSlice(
  {
    "zotero.auto-refresh": Schema.Boolean,
    "zotero.read-mode": zoteroReadMode,
    "zotero.language": Schema.Union([
      Schema.Literal(AUTOMATIC_ZOTERO_LANGUAGE),
      Schema.Literals(ZOTERO_LOCALES),
    ]),
  },
  {
    "zotero.auto-refresh": true,
    "zotero.read-mode": "auto",
    "zotero.language": AUTOMATIC_ZOTERO_LANGUAGE,
  },
);

declare module "#core/settings/schema.ts" {
  // oxlint-disable-next-line typescript/no-empty-object-type -- the slice adds its keys by declaration merging
  interface SettingsRegistry extends SliceSettings<typeof databaseSettings> {}
}
