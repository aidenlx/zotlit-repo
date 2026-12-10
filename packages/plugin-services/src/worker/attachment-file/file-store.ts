import type { Scope } from "effect";
import { Clock, Effect, Option, Schema, Semaphore } from "effect";

import type { StoreEntry, StoreFile, StoreFolder } from "./layout.ts";
import {
  decodeHead,
  decodeOwner,
  decodeRanges,
  encodeHead,
  encodeOwner,
  encodeRange,
  entryName,
  parseEntryName,
  RANGE_RECORD_BYTES,
  ZoteroKey,
} from "./layout.ts";
import type { FileIdentity, Md5 } from "./source.ts";
import type { AttachmentStore, StoredAttachment } from "./store.ts";
import {
  missingRanges,
  presenceOf,
  presentBytes,
  StoreFailed,
} from "./store.ts";

export function storeFailed(error: unknown): StoreFailed {
  return error instanceof Error
    ? StoreFailed.make({
        message: `${error.name}: ${error.message}`,
        errorName: error.name,
      })
    : StoreFailed.make({ message: String(error) });
}

const attempt = <A>(run: () => A) =>
  Effect.try({ try: run, catch: storeFailed });

const decodeKey = Schema.decodeUnknownEffect(ZoteroKey);

const parseKey = (key: string) =>
  decodeKey(key).pipe(
    Effect.mapError(() =>
      StoreFailed.make({ message: `Not a Zotero key: ${JSON.stringify(key)}` }),
    ),
  );

const checkRange = (file: FileIdentity, offset: number, length: number) =>
  Number.isSafeInteger(offset) &&
  Number.isSafeInteger(length) &&
  offset >= 0 &&
  length >= 0 &&
  offset + length <= file.size
    ? Effect.void
    : Effect.fail(
        StoreFailed.make({
          message: `The range at ${offset} of ${length} bytes is outside the file of ${file.size} bytes`,
        }),
      );

const readAll = (file: StoreFile) => {
  const bytes = new Uint8Array(file.getSize());
  file.read(bytes, { at: 0 });
  return bytes;
};

interface StoredFile {
  readonly md5: Md5;
  readonly bytes: number;
  readonly openedAt: number;
  readonly kept: boolean;
  readonly owners: readonly StoreEntry[];
}

export const makeFileStore = Effect.fnUntraced(function* (
  folder: StoreFolder,
): Effect.fn.Return<AttachmentStore["Service"], never, Scope.Scope> {
  const serial = (yield* Semaphore.make(1)).withPermits(1);
  const handles = new Map<string, StoreFile>();
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      for (const file of handles.values()) file.close();
      handles.clear();
    }),
  );

  const handle = Effect.fnUntraced(function* (
    entry: StoreEntry,
    mode: "existing" | "create",
  ) {
    const name = entryName(entry);
    const known = handles.get(name);
    if (known) return Option.some(known);
    const opened = yield* folder.open(name, mode);
    if (Option.isSome(opened)) handles.set(name, opened.value);
    return opened;
  });

  const create = (entry: StoreEntry) =>
    handle(entry, "create").pipe(
      Effect.flatMap((file) => Effect.fromOption(file)),
      Effect.catchTag("NoSuchElementError", () =>
        Effect.fail(
          StoreFailed.make({ message: `Could not create ${entryName(entry)}` }),
        ),
      ),
    );

  const contents = (entry: StoreEntry) =>
    handle(entry, "existing").pipe(
      Effect.flatMap((file) =>
        Option.isSome(file)
          ? attempt(() => readAll(file.value))
          : Effect.succeed(new Uint8Array(0)),
      ),
    );

  const decoded = <A>(entry: StoreEntry, decode: (bytes: Uint8Array) => A) =>
    Effect.map(contents(entry), (bytes) => decode(bytes));

  const remove = Effect.fnUntraced(function* (entry: StoreEntry) {
    const name = entryName(entry);
    const open = handles.get(name);
    if (open) {
      handles.delete(name);
      yield* attempt(() => open.close());
    }
    yield* folder.remove(name);
  });

  const presence = Effect.fnUntraced(function* (md5: Md5) {
    const data = yield* handle({ kind: "data", md5 }, "existing");
    if (Option.isNone(data)) return presenceOf([]);
    const log = yield* contents({ kind: "ranges", md5 });
    const length = yield* attempt(() => data.value.getSize());
    return presenceOf(
      decodeRanges(log).map((range) => ({
        start: range.start,
        end: Math.min(range.end, length),
      })),
    );
  });

  const inventory = Effect.gen(function* () {
    const entries = (yield* folder.names).flatMap((name) => {
      const entry = parseEntryName(name);
      return entry ? [entry] : [];
    });
    const keptItems = new Set(
      entries.flatMap((entry) =>
        entry.kind === "kept" ? [entry.itemKey] : [],
      ),
    );
    const owners: { entry: StoreEntry; md5: Md5; kept: boolean }[] = [];
    for (const entry of entries) {
      if (entry.kind !== "owner") continue;
      const record = yield* decoded(entry, decodeOwner);
      if (record)
        owners.push({
          entry,
          md5: record.md5,
          kept: keptItems.has(record.itemKey),
        });
    }
    const md5s = new Set(
      entries.flatMap((entry) => ("md5" in entry ? [entry.md5] : [])),
    );
    const files: StoredFile[] = [];
    for (const md5 of md5s) {
      const named = owners.filter((owner) => owner.md5 === md5);
      const present = yield* presence(md5);
      const head = yield* decoded({ kind: "head", md5 }, decodeHead);
      files.push({
        md5,
        bytes: presentBytes(present),
        openedAt: head?.openedAt ?? Number.NEGATIVE_INFINITY,
        kept: named.some((owner) => owner.kept),
        owners: named.map((owner) => owner.entry),
      });
    }
    return files;
  });

  const removeFile = Effect.fnUntraced(function* (file: StoredFile) {
    yield* remove({ kind: "ranges", md5: file.md5 });
    yield* remove({ kind: "data", md5: file.md5 });
    yield* remove({ kind: "head", md5: file.md5 });
    for (const owner of file.owners) yield* remove(owner);
  });

  const notKeptBytes = (files: readonly StoredFile[]) =>
    files.reduce((total, file) => total + (file.kept ? 0 : file.bytes), 0);

  return {
    find: Effect.fn("AttachmentStore.find")(function* (attachmentKey: string) {
      const key = yield* parseKey(attachmentKey);
      const owner = yield* decoded(
        { kind: "owner", attachmentKey: key },
        decodeOwner,
      );
      if (!owner) return Option.none<StoredAttachment>();
      const head = yield* decoded({ kind: "head", md5: owner.md5 }, decodeHead);
      return head
        ? Option.some({
            file: { md5: owner.md5, size: head.size },
            owner: {
              attachmentKey: key,
              itemKey: owner.itemKey,
              name: owner.name,
            },
          })
        : Option.none();
    }, serial),
    open: Effect.fn("AttachmentStore.open")(function* (file, owner) {
      const attachmentKey = yield* parseKey(owner.attachmentKey);
      const itemKey = yield* parseKey(owner.itemKey);
      const openedAt = yield* Clock.currentTimeMillis;
      const head = yield* create({ kind: "head", md5: file.md5 });
      yield* attempt(() =>
        head.write(encodeHead({ size: file.size, openedAt }), { at: 0 }),
      );
      const ownerEntry: StoreEntry = { kind: "owner", attachmentKey };
      const current = yield* decoded(ownerEntry, decodeOwner);
      if (
        current?.md5 !== file.md5 ||
        current.itemKey !== itemKey ||
        current.name !== owner.name
      ) {
        const record = yield* create(ownerEntry);
        const bytes = encodeOwner({ md5: file.md5, itemKey, name: owner.name });
        yield* attempt(() => {
          record.write(bytes, { at: 0 });
          record.truncate(bytes.byteLength);
        });
      }
      return yield* presence(file.md5);
    }, serial),
    read: Effect.fn("AttachmentStore.read")(function* (
      file: FileIdentity,
      offset: number,
      length: number,
    ) {
      yield* checkRange(file, offset, length);
      const present = yield* presence(file.md5);
      if (
        missingRanges(present, { start: offset, end: offset + length }).length >
        0
      )
        return Option.none();
      const data = yield* handle({ kind: "data", md5: file.md5 }, "existing");
      if (Option.isNone(data)) return Option.none();
      const bytes = new Uint8Array(length);
      yield* attempt(() => data.value.read(bytes, { at: offset }));
      return Option.some(bytes);
    }, serial),
    write: Effect.fn("AttachmentStore.write")(function* (
      file: FileIdentity,
      offset: number,
      bytes: Uint8Array,
    ) {
      yield* checkRange(file, offset, bytes.byteLength);
      const data = yield* create({ kind: "data", md5: file.md5 });
      yield* attempt(() => {
        data.write(bytes, { at: offset });
        data.flush();
      });
      const log = yield* create({ kind: "ranges", md5: file.md5 });
      yield* attempt(() => {
        const size = log.getSize();
        log.write(
          encodeRange({ start: offset, end: offset + bytes.byteLength }),
          { at: size - (size % RANGE_RECORD_BYTES) },
        );
      });
    }, serial),
    keep: Effect.fn("AttachmentStore.keep")(function* (
      itemKey: string,
      kept: boolean,
    ) {
      const entry: StoreEntry = {
        kind: "kept",
        itemKey: yield* parseKey(itemKey),
      };
      if (kept) yield* create(entry);
      else yield* remove(entry);
    }, serial),
    evict: Effect.fn("AttachmentStore.evict")(function* (limit: number) {
      const files = yield* inventory;
      let notKept = notKeptBytes(files);
      const oldestFirst = files
        .filter((file) => !file.kept)
        .sort((a, b) => a.openedAt - b.openedAt);
      for (const file of oldestFirst) {
        if (notKept <= limit) break;
        yield* removeFile(file);
        notKept -= file.bytes;
      }
    }, serial),
    drop: Effect.fn("AttachmentStore.drop")(function* (file: FileIdentity) {
      const stored = (yield* inventory).find(({ md5 }) => md5 === file.md5);
      if (stored) yield* removeFile(stored);
    }, serial),
    usage: inventory.pipe(
      Effect.map((files) => ({
        kept: files.reduce(
          (total, file) => total + (file.kept ? file.bytes : 0),
          0,
        ),
        notKept: notKeptBytes(files),
      })),
      serial,
      Effect.withSpan("AttachmentStore.usage"),
    ),
  };
});
