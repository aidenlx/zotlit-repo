import type {
  Database,
  PreparedStatement,
  SAHPoolUtil,
  Sqlite3Static,
} from "@sqlite.org/sqlite-wasm";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import type { AnyRelations, EmptyRelations, Logger } from "drizzle-orm";
import { DefaultLogger } from "drizzle-orm";
import type { DrizzleSQLiteConfig } from "drizzle-orm/sqlite-core";
import { SQLiteAsyncDatabase, SQLiteDialect } from "drizzle-orm/sqlite-core";

import { sqliteWasmCodecs } from "./codecs.ts";
import type { StorageKind } from "./errors.ts";
import { sqliteError, storageError, toSqliteError } from "./errors.ts";
import type { SqliteWasmConnection, SqliteWasmRunResult } from "./session.ts";
import { SqliteWasmSession } from "./session.ts";
import type { SqliteWasmTrampolines } from "./wasm-callbacks.ts";
import { useTrampolines } from "./wasm-callbacks.ts";

export type SqliteWasmBinary = BufferSource | WebAssembly.Module;

export type LoadSqliteWasmOptions = {
  wasm: SqliteWasmBinary;
  trampolines?: SqliteWasmTrampolines;
} & (
  | { storage: "memory" }
  | { storage: "opfs-sahpool"; directory?: string; minimumCapacity?: number }
  | { storage: "custom"; install: (sqlite3: Sqlite3Static) => string }
);

export type OpenSqliteWasmOptions<TRelations extends AnyRelations> =
  DrizzleSQLiteConfig<TRelations> & {
    file: string;
    readOnly?: boolean;
  };

export type SqliteWasmDrizzle<
  TRelations extends AnyRelations = EmptyRelations,
> = SQLiteAsyncDatabase<"sync", SqliteWasmRunResult, TRelations>;

export interface SqliteWasmDatabase<
  TRelations extends AnyRelations = EmptyRelations,
> extends Disposable {
  readonly db: SqliteWasmDrizzle<TRelations>;
  readonly file: string;
  renew(): SqliteWasmDrizzle<TRelations>;
  inTransaction(): boolean;
  exec(sql: string): void;
  run(sql: string): void;
  export(): Uint8Array;
  import(bytes: Uint8Array | ArrayBuffer): void;
  close(): void;
}

export interface SqliteWasm extends Disposable {
  readonly version: string;
  readonly storage: StorageKind;
  open<TRelations extends AnyRelations = EmptyRelations>(
    options: OpenSqliteWasmOptions<TRelations>,
  ): SqliteWasmDatabase<TRelations>;
  has(file: string): boolean;
  remove(file: string): boolean;
  close(): void;
}

interface Storage {
  readonly kind: StorageKind;
  readonly vfs: string | undefined;
  read(file: string, database: Database): Uint8Array;
  write(file: string, bytes: Uint8Array): void;
  statementFailure(error: unknown): unknown;
  openFailure(open: {
    file: string;
    readOnly: boolean;
    error: unknown;
  }): unknown;
  has(file: string): boolean;
  remove(file: string): boolean;
  release(): void;
}

type InitModule = (module: {
  instantiateWasm(
    imports: WebAssembly.Imports,
    receive: (instance: WebAssembly.Instance) => void,
  ): object;
}) => Promise<Sqlite3Static>;

const DATABASE_HEADER = new TextEncoder().encode("SQLite format 3\0");
const PAGE_UNIT = 512;
const SCHEMA_CHANGE = /^\s*(?:create|drop|alter)\s|^\s*pragma\s+[\w.]+\s*=/i;
const FILE_NAME = /^\/?(?!\.{1,2}$)[\w.-]+$/;

const API_CONFIG = { disable: { vfs: { opfs: true, "opfs-wl": true } } };

let engineLoads: Promise<void> = Promise.resolve();

function instantiate(
  wasm: SqliteWasmBinary,
  trampolines: SqliteWasmTrampolines | undefined,
): Promise<Sqlite3Static> {
  const load = engineLoads.then(() => instantiateAlone(wasm, trampolines));
  engineLoads = load.then(
    () => undefined,
    () => undefined,
  );
  return load;
}

async function instantiateAlone(
  wasm: SqliteWasmBinary,
  trampolines: SqliteWasmTrampolines | undefined,
): Promise<Sqlite3Static> {
  const init: InitModule = sqlite3InitModule;
  const scope = globalThis as { sqlite3ApiConfig?: unknown };
  scope.sqlite3ApiConfig = API_CONFIG;
  const releaseTrampolines = trampolines && useTrampolines(trampolines);
  return new Promise<Sqlite3Static>((resolve, reject) => {
    init({
      instantiateWasm(imports, receive) {
        const instance =
          wasm instanceof WebAssembly.Module
            ? WebAssembly.instantiate(wasm, imports)
            : WebAssembly.instantiate(wasm, imports).then(
                (source) => source.instance,
              );
        void instance.then(receive, reject);
        return {};
      },
    }).then(resolve, reject);
  }).finally(() => {
    if (scope.sqlite3ApiConfig === API_CONFIG) delete scope.sqlite3ApiConfig;
    releaseTrampolines?.();
  });
}

function memoryStorage(sqlite3: Sqlite3Static): Storage {
  return {
    kind: "memory",
    vfs: "unix",
    read(_file, database) {
      return sqlite3.capi.sqlite3_js_db_export(database);
    },
    write(file, bytes) {
      const copy = bytes.slice();
      copy[18] = 1;
      copy[19] = 1;
      try {
        sqlite3.capi.sqlite3_js_posix_create_file(file, copy);
      } catch (error) {
        throw storageError("memory", "failed", error);
      }
    },
    statementFailure: (error) => toSqliteError(sqlite3, error),
    openFailure: ({ error }) => toSqliteError(sqlite3, error),
    ...vfsFiles(sqlite3, "unix"),
    release() {},
  };
}

function vfsFiles(
  sqlite3: Sqlite3Static,
  name: string,
): Pick<Storage, "has" | "remove"> {
  return {
    has(file) {
      const vfs = new sqlite3.capi.sqlite3_vfs(
        sqlite3.capi.sqlite3_vfs_find(name),
      );
      const access = sqlite3.wasm.functionEntry(
        (vfs as typeof vfs & { $xAccess: number }).$xAccess,
      )! as (typeof vfs)["xAccess"];
      const stack = sqlite3.wasm.scopedAllocPush();
      try {
        const out = sqlite3.wasm.scopedAlloc(4);
        const rc = access(
          vfs.pointer,
          sqlite3.wasm.scopedAllocCString(file, false),
          sqlite3.capi.SQLITE_ACCESS_EXISTS,
          out,
        );
        return rc === sqlite3.capi.SQLITE_OK && sqlite3.wasm.peek32(out) !== 0;
      } finally {
        sqlite3.wasm.scopedAllocPop(stack);
        vfs.dispose();
      }
    },
    remove(file) {
      const unlink = sqlite3.wasm.xWrap("sqlite3__wasm_vfs_unlink", "int", [
        "sqlite3_vfs*",
        "string",
      ]) as (vfs: number, file: string) => number;
      const vfs = sqlite3.capi.sqlite3_vfs_find(name);
      const removed = unlink(vfs, file) === sqlite3.capi.SQLITE_OK;
      unlink(vfs, `${file}-journal`);
      unlink(vfs, `${file}-wal`);
      return removed;
    },
  };
}

function customStorage(
  sqlite3: Sqlite3Static,
  install: (sqlite3: Sqlite3Static) => string,
): Storage {
  let vfs: string;
  try {
    vfs = install(sqlite3);
  } catch (error) {
    throw storageError("custom", "unavailable", error);
  }
  return {
    kind: "custom",
    vfs,
    read(_file, database) {
      return sqlite3.capi.sqlite3_js_db_export(database);
    },
    write(file) {
      throw storageError(
        "custom",
        "unavailable",
        new Error(
          `the custom storage cannot import a file: ${file} keeps its content`,
        ),
      );
    },
    statementFailure: (error) => toSqliteError(sqlite3, error),
    openFailure: ({ error }) => toSqliteError(sqlite3, error),
    ...vfsFiles(sqlite3, vfs),
    release() {},
  };
}

async function sahPoolStorage(
  sqlite3: Sqlite3Static,
  options: { directory?: string; minimumCapacity?: number },
): Promise<Storage> {
  let pool: SAHPoolUtil;
  try {
    pool = await sqlite3.installOpfsSAHPoolVfs({
      directory: options.directory,
      ...(options.minimumCapacity !== undefined && {
        initialCapacity: options.minimumCapacity,
      }),
      preserveOnInitFailure: true,
    });
  } catch (error) {
    throw storageError("opfs-sahpool", "unavailable", error);
  }
  if (options.minimumCapacity !== undefined) {
    await pool
      .reserveMinimumCapacity(options.minimumCapacity)
      .catch((cause: unknown) => {
        sqlite3.config.warn("Continuing with the available OPFS slots", {
          requested: options.minimumCapacity,
          available: pool.getCapacity(),
          cause,
        });
      });
  }
  const capacityError = (file: string, cause: unknown) =>
    storageError(
      "opfs-sahpool",
      "capacity",
      new Error(
        `the opfs-sahpool storage has no free slot for ${file} (capacity ${pool.getCapacity()})`,
        { cause },
      ),
    );
  return {
    kind: "opfs-sahpool",
    vfs: pool.vfsName,
    read(file) {
      try {
        return pool.exportFile(file);
      } catch (error) {
        throw storageError("opfs-sahpool", "failed", error);
      }
    },
    write(file, bytes) {
      try {
        void pool.importDb(file, bytes);
      } catch (error) {
        throw storageError("opfs-sahpool", "failed", error);
      }
    },
    statementFailure(error) {
      if (
        error instanceof sqlite3.SQLite3Error &&
        (error.resultCode & 0xff) === sqlite3.capi.SQLITE_CANTOPEN &&
        pool.getFileCount() >= pool.getCapacity()
      )
        return capacityError("a statement file", error);
      return toSqliteError(sqlite3, error);
    },
    openFailure({ file, readOnly, error }) {
      if (
        error instanceof sqlite3.SQLite3Error &&
        (error.resultCode & 0xff) === sqlite3.capi.SQLITE_CANTOPEN &&
        !readOnly &&
        !pool.getFileNames().includes(file) &&
        pool.getFileCount() >= pool.getCapacity()
      ) {
        return capacityError(file, error);
      }
      return toSqliteError(sqlite3, error);
    },
    has(file) {
      return pool.getFileNames().includes(file);
    },
    remove(file) {
      try {
        pool.unlink(`${file}-journal`);
        pool.unlink(`${file}-wal`);
        return pool.unlink(file);
      } catch (error) {
        throw storageError("opfs-sahpool", "failed", error);
      }
    },
    release() {
      try {
        pool.pauseVfs();
      } catch (error) {
        throw storageError("opfs-sahpool", "failed", error);
      }
    },
  };
}

function fileName(sqlite3: Sqlite3Static, file: string): string {
  if (!FILE_NAME.test(file)) {
    throw sqliteError(
      sqlite3,
      sqlite3.capi.SQLITE_CANTOPEN,
      `the file name ${JSON.stringify(file)} is not one name of letters, digits, ".", "_" or "-"`,
    );
  }
  return file.startsWith("/") ? file : `/${file}`;
}

function jitMappers(jit: boolean | undefined): boolean {
  if (jit !== true) return false;
  try {
    return Reflect.apply(new Function("return true"), undefined, []) === true;
  } catch {
    return false;
  }
}

function databaseBytes(
  sqlite3: Sqlite3Static,
  bytes: Uint8Array | ArrayBuffer,
): Uint8Array {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const header = DATABASE_HEADER.every((byte, index) => data[index] === byte);
  if (
    !header ||
    data.byteLength < PAGE_UNIT ||
    data.byteLength % PAGE_UNIT !== 0
  ) {
    throw sqliteError(
      sqlite3,
      sqlite3.capi.SQLITE_NOTADB,
      "file is not a database",
    );
  }
  return data;
}

function logger(option: boolean | Logger | undefined): Logger | undefined {
  if (option === true) return new DefaultLogger();
  if (option === false) return undefined;
  return option;
}

class Connection implements SqliteWasmConnection {
  readonly sqlite3: Sqlite3Static;
  readonly file: string;
  readonly #storage: Storage;
  readonly #readOnly: boolean;
  #current: Database | undefined;
  readonly #statements = new Map<string, PreparedStatement>();
  readonly #schemaChangesRunOnce = new Set<string>();

  constructor(options: {
    sqlite3: Sqlite3Static;
    storage: Storage;
    file: string;
    readOnly: boolean;
  }) {
    this.sqlite3 = options.sqlite3;
    this.#storage = options.storage;
    this.file = fileName(options.sqlite3, options.file);
    this.#readOnly = options.readOnly;
    this.#current = this.#connect();
  }

  statement(sql: string): PreparedStatement {
    const held = this.#statements.get(sql);
    if (held) return held;
    const prepared = this.database().prepare(sql);
    if (!SCHEMA_CHANGE.test(sql) || this.#schemaChangesRunOnce.has(sql))
      this.#statements.set(sql, prepared);
    else this.#schemaChangesRunOnce.add(sql);
    return prepared;
  }

  release(sql: string, statement: PreparedStatement): void {
    if (this.#statements.get(sql) === statement) statement.resetNoThrow(true);
    else statement.finalize();
  }

  #finalizeStatements(): void {
    for (const statement of this.#statements.values()) statement.finalize();
    this.#statements.clear();
    this.#schemaChangesRunOnce.clear();
  }

  statementFailure(error: unknown): unknown {
    return this.#storage.statementFailure(error);
  }

  inTransaction(): boolean {
    return this.sqlite3.capi.sqlite3_get_autocommit(this.database()) === 0;
  }

  database(): Database {
    if (this.#current) return this.#current;
    throw sqliteError(
      this.sqlite3,
      this.sqlite3.capi.SQLITE_MISUSE,
      `the database ${this.file} is closed`,
    );
  }

  #connect(): Database {
    try {
      return new this.sqlite3.oo1.DB({
        filename: this.file,
        flags: this.#readOnly ? "r" : "c",
        vfs: this.#storage.vfs,
      });
    } catch (error) {
      throw this.#storage.openFailure({
        file: this.file,
        readOnly: this.#readOnly,
        error,
      });
    }
  }

  close(): void {
    const current = this.#current;
    this.#finalizeStatements();
    this.#current = undefined;
    current?.close();
  }

  exec(sql: string): void {
    try {
      this.database().exec(sql);
    } catch (error) {
      throw this.statementFailure(error);
    }
  }

  run(sql: string): void {
    try {
      const statement = this.statement(sql);
      try {
        while (statement.step());
      } finally {
        this.release(sql, statement);
      }
    } catch (error) {
      throw this.statementFailure(error);
    }
  }

  export(): Uint8Array {
    const database = this.database();
    try {
      return this.#storage.read(this.file, database);
    } catch (error) {
      throw toSqliteError(this.sqlite3, error);
    }
  }

  import(bytes: Uint8Array | ArrayBuffer): void {
    const database = this.database();
    if (this.#readOnly) {
      throw sqliteError(
        this.sqlite3,
        this.sqlite3.capi.SQLITE_READONLY,
        `attempt to write a readonly database: ${this.file} is open read-only`,
      );
    }
    const data = databaseBytes(this.sqlite3, bytes);
    this.#finalizeStatements();
    this.#current = undefined;
    database.close();
    try {
      this.#storage.write(this.file, data);
    } finally {
      this.#current = this.#connect();
    }
  }
}

interface Engine {
  readonly sqlite3: Sqlite3Static;
  readonly storage: Storage;
  readonly onClose: (database: SqliteWasmDatabase<AnyRelations>) => void;
}

function openDatabase<TRelations extends AnyRelations>(
  { sqlite3, storage, onClose }: Engine,
  options: OpenSqliteWasmOptions<TRelations>,
): SqliteWasmDatabase<TRelations> {
  const connection = new Connection({
    sqlite3,
    storage,
    file: options.file,
    readOnly: options.readOnly === true,
  });
  const dialect = new SQLiteDialect({
    codecs: options.codecs ?? sqliteWasmCodecs,
    useJitMappers: jitMappers(options.jit),
  });
  const relations = options.relations ?? ({} as TRelations);
  const drizzle = () =>
    new SQLiteAsyncDatabase<"sync", SqliteWasmRunResult, TRelations>(
      "sync",
      dialect,
      new SqliteWasmSession(dialect, {
        connection,
        relations,
        logger: logger(options.logger),
        paramsInErrors: options.paramsInErrors,
      }),
      relations,
    );
  let db = drizzle();
  const database: SqliteWasmDatabase<TRelations> = {
    get db() {
      return db;
    },
    file: connection.file,
    renew() {
      connection.database();
      db = drizzle();
      return db;
    },
    inTransaction() {
      return connection.inTransaction();
    },
    exec(sql) {
      connection.exec(sql);
    },
    run(sql) {
      connection.run(sql);
    },
    export() {
      return connection.export();
    },
    import(bytes) {
      connection.import(bytes);
    },
    close() {
      connection.close();
      onClose(database);
    },
    [Symbol.dispose]() {
      database.close();
    },
  };
  return database;
}

export async function loadSqliteWasm(
  options: LoadSqliteWasmOptions,
): Promise<SqliteWasm> {
  const sqlite3 = await instantiate(options.wasm, options.trampolines);
  const storage =
    options.storage === "memory"
      ? memoryStorage(sqlite3)
      : options.storage === "custom"
        ? customStorage(sqlite3, options.install)
        : await sahPoolStorage(sqlite3, options);
  const open = new Set<SqliteWasmDatabase<AnyRelations>>();
  let closed = false;
  const engine: Engine = {
    sqlite3,
    storage,
    onClose: (database) => open.delete(database),
  };
  const close = () => {
    if (closed) return;
    closed = true;
    for (const database of open) database.close();
    storage.release();
  };
  return {
    version: sqlite3.version.libVersion,
    storage: storage.kind,
    open(databaseOptions) {
      if (closed) {
        throw sqliteError(
          sqlite3,
          sqlite3.capi.SQLITE_MISUSE,
          "the sqlite-wasm module is closed",
        );
      }
      const database = openDatabase(engine, databaseOptions);
      open.add(database);
      return database;
    },
    has(file) {
      if (closed)
        throw sqliteError(
          sqlite3,
          sqlite3.capi.SQLITE_MISUSE,
          "the sqlite-wasm module is closed",
        );
      return storage.has(fileName(sqlite3, file));
    },
    remove(file) {
      const name = fileName(sqlite3, file);
      if (closed || [...open].some((database) => database.file === name)) {
        throw sqliteError(
          sqlite3,
          sqlite3.capi.SQLITE_MISUSE,
          closed
            ? "the sqlite-wasm module is closed"
            : `the database ${name} is open`,
        );
      }
      return storage.remove(name);
    },
    close,
    [Symbol.dispose]: close,
  };
}
