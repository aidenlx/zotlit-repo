import type {
  AnnotationOccurrence,
  NoteCitationOccurrence,
  NoteScanRecord,
} from "#worker/citation-index/scan-note.ts";
import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";

export class ParseError extends Schema.TaggedError<
  ParseError,
  { readonly brand: unique symbol }
>()("ParseError", {
  message: Schema.String,
}) {}

export class CitationStoreFailed extends Schema.TaggedError<
  CitationStoreFailed,
  { readonly brand: unique symbol }
>()("CitationStoreFailed", {
  message: Schema.String,
}) {}

const Keys = Schema.Array(Schema.String);
const KeyChange = Schema.Struct({ added: Keys, removed: Keys });
const IndexedKeys = Schema.Struct({
  citekeys: Keys,
  wikilinks: Keys,
  annotations: Keys,
  annotationCitations: Keys,
});

export const IndexAnswerSchema = Schema.Struct({
  path: Schema.String,
  generation: Schema.Int,
  mtime: Schema.Finite,
  size: Schema.Finite,
  scannerRevision: Schema.Int,
  changed: Schema.Boolean,
  citationsChanged: Schema.Boolean,
  shifts: Schema.optionalKey(
    Schema.Struct({
      from: Schema.String,
      to: Schema.String,
      runs: Schema.Array(
        Schema.Struct({ from: Schema.Finite, delta: Schema.Finite }),
      ),
    }),
  ),
  empty: Schema.Boolean,
  citekeys: KeyChange,
  wikilinks: KeyChange,
  annotations: KeyChange,
  annotationCitations: KeyChange,
  digest: Schema.String,
  keys: Schema.optionalKey(IndexedKeys),
  persisted: Schema.Boolean,
  error: Schema.optionalKey(Schema.String),
});

function arrayOf<T>() {
  return Schema.declare((u: unknown): u is T[] => Array.isArray(u));
}

const CitekeyRecordSchema = Schema.Struct({
  path: Schema.String,
  mtime: Schema.Finite,
  size: Schema.Finite,
  scannerRevision: Schema.Int,
  citekeys: arrayOf<NoteCitationOccurrence>(),
  wikilinks: arrayOf<NoteCitationOccurrence>(),
  malformedWikilinks: arrayOf<NoteScanRecord["malformedWikilinks"][number]>(),
  annotations: arrayOf<AnnotationOccurrence>(),
  malformedAnnotationCitations:
    arrayOf<NoteScanRecord["malformedAnnotationCitations"][number]>(),
});

const RestoredPathSchema = Schema.Struct({
  ...IndexedKeys.fields,
  path: Schema.String,
  mtime: Schema.Finite,
  size: Schema.Finite,
  scannerRevision: Schema.Int,
  empty: Schema.Boolean,
});

export const RecordsReply = Schema.fromJsonString(
  Schema.mutable(Schema.Array(CitekeyRecordSchema)),
);
export const DocumentReply = Schema.fromJsonString(
  Schema.NullOr(
    Schema.Struct({
      ...CitekeyRecordSchema.fields,
      citations: arrayOf<NoteScanRecord["citations"][number]>(),
      anchors: Schema.String,
    }),
  ),
);
export const RestoreReply = Schema.fromJsonString(
  Schema.mutable(Schema.Array(RestoredPathSchema)),
);

const store = { appId: Schema.String };
const storeError = Schema.Union([ParseError, CitationStoreFailed]);

export const CitationParseRpc = RpcGroup.make(
  Rpc.make("Parse", {
    payload: {
      path: Schema.String,
      generation: Schema.Int,
      text: Schema.String,
    },
    success: Schema.String,
    error: ParseError,
  }),
  Rpc.make("Index", {
    payload: {
      ...store,
      path: Schema.String,
      generation: Schema.Int,
      text: Schema.String,
      mtime: Schema.Finite,
      size: Schema.Finite,
      fullKeys: Schema.optionalKey(Schema.Literal(true)),
    },
    success: IndexAnswerSchema,
    error: ParseError,
  }),
  Rpc.make("Restore", {
    payload: store,
    success: Schema.String,
    error: storeError,
  }),
  Rpc.make("Records", {
    payload: { ...store, paths: Keys },
    success: Schema.String,
    error: storeError,
  }),
  Rpc.make("Document", {
    payload: { ...store, path: Schema.String },
    success: Schema.String,
    error: storeError,
  }),
  Rpc.make("Move", {
    payload: { ...store, oldPath: Schema.String, path: Schema.String },
    success: Schema.Void,
    error: storeError,
  }),
  Rpc.make("Drop", {
    payload: { ...store, path: Schema.String },
    success: Schema.Void,
    error: storeError,
  }),
  Rpc.make("Clear", {
    payload: store,
    success: Schema.Void,
    error: storeError,
  }),
);
