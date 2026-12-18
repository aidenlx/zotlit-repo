import type { Scope } from "effect";
import { Clock, Effect, Equal, Option, Schema, Semaphore } from "effect";

import type {
  FileHead,
  ListedEntry,
  OwnerRecord,
  PartId as PartIdType,
  StoreEntry,
  StoreFile,
  StoreFolder,
  ZoteroKey as ZoteroKeyType,
} from "./layout.ts";
import {
  decodeHead,
  decodeInventory,
  decodeLegacyOwner,
  decodeOwner,
  decodeRanges,
  encodeHead,
  encodeInventory,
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
  Holding,
  PresenceMap,
  StoredAttachment,
  StoreUsage,
} from "./store.ts";
import {
  missingRanges,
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
        cause: error,
      })
    : StoreFailed.make({ message: String(error), cause: error });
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

function exactFile(file: StoreFile): StoreFile {
  const transfer =
    (operation: "read" | "write"): StoreFile["read"] =>
    (bytes, { at }) => {
      let done = 0;
      while (done < bytes.length) {
        const rest = bytes.subarray(done);
        const count = file[operation](rest, { at: at + done });
        if (!Number.isSafeInteger(count) || count <= 0 || count > rest.length)
          throw new Error(
            `Could not ${operation} ${rest.length} bytes at ${at + done}`,
          );
        done += count;
      }
      return done;
    };
  return {
    getSize: () => file.getSize(),
    read: transfer("read"),
    write: transfer("write"),
    truncate: (size) => file.truncate(size),
    flush: () => file.flush(),
    close: () => file.close(),
  };
}

const readAll = (file: StoreFile) => {
  const bytes = new Uint8Array(file.getSize());
  file.read(bytes, { at: 0 });
  return bytes;
};

interface FileRecord {
  readonly bytes: number;
  readonly openedAt: number;
  readonly whole: boolean;
}

interface StoredFile extends FileRecord {
  readonly md5: Md5;
  readonly owners: readonly { attachmentKey: ZoteroKeyType; itemKey: string }[];
  readonly superseded: boolean;
}

interface Part {
  readonly file: FileIdentity;
  readonly owner: { attachmentKey: ZoteroKeyType; itemKey: string };
  written: PresenceMap;
  handle: StoreFile | null;
}

interface InUse {
  uses: number;
  data: StoreFile | null;
}

type Owners = Map<ZoteroKeyType, OwnerRecord>;
type Files = Map<Md5, FileRecord | null>;

const COUNT_READS = 64;

const presentIn = (log: Uint8Array, length: number) =>
  presenceOf(
    decodeRanges(log).map((range) => ({
      start: range.start,
      end: Math.min(range.end, length),
    })),
  );

const fileRecord = (
  present: PresenceMap,
  length: number,
  head: FileHead | null,
): FileRecord => ({
  bytes: present.length > 0 ? presentBytes(present) : length,
  openedAt: head?.openedAt ?? Number.NEGATIVE_INFINITY,
  whole:
    head !== null &&
    missingRanges(present, { start: 0, end: head.size }).length === 0,
});

const EMPTY = new Uint8Array(0);

const readBytes = (listed: ListedEntry | undefined) =>
  listed === undefined
    ? Effect.succeed(EMPTY)
    : Effect.flatMap(listed.file, (file) =>
        Effect.tryPromise({
          try: async () => new Uint8Array(await file.arrayBuffer()),
          catch: storeFailed,
        }),
      );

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

const supersededThenOldest = (a: StoredFile, b: StoredFile) =>
  a.superseded === b.superseded
    ? a.openedAt - b.openedAt
    : Number(b.superseded) - Number(a.superseded);

const keptBy = (keptItems: readonly string[]) => {
  const kept = new Set(keptItems);
  return (file: StoredFile) =>
    file.owners.some((owner) => kept.has(owner.itemKey));
};

export const makeFileStore = Effect.fnUntraced(function* (
  folder: StoreFolder,
): Effect.fn.Return<AttachmentStore["Service"], never, Scope.Scope> {
  const serial = (yield* Semaphore.make(1)).withPermits(1);
  const oneCount = (yield* Semaphore.make(1)).withPermits(1);
  const inUse = new Map<Md5, InUse>();
  const parts = new Map<PartIdType, Part>();
  const upgrades = new Map<Md5, Set<ZoteroKeyType>>();
  let openHandles = 0;
  const shut = (file: StoreFile) => {
    openHandles -= 1;
    file.close();
  };
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      for (const { data } of inUse.values()) if (data) shut(data);
      for (const { handle } of parts.values()) if (handle) shut(handle);
      inUse.clear();
      parts.clear();
    }),
  );
  const names = yield* Effect.option(folder.names);
  if (Option.isSome(names))
    for (const name of names.value)
      if (parseEntryName(name)?.kind === "part")
        yield* Effect.ignore(folder.remove(name));
  const started = yield* Clock.currentTimeMillis;
  let begun = 0;
  const newPartId = Effect.suspend(() =>
    decodePartId(`${started}-${++begun}`),
  ).pipe(
    Effect.mapError(() =>
      StoreFailed.make({ message: "Could not name a part of a download" }),
    ),
  );

  const openEntry = Effect.fnUntraced(function* (
    entry: StoreEntry,
    mode: "existing" | "create",
  ) {
    const name = entryName(entry);
    const opened = yield* Effect.mapError(folder.open(name, mode), (error) =>
      StoreFailed.make({
        message: `${name} did not open with ${openHandles} handles of the store open: ${error.message}`,
        ...(error.errorName === undefined
          ? {}
          : { errorName: error.errorName }),
        ...(error.cause === undefined ? {} : { cause: error.cause }),
      }),
    );
    if (Option.isSome(opened)) openHandles += 1;
    return Option.map(opened, (file) => exactFile(file));
  });

  const created =
    (entry: StoreEntry) =>
    <A>(opened: Option.Option<A>) =>
      Effect.fromOption(opened).pipe(
        Effect.catchTag("NoSuchElementError", () =>
          Effect.fail(
            StoreFailed.make({
              message: `Could not create ${entryName(entry)}`,
            }),
          ),
        ),
      );

  const withEntry = <A, E>(
    entry: StoreEntry,
    mode: "existing" | "create",
    use: (file: StoreFile) => Effect.Effect<A, E>,
  ) =>
    Effect.acquireUseRelease(
      openEntry(entry, mode),
      (file) =>
        Option.isSome(file)
          ? Effect.asSome(use(file.value))
          : Effect.succeed(Option.none<A>()),
      (file) =>
        Option.isSome(file) ? attempt(() => shut(file.value)) : Effect.void,
    );

  const withData = <A, E>(
    md5: Md5,
    mode: "existing" | "create",
    use: (file: StoreFile) => Effect.Effect<A, E>,
  ) => {
    const entry: StoreEntry = { kind: "data", md5 };
    const held = inUse.get(md5);
    if (held === undefined) return withEntry(entry, mode, use);
    return Effect.gen(function* () {
      if (held.data === null) {
        const opened = yield* openEntry(entry, mode);
        if (Option.isNone(opened)) return Option.none<A>();
        held.data = opened.value;
      }
      const value = yield* use(held.data);
      return Option.some(value);
    });
  };

  const writeEntry = (entry: StoreEntry, write: (file: StoreFile) => void) =>
    Effect.flatMap(
      withEntry(entry, "create", (file) => attempt(() => write(file))),
      created(entry),
    );

  const contents = (entry: StoreEntry) =>
    Effect.map(
      withEntry(entry, "existing", (file) => attempt(() => readAll(file))),
      Option.getOrElse(() => new Uint8Array(0)),
    );

  const decoded = <A>(entry: StoreEntry, decode: (bytes: Uint8Array) => A) =>
    Effect.map(contents(entry), (bytes) => decode(bytes));

  const replace = (entry: StoreEntry, bytes: Uint8Array) =>
    writeEntry(entry, (file) => {
      file.write(bytes, { at: 0 });
      file.truncate(bytes.length);
      file.flush();
    });

  const manifest = { kind: "inventory" } as const;
  const pending = { kind: "pendingInventory" } as const;
  const publish = Effect.fnUntraced(function* (next: Owners) {
    yield* replace(pending, encodeInventory(next));
    yield* folder.move(entryName(pending), entryName(manifest));
  });

  const loadOwners = Effect.gen(function* () {
    if (Option.isNone(names)) return null;
    if (names.value.includes(entryName(manifest)))
      return yield* decoded(manifest, decodeInventory);

    const legacy: Owners = new Map();
    let hasData = false;
    for (const name of names.value) {
      const entry = parseEntryName(name);
      if (entry?.kind === "data" || entry?.kind === "ranges") hasData = true;
      if (entry?.kind !== "owner") continue;
      const record = yield* decoded(entry, decodeLegacyOwner);
      if (!record) return null;
      legacy.set(entry.attachmentKey, record);
    }
    if (legacy.size === 0) return hasData ? null : legacy;
    yield* publish(legacy);
    return legacy;
  });
  let committed = yield* loadOwners.pipe(Effect.orElseSucceed(() => null));

  const closeData = (held: InUse) => {
    const { data } = held;
    held.data = null;
    return data ? attempt(() => shut(data)) : Effect.void;
  };

  const endUse = (md5: Md5) => {
    const held = inUse.get(md5);
    if (held === undefined) return Effect.void;
    held.uses -= 1;
    if (held.uses > 0) return Effect.void;
    inUse.delete(md5);
    return closeData(held);
  };

  const remove = Effect.fnUntraced(function* (entry: StoreEntry) {
    const held = entry.kind === "data" ? inUse.get(entry.md5) : undefined;
    if (held) yield* closeData(held);
    yield* folder.remove(entryName(entry));
  });

  const partOf = (id: PartIdType) => {
    const part = parts.get(id);
    return part
      ? Effect.succeed(part)
      : Effect.fail(
          StoreFailed.make({ message: "No download writes this part" }),
        );
  };

  const partHandle = Effect.fnUntraced(function* (id: PartIdType, part: Part) {
    if (part.handle) return part.handle;
    const entry: StoreEntry = { kind: "part", id };
    const handle = yield* Effect.flatMap(
      openEntry(entry, "create"),
      created(entry),
    );
    part.handle = handle;
    return handle;
  });

  const closePart = (part: Part) => {
    const { handle } = part;
    part.handle = null;
    return handle ? attempt(() => shut(handle)) : Effect.void;
  };

  const partFiles = (): StoredFile[] =>
    Array.from(parts.values(), ({ file, owner, written }) => ({
      md5: file.md5,
      bytes: presentBytes(written),
      openedAt: Number.POSITIVE_INFINITY,
      whole: false,
      owners: [owner],
      superseded: false,
    }));

  const stored = Effect.fnUntraced(function* (md5: Md5) {
    const length = yield* withData(md5, "existing", (data) =>
      attempt(() => data.getSize()),
    );
    if (Option.isNone(length)) return { present: presenceOf([]), length: 0 };
    const log = yield* contents({ kind: "ranges", md5 });
    return { present: presentIn(log, length.value), length: length.value };
  });

  const presence = (md5: Md5) =>
    Effect.map(stored(md5), ({ present }) => present);

  const holdsWhole = (file: FileIdentity) =>
    Effect.map(
      presence(file.md5),
      (present) =>
        missingRanges(present, { start: 0, end: file.size }).length === 0,
    );

  const isWhole = Effect.fnUntraced(function* (md5: Md5) {
    const head = yield* decoded({ kind: "head", md5 }, decodeHead);
    return head !== null && (yield* holdsWhole({ md5, size: head.size }));
  });

  let index: Files = new Map();
  let changedBeforeCount: Set<Md5> | null = new Set();

  const touch = (md5: Md5) =>
    Effect.sync(() => {
      index.set(md5, null);
      changedBeforeCount?.add(md5);
    });

  const count = Effect.gen(function* () {
    const files = new Map<Md5, FileRecord | null>();
    const entriesOf = new Map<
      Md5,
      Partial<Record<"data" | "ranges" | "head", ListedEntry>>
    >();
    const reads: Effect.Effect<void>[] = [];
    for (const listed of yield* folder.entries) {
      const entry = parseEntryName(listed.name);
      if (entry === null || !("md5" in entry)) continue;
      files.set(entry.md5, null);
      entriesOf.set(entry.md5, {
        ...entriesOf.get(entry.md5),
        [entry.kind]: listed,
      });
    }
    for (const [md5, { data, ranges, head }] of entriesOf)
      reads.push(
        Effect.ignore(
          Effect.map(
            Effect.all(
              {
                length: data
                  ? Effect.map(data.file, (file) => file.size)
                  : Effect.succeed(0),
                log: readBytes(ranges),
                opened: readBytes(head),
              },
              { concurrency: 1 },
            ),
            ({ length, log, opened }) => {
              files.set(
                md5,
                fileRecord(presentIn(log, length), length, decodeHead(opened)),
              );
            },
          ),
        ),
      );
    yield* Effect.all(reads, { concurrency: COUNT_READS, discard: true });
    return files;
  });

  const merge = (counted: Files) =>
    Effect.sync(() => {
      const changed = changedBeforeCount;
      if (changed === null) return;
      const files = new Map<Md5, FileRecord | null>();
      for (const [md5, read] of counted) {
        const record = changed.has(md5) ? index.get(md5) : read;
        if (record !== undefined) files.set(md5, record);
      }
      for (const [md5, record] of index)
        if (!counted.has(md5)) files.set(md5, record);
      index = files;
      changedBeforeCount = null;
    });

  const afterCount = <A, E>(effect: Effect.Effect<A, E>) =>
    Effect.andThen(
      oneCount(
        Effect.suspend(() =>
          changedBeforeCount === null
            ? Effect.void
            : Effect.flatMap(count, (counted) => serial(merge(counted))),
        ),
      ),
      serial(effect),
    );

  const recordOf = Effect.fnUntraced(function* (md5: Md5) {
    const { present, length } = yield* stored(md5);
    const head = yield* decoded({ kind: "head", md5 }, decodeHead);
    return fileRecord(present, length, head);
  });

  const verifyOwners = Effect.fnUntraced(
    function* (keptItems: readonly string[]) {
      const owners = committed;
      if (owners === null) return false;
      const missing = new Set(keptItems);
      let migrated = false;
      for (const owner of owners.values()) {
        missing.delete(owner.itemKey);
        if (owner.legacy) migrated = true;
      }
      if (migrated && missing.size > 0) return false;

      const checks: Effect.Effect<boolean, StoreFailed>[] = [];
      let records = 0;
      let found = false;
      for (const listed of yield* folder.entries) {
        const entry = parseEntryName(listed.name);
        if (entry?.kind !== "owner" && entry?.kind !== "inventory") continue;
        const read = readBytes(listed).pipe(
          Effect.catch(() => contents(entry)),
        );
        if (entry.kind === "inventory") {
          found = true;
          checks.push(
            Effect.map(read, (bytes) =>
              Equal.equals(decodeInventory(bytes), owners),
            ),
          );
        } else {
          records++;
          checks.push(
            Effect.map(read, (bytes) =>
              Equal.equals(owners.get(entry.attachmentKey), decodeOwner(bytes)),
            ),
          );
        }
      }
      if (records !== owners.size || (!found && owners.size > 0)) return false;
      const results = yield* Effect.all(checks, { concurrency: COUNT_READS });
      return results.every(Boolean);
    },
    Effect.orElseSucceed(() => false),
  );

  const inventory = Effect.gen(function* () {
    const records = committed ?? new Map<ZoteroKeyType, OwnerRecord>();
    const versions = Array.from(records, ([attachmentKey, record]) =>
      [record.md5, record.newerInPart].flatMap((md5) =>
        md5 === null ? [] : [{ md5, attachmentKey, itemKey: record.itemKey }],
      ),
    ).flat();
    const owners = Map.groupBy(versions, ({ md5 }) => md5);
    const superseded = new Set(
      Array.from(records.values(), (record) =>
        record.newerInPart === null ? [] : [record.md5],
      ).flat(),
    );
    const files: StoredFile[] = [];
    for (const [md5, known] of index) {
      const record = known ?? (yield* recordOf(md5));
      index.set(md5, record);
      files.push({
        md5,
        ...record,
        owners: (owners.get(md5) ?? []).map(({ attachmentKey, itemKey }) => ({
          attachmentKey,
          itemKey,
        })),
        superseded: superseded.has(md5),
      });
    }
    return files;
  });

  const writeOwner = Effect.fnUntraced(function* (
    attachmentKey: ZoteroKeyType,
    record: OwnerRecord | null,
  ) {
    const entry = { kind: "owner", attachmentKey } as const;
    const cache = { kind: "pendingOwner" } as const;
    if (record) yield* replace(cache, encodeOwner(record));
    if (
      committed !== null &&
      !Equal.equals(committed.get(attachmentKey), record)
    ) {
      const next = new Map(committed);
      if (record) next.set(attachmentKey, record);
      else next.delete(attachmentKey);
      yield* publish(next);
      committed = next;
    }
    if (record) yield* folder.move(entryName(cache), entryName(entry));
    else yield* remove(entry);
  }, Effect.uninterruptible);

  const removeEntries = Effect.fnUntraced(function* (md5: Md5) {
    yield* touch(md5);
    yield* remove({ kind: "ranges", md5 });
    yield* remove({ kind: "data", md5 });
    yield* remove({ kind: "head", md5 });
    index.delete(md5);
    upgrades.delete(md5);
  });

  const retire = Effect.fnUntraced(function* (
    md5: Md5,
    leaving: ZoteroKeyType | null = null,
  ) {
    if (committed === null || !(yield* verifyOwners([]))) return;
    for (const [attachmentKey, record] of committed)
      if (
        attachmentKey !== leaving &&
        (record.md5 === md5 || record.newerInPart === md5)
      )
        return;
    yield* removeEntries(md5);
  });

  const promote = Effect.fnUntraced(function* (
    attachmentKey: ZoteroKeyType,
    record: OwnerRecord,
    newer: Md5,
  ) {
    if (!Equal.equals(committed?.get(attachmentKey), record)) return newer;
    yield* retire(record.md5, attachmentKey);
    yield* writeOwner(attachmentKey, {
      ...record,
      md5: newer,
      newerInPart: null,
    });
    return newer;
  });

  const settle = Effect.fnUntraced(function* (file: FileIdentity) {
    const waiting = upgrades.get(file.md5);
    if (waiting === undefined || !(yield* holdsWhole(file))) return;
    upgrades.delete(file.md5);
    for (const attachmentKey of waiting) {
      const record = committed?.get(attachmentKey);
      if (record?.newerInPart === file.md5)
        yield* promote(attachmentKey, record, file.md5);
    }
  });

  const versionsAfter = Effect.fnUntraced(function* (
    current: OwnerRecord | null,
    md5: Md5,
  ) {
    if (current === null) return { md5, newer: null, retired: [] };
    if (current.md5 === md5)
      return { md5, newer: current.newerInPart, retired: [] };
    const others = [current.md5, current.newerInPart].filter(
      (other): other is Md5 => other !== null && other !== md5,
    );
    if ((yield* isWhole(current.md5)) && !(yield* isWhole(md5)))
      return {
        md5: current.md5,
        newer: md5,
        retired: others.filter((other) => other !== current.md5),
      };
    return { md5, newer: null, retired: others };
  });

  const removeFile = Effect.fnUntraced(function* (file: StoredFile) {
    yield* removeEntries(file.md5);
    for (const { attachmentKey } of file.owners) {
      const record = committed?.get(attachmentKey);
      const left =
        record?.md5 === file.md5 ? record.newerInPart : (record?.md5 ?? null);
      if (left === null || record === undefined)
        yield* writeOwner(attachmentKey, null);
      else
        yield* writeOwner(attachmentKey, {
          ...record,
          md5: left,
          newerInPart: null,
        });
    }
  });

  return {
    find: Effect.fn("AttachmentStore.find")(function* (attachmentKey: string) {
      const key = yield* parseKey(attachmentKey);
      const owner =
        committed === null
          ? yield* decoded({ kind: "owner", attachmentKey: key }, decodeOwner)
          : committed.get(key);
      if (!owner) return Option.none<StoredAttachment>();
      const md5 =
        owner.newerInPart !== null && (yield* isWhole(owner.newerInPart))
          ? yield* promote(key, owner, owner.newerInPart)
          : owner.md5;
      const head = yield* decoded({ kind: "head", md5 }, decodeHead);
      return head
        ? Option.some({
            file: { md5, size: head.size },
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
      yield* writeEntry({ kind: "head", md5: file.md5 }, (head) =>
        head.write(encodeHead({ size: file.size, openedAt }), { at: 0 }),
      );
      const cached = yield* decoded(
        { kind: "owner", attachmentKey },
        decodeOwner,
      );
      const previous = committed?.get(attachmentKey);
      const { md5, newer, retired } = yield* versionsAfter(
        committed === null ? cached : (previous ?? null),
        file.md5,
      );
      const record: OwnerRecord = {
        md5,
        itemKey,
        name: owner.name,
        newerInPart: newer,
        ...(previous?.legacy && previous.md5 === md5 ? { legacy: true } : {}),
      };
      if (
        !Equal.equals(record, cached) ||
        (committed !== null && !Equal.equals(previous, record))
      )
        yield* writeOwner(attachmentKey, record);
      for (const old of retired) yield* retire(old);
      if (newer !== null)
        upgrades.set(
          newer,
          (upgrades.get(newer) ?? new Set()).add(attachmentKey),
        );
      const held = inUse.get(file.md5) ?? { uses: 0, data: null };
      held.uses += 1;
      inUse.set(file.md5, held);
      return yield* presence(file.md5).pipe(
        Effect.onError(() => Effect.ignore(endUse(file.md5))),
      );
    }, serial),
    close: Effect.fn("AttachmentStore.close")(
      (file: FileIdentity) => endUse(file.md5),
      serial,
    ),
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
      const bytes = new Uint8Array(length);
      const read = yield* withData(file.md5, "existing", (data) =>
        attempt(() => data.read(bytes, { at: offset })),
      );
      return Option.map(read, () => bytes);
    }, serial),
    write: Effect.fn("AttachmentStore.write")(
      function* (file: FileIdentity, offset: number, bytes: Uint8Array) {
        yield* checkRange(file, offset, bytes.byteLength);
        yield* touch(file.md5);
        yield* Effect.flatMap(
          withData(file.md5, "create", (data) =>
            attempt(() => {
              data.write(bytes, { at: offset });
              data.flush();
            }),
          ),
          created({ kind: "data", md5: file.md5 }),
        );
        yield* writeEntry({ kind: "ranges", md5: file.md5 }, (log) => {
          const size = log.getSize();
          log.write(
            encodeRange({ start: offset, end: offset + bytes.byteLength }),
            { at: size - (size % RANGE_RECORD_BYTES) },
          );
        });
        yield* settle(file);
      },
      Effect.uninterruptible,
      serial,
    ),
    evict: Effect.fn("AttachmentStore.evict")(function* (
      goal: EvictionGoal,
      guard: EvictionGuard,
    ) {
      const verified = yield* verifyOwners(guard.keptItems);
      const files = yield* inventory;
      const isKept = keptBy(guard.keptItems);
      const tabs = new Set(guard.open);
      const isInUse = (file: StoredFile) =>
        inUse.has(file.md5) ||
        file.owners.some(({ attachmentKey }) => tabs.has(attachmentKey));
      const usage = usageOf([...files, ...partFiles()], isKept);
      if (
        !verified &&
        (goal.kind !== "clear" ||
          guard.keptItems.length > 0 ||
          guard.open.length > 0)
      )
        return {
          freed: 0,
          files: 0,
          usage: { ...usage, repairNeeded: true as const },
        };
      let notKept = usage.notKept;
      let freed = 0;
      let removed = 0;
      const inGoal = (file: StoredFile) => {
        switch (goal.kind) {
          case "fit":
            return file.owners.length > 0;
          case "clear":
            return true;
          case "item":
            return file.owners.some(({ itemKey }) => itemKey === goal.itemKey);
        }
      };
      const oldestFirst = files
        .filter((file) => !isKept(file) && !isInUse(file) && inGoal(file))
        .sort(supersededThenOldest);
      for (const file of oldestFirst) {
        if (goal.kind === "fit" && notKept <= goal.limit) break;
        yield* removeFile(file);
        notKept -= file.bytes;
        freed += file.bytes;
        removed += 1;
      }
      const empty = index.size === 0 && inUse.size === 0;
      if (empty && goal.kind === "clear") {
        for (const name of yield* folder.names) {
          const entry = parseEntryName(name);
          if (
            entry?.kind === "owner" ||
            entry?.kind === "pendingInventory" ||
            entry?.kind === "pendingOwner"
          )
            yield* folder.remove(name);
        }
        yield* remove(manifest);
        committed = new Map();
      }
      return {
        freed,
        files: removed,
        usage: {
          kept: usage.kept,
          notKept,
          ...(!verified && !empty ? { repairNeeded: true as const } : {}),
        },
      };
    }, afterCount),
    drop: Effect.fn("AttachmentStore.drop")(function* (file: FileIdentity) {
      if (committed === null) return;
      const stored = (yield* inventory).find(({ md5 }) => md5 === file.md5);
      if (stored) yield* removeFile(stored);
    }, afterCount),
    usage: Effect.fn("AttachmentStore.usage")(function* (
      keptItems: readonly string[],
    ) {
      const files = yield* inventory;
      const usage = usageOf([...files, ...partFiles()], keptBy(keptItems));
      return (yield* verifyOwners(keptItems))
        ? usage
        : { ...usage, repairNeeded: true as const };
    }, afterCount),
    holdings: afterCount(
      Effect.map(inventory, (files) => {
        const held = new Map<string, Holding>();
        for (const file of files)
          if (file.bytes > 0)
            for (const { attachmentKey, itemKey } of file.owners)
              held.set(attachmentKey, {
                attachmentKey,
                itemKey,
                whole: file.whole || (held.get(attachmentKey)?.whole ?? false),
              });
        return [...held.values()];
      }),
    ).pipe(Effect.withSpan("AttachmentStore.holdings")),
    begin: Effect.fn("AttachmentStore.begin")(function* (file, owner) {
      const attachmentKey = yield* parseKey(owner.attachmentKey);
      const itemKey = yield* parseKey(owner.itemKey);
      const id = yield* newPartId;
      const part: Part = {
        file,
        owner: { attachmentKey, itemKey },
        written: presenceOf([]),
        handle: null,
      };
      yield* partHandle(id, part);
      parts.set(id, part);
      return id;
    }, serial),
    stage: Effect.fn("AttachmentStore.stage")(function* (
      id: PartIdType,
      offset: number,
      bytes: Uint8Array,
    ) {
      const part = yield* partOf(id);
      yield* checkRange(part.file, offset, bytes.byteLength);
      const data = yield* partHandle(id, part);
      yield* attempt(() => data.write(bytes, { at: offset }));
      part.written = withRange(part.written, {
        start: offset,
        end: offset + bytes.byteLength,
      });
    }, serial),
    commit: Effect.fn("AttachmentStore.commit")(
      function* (id: PartIdType) {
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
          const data = yield* partHandle(id, part);
          yield* attempt(() => data.flush());
          yield* closePart(part);
          yield* folder.move(
            entryName(entry),
            entryName({ kind: "data", md5 }),
          );
          yield* writeEntry({ kind: "ranges", md5 }, (log) =>
            log.write(encodeRange(whole), { at: 0 }),
          );
        }
        parts.delete(id);
        yield* closePart(part);
        yield* remove(entry);
        yield* settle(part.file);
      },
      Effect.uninterruptible,
      serial,
    ),
    discard: Effect.fn("AttachmentStore.discard")(function* (id: PartIdType) {
      const part = parts.get(id);
      if (part === undefined) return;
      parts.delete(id);
      yield* closePart(part);
      yield* remove({ kind: "part", id });
    }, serial),
  };
});
