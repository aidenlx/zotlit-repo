import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import { Transferable } from "effect/workers";

import { Inlines } from "./ast-schema.ts";

export class CitationEngineError extends Schema.TaggedError<
  CitationEngineError,
  { readonly brand: unique symbol }
>()("CitationEngineError", {
  kind: Schema.Literals(["refused", "crashed"]),
  message: Schema.String,
}) {}

const texts = {
  items: Schema.String,
  style: Schema.optionalKey(Schema.UndefinedOr(Schema.String)),
  locale: Schema.optionalKey(Schema.UndefinedOr(Schema.String)),
};

export const CitationChanges = Schema.Array(
  Schema.Tuple([Schema.Int, Inlines]),
);
const sessionAnswer = Schema.Struct({
  revision: Schema.Int,
  changes: CitationChanges,
});

export const CitationEngineRpc = RpcGroup.make(
  Rpc.make("OpenSession", {
    payload: { blocksJson: Schema.String, ...texts },
    success: sessionAnswer,
    error: CitationEngineError,
  }),
  Rpc.make("EditSession", {
    payload: {
      revision: Schema.Int,
      at: Schema.Int,
      remove: Schema.Int,
      blocksJson: Schema.String,
    },
    success: Schema.NullOr(sessionAnswer),
    error: CitationEngineError,
  }),
  Rpc.make("RenderBibliography", {
    payload: texts,
    success: Schema.String,
    error: CitationEngineError,
  }),
  Rpc.make("RenderCitations", {
    payload: {
      blocksJson: Schema.String,
      bibliography: Schema.optionalKey(Schema.Literals(["entries", "order"])),
      ...texts,
    },
    success: Schema.String,
    error: CitationEngineError,
  }),
);

export const CitationEngineInit = Schema.Struct({
  packedModule: Transferable.Uint8Array,
});
