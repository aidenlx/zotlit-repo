import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import { Transferable } from "effect/workers";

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

export const CitationEngineRpc = RpcGroup.make(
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
