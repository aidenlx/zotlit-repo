import type { Scope } from "effect";
import { Clock, Effect, Option, Schema, Semaphore } from "effect";

import type {
  FileRecord,
  OwnerRecord,
  PartId as PartIdType,
  StoreEntry,
  StoreFile,
  StoreFolder,
  JournalLine,
  ZoteroKey as ZoteroKeyType,
} from "./layout.ts";
import {
  decodeHead,
  decodeIndex,
  decodeJournal,
  decodeOwner,
  decodeRanges,
  encodeHead,
  encodeIndex,
  encodeJournalLine,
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

const readAll = (file: StoreFile) => {
  const bytes = new Uint8Array(file.getSize());
  file.read(bytes, { at: 0 });
  return bytes;
};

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

const INDEX: StoreEntry = { kind: "index" };
const JOURNAL: StoreEntry = { kind: "journal" };

const sameOwner = (a: OwnerRecord | null, b: OwnerRecord | undefined) =>
  a === null
    ? b === undefined
    : b !== undefined &&
      a.md5 === b.md5 &&
      a.itemKey === b.itemKey &&
      a.name === b.name &&
      a.newerInPart === b.newerInPart;

const keptBy = (keptItems: readonly string[]) => {
  const kept = new Set(keptItems);
  return (file: StoredFile) =>
    file.owners.some((owner) => kept.has(owner.itemKey));
};

export const makeFileStore = Effect.fnUntraced(function* (
  folder: StoreFolder,
): Effect.fn.Return<AttachmentStore["Service"], never, Scope.Scope> {
  const serial = (yield* Semaphore.make(1)).withPermits(1);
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
  const listed = yield* Effect.option(folder.names);
  let startNames = Option.getOrNull(listed);
  yield* Effect.forEach(
    (startNames ?? []).filter((name) => parseEntryName(name)?.kind === "part"),
    (name) => Effect.ignore(folder.remove(name)),
    { concurrency: 1, discard: true },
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
    return opened;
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
      owners: [owner],
      superseded: false,
    }));

  const stored = Effect.fnUntraced(function* (md5: Md5) {
    const length = yield* withData(md5, "existing", (data) =>
      attempt(() => data.getSize()),
    );
    if (Option.isNone(length)) return { present: presenceOf([]), length: 0 };
    const log = yield* contents({ kind: "ranges", md5 });
    return {
      present: presenceOf(
        decodeRanges(log).map((range) => ({
          start: range.start,
          end: Math.min(range.end, length.value),
        })),
      ),
      length: length.value,
    };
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

  let index: Index | null = null;
  let journalOff = false;
  let journalDamaged = false;
  let saved = false;
  const journaled = {
    md5s: new Set<Md5>(),
    owners: new Set<ZoteroKeyType>(),
  };

  const stopJournal = Effect.suspend(() => {
    journalOff = true;
    return Effect.ignore(remove(INDEX));
  });

  let journalRead = false;
  const readJournal = Effect.gen(function* () {
    if (journalRead) return;
    journalRead = true;
    const read = yield* Effect.option(
      withEntry(JOURNAL, "existing", (file) =>
        attempt(() => {
          const bytes = readAll(file);
          const whole = bytes.lastIndexOf(0x0a) + 1;
          if (whole < bytes.byteLength) file.truncate(whole);
          return decodeJournal(bytes.subarray(0, whole));
        }),
      ),
    );
    const lines = Option.isSome(read)
      ? Option.getOrUndefined(read.value)
      : null;
    if (lines === null) {
      journalDamaged = true;
      return;
    }
    for (const md5 of lines?.md5s ?? []) journaled.md5s.add(md5);
    for (const key of lines?.owners ?? []) journaled.owners.add(key);
  });

  const noted = (line: JournalLine) =>
    "md5" in line
      ? journaled.md5s.has(line.md5)
      : journaled.owners.has(line.attachmentKey);

  const note = Effect.fnUntraced(function* (line: JournalLine) {
    if (journalOff || noted(line)) return;
    yield* readJournal;
    if (noted(line)) return;
    const written = yield* Effect.option(
      writeEntry(JOURNAL, (file) =>
        file.write(encodeJournalLine(line), { at: file.getSize() }),
      ),
    );
    if (Option.isNone(written)) return yield* stopJournal;
    if ("md5" in line) journaled.md5s.add(line.md5);
    else journaled.owners.add(line.attachmentKey);
  });

  const touch = (md5: Md5) =>
    Effect.andThen(
      note({ md5 }),
      Effect.sync(() => {
        index?.files.set(md5, null);
      }),
    );

  const readIndex = Effect.gen(function* () {
    const owners = new Map<ZoteroKeyType, OwnerRecord>();
    const files = new Map<Md5, FileRecord | null>();
    for (const name of yield* folder.names) {
      const entry = parseEntryName(name);
      if (entry === null) continue;
      if (entry.kind === "owner") {
        const record = yield* decoded(entry, decodeOwner);
        if (record) owners.set(entry.attachmentKey, record);
      } else if (
        entry.kind === "data" ||
        entry.kind === "ranges" ||
        entry.kind === "head"
      )
        files.set(entry.md5, null);
    }
    saved = false;
    return { owners, files };
  });

  const savedIndex = Effect.gen(function* () {
    yield* readJournal;
    const names = startNames;
    startNames = null;
    if (journalOff || journalDamaged || names === null) return null;
    const bytes = yield* contents(INDEX);
    const stored = decodeIndex(bytes);
    if (stored === null) return null;
    const files = new Set<Md5>();
    const owners = new Set<ZoteroKeyType>();
    for (const name of names) {
      const entry = parseEntryName(name);
      if (entry?.kind === "owner") owners.add(entry.attachmentKey);
      else if (
        entry?.kind === "data" ||
        entry?.kind === "ranges" ||
        entry?.kind === "head"
      )
        files.add(entry.md5);
    }
    const explained = <K>(
      listed: ReadonlySet<K>,
      counted: ReadonlyMap<K, unknown>,
      changed: ReadonlySet<K>,
    ) =>
      [...listed].every((key) => counted.has(key) || changed.has(key)) &&
      [...counted.keys()].every((key) => listed.has(key) || changed.has(key));
    if (
      !explained(files, stored.files, journaled.md5s) ||
      !explained(owners, stored.owners, journaled.owners)
    )
      return null;
    const current: Index = { owners: new Map(), files: new Map() };
    for (const attachmentKey of owners) {
      const record = journaled.owners.has(attachmentKey)
        ? yield* decoded({ kind: "owner", attachmentKey }, decodeOwner)
        : (stored.owners.get(attachmentKey) ?? null);
      if (record) current.owners.set(attachmentKey, record);
    }
    for (const md5 of files)
      current.files.set(
        md5,
        journaled.md5s.has(md5) ? null : (stored.files.get(md5) ?? null),
      );
    saved = true;
    return current;
  });

  const recordOf = Effect.fnUntraced(function* (md5: Md5) {
    const { present, length } = yield* stored(md5);
    const head = yield* decoded({ kind: "head", md5 }, decodeHead);
    return {
      bytes: present.length > 0 ? presentBytes(present) : length,
      openedAt: head?.openedAt ?? Number.NEGATIVE_INFINITY,
    };
  });

  const loadedIndex = Effect.gen(function* () {
    const current = index ?? (yield* savedIndex) ?? (yield* readIndex);
    index = current;
    return current;
  });

  const inventory = Effect.gen(function* () {
    const current = yield* loadedIndex;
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

  const saveIndex = Effect.gen(function* () {
    if (
      journalOff ||
      (saved && journaled.md5s.size === 0 && journaled.owners.size === 0)
    )
      return;
    yield* inventory;
    const current = yield* loadedIndex;
    const files = new Map<Md5, FileRecord>();
    for (const [md5, record] of current.files)
      if (record) files.set(md5, record);
    const bytes = encodeIndex({ owners: current.owners, files });
    yield* writeEntry(INDEX, (entry) => {
      entry.write(bytes, { at: 0 });
      entry.truncate(bytes.byteLength);
      entry.flush();
    });
    yield* writeEntry(JOURNAL, (file) => {
      file.truncate(0);
      file.flush();
    });
    journaled.md5s.clear();
    journaled.owners.clear();
    journalDamaged = false;
    saved = true;
  }).pipe(Effect.ignore);

  const ownersHold = Effect.fnUntraced(function* (file: StoredFile) {
    let held = true;
    for (const { attachmentKey } of file.owners) {
      const record = yield* decoded(
        { kind: "owner", attachmentKey },
        decodeOwner,
      );
      if (sameOwner(record, index?.owners.get(attachmentKey))) continue;
      held = false;
      saved = false;
      if (record) index?.owners.set(attachmentKey, record);
      else index?.owners.delete(attachmentKey);
    }
    return held;
  });

  const writeOwner = Effect.fnUntraced(function* (
    attachmentKey: ZoteroKeyType,
    record: OwnerRecord,
  ) {
    const bytes = encodeOwner(record);
    yield* note({ attachmentKey });
    yield* writeEntry({ kind: "owner", attachmentKey }, (file) => {
      file.write(bytes, { at: 0 });
      file.truncate(bytes.byteLength);
    });
    index?.owners.set(attachmentKey, record);
  });

  const removeEntries = Effect.fnUntraced(function* (md5: Md5) {
    yield* touch(md5);
    yield* remove({ kind: "ranges", md5 });
    yield* remove({ kind: "data", md5 });
    yield* remove({ kind: "head", md5 });
    index?.files.delete(md5);
    upgrades.delete(md5);
  });

  const retire = Effect.fnUntraced(function* (
    md5: Md5,
    leaving: ZoteroKeyType | null = null,
  ) {
    const current = yield* loadedIndex;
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
      const record = index?.owners.get(attachmentKey);
      const left =
        record?.md5 === file.md5 ? record.newerInPart : (record?.md5 ?? null);
      if (record === undefined || left === null) {
        yield* note({ attachmentKey });
        yield* remove({ kind: "owner", attachmentKey });
        index?.owners.delete(attachmentKey);
      } else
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
      const owner = yield* decoded(
        { kind: "owner", attachmentKey: key },
        decodeOwner,
      );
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
      const { md5, newer, retired } = yield* versionsAfter(current, file.md5);
      if (
        current?.md5 !== md5 ||
        current.newerInPart !== newer ||
        current.itemKey !== itemKey ||
        current.name !== owner.name
      )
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
        .sort(supersededThenOldest);
      for (const file of oldestFirst) {
        if (goal.kind === "fit" && notKept <= goal.limit) break;
        if (!(yield* ownersHold(file))) continue;
        yield* removeFile(file);
        notKept -= file.bytes;
        freed += file.bytes;
        removed += 1;
      }
      yield* saveIndex;
      return { freed, files: removed, usage: { kept: usage.kept, notKept } };
    }, serial),
    drop: Effect.fn("AttachmentStore.drop")(function* (file: FileIdentity) {
      const stored = (yield* inventory).find(({ md5 }) => md5 === file.md5);
      if (stored) yield* removeFile(stored);
      yield* saveIndex;
    }, serial),
    usage: Effect.fn("AttachmentStore.usage")(function* (
      keptItems: readonly string[],
    ) {
      const files = yield* inventory;
      const usage = usageOf([...files, ...partFiles()], keptBy(keptItems));
      yield* saveIndex;
      return usage;
    }, serial),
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
