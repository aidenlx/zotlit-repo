import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import { Transferable } from "effect/workers";

import { ZoteroKey } from "#core/attachment-file/layout.ts";
import { Md5 } from "#core/attachment-file/source.ts";
import { StoreFailed } from "#core/attachment-file/store.ts";

const Offset = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const FileIdentitySchema = Schema.Struct({ md5: Md5, size: Offset });

const ByteRangeSchema = Schema.Struct({ start: Offset, end: Offset });

export const AttachmentStoreInit = Schema.Struct({
  folder: Schema.Array(Schema.String),
});
export type AttachmentStoreInit = typeof AttachmentStoreInit.Type;

export class AttachmentStoreRpc extends RpcGroup.make(
  Rpc.make("Find", {
    payload: { attachmentKey: ZoteroKey },
    success: Schema.NullOr(FileIdentitySchema),
    error: StoreFailed,
  }),
  Rpc.make("Open", {
    payload: {
      file: FileIdentitySchema,
      attachmentKey: ZoteroKey,
      itemKey: ZoteroKey,
    },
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
  Rpc.make("Keep", {
    payload: { itemKey: ZoteroKey, kept: Schema.Boolean },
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
