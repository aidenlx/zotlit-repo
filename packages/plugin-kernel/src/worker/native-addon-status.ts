import { Schema } from "effect";

export const NativeAddonStatusSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("ready"), library: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal("unsupported-platform"),
    platform: Schema.String,
  }),
  Schema.Struct({ kind: Schema.Literal("failed"), detail: Schema.String }),
]);
export type NativeAddonStatus = typeof NativeAddonStatusSchema.Type;
