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

interface Index {
  readonly owners: Map<ZoteroKeyType, OwnerRecord>;
  readonly files: Map<Md5, FileRecord | null>;
}

interface Count {
  readonly owners: ReadonlyMap<ZoteroKeyType, OwnerRecord | null>;
  readonly files: ReadonlyMap<Md5, FileRecord | null>;
}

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

  const manifest = { kind: "inventory" } as const;
  const pending = { kind: "pendingOwner" } as const;
  const readInventory = decoded(manifest, decodeInventory).pipe(
    Effect.orElseSucceed(() => null),
  );
  const empty =
    Option.isSome(names) &&
    names.value.every((name) => {
      const entry = parseEntryName(name);
      return (
        entry === null || entry.kind === "part" || entry.kind === "pendingOwner"
      );
    });
  let committed = empty
    ? new Map<ZoteroKeyType, OwnerRecord>()
    : yield* readInventory;
  const unreadable = new Set<ZoteroKeyType>();
  const replace = (entry: StoreEntry, bytes: Uint8Array) =>
    writeEntry(entry, (file) => {
      file.write(bytes, { at: 0 });
      file.truncate(bytes.length);
      file.flush();
    });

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

  let index: Index = { owners: new Map(), files: new Map() };
  let changedBeforeCount: Set<string> | null = new Set();

  const touch = (md5: Md5) =>
    Effect.sync(() => {
      index.files.set(md5, null);
      changedBeforeCount?.add(md5);
    });

  const count = Effect.fnUntraced(function* (ownersOnly = false) {
    const owners = new Map<ZoteroKeyType, OwnerRecord | null>();
    const files = new Map<Md5, FileRecord | null>();
    const entriesOf = new Map<
      Md5,
      Partial<Record<"data" | "ranges" | "head", ListedEntry>>
    >();
    const reads: Effect.Effect<void>[] = [];
    for (const listed of yield* folder.entries) {
      const entry = parseEntryName(listed.name);
      if (
        entry === null ||
        entry.kind === "part" ||
        entry.kind === "inventory" ||
        entry.kind === "pendingOwner"
      )
        continue;
      if (entry.kind === "owner") {
        const { attachmentKey } = entry;
        owners.set(attachmentKey, null);
        reads.push(
          Effect.ignore(
            Effect.map(readBytes(listed), (bytes) => {
              owners.set(attachmentKey, decodeOwner(bytes));
            }),
          ),
        );
      } else if (!ownersOnly) {
        files.set(entry.md5, null);
        entriesOf.set(entry.md5, {
          ...entriesOf.get(entry.md5),
          [entry.kind]: listed,
        });
      }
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
    return { owners, files } satisfies Count;
  });

  const ownersOf = Effect.fnUntraced(function* (
    counted: Count,
    changed?: ReadonlySet<string>,
  ) {
    const owners = new Map<ZoteroKeyType, OwnerRecord>();
    unreadable.clear();
    for (const [attachmentKey, read] of counted.owners) {
      const record = changed?.has(attachmentKey)
        ? index.owners.get(attachmentKey)
        : (read ??
          (yield* decoded({ kind: "owner", attachmentKey }, decodeOwner).pipe(
            Effect.orElseSucceed(() => null),
          )));
      if (record) owners.set(attachmentKey, record);
      else unreadable.add(attachmentKey);
    }
    if (changed)
      for (const [attachmentKey, record] of index.owners)
        if (!counted.owners.has(attachmentKey))
          owners.set(attachmentKey, record);
    return owners;
  });

  const merge = Effect.fnUntraced(function* (counted: Count) {
    const changed = changedBeforeCount;
    if (changed === null) return;
    const owners = yield* ownersOf(counted, changed);
    const files = new Map<Md5, FileRecord | null>();
    for (const [md5, read] of counted.files) {
      const record = changed.has(md5) ? index.files.get(md5) : read;
      if (record !== undefined) files.set(md5, record);
    }
    for (const [md5, record] of index.files)
      if (!counted.files.has(md5)) files.set(md5, record);
    index = { owners, files };
    changedBeforeCount = null;
  });

  const countedIndex = Effect.gen(function* () {
    if (changedBeforeCount !== null)
      yield* Effect.flatMap(count(), (counted) => merge(counted));
    return index;
  });

  const afterCount = <A, E>(effect: Effect.Effect<A, E>) =>
    Effect.andThen(
      oneCount(
        Effect.suspend(() =>
          changedBeforeCount === null
            ? Effect.void
            : Effect.flatMap(count(), (counted) => serial(merge(counted))),
        ),
      ),
      serial(effect),
    );

  const recordOf = Effect.fnUntraced(function* (md5: Md5) {
    const { present, length } = yield* stored(md5);
    const head = yield* decoded({ kind: "head", md5 }, decodeHead);
    return fileRecord(present, length, head);
  });

  const needsRepair = () => {
    if (
      committed === null ||
      unreadable.size > 0 ||
      committed.size !== index.owners.size
    )
      return true;
    for (const [key, owner] of index.owners)
      if (!Equal.equals(committed.get(key), owner)) return true;
    return false;
  };

  // The cached count is sufficient for usage. Before deleting bytes, check
  // the owner records again, including keys that disappeared since the count.
  const verifyOwners = Effect.gen(function* () {
    const counted = yield* count(true);
    const owners = yield* ownersOf(counted);
    index = { owners, files: index.files };
    if (committed !== null && (committed.size > 0 || owners.size > 0))
      committed = yield* readInventory;
  });

  const reportedUsage = (usage: StoreUsage): StoreUsage =>
    needsRepair() ? { ...usage, repairNeeded: true } : usage;

  const inventory = Effect.gen(function* () {
    const current = yield* countedIndex;
    const versions = Array.from(current.owners, ([attachmentKey, record]) =>
      [record.md5, record.newerInPart].flatMap((md5) =>
        md5 === null ? [] : [{ md5, attachmentKey, itemKey: record.itemKey }],
      ),
    ).flat();
    const owners = Map.groupBy(versions, ({ md5 }) => md5);
    const superseded = new Set(
      Array.from(current.owners.values(), (record) =>
        record.newerInPart === null ? [] : [record.md5],
      ).flat(),
    );
    const files: StoredFile[] = [];
    for (const [md5, known] of current.files) {
      const record = known ?? (yield* recordOf(md5));
      current.files.set(md5, record);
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
    if (record) yield* replace(pending, encodeOwner(record));

    // Publish the owner first. If either operation fails, this session and
    // the next count must not use an incomplete set to authorize removal.
    const next = committed;
    committed = null;
    if (record) {
      yield* folder.move(entryName(pending), entryName(entry));
      index.owners.set(attachmentKey, record);
      next?.set(attachmentKey, record);
    } else {
      yield* remove(entry);
      index.owners.delete(attachmentKey);
      next?.delete(attachmentKey);
    }
    changedBeforeCount?.add(attachmentKey);
    unreadable.delete(attachmentKey);
    if (next === null) return;
    if (next.size === 0 && index.files.size === 0 && inUse.size === 0)
      yield* remove(manifest);
    else yield* replace(manifest, encodeInventory(next));
    committed = next;
  }, Effect.uninterruptible);

  const removeEntries = Effect.fnUntraced(function* (md5: Md5) {
    yield* touch(md5);
    yield* remove({ kind: "ranges", md5 });
    yield* remove({ kind: "data", md5 });
    yield* remove({ kind: "head", md5 });
    index.files.delete(md5);
    upgrades.delete(md5);
  });

  const retire = Effect.fnUntraced(function* (
    md5: Md5,
    leaving: ZoteroKeyType | null = null,
  ) {
    if (changedBeforeCount === null) yield* verifyOwners;
    const current = yield* countedIndex;
    if (needsRepair()) return;
    for (const [attachmentKey, record] of current.owners)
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
      const record = yield* decoded(
        { kind: "owner", attachmentKey },
        decodeOwner,
      );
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
      const record = index.owners.get(attachmentKey);
      const left =
        record?.md5 === file.md5 ? record.newerInPart : (record?.md5 ?? null);
      if (record === undefined || left === null)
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
        committed?.get(key) ??
        (yield* decoded({ kind: "owner", attachmentKey: key }, decodeOwner));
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
      const current = yield* decoded(
        { kind: "owner", attachmentKey },
        decodeOwner,
      );
      const previous = committed?.get(attachmentKey);
      const { md5, newer, retired } = yield* versionsAfter(
        previous ?? current,
        file.md5,
      );
      const record = { md5, itemKey, name: owner.name, newerInPart: newer };
      if (
        !Equal.equals(record, current) ||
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
      yield* verifyOwners;
      const files = yield* inventory;
      const isKept = keptBy(guard.keptItems);
      const tabs = new Set(guard.open);
      const isInUse = (file: StoredFile) =>
        inUse.has(file.md5) ||
        file.owners.some(({ attachmentKey }) => tabs.has(attachmentKey));
      const usage = reportedUsage(usageOf([...files, ...partFiles()], isKept));
      if (
        usage.repairNeeded &&
        (goal.kind !== "clear" ||
          guard.keptItems.length > 0 ||
          guard.open.length > 0)
      )
        return { freed: 0, files: 0, usage };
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
      if (goal.kind === "clear" && index.files.size === 0 && needsRepair()) {
        for (const name of yield* folder.names)
          if (parseEntryName(name)?.kind === "owner")
            yield* folder.remove(name);
        yield* remove(manifest);
        committed = new Map();
        unreadable.clear();
        index.owners.clear();
      }
      return {
        freed,
        files: removed,
        usage: reportedUsage({ kept: usage.kept, notKept }),
      };
    }, afterCount),
    drop: Effect.fn("AttachmentStore.drop")(function* (file: FileIdentity) {
      const stored = (yield* inventory).find(({ md5 }) => md5 === file.md5);
      if (stored) yield* removeFile(stored);
    }, afterCount),
    usage: Effect.fn("AttachmentStore.usage")(function* (
      keptItems: readonly string[],
    ) {
      const files = yield* inventory;
      const usage = usageOf([...files, ...partFiles()], keptBy(keptItems));
      return reportedUsage(usage);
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
