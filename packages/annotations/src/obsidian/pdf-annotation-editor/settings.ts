import { Schema } from "effect";

import { settingsSlice } from "@zotlit/plugin-services/core/settings/slice.ts";
import type { SliceSettings } from "@zotlit/plugin-services/core/settings/slice.ts";

import {
  annotationToolColorsSchema,
  TOOL_SIZES,
  toolSizeSchema,
} from "./tools.ts";

export const readerSettings = settingsSlice(
  {
    "reader.focus-annot-view": Schema.Boolean,
    "reader.open-file-links": Schema.Boolean,
    "reader.open-annotation-links": Schema.Boolean,
    "reader.annotation-colors": annotationToolColorsSchema,
    "reader.recent-colors": Schema.mutable(Schema.Array(Schema.String)),
    "reader.ink-width": toolSizeSchema("ink"),
    "reader.text-font-size": toolSizeSchema("text"),
  },
  {
    "reader.focus-annot-view": true,
    "reader.open-file-links": true,
    "reader.open-annotation-links": true,
    "reader.annotation-colors": {},
    "reader.recent-colors": [],
    "reader.ink-width": TOOL_SIZES.ink.default,
    "reader.text-font-size": TOOL_SIZES.text.default,
  },
);

declare module "@zotlit/plugin-services/core/settings/schema.ts" {
  // oxlint-disable-next-line typescript/no-empty-object-type -- the slice adds its keys by declaration merging
  interface SettingsRegistry extends SliceSettings<typeof readerSettings> {}
}
