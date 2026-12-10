import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import { Transferable } from "effect/workers";

import { Md5 } from "./source.ts";
import { StoreFailed } from "./store.ts";

const Offset = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const FileIdentitySchema = Schema.Struct({ md5: Md5, size: Offset });

const FileOwnerSchema = Schema.Struct({
  attachmentKey: Schema.String,
  itemKey: Schema.String,
  name: Schema.String,
});

const ByteRangeSchema = Schema.Struct({ start: Offset, end: Offset });

export const AttachmentStoreInit = Schema.Struct({
  folder: Schema.Array(Schema.String),
});
export type AttachmentStoreInit = typeof AttachmentStoreInit.Type;

export class AttachmentStoreRpc extends RpcGroup.make(
  Rpc.make("Find", {
    payload: { attachmentKey: Schema.String },
    success: Schema.NullOr(
      Schema.Struct({ file: FileIdentitySchema, owner: FileOwnerSchema }),
    ),
    error: StoreFailed,
  }),
  Rpc.make("Open", {
    payload: { file: FileIdentitySchema, owner: FileOwnerSchema },
    success: Schema.Array(ByteRangeSchema),
    error: StoreFailed,
  }),
  Rpc.make("Read", {
    payload: { file: FileIdentitySchema, offset: Offset, length: Offset },
    success: Schema.NullOr(Transferable.Uint8Array),
    error: StoreFailed,
  }),
  Rpc.make("Write", {
    payload: {
      file: FileIdentitySchema,
      offset: Offset,
      bytes: Schema.Uint8Array,
    },
    error: StoreFailed,
  }),
  Rpc.make("Drop", {
    payload: { file: FileIdentitySchema },
    error: StoreFailed,
  }),
  Rpc.make("Keep", {
    payload: { itemKey: Schema.String, kept: Schema.Boolean },
    error: StoreFailed,
  }),
  Rpc.make("Evict", {
    payload: { limit: Offset },
    error: StoreFailed,
  }),
  Rpc.make("Usage", {
    success: Schema.Struct({ kept: Offset, notKept: Offset }),
    error: StoreFailed,
  }),
) {}
