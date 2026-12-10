import type { Brand, Effect, Option } from "effect";
import { Context, Schema } from "effect";

import type { FileIdentity } from "./source.ts";

export interface ByteRange {
  readonly start: number;
  readonly end: number;
}

export type PresenceMap = readonly ByteRange[] & Brand.Brand<"PresenceMap">;

export interface FileOwner {
  readonly attachmentKey: string;
  readonly itemKey: string;
}

export interface StoreUsage {
  readonly kept: number;
  readonly notKept: number;
}

export class StoreFailed extends Schema.TaggedError<
  StoreFailed,
  { readonly brand: unique symbol }
>()("StoreFailed", { message: Schema.String }) {}

export class AttachmentStore extends Context.Service<
  AttachmentStore,
  {
    find(
      attachmentKey: string,
    ): Effect.Effect<Option.Option<FileIdentity>, StoreFailed>;
    open(
      file: FileIdentity,
      owner: FileOwner,
    ): Effect.Effect<PresenceMap, StoreFailed>;
    read(
      file: FileIdentity,
      offset: number,
      length: number,
    ): Effect.Effect<Option.Option<Uint8Array>, StoreFailed>;
    write(
      file: FileIdentity,
      offset: number,
      bytes: Uint8Array,
    ): Effect.Effect<void, StoreFailed>;
    keep(itemKey: string, kept: boolean): Effect.Effect<void, StoreFailed>;
    evict(limit: number): Effect.Effect<void, StoreFailed>;
    readonly usage: Effect.Effect<StoreUsage, StoreFailed>;
  }
>()("zotlit/attachment-file/AttachmentStore") {}
