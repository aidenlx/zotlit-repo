import type { Scope } from "effect";
import { Clock, Effect, Option, Schema, Semaphore } from "effect";

import type {
  OwnerRecord,
  PartId as PartIdType,
  StoreEntry,
  StoreFile,
  StoreFolder,
  ZoteroKey as ZoteroKeyType,
} from "./layout.ts";
import {
  decodeHead,
  decodeOwner,
  decodeRanges,
  encodeHead,
  encodeOwner,
  encodeRange,
  entryName,
  parseEntryName,
  PartId,
  RANGE_RECORD_BYTES,
  ZoteroKey,
} from "./layout.ts";
import type { FileIdentity, Md5 } from "./source.ts";
import type {
  AttachmentStore,
  EvictionGoal,
  EvictionGuard,
  PresenceMap,
  StoredAttachment,
  StoreUsage,
} from "./store.ts";
import {
  missingRanges,
  onePerFile,
  presenceOf,
  presentBytes,
  StoreFailed,
  withRange,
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
const decodePartId = Schema.decodeEffect(PartId);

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

interface FileRecord {
  readonly bytes: number;
  readonly openedAt: number;
}

interface StoredFile extends FileRecord {
  readonly md5: Md5;
  readonly owners: readonly { attachmentKey: ZoteroKeyType; itemKey: string }[];
}

/** A whole download that writes into its own part: the bytes it wrote, for whom. */
interface Part {
  readonly file: FileIdentity;
  readonly owner: { attachmentKey: ZoteroKeyType; itemKey: string };
  written: PresenceMap;
}

/**
 * The store's records in memory: read from the folder at the first call that
 * needs them, then kept in step by each call that changes the folder. A file
 * that a call changed reads as null until the next count reads it again, so
 * usage and eviction read only the files written since the last count.
 */
interface Index {
  readonly owners: Map<ZoteroKeyType, OwnerRecord>;
  readonly files: Map<Md5, FileRecord | null>;
}

const usageOf = (
  files: readonly StoredFile[],
  isKept: (file: StoredFile) => boolean,
): StoreUsage =>
  files.reduce(
    (usage, file) =>
      isKept(file)
        ? { ...usage, kept: usage.kept + file.bytes }
        : { ...usage, notKept: usage.notKept + file.bytes },
    { kept: 0, notKept: 0 },
  );

const keptBy = (keptItems: readonly string[]) => {
  const kept = new Set(keptItems);
  return (file: StoredFile) =>
    file.owners.some((owner) => kept.has(owner.itemKey));
};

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
  /** No download outlives a start: the parts in the folder are a crash's. */
  yield* Effect.ignore(
    Effect.flatMap(folder.names, (names) =>
      Effect.forEach(
        names.filter((name) => parseEntryName(name)?.kind === "part"),
        (name) => Effect.ignore(folder.remove(name)),
        { concurrency: 1, discard: true },
      ),
    ),
  );
  const parts = new Map<PartIdType, Part>();
  const started = yield* Clock.currentTimeMillis;
  let begun = 0;
  const newPartId = Effect.suspend(() =>
    decodePartId(`${started}-${++begun}`),
  ).pipe(
    Effect.mapError(() =>
      StoreFailed.make({ message: "Could not name a part of a download" }),
    ),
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

  const release = Effect.fnUntraced(function* (entry: StoreEntry) {
    const name = entryName(entry);
    const open = handles.get(name);
    if (!open) return;
    handles.delete(name);
    yield* attempt(() => open.close());
  });

  const remove = (entry: StoreEntry) =>
    Effect.andThen(release(entry), folder.remove(entryName(entry)));

  const partOf = (id: PartIdType) => {
    const part = parts.get(id);
    return part
      ? Effect.succeed(part)
      : Effect.fail(
          StoreFailed.make({ message: "No download writes this part" }),
        );
  };

  /** Each running download as a file that eviction counts and never removes. */
  const partFiles = (): StoredFile[] =>
    Array.from(parts.values(), ({ file, owner, written }) => ({
      md5: file.md5,
      bytes: presentBytes(written),
      openedAt: Number.POSITIVE_INFINITY,
      owners: [owner],
    }));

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

  let index: Index | null = null;

  /** The files that a source has open in this session: opens not yet closed. */
  const inUse = new Map<Md5, number>();

  /** Marks a file as changed, so that the next count reads it again. */
  const touch = (md5: Md5) =>
    Effect.sync(() => {
      index?.files.set(md5, null);
    });

  const readIndex = Effect.gen(function* () {
    const owners = new Map<ZoteroKeyType, OwnerRecord>();
    const files = new Map<Md5, FileRecord | null>();
    for (const name of yield* folder.names) {
      const entry = parseEntryName(name);
      if (entry === null) continue;
      if (entry.kind === "owner") {
        const record = yield* decoded(entry, decodeOwner);
        if (record) owners.set(entry.attachmentKey, record);
      } else if (entry.kind !== "part") files.set(entry.md5, null);
    }
    return { owners, files };
  });

  /**
   * The bytes written of a file, or the length of its data when its log holds
   * no range (an eviction cut after the log went, a first write cut before
   * its record): the store cannot tell which bytes that data holds.
   */
  const recordOf = Effect.fnUntraced(function* (md5: Md5) {
    const present = yield* presence(md5);
    const head = yield* decoded({ kind: "head", md5 }, decodeHead);
    const data = yield* handle({ kind: "data", md5 }, "existing");
    const length = Option.isSome(data)
      ? yield* attempt(() => data.value.getSize())
      : 0;
    return {
      bytes: present.length > 0 ? presentBytes(present) : length,
      openedAt: head?.openedAt ?? Number.NEGATIVE_INFINITY,
    };
  });

  /**
   * Every file of the folder, each with the attachments that name it. A file
   * that no owner names (the bytes of a late write after `drop`, a torn owner
   * record) is listed with no owner: it counts as not kept, and only a clear
   * removes it.
   */
  const inventory = Effect.gen(function* () {
    const current = index ?? (yield* readIndex);
    index = current;
    const owners = new Map<Md5, StoredFile["owners"][number][]>();
    for (const [attachmentKey, record] of current.owners) {
      const named = owners.get(record.md5) ?? [];
      named.push({ attachmentKey, itemKey: record.itemKey });
      owners.set(record.md5, named);
    }
    const files: StoredFile[] = [];
    for (const [md5, known] of current.files) {
      const record = known ?? (yield* recordOf(md5));
      current.files.set(md5, record);
      files.push({ md5, ...record, owners: owners.get(md5) ?? [] });
    }
    return files;
  });

  const removeFile = Effect.fnUntraced(function* (file: StoredFile) {
    yield* touch(file.md5);
    yield* remove({ kind: "ranges", md5: file.md5 });
    yield* remove({ kind: "data", md5: file.md5 });
    yield* remove({ kind: "head", md5: file.md5 });
    index?.files.delete(file.md5);
    for (const { attachmentKey } of file.owners) {
      yield* remove({ kind: "owner", attachmentKey });
      index?.owners.delete(attachmentKey);
    }
  });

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
      yield* touch(file.md5);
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
        const next = { md5: file.md5, itemKey, name: owner.name };
        const bytes = encodeOwner(next);
        yield* attempt(() => {
          record.write(bytes, { at: 0 });
          record.truncate(bytes.byteLength);
        });
        index?.owners.set(attachmentKey, next);
      }
      const present = yield* presence(file.md5);
      inUse.set(file.md5, (inUse.get(file.md5) ?? 0) + 1);
      return present;
    }, serial),
    close: (file: FileIdentity) =>
      serial(
        Effect.sync(() => {
          const uses = (inUse.get(file.md5) ?? 0) - 1;
          if (uses > 0) inUse.set(file.md5, uses);
          else inUse.delete(file.md5);
        }),
      ).pipe(Effect.withSpan("AttachmentStore.close")),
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
      yield* touch(file.md5);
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
    evict: Effect.fn("AttachmentStore.evict")(function* (
      goal: EvictionGoal,
      guard: EvictionGuard,
    ) {
      const files = yield* inventory;
      const isKept = keptBy(guard.keptItems);
      const tabs = new Set(guard.open);
      const isInUse = (file: StoredFile) =>
        inUse.has(file.md5) ||
        file.owners.some(({ attachmentKey }) => tabs.has(attachmentKey));
      const usage = usageOf([...files, ...partFiles()], isKept);
      let notKept = usage.notKept;
      let freed = 0;
      let removed = 0;
      const oldestFirst = files
        .filter(
          (file) =>
            !isKept(file) &&
            !isInUse(file) &&
            (goal.kind === "clear" || file.owners.length > 0),
        )
        .sort((a, b) => a.openedAt - b.openedAt);
      for (const file of oldestFirst) {
        if (goal.kind === "fit" && notKept <= goal.limit) break;
        yield* removeFile(file);
        notKept -= file.bytes;
        freed += file.bytes;
        removed += 1;
      }
      return { freed, files: removed, usage: { kept: usage.kept, notKept } };
    }, serial),
    drop: Effect.fn("AttachmentStore.drop")(function* (file: FileIdentity) {
      const stored = (yield* inventory).find(({ md5 }) => md5 === file.md5);
      if (stored) yield* removeFile(stored);
    }, serial),
    usage: Effect.fn("AttachmentStore.usage")(function* (
      keptItems: readonly string[],
    ) {
      const files = yield* inventory;
      return usageOf([...files, ...partFiles()], keptBy(keptItems));
    }, serial),
    begin: Effect.fn("AttachmentStore.begin")(function* (file, owner) {
      const attachmentKey = yield* parseKey(owner.attachmentKey);
      const itemKey = yield* parseKey(owner.itemKey);
      const id = yield* newPartId;
      yield* create({ kind: "part", id });
      parts.set(id, {
        file,
        owner: { attachmentKey, itemKey },
        written: presenceOf([]),
      });
      return id;
    }, serial),
    stage: Effect.fn("AttachmentStore.stage")(function* (
      id: PartIdType,
      offset: number,
      bytes: Uint8Array,
    ) {
      const part = yield* partOf(id);
      yield* checkRange(part.file, offset, bytes.byteLength);
      const data = yield* create({ kind: "part", id });
      yield* attempt(() => data.write(bytes, { at: offset }));
      part.written = withRange(part.written, {
        start: offset,
        end: offset + bytes.byteLength,
      });
    }, serial),
    commit: Effect.fn("AttachmentStore.commit")(function* (id: PartIdType) {
      const part = yield* partOf(id);
      const { md5, size } = part.file;
      const whole = { start: 0, end: size };
      if (missingRanges(part.written, whole).length > 0)
        return yield* StoreFailed.make({
          message: "The download lacks part of the file",
        });
      const entry: StoreEntry = { kind: "part", id };
      const present = yield* presence(md5);
      if (missingRanges(present, whole).length > 0) {
        yield* touch(md5);
        yield* remove({ kind: "ranges", md5 });
        yield* remove({ kind: "data", md5 });
        const data = yield* create(entry);
        yield* attempt(() => data.flush());
        yield* release(entry);
        yield* folder.move(entryName(entry), entryName({ kind: "data", md5 }));
        const log = yield* create({ kind: "ranges", md5 });
        yield* attempt(() => log.write(encodeRange(whole), { at: 0 }));
      }
      parts.delete(id);
      yield* remove(entry);
    }, serial),
    exclusive: onePerFile(),
    discard: Effect.fn("AttachmentStore.discard")(function* (id: PartIdType) {
      if (!parts.delete(id)) return;
      yield* remove({ kind: "part", id });
    }, serial),
  };
});
