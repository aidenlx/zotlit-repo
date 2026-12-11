import type { Brand, Option } from "effect";
import { Context, Effect, Schema, Semaphore } from "effect";

import type { PartId } from "./layout.ts";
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

/**
 * The bytes written of the stored files, summed per side of the kept set. A
 * file counts its written bytes (`presentBytes`), not its length: the data
 * file is as long as the PDF once its end is read.
 */
export interface StoreUsage {
  readonly kept: number;
  readonly notKept: number;
}

/**
 * How far an eviction goes.
 *
 * - `fit`: after an open or a new limit. It removes the least recently opened
 *   files that are not kept until the files that are not kept use at most
 *   `limit` bytes. A file with no owner record, or a torn one, stays: the
 *   store cannot show that it is not kept.
 * - `clear`: the user's clear. It removes every file that is not kept and not
 *   in use, also one with no owner record and one that holds no counted byte.
 */
export type EvictionGoal =
  | { readonly kind: "fit"; readonly limit: number }
  | { readonly kind: "clear" };

/**
 * What eviction leaves in place besides the files that a source has open in
 * this session, which the store knows itself. The page gives both on each
 * call, so the store keeps no copy of either that could disagree with the
 * page.
 */
export interface EvictionGuard {
  /**
   * The kept set: top-level items whose files are kept. A file is kept when
   * the owner record of one of its attachments names one of these items.
   */
  readonly keptItems: readonly string[];
  /**
   * Attachments that a tab shows, also one that has not loaded since a
   * restart: their files stay, kept or not.
   */
  readonly open: readonly string[];
}

/**
 * What an eviction removed and the space in use after it. The unit is a whole
 * file of one md5, its bytes, presence log, head and owner records: a file
 * that holds only some ranges goes whole.
 */
export interface Eviction {
  readonly freed: number;
  readonly files: number;
  readonly usage: StoreUsage;
}

/**
 * Runs the effects given for one file one after another and those of other
 * files at once: the `exclusive` of a store. A file is its md5, as the store
 * keys it.
 */
export function onePerFile() {
  const turns = new Map<
    string,
    { readonly lock: Semaphore.Semaphore; users: number }
  >();
  return <A, E, R>(
    file: FileIdentity,
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, R> =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const turn = turns.get(file.md5) ?? {
          lock: Semaphore.makeUnsafe(1),
          users: 0,
        };
        turn.users++;
        turns.set(file.md5, turn);
        return turn;
      }),
      (turn) => turn.lock.withPermits(1)(effect),
      (turn) =>
        Effect.sync(() => {
          if (--turn.users === 0) turns.delete(file.md5);
        }),
    );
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
    /**
     * Records the open of `file` by `owner` and answers what is present. The
     * file is in use from here until a `close` of it: no eviction removes it.
     */
    open(
      file: FileIdentity,
      owner: FileOwner,
    ): Effect.Effect<PresenceMap, StoreFailed>;
    /** Ends one use of `file` that an `open` began. */
    close(file: FileIdentity): Effect.Effect<void, StoreFailed>;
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
    /**
     * Runs `effect` as the one whole download of `file` in this session: a
     * call for the same md5 starts once the one before it ended, a call for
     * another md5 at once. Open and Keep share it through the one store of
     * the plugin, on the side that downloads.
     */
    exclusive<A, E, R>(
      file: FileIdentity,
      effect: Effect.Effect<A, E, R>,
    ): Effect.Effect<A, E, R>;
    /**
     * Starts a whole download of `file` for `owner` into a part of its own.
     * No read of `file` sees the bytes of the part, and `usage` counts them
     * on the side of the item of `owner` until `commit` or `discard` ends
     * the part.
     */
    begin(
      file: FileIdentity,
      owner: FileOwner,
    ): Effect.Effect<PartId, StoreFailed>;
    /** Writes `bytes` at `offset` of the file of the part. */
    stage(
      part: PartId,
      offset: number,
      bytes: Uint8Array,
    ): Effect.Effect<void, StoreFailed>;
    /**
     * Ends the part as the whole file of its md5, in one call: its bytes
     * take the place of what the store held of that file, unless the store
     * holds that file whole already. The caller commits only bytes whose md5
     * it checked. Fails when the part lacks a byte, and keeps the part for
     * `discard`.
     */
    commit(part: PartId): Effect.Effect<void, StoreFailed>;
    /** Ends the part and removes its bytes; a part that ended stays as it is. */
    discard(part: PartId): Effect.Effect<void, StoreFailed>;
    /**
     * Removes files that are neither kept nor in use, as far as `goal` says.
     * A file is in use when a source has it open in this session or a tab of
     * `guard.open` shows it; the store checks both in the call that removes.
     */
    evict(
      goal: EvictionGoal,
      guard: EvictionGuard,
    ): Effect.Effect<Eviction, StoreFailed>;
    usage(keptItems: readonly string[]): Effect.Effect<StoreUsage, StoreFailed>;
  }
>()("zotlit/attachment-file/AttachmentStore") {}
