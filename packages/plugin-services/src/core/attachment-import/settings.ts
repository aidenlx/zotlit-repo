import type { SliceSettings } from "#core/settings/slice.ts";
import { Schema } from "effect";

import { settingsSlice } from "#core/settings/slice.ts";

export const attachmentSettings = settingsSlice(
  {
    "attachment.folder-path": Schema.NullOr(Schema.String),
    "attachment.zotero-images": Schema.Literals(["copy", "link"]),
  },
  {
    "attachment.folder-path": null,
    "attachment.zotero-images": "copy",
  },
);

declare module "#core/settings/schema.ts" {
  // oxlint-disable-next-line typescript/no-empty-object-type -- the slice adds its keys by declaration merging
  interface SettingsRegistry extends SliceSettings<typeof attachmentSettings> {}
}
