import type { logSettings } from "#core/log/settings.ts";
import type { Schema } from "effect";

import type { SliceSettings } from "./slice.ts";

// oxlint-disable-next-line typescript/no-empty-object-type -- the slices add their keys by declaration merging
export interface SettingsRegistry extends SliceSettings<typeof logSettings> {}

export type Settings = SettingsRegistry;

export interface SettingsDefinition {
  readonly schema: Schema.Decoder<Settings> & {
    readonly fields: {
      readonly [K in keyof Settings]: Schema.Decoder<Settings[K]>;
    };
  };
  readonly defaults: Readonly<Settings>;
}
