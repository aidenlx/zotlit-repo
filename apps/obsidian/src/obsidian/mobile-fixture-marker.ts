import { Effect, Schema } from "effect";

const markerSchema = Schema.Struct({
  address: Schema.String,
  key: Schema.RedactedFromValue(Schema.String),
  reset: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
});

export const readMobileFixtureMarker = Schema.decodeUnknownSync(
  Schema.fromJsonString(markerSchema),
);
