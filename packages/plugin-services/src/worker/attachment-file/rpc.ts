import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import { Transferable } from "effect/workers";

import { PartId } from "./layout.ts";
import { FileCheck, Md5 } from "./source.ts";
import { StoreFailed } from "./store.ts";
import { InvalidCheck } from "./verification.ts";

export const invalidationChannel = (name: string) =>
  new BroadcastChannel(`${name}:invalidated`);

const Offset = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const FileIdentitySchema = Schema.Struct({ md5: Md5, size: Offset });

const FileOwnerSchema = Schema.Struct({
  attachmentKey: Schema.String,
  itemKey: Schema.String,
  name: Schema.String,
});

const ByteRangeSchema = Schema.Struct({ start: Offset, end: Offset });

const StoreUsageSchema = Schema.Struct({ kept: Offset, notKept: Offset });

const HoldingSchema = Schema.Struct({
  attachmentKey: Schema.String,
  itemKey: Schema.String,
  ...FileIdentitySchema.fields,
  check: FileCheck,
});

export const AttachmentStoreInit = Schema.Struct({
  folder: Schema.Array(Schema.String),
});
export type AttachmentStoreInit = typeof AttachmentStoreInit.Type;

export class AttachmentStoreRpc extends RpcGroup.make(
  Rpc.make("Invalidate", {
    payload: {
      file: Schema.Struct({ md5: Md5, size: Schema.NullOr(Offset) }),
      check: InvalidCheck,
    },
    error: StoreFailed,
  }),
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
  Rpc.make("Close", {
    payload: { file: FileIdentitySchema },
    error: StoreFailed,
  }),
  Rpc.make("Drop", {
    payload: { file: FileIdentitySchema, corrupt: Schema.Boolean },
    error: StoreFailed,
  }),
  Rpc.make("Evict", {
    payload: {
      goal: Schema.Union([
        Schema.Struct({ kind: Schema.Literal("fit"), limit: Offset }),
        Schema.Struct({ kind: Schema.Literal("clear") }),
        Schema.Struct({ kind: Schema.Literal("item"), itemKey: Schema.String }),
      ]),
      open: Schema.Array(Schema.String),
    },
    success: Schema.Struct({
      freed: Offset,
      files: Offset,
      usage: StoreUsageSchema,
    }),
    error: StoreFailed,
  }),
  Rpc.make("SetKept", {
    payload: { indexedKey: Schema.String, kept: Schema.Boolean },
    error: StoreFailed,
  }),
  Rpc.make("KeptItems", {
    success: Schema.Array(Schema.String),
    error: StoreFailed,
  }),
  Rpc.make("Usage", {
    success: StoreUsageSchema,
    error: StoreFailed,
  }),
  Rpc.make("Holdings", {
    success: Schema.Array(HoldingSchema),
    error: StoreFailed,
  }),
  Rpc.make("Begin", {
    payload: { file: FileIdentitySchema, owner: FileOwnerSchema },
    success: PartId,
    error: StoreFailed,
  }),
  Rpc.make("Stage", {
    payload: { part: PartId, offset: Offset, bytes: Schema.Uint8Array },
    error: StoreFailed,
  }),
  Rpc.make("Commit", {
    payload: { part: PartId },
    error: StoreFailed,
  }),
  Rpc.make("Discard", {
    payload: { part: PartId },
    error: StoreFailed,
  }),
) {}
