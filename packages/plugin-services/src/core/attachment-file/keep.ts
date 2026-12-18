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
import { md5 } from "@noble/hashes/legacy.js";
import { Array as Arr, Effect, Exit, Option, Schema } from "effect";

import { INDEXED_KEY_RE, parseIndexedKey } from "@zotlit/zotero-types/keys";

import type {
  StoreBackedSource,
  StoreBackedSourceOptions,
} from "./stored-source.ts";
import { planRead, storeBackedSource, verifyDigest } from "./stored-source.ts";

import { BytesHeld } from "#worker/attachment-file/source.ts";
import {
  missingRanges,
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

export type KeepStop =
  | "signed-out"
  | "no-api-key"
  | "plan-required"
  | "no-file-access"
  | "rate-limited"
  | "offline"
  | "stalled"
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
  | "device-full"
  | "failed";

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
  | { readonly kind: "progress"; readonly done: number }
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
    case "progress": {
      if (download.state !== "running") return download;
      const mostUnfinished = download.total - 1;
      return {
        ...download,
        done: Math.max(download.done, Math.min(mostUnfinished, event.done)),
      };
    }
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

export const READ_STOP: Record<SourceReadFailed["reason"], KeepStop> = {
  offline: "offline",
  refused: "plan-required",
  gone: "not-in-source",
  changed: "failed",
  unreadable: "failed",
  failed: "failed",
  stalled: "stalled",
};

export const storedPresence = (
  store: AttachmentStore["Service"],
  file: FileIdentity,
  owner: FileOwner,
) =>
  store
    .open(file, owner)
    .pipe(Effect.ensuring(Effect.ignore(store.close(file))));

export const KEEP_RANGE_BYTES = 2 * 1024 * 1024;

export const writeWholeFile = Effect.fnUntraced(function* (
  options: {
    readonly store: AttachmentStore["Service"];
    readonly source: WholeSource;
    readonly owner: FileOwner;
  },
  onWritten: (offset: number) => Effect.Effect<void> = () => Effect.void,
): Effect.fn.Return<PresenceMap, StoreFailed | SourceReadFailed> {
  const { store, source, owner } = options;
  const before = yield* storedPresence(store, source, owner);
  if (missingRanges(before, { start: 0, end: source.size }).length === 0)
    return before;
  yield* Effect.acquireUseRelease(
    store.begin(source, owner),
    (part) => {
      let offset = 0;
      return source
        .download((bytes) =>
          Effect.gen(function* () {
            yield* store.stage(part, offset, bytes);
            offset += bytes.byteLength;
            yield* onWritten(offset);
          }),
        )
        .pipe(Effect.andThen(store.commit(part)));
    },
    (part, exit) =>
      Exit.isSuccess(exit) ? Effect.void : Effect.ignore(store.discard(part)),
  );
  return yield* storedPresence(store, source, owner);
});
export const KEEP_CONCURRENT_RANGES = 2;

/** The ranges a download of a file of `size` bytes still reads, in file order. */
export function rangesToKeep(
  presence: PresenceMap,
  size: number,
  rangeBytes: number = KEEP_RANGE_BYTES,
): readonly ByteRange[] {
  return missingRanges(presence, { start: 0, end: size }).flatMap((gap) =>
    piecesOf(gap, rangeBytes),
  );
}

function piecesOf(range: ByteRange, rangeBytes: number) {
  const parts: ByteRange[] = [];
  for (let start = range.start; start < range.end; start += rangeBytes)
    parts.push({ start, end: Math.min(range.end, start + rangeBytes) });
  return parts;
}

export interface KeepOptions {
  readonly rangeBytes: number;
  readonly concurrentRanges: number;
}

export const KEEP_OPTIONS: KeepOptions = {
  rangeBytes: KEEP_RANGE_BYTES,
  concurrentRanges: KEEP_CONCURRENT_RANGES,
};

export const fillFile = Effect.fnUntraced(function* (
  options: StoreBackedSourceOptions & { readonly owner: FileOwner },
  report: (event: DownloadEvent) => Effect.Effect<void>,
  { rangeBytes, concurrentRanges }: KeepOptions = KEEP_OPTIONS,
): Effect.fn.Return<void, SourceReadFailed | StoreFailed> {
  const { store, file, presence, owner } = options;
  let done = presentBytes(presence);
  yield* report({ kind: "start", done, total: file.size });
  const countRange = () => {
    let counted = 0;
    return (held: number) =>
      Effect.suspend(() => {
        if (held <= counted) return Effect.void;
        done += held - counted;
        counted = held;
        return report({ kind: "progress", done });
      });
  };
  const ranges = planRead(presence, [], { start: 0, end: file.size }).flatMap(
    ({ from, range }) =>
      piecesOf(range, rangeBytes).map((piece) => ({ ...piece, from })),
  );
  const readBatch = (reader: StoreBackedSource, batch: typeof ranges) =>
    Effect.forEach(
      batch,
      ({ start, end, from }) => {
        const read = reader.readPart({ start, end });
        if (from === "store") return read;
        const arrived = countRange();
        return read.pipe(
          Effect.provideService(BytesHeld, arrived),
          Effect.tap(() => arrived(end - start)),
        );
      },
      { concurrency: concurrentRanges },
    );
  const source: WholeSource = {
    kind: "whole",
    md5: file.md5,
    size: file.size,
    download: (write) =>
      Effect.scoped(
        Effect.gen(function* () {
          const reader = yield* storeBackedSource(options);
          const hash = md5.create();
          let received = 0;
          for (const batch of Arr.chunksOf(ranges, concurrentRanges)) {
            const pieces = yield* readBatch(reader, batch);
            for (const bytes of pieces) {
              hash.update(bytes);
              received += bytes.length;
              if (received === file.size)
                yield* verifyDigest(file, hash.digest());
              yield* write(bytes);
            }
          }
        }),
      ),
  };
  const stored = yield* writeWholeFile({ store, source, owner });
  if (rangesToKeep(stored, file.size).length > 0)
    return yield* StoreFailed.make({
      message: "The attachment store lacks part of a file after its download",
    });
  yield* report({ kind: "finish" });
});
