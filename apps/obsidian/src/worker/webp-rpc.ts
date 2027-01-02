import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import { Transferable } from "effect/workers";

export class WebpRpc extends RpcGroup.make(
  Rpc.make("Encode", {
    payload: {
      width: Schema.Int,
      height: Schema.Int,
      rgba: Transferable.Uint8Array,
      wasm: Transferable.Uint8Array,
    },
    success: Schema.NullOr(Transferable.Uint8Array),
  }),
) {}
