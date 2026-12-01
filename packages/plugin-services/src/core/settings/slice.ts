import { Schema } from "effect";

export type SettingsValue =
  | string
  | number
  | boolean
  | null
  | readonly SettingsValue[]
  | { readonly [key: string]: SettingsValue };

export const jsonValueSchema: Schema.Codec<SettingsValue> = Schema.suspend(
  (): Schema.Codec<SettingsValue> =>
    Schema.Union([
      Schema.String,
      Schema.Finite,
      Schema.Boolean,
      Schema.Null,
      Schema.Array(jsonValueSchema),
      Schema.Record(Schema.String, jsonValueSchema),
    ]),
);

export type SettingsEntries = Record<string, Schema.Decoder<SettingsValue>>;

type EntriesOutput<TEntries extends SettingsEntries> = Schema.Struct.Mutable<
  Schema.Struct.Type<TEntries>
>;

export interface SettingsSlice<TEntries extends SettingsEntries> {
  readonly entries: TEntries;
  readonly defaults: Readonly<EntriesOutput<TEntries>>;
}

export type SliceSettings<TSlice extends SettingsSlice<SettingsEntries>> =
  EntriesOutput<TSlice["entries"]>;

export function settingsSlice<const TEntries extends SettingsEntries>(
  entries: TEntries,
  defaults: EntriesOutput<TEntries>,
): SettingsSlice<TEntries> {
  return { entries, defaults: Object.freeze(defaults) };
}
