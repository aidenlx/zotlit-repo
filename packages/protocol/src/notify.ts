import { Schema } from "effect";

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

export type DbUpdated = typeof dbUpdatedSchema.Type;
export type ReaderAnnotSelect = typeof readerAnnotSelectSchema.Type;
export type ReaderActive = typeof readerActiveSchema.Type;
export type ReaderInactive = typeof readerInactiveSchema.Type;

export const notifyEventSchema = Schema.Union([
  dbUpdatedSchema,
  readerAnnotSelectSchema,
  readerActiveSchema,
  readerInactiveSchema,
]);

export type NotifyEvent = typeof notifyEventSchema.Type;
