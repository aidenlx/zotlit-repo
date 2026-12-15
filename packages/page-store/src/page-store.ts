import type { Sqlite3Result, Sqlite3Static } from "@sqlite.org/sqlite-wasm";

import type { PageStoreCounters } from "./chunk-store.ts";
import { ChunkStore, PAGE } from "./chunk-store.ts";
import { JournalFile } from "./journal-file.ts";
import type { FileBody } from "./memory-file.ts";
import { MemoryFile } from "./memory-file.ts";
import type { ChunkSettings, RowStore } from "./row-store.ts";
import { StoredFile } from "./stored-file.ts";

const PAGE_STORE_VFS = "page-store";
const MAX_CHUNK = 32 * PAGE;
const WAL_REFUSAL =
  "the page store does not hold a WAL file: set journal_mode to truncate, delete, persist or memory";
const WAL_FORMAT = 2;
const SPILLED_JOURNAL = "-spill";
const DERIVED_SUFFIXES = ["-journal", "-wal", "-shm", SPILLED_JOURNAL] as const;
const derivedNameRefusal = (name: string) =>
  `the page store does not open ${name}: SQLite gives the names that end in -journal, -wal or -shm to the files of another database, and the page store gives the names that end in -spill to the bytes of a journal; choose another name for the database`;

const FALLBACK_METHODS = [
  "$xRandomness",
  "$xSleep",
  "$xCurrentTime",
  "$xCurrentTimeInt64",
  "$xGetLastError",
] as const;

const SHARED = 1;
const RESERVED = 2;
const PENDING = 3;
const EXCLUSIVE = 4;

export interface PageStoreOptions {
  readonly chunkSize?: number;
  readonly level?: number;
  readonly cacheBytes?: number;
  /**
   * The bytes of changed pages that an open transaction keeps in memory. Above
   * it, the oldest changed pages go to the row store in staged segments, and
   * the commit writes them as chunks.
   */
  readonly spillBytes?: number;
  readonly commitBytes?: number;
  /**
   * Called when a commit fails, after the page store drops the bytes of that commit from its cache.
   * SQLite rolls back a commit that fails at the end of its journal, but keeps the pages of a commit that fails at `SQLITE_FCNTL_COMMIT_PHASETWO` (`journal_mode = memory` or `off`) and writes them with the next commit, so the caller ends the engine or the process.
   */
  readonly onFailedCommit?: (error: unknown) => void;
}

export interface PageStore {
  /** Registers the VFS in the engine; give it to `loadSqliteWasm` as the `install` of the storage `custom`. */
  readonly install: (sqlite3: Sqlite3Static) => string;
  /** The counts since the last call. */
  readonly takeCounters: () => PageStoreCounters;
  /** Changes the byte limit of the cache of decoded chunks. */
  readonly setCacheBytes: (bytes: number) => void;
}

export class PageStoreSettingsMismatch extends Error {
  override readonly name = "PageStoreSettingsMismatch";
  readonly stored: ChunkSettings;
  readonly requested: ChunkSettings;

  constructor(stored: ChunkSettings, requested: ChunkSettings) {
    super(
      `the row store holds chunks of ${stored.chunkSize} bytes in ${stored.codec} level ${stored.level}; open it with these values, or use an empty row store for chunks of ${requested.chunkSize} bytes in ${requested.codec} level ${requested.level}`,
    );
    this.stored = stored;
    this.requested = requested;
  }
}

interface Lock {
  readers: number;
  writer: Handle | undefined;
}

interface Handle {
  readonly name: string;
  readonly body: FileBody;
  readonly lock: Lock;
  readonly deleteOnClose: boolean;
  level: number;
}

export function openPageStore(
  rows: RowStore,
  {
    chunkSize = 16 * 1024,
    level = 1,
    cacheBytes = 32 * 1024 * 1024,
    spillBytes = 8 * 1024 * 1024,
    commitBytes = spillBytes,
    onFailedCommit = () => undefined,
  }: PageStoreOptions = {},
): PageStore {
  if (chunkSize <= 0 || chunkSize % PAGE !== 0 || chunkSize > MAX_CHUNK)
    throw new RangeError(
      `the chunk size ${chunkSize} is not a multiple of ${PAGE} from ${PAGE} to ${MAX_CHUNK}`,
    );
  const settings: ChunkSettings = { chunkSize, codec: "zstd", level };
  const stored = rows.readSettings();
  if (!stored) rows.transaction(() => rows.writeSettings(settings));
  else if (
    stored.chunkSize !== settings.chunkSize ||
    stored.codec !== settings.codec ||
    stored.level !== settings.level
  )
    throw new PageStoreSettingsMismatch(stored, settings);
  rows.transaction(() => rows.deleteStaged());
  const chunks = new ChunkStore(rows, settings, {
    cacheBytes,
    spillBytes,
    commitBytes,
    onFailedCommit,
  });
  return {
    install: (sqlite3) => installVfs(sqlite3, rows, chunks),
    takeCounters: () => chunks.takeCounters(),
    setCacheBytes: (bytes) => chunks.setCacheBytes(bytes),
  };
}

function installVfs(
  sqlite3: Sqlite3Static,
  rows: RowStore,
  chunks: ChunkStore,
): string {
  const { capi, wasm } = sqlite3;
  const stored = new Map<string, StoredFile>();
  const memory = new Map<string, FileBody>();
  const handles = new Map<number, Handle>();
  const locks = new Map<string, Lock>();
  let temporary = 0;

  const nameAt = (pointer: number) =>
    (pointer === 0 ? null : wasm.cstrToJs(pointer)) ??
    `temporary-${++temporary}`;
  const handle = (pointer: number) => handles.get(pointer)!;
  const setsWal = (args: number) => {
    const [, name, value] = wasm.cArgvToJs(3, args) ?? [];
    return (
      name?.toLowerCase() === "journal_mode" &&
      !!value &&
      "wal".startsWith(value.toLowerCase())
    );
  };
  const writesWalFormat = (body: FileBody, src: Uint8Array, offset: number) =>
    body instanceof StoredFile &&
    offset === 0 &&
    (src[18] === WAL_FORMAT || src[19] === WAL_FORMAT);
  const failed = (method: string, error: unknown, code: Sqlite3Result) => {
    sqlite3.config.error(`page store: ${method} failed`, error);
    return code;
  };
  const storedFile = (name: string, create: boolean) => {
    const open = stored.get(name);
    if (open) return open;
    let facts = rows.readFile(name);
    if (!facts) {
      if (!create) return undefined;
      const empty = { size: 0 };
      rows.transaction(() => rows.writeFile(name, empty));
      facts = empty;
    }
    const file = new StoredFile(name, facts.size, chunks);
    stored.set(name, file);
    return file;
  };
  const journalOf = (path: string, flags: number) => {
    if ((flags & capi.SQLITE_OPEN_MAIN_JOURNAL) !== 0)
      return path.endsWith("-journal")
        ? stored.get(path.slice(0, -"-journal".length))
        : undefined;
    if ((flags & capi.SQLITE_OPEN_SUBJOURNAL) === 0) return undefined;
    const writing = [...stored.values()].filter((file) => file.inTransaction);
    return writing.length === 1 ? writing[0] : undefined;
  };
  const dropMemory = (path: string) => {
    const body = memory.get(path);
    if (!body) return false;
    body.truncate(0);
    return memory.delete(path);
  };
  const lockOf = (name: string) => {
    let lock = locks.get(name);
    if (!lock) locks.set(name, (lock = { readers: 0, writer: undefined }));
    return lock;
  };
  const unlock = (open: Handle, level: number) => {
    const { lock } = open;
    if (open.level >= RESERVED && level < RESERVED) lock.writer = undefined;
    if (open.level >= SHARED && level < SHARED) lock.readers--;
    open.level = level;
  };

  const io = new capi.sqlite3_io_methods();
  const vfs = new capi.sqlite3_vfs();
  const fallback = new capi.sqlite3_vfs(capi.sqlite3_vfs_find(null));
  vfs.$iVersion = 2;
  vfs.$szOsFile = capi.sqlite3_file.prototype.structInfo.sizeof;
  vfs.$mxPathname = 512;
  for (const method of FALLBACK_METHODS)
    Reflect.set(vfs, method, Reflect.get(fallback, method));
  fallback.dispose();

  sqlite3.vfs.installVfs({
    io: {
      struct: io,
      methods: {
        xClose(file) {
          const open = handle(file);
          unlock(open, 0);
          handles.delete(file);
          try {
            if (open.deleteOnClose) dropMemory(open.name);
            return 0;
          } catch (error) {
            return failed("xClose", error, capi.SQLITE_IOERR_CLOSE);
          }
        },
        xRead(file, buffer, amount, offset) {
          try {
            const read = handle(file).body.read(
              wasm.heap8u().subarray(buffer, buffer + amount),
              Number(offset),
            );
            return read < amount ? capi.SQLITE_IOERR_SHORT_READ : 0;
          } catch (error) {
            return failed("xRead", error, capi.SQLITE_IOERR_READ);
          }
        },
        xWrite(file, buffer, amount, offset) {
          try {
            const { body } = handle(file);
            const src = wasm.heap8u().subarray(buffer, buffer + amount);
            if (writesWalFormat(body, src, Number(offset)))
              throw new Error(WAL_REFUSAL);
            body.write(src, Number(offset));
            return 0;
          } catch (error) {
            return failed("xWrite", error, capi.SQLITE_IOERR_WRITE);
          }
        },
        xTruncate(file, size) {
          try {
            handle(file).body.truncate(Number(size));
            return 0;
          } catch (error) {
            return failed("xTruncate", error, capi.SQLITE_IOERR_TRUNCATE);
          }
        },
        xSync: () => 0,
        xFileSize(file, out) {
          wasm.poke64(out, BigInt(handle(file).body.size));
          return 0;
        },
        xLock(file, level) {
          const open = handle(file);
          const { lock } = open;
          if (open.level >= level) return 0;
          if (level === SHARED) {
            if (lock.writer && lock.writer.level >= PENDING)
              return capi.SQLITE_BUSY;
            lock.readers++;
            open.level = SHARED;
            return 0;
          }
          if (lock.writer && lock.writer !== open) return capi.SQLITE_BUSY;
          lock.writer = open;
          if (level === EXCLUSIVE && lock.readers > 1) {
            open.level = PENDING;
            return capi.SQLITE_BUSY;
          }
          open.level = level;
          return 0;
        },
        xUnlock(file, level) {
          unlock(handle(file), level);
          return 0;
        },
        xCheckReservedLock(file, out) {
          wasm.poke32(out, handle(file).lock.writer ? 1 : 0);
          return 0;
        },
        xFileControl(file, op, args) {
          if (op === capi.SQLITE_FCNTL_PRAGMA && setsWal(args)) {
            wasm.pokePtr(args, wasm.allocCString(WAL_REFUSAL, false));
            return capi.SQLITE_ERROR;
          }
          if (op !== capi.SQLITE_FCNTL_COMMIT_PHASETWO)
            return capi.SQLITE_NOTFOUND;
          try {
            handle(file).body.commit();
            return 0;
          } catch (error) {
            return failed("the commit", error, capi.SQLITE_IOERR);
          }
        },
        xDeviceCharacteristics: () => 0,
      },
    },
    vfs: {
      struct: vfs,
      name: PAGE_STORE_VFS,
      methods: {
        xOpen(_vfs, name, file, flags, outFlags) {
          try {
            const path = nameAt(name);
            const deleteOnClose =
              (flags & capi.SQLITE_OPEN_DELETEONCLOSE) !== 0;
            const create = (flags & capi.SQLITE_OPEN_CREATE) !== 0;
            let body: FileBody | undefined;
            if ((flags & capi.SQLITE_OPEN_MAIN_DB) !== 0 && !deleteOnClose) {
              if (DERIVED_SUFFIXES.some((suffix) => path.endsWith(suffix)))
                return failed(
                  "xOpen",
                  new Error(derivedNameRefusal(path)),
                  capi.SQLITE_CANTOPEN,
                );
              body = storedFile(path, create);
            } else {
              body = memory.get(path);
              if (!body && create) {
                const db = journalOf(path, flags);
                body = db
                  ? new JournalFile(
                      db,
                      new StoredFile(`${path}${SPILLED_JOURNAL}`, 0, chunks),
                      { main: (flags & capi.SQLITE_OPEN_MAIN_JOURNAL) !== 0 },
                    )
                  : new MemoryFile({ hold: (bytes) => chunks.hold(bytes) });
                memory.set(path, body);
              }
            }
            if (!body) return capi.SQLITE_CANTOPEN;
            handles.set(file, {
              name: path,
              body,
              lock: lockOf(path),
              deleteOnClose,
              level: 0,
            });
            const opened = new capi.sqlite3_file(file);
            opened.$pMethods = io.pointer;
            opened.dispose();
            if (outFlags !== 0) wasm.poke32(outFlags, flags);
            return 0;
          } catch (error) {
            return failed("xOpen", error, capi.SQLITE_CANTOPEN);
          }
        },
        xDelete(_vfs, name) {
          try {
            const path = nameAt(name);
            if (dropMemory(path)) return 0;
            const file = storedFile(path, false);
            if (!file) return 0;
            file.rollBack();
            rows.transaction(() => rows.deleteFile(path));
            chunks.forget(path, 0);
            stored.delete(path);
            return 0;
          } catch (error) {
            return failed("xDelete", error, capi.SQLITE_IOERR_DELETE);
          }
        },
        xAccess(_vfs, name, _flags, out) {
          try {
            const path = nameAt(name);
            const exists =
              memory.has(path) ||
              stored.has(path) ||
              rows.readFile(path) !== undefined;
            wasm.poke32(out, exists ? 1 : 0);
            return 0;
          } catch (error) {
            return failed("xAccess", error, capi.SQLITE_IOERR_ACCESS);
          }
        },
        xFullPathname(_vfs, name, size, out) {
          return wasm.cstrncpy(out, name, size) < size
            ? 0
            : capi.SQLITE_CANTOPEN;
        },
      },
    },
  });
  return PAGE_STORE_VFS;
}
