import type { Brand, Effect, Option } from "effect";
import { Context, Schema } from "effect";

import type { FileIdentity } from "./source.ts";

export interface ByteRange {
  readonly start: number;
  readonly end: number;
}

export type PresenceMap = readonly ByteRange[] & Brand.Brand<"PresenceMap">;

export function presenceOf(ranges: Iterable<ByteRange>): PresenceMap {
  const sorted = [...ranges]
    .filter((range) => range.end > range.start)
    .sort((a, b) => a.start - b.start);
  const merged: ByteRange[] = [];
  for (const range of sorted) {
    const last = merged.at(-1);
    if (last !== undefined && range.start <= last.end) {
      merged[merged.length - 1] = {
        start: last.start,
        end: Math.max(last.end, range.end),
      };
    } else {
      merged.push(range);
    }
  }
  const normal: readonly ByteRange[] = merged;
  return normal as PresenceMap;
}

export function withRange(
  presence: PresenceMap,
  range: ByteRange,
): PresenceMap {
  return presenceOf([...presence, range]);
}

export function missingRanges(
  presence: PresenceMap,
  range: ByteRange,
): readonly ByteRange[] {
  const gaps: ByteRange[] = [];
  let cursor = range.start;
  for (const present of presence) {
    if (present.start >= range.end) break;
    if (present.end <= cursor) continue;
    if (present.start > cursor)
      gaps.push({ start: cursor, end: present.start });
    cursor = present.end;
  }
  if (cursor < range.end) gaps.push({ start: cursor, end: range.end });
  return gaps;
}

export function presentBytes(presence: PresenceMap): number {
  let total = 0;
  for (const range of presence) total += range.end - range.start;
  return total;
}

export interface FileOwner {
  readonly attachmentKey: string;
  readonly itemKey: string;
  /** The file name, shown as the title of the tab that reads the file. */
  readonly name: string;
}

/** An attachment whose file the store knows, read with no request. */
export interface StoredAttachment {
  readonly file: FileIdentity;
  readonly owner: FileOwner;
}

export interface StoreUsage {
  readonly kept: number;
  readonly notKept: number;
}

export class StoreFailed extends Schema.TaggedError<
  StoreFailed,
  { readonly brand: unique symbol }
>()("StoreFailed", {
  message: Schema.String,
  /** The name of the error the file system threw, such as `SecurityError`. */
  errorName: Schema.optionalKey(Schema.String),
}) {}

export class AttachmentStore extends Context.Service<
  AttachmentStore,
  {
    find(
      attachmentKey: string,
    ): Effect.Effect<Option.Option<StoredAttachment>, StoreFailed>;
    open(
      file: FileIdentity,
      owner: FileOwner,
    ): Effect.Effect<PresenceMap, StoreFailed>;
    read(
      file: FileIdentity,
      offset: number,
      length: number,
    ): Effect.Effect<Option.Option<Uint8Array<ArrayBuffer>>, StoreFailed>;
    write(
      file: FileIdentity,
      offset: number,
      bytes: Uint8Array,
    ): Effect.Effect<void, StoreFailed>;
    /** Removes the bytes of `file` and each attachment that names it. */
    drop(file: FileIdentity): Effect.Effect<void, StoreFailed>;
    keep(itemKey: string, kept: boolean): Effect.Effect<void, StoreFailed>;
    evict(limit: number): Effect.Effect<void, StoreFailed>;
    readonly usage: Effect.Effect<StoreUsage, StoreFailed>;
  }
>()("zotlit/attachment-file/AttachmentStore") {}
