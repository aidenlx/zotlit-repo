import { Effect, Schema } from "effect";

import { settingsSlice } from "@zotlit/plugin-services/core/settings/slice.ts";
import type { SliceSettings } from "@zotlit/plugin-services/core/settings/slice.ts";
import {
  autoTrimSchema,
  DEFAULT_AUTO_TRIM,
  frontmatterFieldSchema,
} from "@zotlit/templates/constants";

import { DEFAULT_FRONTMATTER_FIELDS } from "./defaults.ts";

const frontmatterFieldsSchema = Schema.Array(frontmatterFieldSchema).check(
  Schema.makeFilter(
    (fields: ReadonlyArray<{ readonly key: string }>) =>
      fields.every(
        (item, index) =>
          fields.findIndex((field) => field.key === item.key) === index,
      ) || "Duplicate frontmatter key",
  ),
);

export const templateSettings = settingsSlice(
  {
    "note.template-conversion-pending": Schema.Boolean,
    "note.template-conversion-result": Schema.NullOr(
      Schema.Struct({
        document: Schema.NullOr(Schema.String.check(Schema.isNonEmpty())),
        trashed: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
        pendingCleanup: Schema.Array(Schema.String).pipe(
          Schema.withDecodingDefault(Effect.succeed([])),
        ),
      }),
    ),
    "note.frontmatter-fields": frontmatterFieldsSchema,
    "template.folder": Schema.String,
    "template.auto-trim-leading": autoTrimSchema,
    "template.auto-trim-trailing": autoTrimSchema,
  },
  {
    "note.template-conversion-pending": false,
    "note.template-conversion-result": null,
    "note.frontmatter-fields": DEFAULT_FRONTMATTER_FIELDS,
    "template.folder": "templates",
    "template.auto-trim-leading": DEFAULT_AUTO_TRIM.leading,
    "template.auto-trim-trailing": DEFAULT_AUTO_TRIM.trailing,
  },
);

declare module "@zotlit/plugin-services/core/settings/schema.ts" {
  // oxlint-disable-next-line typescript/no-empty-object-type -- the slice adds its keys by declaration merging
  interface SettingsRegistry extends SliceSettings<typeof templateSettings> {}
}
