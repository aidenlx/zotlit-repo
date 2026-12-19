import { md5 as digest } from "@noble/hashes/legacy.js";
import type { Scope } from "effect";
import { Clock, Effect, Equal, Option, Schema, Semaphore } from "effect";
import { Hex } from "effect/encoding";

import { isIndexedKey, parseIndexedKey } from "@zotlit/zotero-types/keys";

import type {
  Inventory,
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
  decodeRanges,
  encodeHead,
  encodeInventory,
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
  length > 0 &&
  Number.isSafeInteger(file.size) &&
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

function matchesDigest(data: StoreFile, file: FileIdentity) {
  if (data.getSize() !== file.size || file.size <= 0) return false;
  const hash = digest.create();
  const buffer = new Uint8Array(Math.min(file.size, 1024 * 1024));
  for (let at = 0; at < file.size; at += buffer.length) {
    const chunk = buffer.subarray(0, file.size - at);
    data.read(chunk, { at });
    hash.update(chunk);
  }
  return Hex.encode(hash.digest()) === file.md5;
}

const wholeFile = (size: number) => presenceOf([{ start: 0, end: size }]);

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
  unverified: StoreFile | null;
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

const keptBy = (items: ReadonlySet<string>) => {
  const kept = new Set(Array.from(items, (item) => parseIndexedKey(item)!.key));
  return (file: StoredFile) =>
    file.owners.some((owner) => kept.has(owner.itemKey));
};

export const makeFileStore = Effect.fnUntraced(function* (
  folder: StoreFolder,
  openElsewhere: Effect.Effect<
    ReadonlySet<string>,
    StoreFailed
  > = Effect.succeed(new Set<string>()),
): Effect.fn.Return<AttachmentStore["Service"], never, Scope.Scope> {
  const locked = (yield* Semaphore.make(1)).withPermits(1);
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
      for (const { unverified } of inUse.values())
        if (unverified) shut(unverified);
      for (const { handle } of parts.values()) if (handle) shut(handle);
      inUse.clear();
      parts.clear();
    }),
  );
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

  const withUnverifiedFile = <A, E>(
    md5: Md5,
    mode: "existing" | "create",
    use: (file: StoreFile) => Effect.Effect<A, E>,
  ) => {
    const entry: StoreEntry = { kind: "data", md5 };
    const held = inUse.get(md5);
    if (held === undefined) return withEntry(entry, mode, use);
    return Effect.gen(function* () {
      if (held.unverified === null) {
        const opened = yield* openEntry(entry, mode);
        if (Option.isNone(opened)) return Option.none<A>();
        held.unverified = opened.value;
      }
      const value = yield* use(held.unverified);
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

  const inventoryEntry = { kind: "inventory" } as const;
  const pendingInventory = { kind: "pendingInventory" } as const;
  const buffer = { kind: "buffer" } as const;
  const empty: Inventory = {
    owners: new Map(),
    kept: new Set(),
    removing: null,
  };
  let committed = empty;
  let capacity = 0;
  let loaded = false;

  const restoreBuffer = folder.move("backup", "buffer");

  // At quota, Android WebView rejects a rename to a longer file name.
  const commitInventory = Effect.fnUntraced(function* (next: Inventory) {
    if (!loaded && capacity > 0) yield* restoreBuffer;
    const bytes = encodeInventory(next, capacity);
    const growing = bytes.length > capacity;
    const target = growing ? pendingInventory : buffer;
    if (growing)
      yield* writeEntry(buffer, (file) => {
        file.truncate(bytes.length);
        file.flush();
      });
    yield* writeEntry(target, (file) => {
      file.write(bytes, { at: 0 });
      file.truncate(bytes.length);
      file.flush();
    });
    loaded = false;
    if (!growing) yield* folder.move("owners", "backup");
    yield* folder.move(entryName(target), "owners");
    committed = next;
    capacity = bytes.length;
    loaded =
      growing || (yield* Effect.result(restoreBuffer))._tag === "Success";
  }, Effect.uninterruptible);

  const initialize = Effect.gen(function* () {
    const names = yield* folder.names;
    if (names.includes("backup"))
      yield* folder.move(
        "backup",
        names.includes("owners") ? "buffer" : "owners",
      );
    const bytes = yield* contents(inventoryEntry);
    const saved = decodeInventory(bytes);
    index.clear();
    changedBeforeCount = new Set();
    if (!saved) {
      for (const held of inUse.values()) yield* closeUnverifiedFile(held);
      upgrades.clear();
    }
    let reset = false;
    for (const name of names) {
      const entry = parseEntryName(name);
      if (entry?.kind === "part") {
        if (!parts.has(entry.id)) yield* Effect.ignore(folder.remove(name));
      } else if (saved && entry && "md5" in entry) index.set(entry.md5, null);
      else if (!saved && entry !== null) {
        yield* folder.remove(name);
        reset = true;
      }
    }
    if (saved) {
      for (const record of saved.owners.values()) {
        index.set(record.md5, null);
        if (record.newerInPart !== null) index.set(record.newerInPart, null);
      }
      committed = saved;
      capacity = bytes.length;
      loaded = true;
    } else {
      capacity = 0;
      yield* commitInventory(empty);
    }
    if (reset) {
      yield* Effect.logWarning(
        "Cleared the attachment cache because its inventory was missing or invalid",
      );
    }
  });

  const serial = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    locked(
      Effect.suspend(() =>
        loaded ? effect : Effect.andThen(initialize, effect),
      ),
    );

  const closeUnverifiedFile = (held: InUse) => {
    const { unverified } = held;
    held.unverified = null;
    return unverified ? attempt(() => shut(unverified)) : Effect.void;
  };

  const endUse = (md5: Md5) => {
    const held = inUse.get(md5);
    if (held === undefined) return Effect.void;
    held.uses -= 1;
    if (held.uses > 0) return Effect.void;
    inUse.delete(md5);
    return closeUnverifiedFile(held);
  };

  const remove = Effect.fnUntraced(function* (entry: StoreEntry) {
    const held = entry.kind === "data" ? inUse.get(entry.md5) : undefined;
    if (held) yield* closeUnverifiedFile(held);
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

  const verifiedSize = (md5: Md5) =>
    withEntry({ kind: "verified", md5 }, "existing", (data) =>
      attempt(() => data.getSize()),
    );

  const stored = Effect.fnUntraced(function* (md5: Md5) {
    const verified = yield* verifiedSize(md5);
    if (Option.isSome(verified))
      return { present: wholeFile(verified.value), length: verified.value };
    const length = yield* withUnverifiedFile(md5, "existing", (data) =>
      attempt(() => data.getSize()),
    );
    if (Option.isNone(length)) return { present: presenceOf([]), length: 0 };
    const log = yield* contents({ kind: "ranges", md5 });
    return { present: presentIn(log, length.value), length: length.value };
  });

  const holdsWhole = (file: FileIdentity) =>
    Effect.map(verifiedSize(file.md5), (size) =>
      Option.contains(size, file.size),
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
    yield* serial(Effect.void);
    const generation = changedBeforeCount;
    const files = new Map<Md5, FileRecord | null>();
    const entriesOf = new Map<
      Md5,
      Partial<Record<"data" | "verified" | "ranges" | "head", ListedEntry>>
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
    for (const [md5, { data, verified, ranges, head }] of entriesOf) {
      const bytes = verified ?? data;
      reads.push(
        Effect.ignore(
          Effect.map(
            Effect.all(
              {
                length: bytes
                  ? Effect.map(bytes.file, (file) => file.size)
                  : Effect.succeed(0),
                log: readBytes(verified ? undefined : ranges),
                opened: readBytes(head),
              },
              { concurrency: 1 },
            ),
            ({ length, log, opened }) => {
              files.set(
                md5,
                fileRecord(
                  verified ? wholeFile(length) : presentIn(log, length),
                  length,
                  decodeHead(opened),
                ),
              );
            },
          ),
        ),
      );
    }
    yield* Effect.all(reads, { concurrency: COUNT_READS, discard: true });
    return { files, generation };
  });

  const merge = ({
    files: counted,
    generation,
  }: Effect.Success<typeof count>) =>
    Effect.sync(() => {
      const changed = changedBeforeCount;
      if (changed === null || generation !== changed) return;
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

  const inventory = Effect.gen(function* () {
    const versions = Array.from(committed.owners, ([attachmentKey, record]) =>
      [record.md5, record.newerInPart].flatMap((md5) =>
        md5 === null ? [] : [{ md5, attachmentKey, itemKey: record.itemKey }],
      ),
    ).flat();
    const owners = Map.groupBy(versions, ({ md5 }) => md5);
    const superseded = new Set(
      Array.from(committed.owners.values(), (record) =>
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
    record: OwnerRecord,
  ) {
    if (Equal.equals(committed.owners.get(attachmentKey), record)) return;
    yield* commitInventory({
      ...committed,
      owners: new Map(committed.owners).set(attachmentKey, record),
    });
  });

  const removeEntries = Effect.fnUntraced(function* (md5: Md5) {
    yield* touch(md5);
    yield* remove({ kind: "ranges", md5 });
    yield* remove({ kind: "data", md5 });
    yield* remove({ kind: "verified", md5 });
    yield* remove({ kind: "head", md5 });
    index.delete(md5);
    upgrades.delete(md5);
  });

  const retire = Effect.fnUntraced(function* (md5: Md5) {
    for (const record of committed.owners.values())
      if (record.md5 === md5 || record.newerInPart === md5) return;
    yield* removeEntries(md5);
  });

  const promote = Effect.fnUntraced(function* (
    attachmentKey: ZoteroKeyType,
    record: OwnerRecord,
    newer: Md5,
  ) {
    yield* writeOwner(attachmentKey, {
      ...record,
      md5: newer,
      newerInPart: null,
    });
    yield* retire(record.md5);
    return newer;
  });

  const settle = Effect.fnUntraced(function* (file: FileIdentity) {
    const waiting = upgrades.get(file.md5);
    if (waiting === undefined || !(yield* holdsWhole(file))) return;
    upgrades.delete(file.md5);
    for (const attachmentKey of waiting) {
      const record = committed.owners.get(attachmentKey);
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

  const finishRemoval = Effect.gen(function* () {
    const md5 = committed.removing;
    if (md5 === null) return;
    yield* removeEntries(md5);
    const owners: Owners = new Map(committed.owners);
    for (const [key, record] of owners) {
      if (record.md5 !== md5 && record.newerInPart !== md5) continue;
      const left = record.md5 === md5 ? record.newerInPart : record.md5;
      if (left === null) owners.delete(key);
      else owners.set(key, { ...record, md5: left, newerInPart: null });
    }
    yield* commitInventory({ ...committed, owners, removing: null });
  });

  const removeFile = Effect.fnUntraced(function* (md5: Md5) {
    for (const record of committed.owners.values()) {
      if (record.md5 !== md5 && record.newerInPart !== md5) continue;
      yield* commitInventory({ ...committed, removing: md5 });
      return yield* finishRemoval;
    }
    yield* removeEntries(md5);
  });

  yield* Effect.ignore(serial(finishRemoval));

  return {
    find: Effect.fn("AttachmentStore.find")(function* (attachmentKey: string) {
      const key = yield* parseKey(attachmentKey);
      const owner = committed.owners.get(key);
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
      if (committed.removing === file.md5) yield* finishRemoval;
      const openedAt = yield* Clock.currentTimeMillis;
      yield* touch(file.md5);
      yield* writeEntry({ kind: "head", md5: file.md5 }, (head) =>
        head.write(encodeHead({ size: file.size, openedAt }), { at: 0 }),
      );
      const previous = committed.owners.get(attachmentKey);
      const { md5, newer, retired } = yield* versionsAfter(
        previous ?? null,
        file.md5,
      );
      yield* writeOwner(attachmentKey, {
        md5,
        itemKey,
        name: owner.name,
        newerInPart: newer,
      });
      for (const old of retired) yield* retire(old);
      if (newer !== null)
        upgrades.set(
          newer,
          (upgrades.get(newer) ?? new Set()).add(attachmentKey),
        );
      const held = inUse.get(file.md5) ?? { uses: 0, unverified: null };
      held.uses += 1;
      inUse.set(file.md5, held);
      return yield* holdsWhole(file).pipe(
        Effect.map((whole) => (whole ? wholeFile(file.size) : presenceOf([]))),
        Effect.onError(() => Effect.ignore(endUse(file.md5))),
      );
    }, serial),
    close: Effect.fn("AttachmentStore.close")(
      (file: FileIdentity) => endUse(file.md5),
      locked,
    ),
    read: Effect.fn("AttachmentStore.read")(function* (
      file: FileIdentity,
      offset: number,
      length: number,
    ) {
      yield* checkRange(file, offset, length);
      const read = yield* withEntry(
        { kind: "verified", md5: file.md5 },
        "existing",
        (data) =>
          attempt(() => {
            if (data.getSize() !== file.size) return Option.none();
            const bytes = new Uint8Array(length);
            data.read(bytes, { at: offset });
            return Option.some(bytes);
          }),
      );
      return Option.flatten(read);
    }, locked),
    write: Effect.fn("AttachmentStore.write")(
      function* (file: FileIdentity, offset: number, bytes: Uint8Array) {
        yield* checkRange(file, offset, bytes.byteLength);
        if (committed.removing === file.md5) yield* finishRemoval;
        if (yield* holdsWhole(file)) return;
        yield* touch(file.md5);
        yield* Effect.flatMap(
          withUnverifiedFile(file.md5, "create", (data) =>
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
        const log = yield* contents({ kind: "ranges", md5: file.md5 });
        if (
          missingRanges(presentIn(log, file.size), { start: 0, end: file.size })
            .length > 0
        )
          return;
        const valid = yield* withUnverifiedFile(file.md5, "existing", (data) =>
          attempt(() => matchesDigest(data, file)),
        );
        if (!Option.contains(valid, true)) {
          yield* remove({ kind: "ranges", md5: file.md5 });
          yield* remove({ kind: "data", md5: file.md5 });
          return yield* StoreFailed.make({
            message: "The assembled file failed its digest check",
          });
        }
        const held = inUse.get(file.md5);
        if (held) yield* closeUnverifiedFile(held);
        yield* folder.move(
          file.md5,
          entryName({ kind: "verified", md5: file.md5 }),
        );
        yield* settle(file);
      },
      Effect.uninterruptible,
      serial,
    ),
    evict: Effect.fn("AttachmentStore.evict")(function* (
      goal: EvictionGoal,
      guard: EvictionGuard,
    ) {
      const pending = committed.removing;
      let freed = 0;
      let removed = 0;
      if (pending !== null) {
        const record = yield* recordOf(pending);
        yield* finishRemoval;
        freed = record.bytes;
        if (freed > 0) removed = 1;
      }
      const files = yield* inventory;
      const isKept = keptBy(committed.kept);
      const tabs = new Set(guard.open);
      const remote = yield* openElsewhere;
      const isInUse = (file: StoredFile) =>
        inUse.has(file.md5) ||
        remote.has(file.md5) ||
        file.owners.some(({ attachmentKey }) => tabs.has(attachmentKey));
      const usage = usageOf([...files, ...partFiles()], isKept);
      let notKept = usage.notKept;
      const inGoal = (file: StoredFile) => {
        switch (goal.kind) {
          case "fit":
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
        yield* removeFile(file.md5);
        notKept -= file.bytes;
        freed += file.bytes;
        removed += 1;
      }
      return { freed, files: removed, usage: { kept: usage.kept, notKept } };
    }, afterCount),
    drop: Effect.fn("AttachmentStore.drop")(function* (file: FileIdentity) {
      const head = yield* decoded({ kind: "head", md5: file.md5 }, decodeHead);
      if (yield* holdsWhole({ md5: file.md5, size: head?.size ?? file.size }))
        return;
      yield* finishRemoval;
      yield* removeFile(file.md5);
    }, serial),
    setKept: Effect.fn("AttachmentStore.setKept")(function* (
      indexedKey: string,
      keep: boolean,
    ) {
      if (!isIndexedKey(indexedKey))
        return yield* StoreFailed.make({ message: "Invalid item key" });
      if (committed.kept.has(indexedKey) === keep) return;
      yield* finishRemoval;
      const kept = new Set(committed.kept);
      if (keep) kept.add(indexedKey);
      else kept.delete(indexedKey);
      yield* commitInventory({ ...committed, kept });
    }, serial),
    keptItems: serial(Effect.sync(() => [...committed.kept])).pipe(
      Effect.withSpan("AttachmentStore.keptItems"),
    ),
    usage: afterCount(
      Effect.map(inventory, (files) =>
        usageOf([...files, ...partFiles()], keptBy(committed.kept)),
      ),
    ).pipe(Effect.withSpan("AttachmentStore.usage")),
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
    }, locked),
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
        if (committed.removing === md5) yield* finishRemoval;
        if (!(yield* holdsWhole(part.file))) {
          const data = yield* partHandle(id, part);
          yield* attempt(() => data.flush());
          if (!(yield* attempt(() => matchesDigest(data, part.file))))
            return yield* StoreFailed.make({
              message: "The downloaded file failed its digest check",
            });
          yield* closePart(part);
          yield* touch(md5);
          yield* remove({ kind: "ranges", md5 });
          yield* remove({ kind: "data", md5 });
          yield* folder.move(
            entryName(entry),
            entryName({ kind: "verified", md5 }),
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
    }, locked),
  };
});
