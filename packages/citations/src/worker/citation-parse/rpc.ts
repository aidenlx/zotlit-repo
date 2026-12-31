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
export const IndexedKeys = Schema.Struct({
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
        Schema.Struct({
          from: Schema.Finite,
          delta: Schema.Finite,
          line: Schema.Finite,
          column: Schema.Finite,
        }),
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

const store = { appId: Schema.String };
const storeError = Schema.Union([ParseError, CitationStoreFailed]);

export const CitationParseRpc = RpcGroup.make(
  Rpc.make("ParseElements", {
    payload: {
      texts: Schema.Array(
        Schema.Struct({
          markdown: Schema.String,
          visible: Schema.optionalKey(
            Schema.Struct({ body: Schema.String, notes: Schema.String }),
          ),
        }),
      ),
    },
    success: Schema.String,
    error: ParseError,
  }),
  Rpc.make("ParseWritten", {
    payload: { texts: Keys },
    success: Schema.String,
    error: ParseError,
  }),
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
    stream: true,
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
