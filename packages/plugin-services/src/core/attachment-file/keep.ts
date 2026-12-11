import type {
  FileIdentity,
  SourceReadFailed,
  WholeSource,
} from "#worker/attachment-file/source.ts";
import type {
  AttachmentStore,
  ByteRange,
  FileOwner,
  PresenceMap,
} from "#worker/attachment-file/store.ts";
import { Effect, Exit, Option, Schema } from "effect";

import { INDEXED_KEY_RE, parseIndexedKey } from "@zotlit/zotero-types/keys";

import type { StoreBackedSourceOptions } from "./stored-source.ts";
import { storeBackedSource } from "./stored-source.ts";

import {
  missingRanges,
  presenceOf,
  presentBytes,
  StoreFailed,
} from "#worker/attachment-file/store.ts";

/**
 * Keep on this device: the items whose PDF files stay whole in the attachment
 * store of this vault on this device.
 *
 * - The kept set holds top-level items by their Indexed Key, not files: each
 *   PDF of a kept item is kept, also one that Zotero adds to it later. An item
 *   of My Library is its item key, as the set held before group libraries.
 * - It is a device key of the vault (`app.saveLocalStorage`), so Obsidian Sync
 *   carries none of it to another device, and a store that the system cleared
 *   still knows what to download again. Eviction reads the kept set from
 *   this key at each call; the store keeps no copy of it.
 */
export const KEPT_ITEMS_KEY = "zotlit-kept-items";

export const KeptItem = Schema.String.check(
  Schema.isPattern(INDEXED_KEY_RE),
).pipe(Schema.brand("KeptItem"));
export type KeptItem = typeof KeptItem.Type;

export const KeptItems = Schema.Array(KeptItem);

const decodeKept = Schema.decodeUnknownOption(KeptItems);
const isKeptItem = Schema.is(KeptItem);

/**
 * The kept set that a device key holds, each entry read on its own: an entry
 * that is not an Indexed Key is left out, and a value that is no list is
 * empty.
 */
export function keptItemsOf(raw: unknown): ReadonlySet<KeptItem> {
  return new Set(Array.isArray(raw) ? raw.filter(isKeptItem) : []);
}

/**
 * The kept set as eviction reads it, as the item keys that the owner records
 * of the store name: `None` when the device key holds a value that does not
 * decode as a whole, because then no file can be shown to be not kept. A
 * missing key is an empty set.
 */
export function wholeKeptItemsOf(
  raw: unknown,
): Option.Option<ReadonlySet<string>> {
  if (raw === null || raw === undefined) return Option.some(new Set());
  return Option.map(
    decodeKept(raw),
    (items) => new Set(items.map((item) => parseIndexedKey(item)!.key)),
  );
}

/**
 * Why a download stopped before the file was whole. `offline` and
 * `not-in-source` name ZotLit Cloud; Zotero storage and WebDAV have their
 * own.
 */
export type KeepStop =
  | "signed-out"
  | "no-api-key"
  | "plan-required"
  | "no-file-access"
  | "rate-limited"
  | "offline"
  | "zotero-storage-offline"
  | "not-in-source"
  | "not-in-zotero-storage"
  | "webdav-setup"
  | "webdav-refused"
  | "webdav-digest"
  | "webdav-offline"
  | "not-on-webdav"
  | "no-range"
  | "unreadable-zip"
  | "several-files"
  | "over-size-limit"
  | "over-file-limit"
  | "size-unknown"
  | "file-changed"
  | "store-failed"
  | "failed";

/** The download of one file of a kept item. */
export type FileDownload =
  | { readonly state: "queued" }
  | { readonly state: "running"; readonly done: number; readonly total: number }
  | { readonly state: "done"; readonly total: number }
  | {
      readonly state: "failed";
      readonly reason: KeepStop;
      /** The size of the file, or 0 when it stopped before its size was known. */
      readonly total: number;
    }
  | { readonly state: "cancelled" };

export type DownloadEvent =
  | { readonly kind: "start"; readonly done: number; readonly total: number }
  | { readonly kind: "progress"; readonly bytes: number }
  | { readonly kind: "finish" }
  | { readonly kind: "fail"; readonly reason: KeepStop }
  | { readonly kind: "cancel" };

export const QUEUED: FileDownload = { state: "queued" };

/**
 * queued → running → done; queued or running → failed or cancelled. A done,
 * failed or cancelled download stays as it is: the next fill starts a new one.
 */
export function stepDownload(
  download: FileDownload,
  event: DownloadEvent,
): FileDownload {
  const live = download.state === "queued" || download.state === "running";
  if (!live) return download;
  switch (event.kind) {
    case "start":
      return download.state === "queued"
        ? { state: "running", done: event.done, total: event.total }
        : download;
    case "progress":
      return download.state === "running"
        ? {
            ...download,
            done: Math.min(download.total, download.done + event.bytes),
          }
        : download;
    case "finish":
      return download.state === "running"
        ? { state: "done", total: download.total }
        : download;
    case "fail":
      return {
        state: "failed",
        reason: event.reason,
        total: download.state === "running" ? download.total : 0,
      };
    case "cancel":
      return { state: "cancelled" };
  }
}

/** What a kept item shows: the state of the download of its files together. */
export type ItemKeep =
  | { readonly state: "running"; readonly done: number; readonly total: number }
  | { readonly state: "done"; readonly files: number }
  | { readonly state: "failed"; readonly reason: KeepStop }
  | { readonly state: "cancelled" };

/**
 * A running file makes the item run; otherwise a cancel, then a stop, tells.
 * A running item counts the bytes of all its files once each size is known,
 * and 0 of 0 while a file still waits for its size, so its share never goes
 * down: a file that stopped counts as settled, its bytes as done.
 */
export function itemKeep(files: Iterable<FileDownload>): ItemKeep {
  const all = [...files];
  let done = 0;
  let total = 0;
  for (const file of all) {
    if (file.state === "running") {
      done += file.done;
      total += file.total;
    } else if (file.state === "done" || file.state === "failed") {
      done += file.total;
      total += file.total;
    }
  }
  if (all.some(({ state }) => state === "queued"))
    return { state: "running", done: 0, total: 0 };
  if (all.some(({ state }) => state === "running"))
    return { state: "running", done, total };
  if (all.some(({ state }) => state === "cancelled"))
    return { state: "cancelled" };
  const failed = all.find((file) => file.state === "failed");
  if (failed?.state === "failed")
    return { state: "failed", reason: failed.reason };
  return { state: "done", files: all.length };
}

/** The reason a read of the network gives, as the stop of a download. */
export const READ_STOP: Record<SourceReadFailed["reason"], KeepStop> = {
  offline: "offline",
  refused: "plan-required",
  gone: "not-in-source",
  changed: "failed",
  unreadable: "failed",
  failed: "failed",
};

/**
 * What the store holds of `file`, read with an open that ends at once. A
 * file of a kept item is safe from eviction because it is kept, so Keep holds
 * no open of it.
 */
export const storedPresence = (
  store: AttachmentStore["Service"],
  file: FileIdentity,
  owner: FileOwner,
) =>
  store
    .open(file, owner)
    .pipe(Effect.ensuring(Effect.ignore(store.close(file))));

/** Large sequential reads: the store keeps them as written. */
export const KEEP_RANGE_BYTES = 2 * 1024 * 1024;

/**
 * Makes `source` whole in the store from its download, each piece written at
 * its offset as it arrives and reported in `onWritten`. Each piece is a copy,
 * so a message to the store's Worker carries that piece only. Open and Keep
 * both write a whole download here, one download of an md5 at a time
 * (`store.exclusive`), so no download writes into a file that another one
 * writes or holds whole:
 *
 * - A file that the store holds whole downloads nothing.
 * - The source hands on its last piece only after its md5 check, so the store
 *   holds the file whole only when it is the file that the library names.
 * - A download that wrote and did not leave the file whole (it failed, it was
 *   interrupted, or the store lacks a piece) drops the file, so the store
 *   keeps none of its bytes.
 *
 * Answers the presence of the file after: all of it, or none.
 */
export const writeWholeFile = Effect.fnUntraced(function* (
  options: {
    readonly store: AttachmentStore["Service"];
    readonly source: WholeSource;
    readonly owner: FileOwner;
  },
  onWritten: (bytes: number) => Effect.Effect<void> = () => Effect.void,
): Effect.fn.Return<PresenceMap, StoreFailed | SourceReadFailed> {
  const { store, source, owner } = options;
  const holdsAll = (presence: PresenceMap) =>
    missingRanges(presence, { start: 0, end: source.size }).length === 0;
  return yield* store.exclusive(
    source,
    Effect.gen(function* () {
      const before = yield* storedPresence(store, source, owner);
      if (holdsAll(before)) return before;
      let offset = 0;
      let wrote = false;
      yield* source
        .download((bytes) =>
          Effect.gen(function* () {
            wrote = true;
            yield* store.write(source, offset, bytes);
            offset += bytes.byteLength;
            yield* onWritten(bytes.byteLength);
          }),
        )
        .pipe(
          Effect.onExit((exit) =>
            Exit.isFailure(exit) && wrote
              ? Effect.ignore(store.drop(source))
              : Effect.void,
          ),
        );
      const after = yield* storedPresence(store, source, owner).pipe(
        Effect.orElseSucceed(() => presenceOf([])),
      );
      if (holdsAll(after)) return after;
      yield* Effect.ignore(store.drop(source));
      return presenceOf([]);
    }),
  );
});
/**
 * At most this many ranges of a download between the start of their fetch and
 * the end of their write to the store, also while the store is slow: a
 * download holds at most this many ranges in memory, a few copies of each (the
 * fetched body, the message to the store's Worker).
 */
export const KEEP_CONCURRENT_RANGES = 2;

/** The ranges a download of a file of `size` bytes still reads, in file order. */
export function rangesToKeep(
  presence: PresenceMap,
  size: number,
  rangeBytes: number = KEEP_RANGE_BYTES,
): readonly ByteRange[] {
  return missingRanges(presence, { start: 0, end: size }).flatMap((gap) => {
    const parts: ByteRange[] = [];
    for (let start = gap.start; start < gap.end; start += rangeBytes)
      parts.push({ start, end: Math.min(gap.end, start + rangeBytes) });
    return parts;
  });
}

export interface KeepOptions {
  readonly rangeBytes: number;
  readonly concurrentRanges: number;
}

export const KEEP_OPTIONS: KeepOptions = {
  rangeBytes: KEEP_RANGE_BYTES,
  concurrentRanges: KEEP_CONCURRENT_RANGES,
};

/**
 * Makes `file` whole in the store and reports each step. It reads the ranges
 * the store lacks through the store-backed source that a page read uses, so
 * the store stays the one record of what is present and the one writer of it.
 * It resumes from what the store holds. Before it ends, each range it read has
 * reached the store, also when a read failed; a cancel leaves the ranges in
 * flight. It fails with `StoreFailed` when the store still lacks a byte after
 * the last read.
 */
export const fillFile = Effect.fnUntraced(function* (
  options: StoreBackedSourceOptions & { readonly owner: FileOwner },
  report: (event: DownloadEvent) => Effect.Effect<void>,
  { rangeBytes, concurrentRanges }: KeepOptions = KEEP_OPTIONS,
): Effect.fn.Return<void, SourceReadFailed | StoreFailed> {
  const { store, file, presence, owner } = options;
  yield* report({
    kind: "start",
    done: presentBytes(presence),
    total: file.size,
  });
  yield* Effect.scoped(
    Effect.gen(function* () {
      const source = yield* storeBackedSource(options);
      const reads = yield* Effect.exit(
        Effect.forEach(
          rangesToKeep(presence, file.size, rangeBytes),
          (range) =>
            source
              .fill(range)
              .pipe(
                Effect.andThen(
                  report({ kind: "progress", bytes: range.end - range.start }),
                ),
              ),
          { concurrency: concurrentRanges, discard: true },
        ),
      );
      yield* source.idle;
      return yield* reads;
    }),
  );
  const stored = yield* storedPresence(store, file, owner);
  if (rangesToKeep(stored, file.size).length > 0)
    return yield* StoreFailed.make({
      message: "The attachment store lacks part of a file after its download",
    });
  yield* report({ kind: "finish" });
});
