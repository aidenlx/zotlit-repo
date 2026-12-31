import { Schema } from "effect";

import { queryItemSeedSchema } from "@zotlit/item-query";

const templatePathSchema = Schema.Array(
  Schema.Union([Schema.String, Schema.Finite]),
);

const snapshotStringCoercionSchema = Schema.Struct({
  path: templatePathSchema,
  value: Schema.String,
});
export type SnapshotStringCoercion = typeof snapshotStringCoercionSchema.Type;

const snapshotTemporalValueSchema = Schema.Struct({
  path: templatePathSchema,
  type: Schema.Literals([
    "Temporal.Instant",
    "Temporal.PlainDate",
    "Temporal.PlainYearMonth",
  ]),
});
export type SnapshotTemporalValue = typeof snapshotTemporalValueSchema.Type;

const snapshotGraphReferenceSchema = Schema.Struct({
  path: templatePathSchema,
  target: templatePathSchema,
});
export type SnapshotGraphReference = typeof snapshotGraphReferenceSchema.Type;

const snapshotRootDescriptorsSchema = Schema.Struct({
  stringCoercions: Schema.Array(snapshotStringCoercionSchema),
  temporalValues: Schema.Array(snapshotTemporalValueSchema),
  graphReferences: Schema.Array(snapshotGraphReferenceSchema),
  removedFields: Schema.Array(templatePathSchema),
});
export type SnapshotRootDescriptors = typeof snapshotRootDescriptorsSchema.Type;

export const snapshotLibrarySelectorSchema = Schema.Union([
  Schema.Struct({ type: Schema.Literal("personal") }),
  Schema.Struct({ type: Schema.Literal("group"), groupID: Schema.Finite }),
]);
export type SnapshotLibrarySelector = typeof snapshotLibrarySelectorSchema.Type;

const snapshotProvenanceSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("sample"),
    id: Schema.String,
    source: Schema.optionalKey(Schema.UndefinedOr(Schema.String)),
  }),
  Schema.Struct({
    kind: Schema.Literal("connected"),
    installationId: Schema.String,
    vault: Schema.String,
  }),
]);
export type SnapshotProvenance = typeof snapshotProvenanceSchema.Type;

const snapshotUnavailableValueSchema = Schema.Struct({
  path: Schema.String,
  reason: Schema.String,
});
export type SnapshotUnavailableValue =
  typeof snapshotUnavailableValueSchema.Type;

const jsonObjectSchema = Schema.Record(Schema.String, Schema.Unknown);

export const itemSnapshotSchema = Schema.Struct({
  contractVersion: Schema.Finite,
  revision: Schema.String,
  item: Schema.Struct({
    key: Schema.String,
    indexedKey: Schema.String,
    itemType: Schema.String,
    title: Schema.NullOr(Schema.String),
    library: snapshotLibrarySelectorSchema,
  }),
  provenance: snapshotProvenanceSchema,
  roots: Schema.Struct({
    note: jsonObjectSchema,
    filename: jsonObjectSchema,
    annotations: Schema.Array(jsonObjectSchema),
  }),
  descriptors: Schema.Struct({
    note: snapshotRootDescriptorsSchema,
    filename: snapshotRootDescriptorsSchema,
    annotations: Schema.Array(snapshotRootDescriptorsSchema),
  }),
  annotationTexts: Schema.Record(
    Schema.String,
    Schema.Struct({
      text: Schema.NullOr(Schema.String),
      comment: Schema.NullOr(Schema.String),
    }),
  ),
  unavailable: Schema.Array(snapshotUnavailableValueSchema),
  seed: Schema.optionalKey(Schema.UndefinedOr(queryItemSeedSchema)),
});
export type ItemSnapshot = typeof itemSnapshotSchema.Type;
