import { Schema, SchemaTransformation } from "effect";

const debugDirs = {
  profilePath: Schema.optionalKey(Schema.UndefinedOr(Schema.String)),
  dataPath: Schema.optionalKey(Schema.UndefinedOr(Schema.String)),
};

export const dbUpdatedSchema = Schema.Struct({
  ...debugDirs,
  event: Schema.Literal("db/updated"),
});

export const readerAnnotSelectSchema = Schema.Struct({
  ...debugDirs,
  event: Schema.Literal("reader/annot-select"),
  itemID: Schema.Finite,
  attachmentID: Schema.Finite,
  selected: Schema.Array(Schema.Finite),
});

export const readerActiveSchema = Schema.Struct({
  ...debugDirs,
  event: Schema.Literal("reader/active"),
  itemID: Schema.Finite,
  attachmentID: Schema.Finite,
  selected: Schema.Array(Schema.Finite),
});

export const readerInactiveSchema = Schema.Struct({
  ...debugDirs,
  event: Schema.Literal("reader/inactive"),
});

const UNKNOWN_EVENT =
  /^(?!db\/updated$|reader\/annot-select$|reader\/active$|reader\/inactive$)/u;

const unknownEvent = Schema.Struct({
  ...debugDirs,
  event: Schema.String.pipe(
    Schema.check(Schema.isPattern(UNKNOWN_EVENT)),
    Schema.decodeTo(
      Schema.Literal("unknown"),
      SchemaTransformation.transform<"unknown", string>({
        decode: () => "unknown",
        encode: (value) => value,
      }),
    ),
  ),
});

export type DbUpdated = typeof dbUpdatedSchema.Type;
export type ReaderAnnotSelect = typeof readerAnnotSelectSchema.Type;
export type ReaderActive = typeof readerActiveSchema.Type;
export type ReaderInactive = typeof readerInactiveSchema.Type;

export const notifyEventSchema = Schema.Union([
  dbUpdatedSchema,
  readerAnnotSelectSchema,
  readerActiveSchema,
  readerInactiveSchema,
  unknownEvent,
]);

export type NotifyEvent = typeof notifyEventSchema.Type;
