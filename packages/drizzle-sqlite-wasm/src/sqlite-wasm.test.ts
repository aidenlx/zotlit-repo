import type { AnyRelations } from "drizzle-orm";
import { DrizzleQueryError, eq, sql } from "drizzle-orm";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

import { describeDriverConformance } from "@zotlit/db-testing/conformance";

import { installMemoryVfs } from "./__fixtures__/memory-vfs.ts";
import type { SqliteWasmDatabase } from "./index.ts";
import * as entry from "./index.ts";
import {
  loadSqliteWasm,
  MissingTrampolineError,
  SqliteError,
  StorageError,
} from "./index.ts";
import { SqliteWasmSession, SqliteWasmTransaction } from "./session.ts";

const require = createRequire(import.meta.url);
const wasm = readFileSync(
  require.resolve("@sqlite.org/sqlite-wasm/sqlite3.wasm"),
);
const sqlite = await loadSqliteWasm({ wasm, storage: "memory" });

let files = 0;
const nextFile = () => `/conformance-${++files}.sqlite`;

function connection(database: SqliteWasmDatabase<AnyRelations>) {
  return { db: database.db, [Symbol.dispose]: () => database.close() };
}

describeDriverConformance("sqlite-wasm on memory storage", {
  open: (setup) => {
    const database = sqlite.open({ file: nextFile() });
    database.exec(setup);
    return connection(database);
  },
  openReadOnly: (setup) => {
    const file = nextFile();
    using writer = sqlite.open({ file });
    writer.exec(setup);
    writer.close();
    return connection(sqlite.open({ file, readOnly: true }));
  },
  openShared: (setup) => {
    const file = nextFile();
    const writer = sqlite.open({ file });
    writer.exec(setup);
    return [connection(writer), connection(sqlite.open({ file }))];
  },
});

const note = sqliteTable("note", { id: integer().primaryKey(), body: text() });

function openNotes(rows: string[] = ["first", "second"]) {
  const database = sqlite.open({ file: nextFile() });
  database.exec("create table note (id integer primary key, body text)");
  for (const body of rows) {
    database.db.insert(note).values({ body }).run();
  }
  database.renew();
  return database;
}

function thrown(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("the call ran without an error");
}

function consoleLines() {
  const spies = (["debug", "log", "info", "warn", "error"] as const).map(
    (level) => [level, vi.spyOn(console, level)] as const,
  );
  return {
    calls: () =>
      spies.flatMap(([level, spy]) =>
        spy.mock.calls.map((args) => `${level}: ${args.map(String).join(" ")}`),
      ),
    restore: () => {
      for (const [, spy] of spies) spy.mockRestore();
    },
  };
}

function openStatements(database: SqliteWasmDatabase<AnyRelations>): number {
  const row = database.db.get<{ n: number }>(
    sql`select count(*) as n from sqlite_stmt where sql not like '%sqlite_stmt%'`,
  );
  return row!.n;
}

describe("loading the wasm", () => {
  it("instantiates the module from the bytes that the caller gives", async () => {
    const loaded = await loadSqliteWasm({ wasm, storage: "memory" });
    using database = loaded.open({ file: "/bytes.sqlite" });
    expect(database.db.get(sql`select sqlite_version() as v`)).toEqual({
      v: "3.54.1",
    });
    loaded.close();
  });

  it("accepts a compiled WebAssembly module", async () => {
    const loaded = await loadSqliteWasm({
      wasm: await WebAssembly.compile(wasm),
      storage: "memory",
    });
    expect(loaded.version).toMatch(/^3\.54\./);
    loaded.close();
  });

  it.each(["memory", "opfs-sahpool"] as const)(
    "loads on %s storage with no line on the console",
    async (storage) => {
      const lines = consoleLines();
      try {
        await loadSqliteWasm({ wasm, storage }).then(
          (loaded) => loaded.close(),
          () => undefined,
        );
        expect(lines.calls()).toEqual([]);
      } finally {
        lines.restore();
      }
    },
  );

  it("loads three times at once with no line on the console from any load", async () => {
    const lines = consoleLines();
    try {
      const compiled = await WebAssembly.compile(wasm);
      const loaded = await Promise.all([
        loadSqliteWasm({ wasm, storage: "memory" }),
        loadSqliteWasm({ wasm: compiled, storage: "memory" }),
        loadSqliteWasm({ wasm, storage: "memory" }),
      ]);
      for (const engine of loaded) engine.close();
      expect(lines.calls()).toEqual([]);
      expect("sqlite3ApiConfig" in globalThis).toBe(false);
    } finally {
      lines.restore();
    }
  });

  it("frees the engine of the last load after its close", async () => {
    setFlagsFromString("--expose-gc");
    const collect = runInNewContext("gc") as () => void;
    const original = WebAssembly.instantiate;
    let engine: WeakRef<WebAssembly.Instance> | undefined;
    WebAssembly.instantiate = ((...args: Parameters<typeof original>) => {
      const made = original(...args) as Promise<unknown>;
      void made.then((value) => {
        const instance =
          value instanceof WebAssembly.Instance
            ? value
            : (value as WebAssembly.WebAssemblyInstantiatedSource).instance;
        engine = new WeakRef(instance);
      });
      return made;
    }) as typeof original;
    try {
      (await loadSqliteWasm({ wasm, storage: "memory" })).close();
    } finally {
      WebAssembly.instantiate = original;
    }
    for (let round = 0; round < 10 && engine?.deref(); round++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      collect();
    }
    expect(engine).toBeDefined();
    expect(engine!.deref()).toBeUndefined();
  });

  it("does not try the opfs VFSes in a worker that has SharedArrayBuffer and the OPFS APIs", async () => {
    const lines = consoleLines();
    const workers: string[] = [];
    vi.stubGlobal("location", new URL("blob:app://obsidian.md/worker"));
    vi.stubGlobal("WorkerGlobalScope", class {});
    vi.stubGlobal("FileSystemHandle", class {});
    vi.stubGlobal("FileSystemDirectoryHandle", class {});
    vi.stubGlobal(
      "FileSystemFileHandle",
      class {
        createSyncAccessHandle() {}
      },
    );
    vi.stubGlobal("navigator", { storage: { getDirectory: async () => ({}) } });
    vi.stubGlobal(
      "Worker",
      class {
        constructor(url: string) {
          workers.push(url);
          throw new Error("no worker script at this URL");
        }
      },
    );
    try {
      const loaded = await loadSqliteWasm({ wasm, storage: "memory" });
      loaded.close();
      expect(workers).toEqual([]);
      expect(lines.calls()).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
      lines.restore();
    }
  });

  it("rejects bytes that are not the sqlite wasm, and does not wait forever", async () => {
    await expect(
      loadSqliteWasm({ wasm: new Uint8Array([0, 1, 2, 3]), storage: "memory" }),
    ).rejects.toBeInstanceOf(WebAssembly.CompileError);
  });
});

describe("storage", () => {
  it("gives a typed error when opfs-sahpool cannot open, and no database", async () => {
    const failure = await loadSqliteWasm({
      wasm,
      storage: "opfs-sahpool",
      directory: ".conformance-pool",
    }).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(StorageError);
    expect(failure).toMatchObject({
      storage: "opfs-sahpool",
      reason: "unavailable",
    });
    expect((failure as Error).message).toContain("Missing required OPFS APIs");
  });

  it("refuses a read-only open of a file that does not exist, with the SQLite result code", () => {
    const error = (() => {
      try {
        sqlite.open({ file: "/absent.sqlite", readOnly: true });
      } catch (caught) {
        return caught;
      }
    })();
    expect(error).toBeInstanceOf(SqliteError);
    expect((error as SqliteError).code).toBe("SQLITE_CANTOPEN");
    expect((error as SqliteError).resultCode).toBe(14);
  });

  it("gives a failed statement as a SqliteError with its result code", () => {
    using database = openNotes();
    const error = (() => {
      try {
        database.db.insert(note).values({ id: 1, body: "again" }).run();
      } catch (caught) {
        return caught;
      }
    })() as Error;
    expect(error.cause).toBeInstanceOf(SqliteError);
    expect((error.cause as SqliteError).code).toBe(
      "SQLITE_CONSTRAINT_PRIMARYKEY",
    );
    expect((error.cause as SqliteError).message).toContain(
      "UNIQUE constraint failed: note.id",
    );
  });
});

describe("import and export", () => {
  it("opens a relative file name as its absolute name, as the pool of opfs-sahpool names it", () => {
    using writer = sqlite.open({ file: "relative.sqlite" });
    expect(writer.file).toBe("/relative.sqlite");
    writer.exec("create table t (x); insert into t values (1)");
    using reader = sqlite.open({ file: "/relative.sqlite", readOnly: true });
    expect(reader.db.all(sql`select x from t`)).toEqual([{ x: 1 }]);
    using target = sqlite.open({ file: "imported.sqlite" });
    target.import(writer.export());
    expect(target.db.all(sql`select x from t`)).toEqual([{ x: 1 }]);
  });

  it("keeps the content of a database file", () => {
    using source = openNotes(["Écrits", "論文 📚"]);
    const bytes = source.export();
    using target = sqlite.open({ file: nextFile() });
    target.import(bytes);
    expect(target.db.select().from(note).orderBy(note.id).all()).toEqual([
      { id: 1, body: "Écrits" },
      { id: 2, body: "論文 📚" },
    ]);
    expect(target.export()).toEqual(bytes);
  });

  it("reads the new content through a statement prepared before the import", () => {
    using target = openNotes(["old"]);
    const statement = target.db
      .select({ body: note.body })
      .from(note)
      .where(eq(note.id, sql.placeholder("id")))
      .prepare();
    expect(statement.get({ id: 1 })).toEqual({ body: "old" });
    using source = openNotes(["new"]);
    target.import(source.export());
    expect(statement.get({ id: 1 })).toEqual({ body: "new" });
  });

  it("refuses an import into a read-only database and keeps its file", () => {
    using source = openNotes(["replacement"]);
    const file = nextFile();
    using writer = sqlite.open({ file });
    writer.exec("create table note (id integer primary key, body text)");
    writer.db.insert(note).values({ body: "original" }).run();
    writer.close();
    using reader = sqlite.open({ file, readOnly: true });
    const error = thrown(() => reader.import(source.export()));
    expect(error).toBeInstanceOf(SqliteError);
    expect((error as SqliteError).code).toBe("SQLITE_READONLY");
    expect(reader.db.select({ body: note.body }).from(note).all()).toEqual([
      { body: "original" },
    ]);
  });

  it("refuses bytes that are not a database and keeps the open database", () => {
    using database = openNotes(["kept"]);
    const error = (() => {
      try {
        database.import(new TextEncoder().encode("not a database"));
      } catch (caught) {
        return caught;
      }
    })();
    expect(error).toBeInstanceOf(SqliteError);
    expect((error as SqliteError).code).toBe("SQLITE_NOTADB");
    expect(database.db.select({ body: note.body }).from(note).all()).toEqual([
      { body: "kept" },
    ]);
  });

  it("opens an imported database that was in WAL mode", () => {
    using source = openNotes(["wal"]);
    const bytes = source.export();
    bytes[18] = 2;
    bytes[19] = 2;
    using target = sqlite.open({ file: nextFile() });
    target.import(bytes);
    expect(target.db.select({ body: note.body }).from(note).all()).toEqual([
      { body: "wal" },
    ]);
  });
});

describe("removing a file", () => {
  it("deletes a closed database file, so the next open makes an empty one", () => {
    const file = nextFile();
    const database = openNotes(["kept"]);
    const named = sqlite.open({ file });
    named.import(database.export());
    database.close();
    named.close();
    expect(sqlite.remove(file)).toBe(true);
    using reopened = sqlite.open({ file });
    expect(reopened.db.all(sql`select name from sqlite_master`)).toEqual([]);
  });

  it("answers false for a file that does not exist", () => {
    expect(sqlite.remove(nextFile())).toBe(false);
  });

  it("tells whether a file exists, with no open", () => {
    const file = nextFile();
    expect(sqlite.has(file)).toBe(false);
    const database = sqlite.open({ file });
    database.exec("create table kept (x)");
    database.close();
    expect(sqlite.has(file)).toBe(true);
    sqlite.remove(file);
    expect(sqlite.has(file)).toBe(false);
  });

  it("refuses to remove an open file and keeps its content", () => {
    using database = openNotes(["kept"]);
    const error = thrown(() => sqlite.remove(database.file));
    expect(error).toBeInstanceOf(SqliteError);
    expect(error).toMatchObject({ code: "SQLITE_MISUSE" });
    expect(database.db.select({ body: note.body }).from(note).all()).toEqual([
      { body: "kept" },
    ]);
  });
});

describe("transactions", () => {
  it("commits, and rolls back when the callback throws", () => {
    using database = openNotes([]);
    database.db.transaction((tx) => {
      tx.insert(note).values({ body: "kept" }).run();
    });
    expect(() =>
      database.db.transaction((tx) => {
        tx.insert(note).values({ body: "dropped" }).run();
        throw new Error("stop");
      }),
    ).toThrow("stop");
    expect(database.db.select({ body: note.body }).from(note).all()).toEqual([
      { body: "kept" },
    ]);
  });

  it("rolls back a nested transaction to its savepoint and keeps the outer one", () => {
    using database = openNotes([]);
    database.db.transaction((tx) => {
      tx.insert(note).values({ body: "outer" }).run();
      expect(() =>
        tx.transaction((nested) => {
          nested.insert(note).values({ body: "inner" }).run();
          nested.rollback();
        }),
      ).toThrow();
      tx.transaction((nested) => {
        nested.insert(note).values({ body: "second inner" }).run();
      });
    });
    expect(
      database.db.select({ body: note.body }).from(note).orderBy(note.id).all(),
    ).toEqual([{ body: "outer" }, { body: "second inner" }]);
  });

  it.each(["deferred", "immediate", "exclusive"] as const)(
    "commits a transaction that begins %s",
    (behavior) => {
      using database = openNotes([]);
      database.db.transaction(
        (tx) => {
          tx.insert(note).values({ body: behavior }).run();
        },
        { behavior },
      );
      expect(database.db.select({ body: note.body }).from(note).all()).toEqual([
        { body: behavior },
      ]);
    },
  );

  it("refuses a concurrent transaction", () => {
    using database = openNotes([]);
    expect(() =>
      database.db.transaction(() => {}, { behavior: "concurrent" }),
    ).toThrow("Concurrent transactions are not supported");
  });
});

describe("statements", () => {
  it("holds one statement for each SQL text for the life of the connection", () => {
    using database = openNotes();
    const base = openStatements(database);
    for (let index = 0; index < 50; index++) {
      expect(database.db.select().from(note).all()).toHaveLength(2);
    }
    expect(openStatements(database)).toBe(base + 1);
    for (let index = 0; index < 100; index++) {
      database.db.all(sql.raw(`select ${index % 10} as n`));
    }
    expect(openStatements(database)).toBe(base + 11);
  });

  it("finalizes a schema change after its first run and holds it from its second run", () => {
    using database = openNotes();
    const base = openStatements(database);
    const create = sql.raw("create table if not exists other (id integer)");
    database.db.run(create);
    expect(openStatements(database)).toBe(base);
    database.db.run(create);
    database.db.run(create);
    expect(openStatements(database)).toBe(base + 1);
    database.db.run(sql.raw("pragma main.user_version = 7"));
    expect(openStatements(database)).toBe(base + 1);
  });

  it("finalizes the statements of the connection when the database closes", () => {
    const database = openNotes();
    database.db.select().from(note).all();
    database.close();
    expect(() => database.db.select().from(note).all()).toThrow();
  });

  it("reads the columns of a reused statement after a schema change", () => {
    using database = openNotes(["kept"]);
    const all = () => database.db.all(sql`select * from note`);
    expect(all()).toEqual([{ id: 1, body: "kept" }]);
    database.exec("alter table note add column extra text default 'new'");
    expect(all()).toEqual([{ id: 1, body: "kept", extra: "new" }]);
  });

  it("reads a reused statement with new parameters and after a failed run", () => {
    using database = openNotes();
    const body = (id: number) =>
      database.db
        .select({ body: note.body })
        .from(note)
        .where(eq(note.id, id))
        .get();
    expect(body(1)).toEqual({ body: "first" });
    expect(body(2)).toEqual({ body: "second" });
    expect(() =>
      database.db.insert(note).values({ id: 1, body: "again" }).run(),
    ).toThrow();
    expect(
      database.db.insert(note).values({ id: 3, body: "third" }).run(),
    ).toMatchObject({ changes: 1 });
    expect(body(3)).toEqual({ body: "third" });
  });

  it("shares one statement between a prepared query and the same text run again", () => {
    using database = openNotes();
    const base = openStatements(database);
    const statement = database.db
      .select({ id: note.id })
      .from(note)
      .where(eq(note.id, sql.placeholder("id")))
      .prepare();
    for (let index = 0; index < 50; index++) statement.all({ id: 1 });
    expect(
      database.db
        .select({ id: note.id })
        .from(note)
        .where(eq(note.id, 1))
        .all(),
    ).toEqual([{ id: 1 }]);
    expect(openStatements(database)).toBe(base + 1);
  });

  it("runs a prepared statement again after it failed", () => {
    using database = openNotes();
    const statement = database.db
      .select({ value: sql<string>`json(${sql.placeholder("text")})` })
      .from(note)
      .where(eq(note.id, 1))
      .prepare();
    expect(() => statement.get({ text: "{bad" })).toThrow();
    expect(statement.get({ text: '{"a":1}' })).toEqual({ value: '{"a":1}' });
  });

  it("gives the changed row count and the last row ID of a write", () => {
    using database = openNotes();
    expect(database.db.insert(note).values({ body: "third" }).run()).toEqual({
      changes: 1,
      lastInsertRowid: 3,
    });
  });

  it("reads each column type as the object API of SQLite reads it", () => {
    using database = openNotes([]);
    expect(
      database.db.values(
        sql`select null, 7, 9007199254740993, -1.5, 'é漢字', '', x'0102'`,
      ),
    ).toEqual([
      [null, 7, 9007199254740993n, -1.5, "é漢字", "", new Uint8Array([1, 2])],
    ]);
    expect(
      database.db.all(sql`select 7 as small, 9007199254740993 as big`),
    ).toEqual([{ small: 7, big: 9007199254740993n }]);
  });

  it("reads an integer column of a table through its Drizzle column", () => {
    using database = openNotes([]);
    database.db.insert(note).values({ id: 7, body: "seventh" }).run();
    expect(database.db.select().from(note).all()).toEqual([
      { id: 7, body: "seventh" },
    ]);
  });

  it("reads a blob as bytes", () => {
    using database = openNotes();
    const row = database.db.get<{ b: Uint8Array }>(sql`select x'00ff' as b`);
    expect([...row!.b]).toEqual([0, 255]);
  });
});

describe("the transaction state", () => {
  it("tells whether a transaction is open, also after SQLite ended one on its own", () => {
    using database = openNotes();
    expect(database.inTransaction()).toBe(false);
    database.exec("begin immediate");
    expect(database.inTransaction()).toBe(true);
    database.exec("commit");
    expect(database.inTransaction()).toBe(false);
    database.exec("pragma max_page_count = 2; begin immediate");
    const error = thrown(() =>
      database.exec(`insert into note (body) values ('${"x".repeat(9000)}')`),
    );
    expect((error as SqliteError).code).toBe("SQLITE_FULL");
    expect(database.inTransaction()).toBe(false);
  });
});

describe("renewing the Drizzle database", () => {
  it("gives a new database object over the same connection and keeps the statements of the connection", () => {
    using database = openNotes(["kept"]);
    const base = openStatements(database);
    for (let round = 0; round < 5; round++) {
      const statement = database.db
        .select({ body: note.body })
        .from(note)
        .where(eq(note.id, sql.placeholder("id")))
        .prepare();
      expect(statement.get({ id: 1 })).toEqual({ body: "kept" });
      expect(openStatements(database)).toBe(base + 1);
      const before = database.db;
      const renewed = database.renew();
      expect(renewed).not.toBe(before);
      expect(database.db).toBe(renewed);
      expect(openStatements(database)).toBe(base + 1);
      expect(statement.get({ id: 1 })).toEqual({ body: "kept" });
      database.renew();
    }
    expect(openStatements(database)).toBe(base + 1);
    expect(database.db.select().from(note).all()).toEqual([
      { id: 1, body: "kept" },
    ]);
  });
});

describe("releasing the statements of a connection", () => {
  it("finalizes each kept statement and prepares a statement again at its next run", () => {
    using database = openNotes(["kept"]);
    const statement = database.db
      .select({ body: note.body })
      .from(note)
      .where(eq(note.id, sql.placeholder("id")))
      .prepare();
    expect(statement.get({ id: 1 })).toEqual({ body: "kept" });
    expect(openStatements(database)).toBeGreaterThan(1);
    database.releaseStatements();
    expect(openStatements(database)).toBe(0);
    expect(statement.get({ id: 1 })).toEqual({ body: "kept" });
    expect(openStatements(database)).toBe(1);
  });
});

describe("file names", () => {
  it.each([
    "my thesis#1.sqlite",
    "a?b.sqlite",
    ":memory:",
    "",
    "/",
    "dir/a.sqlite",
    "..",
    "論文.sqlite",
  ])("refuses the name %j, which the pool cannot key as given", (file) => {
    const error = thrown(() => sqlite.open({ file }));
    expect(error).toBeInstanceOf(SqliteError);
    expect((error as SqliteError).code).toBe("SQLITE_CANTOPEN");
  });
});

describe("closing", () => {
  it("closes each open database when the module closes, and keeps it closed", async () => {
    const loaded = await loadSqliteWasm({ wasm, storage: "memory" });
    const database = loaded.open({ file: "/closing.sqlite" });
    const bytes = database.export();
    loaded.close();
    expect(() => database.db.all(sql`select 1`)).toThrow();
    const error = thrown(() => database.import(bytes));
    expect((error as SqliteError).code).toBe("SQLITE_MISUSE");
    expect(() => database.db.all(sql`select 1`)).toThrow();
  });

  it("refuses an open after the module closes, and closes twice without an error", async () => {
    const loaded = await loadSqliteWasm({ wasm, storage: "memory" });
    loaded.close();
    loaded.close();
    const error = thrown(() => loaded.open({ file: "/after.sqlite" }));
    expect(error).toBeInstanceOf(SqliteError);
    expect((error as SqliteError).code).toBe("SQLITE_MISUSE");
  });

  it("closes a database twice without an error, and refuses an import after it", () => {
    const database = openNotes();
    const bytes = database.export();
    database.close();
    database.close();
    const error = thrown(() => database.import(bytes));
    expect(error).toBeInstanceOf(SqliteError);
    expect((error as SqliteError).code).toBe("SQLITE_MISUSE");
  });
});

const custom = await loadSqliteWasm({
  wasm,
  storage: "custom",
  install: installMemoryVfs,
});

describe("custom storage", () => {
  it("keeps the files in the VFS that the install gives, and tells and removes them there", () => {
    const file = nextFile();
    const database = custom.open({ file });
    database.exec("create table kept (x); insert into kept values (1)");
    database.close();
    expect(custom.storage).toBe("custom");
    expect(custom.has(file)).toBe(true);
    expect(sqlite.has(file)).toBe(false);
    expect(custom.remove(file)).toBe(true);
    expect(custom.has(file)).toBe(false);
  });

  it("exports the content of a file", () => {
    using source = openNotes(["Écrits"]);
    const bytes = source.export();
    using database = custom.open({ file: nextFile() });
    database.exec("create table note (id integer primary key, body text)");
    database.db.insert(note).values({ body: "Écrits" }).run();
    expect(database.export()).toEqual(bytes);
  });

  it("refuses an import with a StorageError and keeps the file", () => {
    using source = openNotes(["replacement"]);
    using database = custom.open({ file: nextFile() });
    database.exec("create table note (id integer primary key, body text)");
    database.db.insert(note).values({ body: "original" }).run();
    const error = thrown(() => database.import(source.export()));
    expect(error).toBeInstanceOf(StorageError);
    expect(error).toMatchObject({ storage: "custom", reason: "unavailable" });
    expect(database.db.select({ body: note.body }).from(note).all()).toEqual([
      { body: "original" },
    ]);
  });

  it("gives a typed error when the install throws", async () => {
    const failure = await loadSqliteWasm({
      wasm,
      storage: "custom",
      install: () => {
        throw new Error("no VFS here");
      },
    }).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(StorageError);
    expect(failure).toMatchObject({ storage: "custom", reason: "unavailable" });
  });
});

type Failure = () => unknown;

const NO_FAILURE = "no failure on memory or custom storage";

type Failures = Record<string | symbol, Failure | typeof NO_FAILURE>;

function closedDatabase() {
  const database = openNotes();
  database.close();
  return database;
}

const moduleFailures: Failures = {
  open: () => sqlite.open({ file: nextFile(), readOnly: true }),
  has: async () => {
    const loaded = await loadSqliteWasm({ wasm, storage: "memory" });
    loaded.close();
    return loaded.has("closed.sqlite");
  },
  remove: () => {
    using database = openNotes();
    return sqlite.remove(database.file);
  },
  close: NO_FAILURE,
  [Symbol.dispose]: NO_FAILURE,
};

const databaseFailures: Failures = {
  renew: () => closedDatabase().renew(),
  releaseStatements: NO_FAILURE,
  inTransaction: () => closedDatabase().inTransaction(),
  exec: () => {
    using database = openNotes();
    database.exec("selec 1");
  },
  run: () => {
    using database = openNotes();
    database.run("selec 1");
  },
  export: () => closedDatabase().export(),
  import: () => {
    using source = openNotes();
    using database = custom.open({ file: nextFile() });
    database.import(source.export());
  },
  close: NO_FAILURE,
  [Symbol.dispose]: NO_FAILURE,
};

const sessionFailures: Failures = {
  prepareQuery: () => {
    using database = openNotes();
    database.db.insert(note).values({ id: 1, body: "again" }).run();
  },
  transaction: () => {
    using database = openNotes();
    database.db.transaction(() => {}, { behavior: "concurrent" });
  },
};

const transactionFailures: Failures = {
  transaction: () => {
    const database = openNotes();
    database.db.transaction((tx) => {
      tx.transaction(() => database.close());
    });
  },
};

const entryFailures: Failures = {
  loadSqliteWasm: () =>
    loadSqliteWasm({
      wasm,
      storage: "custom",
      install: () => {
        throw new Error("no VFS here");
      },
    }),
};

function methods(surface: object): (string | symbol)[] {
  return Reflect.ownKeys(surface).filter(
    (key) =>
      key !== "constructor" &&
      typeof Object.getOwnPropertyDescriptor(surface, key)?.value ===
        "function",
  );
}

const operations = Object.fromEntries(
  Object.entries(entry).filter(
    ([, value]) =>
      typeof value === "function" && !(value.prototype instanceof Error),
  ),
);

const surfaces: [string, (string | symbol)[], Failures][] = [
  ["the package entry", methods(operations), entryFailures],
  ["the module", methods(sqlite), moduleFailures],
  ["a database", methods(closedDatabase()), databaseFailures],
  [
    "the Drizzle session",
    methods(SqliteWasmSession.prototype),
    sessionFailures,
  ],
  [
    "a Drizzle transaction",
    methods(SqliteWasmTransaction.prototype),
    transactionFailures,
  ],
];

async function errorLeaving(fail: Failure): Promise<unknown> {
  let error: unknown = "the call ran without an error";
  try {
    await fail();
  } catch (caught) {
    error = caught;
  }
  while (error instanceof DrizzleQueryError) error = error.cause;
  return error;
}

describe("errors that leave the package", () => {
  it.each(surfaces)(
    "names a failure for each operation of %s",
    (_, operations, failures) => {
      expect(operations.map(String).toSorted()).toEqual(
        Reflect.ownKeys(failures).map(String).toSorted(),
      );
    },
  );

  it.each(
    surfaces.flatMap(([surface, , failures]) =>
      Reflect.ownKeys(failures).flatMap((key) => {
        const fail = failures[key];
        return typeof fail === "function"
          ? [[surface, String(key), fail] as const]
          : [];
      }),
    ),
  )("gives a typed error when %s fails in %s", async (_, __, fail) => {
    const error = await errorLeaving(fail);
    const typed =
      error instanceof SqliteError ||
      error instanceof StorageError ||
      error instanceof MissingTrampolineError;
    expect(typed ? "a typed error" : error).toBe("a typed error");
  });
});
