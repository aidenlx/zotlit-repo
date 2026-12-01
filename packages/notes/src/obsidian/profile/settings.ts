import { Effect, Schema } from "effect";

import { settingsSlice } from "@zotlit/plugin-services/core/settings/slice.ts";
import type { SliceSettings } from "@zotlit/plugin-services/core/settings/slice.ts";
import type {
  PluginSettings,
  SettingsMutationError,
} from "@zotlit/plugin-services/obsidian/settings/service.ts";

import type { ResolvedLiteratureNoteProfileBindings } from "./bindings.ts";

const defaultLiteratureNoteProfileSchema = Schema.Struct({
  bindings: Schema.Struct({
    "note.literature-folder": Schema.String,
    "citation.references-style": Schema.NullOr(Schema.String),
    "note.import-folder": Schema.String,
    "note.import-colored-highlights": Schema.Boolean,
    "note.import-annotations-as-template": Schema.Boolean,
  }),
});

export type DefaultLiteratureNoteProfile =
  typeof defaultLiteratureNoteProfileSchema.Type;

export const DEFAULT_LITERATURE_NOTE_PROFILE = Object.freeze({
  bindings: Object.freeze({
    "note.literature-folder": "literatures",
    "citation.references-style": null,
    "note.import-folder": "zotero_notes",
    "note.import-colored-highlights": false,
    "note.import-annotations-as-template": false,
  }),
}) satisfies DefaultLiteratureNoteProfile;

export const profileSettings = settingsSlice(
  { "note.default-profile": defaultLiteratureNoteProfileSchema },
  { "note.default-profile": DEFAULT_LITERATURE_NOTE_PROFILE },
);

declare module "@zotlit/plugin-services/core/settings/schema.ts" {
  // oxlint-disable-next-line typescript/no-empty-object-type -- the slice adds its keys by declaration merging
  interface SettingsRegistry extends SliceSettings<typeof profileSettings> {}
}

export const updateDefaultLiteratureNoteProfileBindings = Effect.fn(
  "PluginSettings.updateDefaultLiteratureNoteProfileBindings",
)(function* (
  settings: Pick<PluginSettings["Service"], "update">,
  patch: Partial<ResolvedLiteratureNoteProfileBindings>,
): Effect.fn.Return<void, SettingsMutationError> {
  yield* settings.update((current) => ({
    "note.default-profile": {
      ...current["note.default-profile"],
      bindings: { ...current["note.default-profile"].bindings, ...patch },
    },
  }));
});
