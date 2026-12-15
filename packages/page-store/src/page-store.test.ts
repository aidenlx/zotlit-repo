import type { PageStoreOptions, RowStore } from "#index.ts";
import { sql } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import { describeDriverConformance } from "@zotlit/db-testing/conformance";
import type { SqliteWasm } from "@zotlit/drizzle-sqlite-wasm";
import { loadSqliteWasm } from "@zotlit/drizzle-sqlite-wasm";

import {
  memoryRowStore,
  openPageStore,
  PageStoreSettingsMismatch,
} from "#index.ts";
import { MemoryFile } from "#memory-file.ts";

const require = createRequire(import.meta.url);
const wasm = readFileSync(
  require.resolve("@sqlite.org/sqlite-wasm/sqlite3.wasm"),
);

async function load(rows: RowStore, options?: PageStoreOptions) {
  const pages = openPageStore(rows, options);
  const engine = await loadSqliteWasm({
    wasm,
    storage: "custom",
    install: pages.install,
  });
  return { engine, pages };
}

async function loadWithDelete(rows: RowStore, options?: PageStoreOptions) {
  const pages = openPageStore(rows, options);
  let xDelete: ((path: string) => number) | undefined;
  const engine = await loadSqliteWasm({
    wasm,
    storage: "custom",
    install: (sqlite3) => {
      const name = pages.install(sqlite3);
      const vfs = new sqlite3.capi.sqlite3_vfs(
        sqlite3.capi.sqlite3_vfs_find(name),
      );
      const remove = sqlite3.wasm.functionEntry(
        Reflect.get(vfs, "$xDelete") as number,
      ) as (...args: number[]) => number;
      xDelete = (path) => {
        const pointer = sqlite3.wasm.allocCString(path, false);
        try {
          return remove(vfs.pointer, pointer, 0);
        } finally {
          sqlite3.wasm.dealloc(pointer);
        }
      };
      return name;
    },
  });
  return { engine, pages, remove: (path: string) => xDelete!(path) };
}

function random(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
    return ((value ^ (value >>> 14)) >>> 0) % below;
  };
}

const ROWS = 2000;
const fill = (from: number, to: number) =>
  `with recursive n(i) as (select ${from} union all select i + 1 from n where i < ${to}) insert into notes (id, body) select i, hex(randomblob(150)) || i from n`;

function noteCount(engine: SqliteWasm, file: string) {
  using database = engine.open({ file });
  return {
    notes: database.db.get<{ n: number }>("select count(*) as n from notes")?.n,
    integrity: database.db.get<{ integrity_check: string }>(
      "pragma integrity_check",
    )?.integrity_check,
  };
}

function inCommit(): boolean {
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = Infinity;
  try {
    return /\bChunkStore\.commit\b/u.test(new Error().stack ?? "");
  } finally {
    Error.stackTraceLimit = limit;
  }
}

function failingInCommit(
  memory: RowStore,
  method: "readChunks" | "readStaged" | "writeChunk" | "transaction",
  at = 1,
) {
  const failing = { armed: false };
  let calls = 0;
  const rows: RowStore = { ...memory };
  Object.assign(rows, {
    [method]: (...args: never[]) => {
      if (failing.armed && inCommit() && ++calls >= at) {
        failing.armed = false;
        throw new Error(`the test fails ${method}`);
      }
      return Reflect.apply(memory[method], memory, args) as unknown;
    },
  });
  return { rows, failing };
}

const conformance = await load(memoryRowStore());
let files = 0;
describeDriverConformance(
  "sqlite-wasm on the page store over the memory row store",
  {
    open: (setup) => {
      const database = conformance.engine.open({
        file: `conformance-${++files}.sqlite`,
      });
      database.exec(setup);
      return { db: database.db, [Symbol.dispose]: () => database.close() };
    },
    openReadOnly: (setup) => {
      const file = `conformance-${++files}.sqlite`;
      const writer = conformance.engine.open({ file });
      writer.exec(setup);
      writer.close();
      const reader = conformance.engine.open({ file, readOnly: true });
      return { db: reader.db, [Symbol.dispose]: () => reader.close() };
    },
    openShared: (setup) => {
      const file = `conformance-${++files}.sqlite`;
      const writer = conformance.engine.open({ file });
      writer.exec(setup);
      const reader = conformance.engine.open({ file });
      return [
        { db: writer.db, [Symbol.dispose]: () => writer.close() },
        { db: reader.db, [Symbol.dispose]: () => reader.close() },
      ];
    },
  },
);

describe("the page store", () => {
  it.each([
    ["delete", "normal"],
    ["truncate", "exclusive"],
    ["persist", "normal"],
    ["memory", "exclusive"],
  ])(
    "gives a new engine each commit and no open transaction, with journal_mode = %s and locking_mode = %s",
    async (journal, locking) => {
      const rows = memoryRowStore();
      const first = await load(rows);
      using _engine = first.engine;
      const writer = first.engine.open({ file: "library.sqlite" });
      writer.exec(
        `pragma locking_mode = ${locking}; pragma journal_mode = ${journal}; create table notes (id integer primary key, body text not null)`,
      );
      writer.exec(`begin; ${fill(1, ROWS)}; commit`);
      writer.exec(
        `begin; ${fill(ROWS + 1, 2 * ROWS)}; delete from notes where id % 3 = 0`,
      );

      using second = await loadSqliteWasm({
        wasm,
        storage: "custom",
        install: openPageStore(rows).install,
      });
      expect(noteCount(second, "library.sqlite")).toEqual({
        notes: ROWS,
        integrity: "ok",
      });
    },
  );

  it.each([
    ["pragma journal_mode = wal", "main"],
    ["pragma journal_mode = WAL", "main"],
    ["pragma journal_mode = 'wal'", "main"],
    ["pragma journal_mode = w", "main"],
    ["pragma journal_mode = wa", "main"],
    ["pragma journal_mode = 'WA'", "main"],
    ["pragma main.journal_mode(w)", "main"],
    ["pragma other.journal_mode = wa", "other"],
  ])(
    "refuses `%s` with locking_mode = exclusive, and keeps the journal mode and the commits after it",
    async (pragma, schema) => {
      const rows = memoryRowStore();
      const { engine } = await load(rows);
      using _engine = engine;
      using database = engine.open({ file: "library.sqlite" });
      database.exec(
        `pragma locking_mode = exclusive; attach '/other.sqlite' as other; pragma other.locking_mode = exclusive; create table ${schema}.notes (id integer primary key, body text not null)`,
      );
      expect(() => database.exec(pragma)).toThrow(
        "the page store does not hold a WAL file",
      );
      expect(database.db.get(`pragma ${schema}.journal_mode`)).toEqual({
        journal_mode: "delete",
      });
      database.exec(`begin; ${fill(1, ROWS)}; commit`);

      using second = await loadSqliteWasm({
        wasm,
        storage: "custom",
        install: openPageStore(rows).install,
      });
      expect(
        noteCount(
          second,
          schema === "main" ? "library.sqlite" : "other.sqlite",
        ),
      ).toEqual({ notes: ROWS, integrity: "ok" });
    },
  );

  it("refuses a commit that writes the WAL file format, and keeps the store as it was", async () => {
    const rows = memoryRowStore();
    const { engine } = await load(rows);
    using _engine = engine;
    using database = engine.open({ file: "library.sqlite" });
    database.exec(
      `create table notes (id integer primary key, body text not null); ${fill(1, ROWS)}`,
    );
    const page = database.db.get<{ data: Uint8Array }>(
      "select data from sqlite_dbpage where pgno = 1",
    )!.data;
    page.set([2, 2], 18);
    const written = rows.rows.written;
    let refusal: unknown;
    try {
      database.db.run(
        sql`update sqlite_dbpage set data = ${page} where pgno = 1`,
      );
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toHaveProperty("cause.code", "SQLITE_IOERR_WRITE");
    expect(rows.rows.written).toBe(written);

    using second = await loadSqliteWasm({
      wasm,
      storage: "custom",
      install: openPageStore(rows).install,
    });
    expect(noteCount(second, "library.sqlite")).toEqual({
      notes: ROWS,
      integrity: "ok",
    });
  });

  it.each(["-journal", "-wal", "-shm", "-spill"])(
    "refuses to open or attach a database whose name ends in %s, writes no row, and keeps the database beside it",
    async (suffix) => {
      const rows = memoryRowStore();
      const { engine } = await load(rows);
      using _engine = engine;
      const written = rows.rows.written;
      expect(() => engine.open({ file: `library.sqlite${suffix}` })).toThrow(
        "unable to open database",
      );
      expect(rows.rows.written).toBe(written);

      using database = engine.open({ file: "library.sqlite" });
      database.exec(
        "pragma locking_mode = exclusive; create table notes (id integer primary key, body text not null)",
      );
      const before = rows.rows.written;
      expect(() =>
        database.exec(`attach '/library.sqlite${suffix}' as side`),
      ).toThrow("unable to open database");
      expect(rows.rows.written).toBe(before);
      database.exec(`begin; ${fill(1, ROWS)}; commit`);

      using second = await loadSqliteWasm({
        wasm,
        storage: "custom",
        install: openPageStore(rows).install,
      });
      expect(noteCount(second, "library.sqlite")).toEqual({
        notes: ROWS,
        integrity: "ok",
      });
    },
  );

  it("gives the reason when it refuses a database name that SQLite derives", async () => {
    const pages = openPageStore(memoryRowStore());
    const errors: unknown[][] = [];
    using engine = await loadSqliteWasm({
      wasm,
      storage: "custom",
      install: (sqlite3) => {
        sqlite3.config.error = (...args: unknown[]) => {
          errors.push(args);
        };
        return pages.install(sqlite3);
      },
    });
    expect(() => engine.open({ file: "library.sqlite-wal" })).toThrow(
      "unable to open database",
    );
    expect(errors).toEqual([
      [
        "page store: xOpen failed",
        new Error(
          "the page store does not open /library.sqlite-wal: SQLite gives the names that end in -journal, -wal or -shm to the files of another database, and the page store gives the names that end in -spill to the bytes of a journal; choose another name for the database",
        ),
      ],
    ]);
  });

  it("writes one row for each chunk that a commit changes", async () => {
    const rows = memoryRowStore();
    const { engine, pages } = await load(rows);
    using _engine = engine;
    using database = engine.open({ file: "library.sqlite" });
    database.exec(
      `pragma locking_mode = exclusive; pragma journal_mode = truncate; create table notes (id integer primary key, body text not null); ${fill(1, ROWS)}`,
    );
    pages.takeCounters();
    database.exec("update notes set body = 'changed' where id = 1000");
    const { rowsWritten } = pages.takeCounters();
    expect(rowsWritten).toBeGreaterThan(0);
    expect(rowsWritten).toBeLessThanOrEqual(2);
  });

  it.each([
    ["a read of a chunk", "readChunks"],
    ["the transaction", "transaction"],
  ] as const)(
    "keeps no byte of a commit that fails at %s, so a new engine on the same page store reads the last commit",
    async (_point, method) => {
      const memory = memoryRowStore();
      const { rows, failing } = failingInCommit(
        memory,
        method,
        method === "readChunks" ? 2 : 1,
      );
      const failures: unknown[] = [];
      const { engine, pages } = await load(rows, {
        onFailedCommit: (error) => failures.push(error),
      });
      using _engine = engine;
      using database = engine.open({ file: "library.sqlite" });
      database.exec(
        `pragma locking_mode = exclusive; pragma journal_mode = truncate; create table notes (id integer primary key, body text not null); create index notes_body on notes (body); ${fill(1, ROWS)}`,
      );
      database.db.all("select * from notes order by body");
      database.exec(
        `begin; update notes set body = 'changed' where id = 1; update notes set body = 'changed' where id = ${ROWS}`,
      );
      pages.setCacheBytes(0);
      pages.setCacheBytes(32 * 1024 * 1024);
      failing.armed = true;
      expect(() => database.exec("commit")).toThrow();
      expect(failures).toEqual([new Error(`the test fails ${method}`)]);

      using second = await loadSqliteWasm({
        wasm,
        storage: "custom",
        install: pages.install,
      });
      using reader = second.open({ file: "library.sqlite", readOnly: true });
      expect(
        reader.db.all("select id from notes where body = 'changed'"),
      ).toEqual([]);
      expect(noteCount(second, "library.sqlite")).toEqual({
        notes: ROWS,
        integrity: "ok",
      });
    },
  );

  it("reads the chunks again from the row store after a lower cache limit drops them", async () => {
    const rows = memoryRowStore();
    const { engine, pages } = await load(rows);
    using _engine = engine;
    using database = engine.open({ file: "library.sqlite" });
    database.exec(
      `pragma locking_mode = exclusive; pragma journal_mode = truncate; pragma cache_size = -1; create table notes (id integer primary key, body text not null); ${fill(1, ROWS)}`,
    );
    const scan = () => {
      pages.takeCounters();
      database.db.get("select sum(length(body)) from notes");
      return pages.takeCounters().rowsRead;
    };
    expect(scan()).toBe(0);
    pages.setCacheBytes(0);
    expect(scan()).toBeGreaterThan(0);
    pages.setCacheBytes(32 * 1024 * 1024);
    scan();
    expect(scan()).toBe(0);
  });

  it("rolls back a transaction from its journal and keeps a temporary table that spills to its file", async () => {
    const { engine } = await load(memoryRowStore());
    using _engine = engine;
    using database = engine.open({ file: "library.sqlite" });
    database.exec(
      `pragma locking_mode = exclusive; pragma journal_mode = truncate; pragma cache_size = 2; pragma temp_store = file; pragma temp.cache_size = 2; create table notes (id integer primary key, body text not null); ${fill(1, ROWS)}`,
    );
    const sum = () =>
      database.db.get<{ total: string }>(
        "select sum(length(body)) || ':' || count(*) as total from notes",
      )?.total;
    const before = sum();
    for (let round = 0; round < 2; round++) {
      database.exec(
        `begin; update notes set body = body || 'changed'; delete from notes where id % 2 = 0; ${fill(2 * ROWS + 1, 3 * ROWS)}; rollback`,
      );
      expect(sum()).toBe(before);
    }
    database.exec(
      "create temp table kept as select id, body from notes; delete from temp.kept where id > 10; insert into temp.kept select id + 10 * 2000, body from notes",
    );
    expect(
      database.db.get<{ n: number }>("select count(*) as n from temp.kept")?.n,
    ).toBe(ROWS + 10);
    expect(
      database.db.get<{ integrity_check: string }>("pragma integrity_check")
        ?.integrity_check,
    ).toBe("ok");
  });

  it("refuses an open with another chunk size or codec level than the row store holds", () => {
    const rows = memoryRowStore();
    openPageStore(rows);
    expect(() => openPageStore(rows, { chunkSize: 32 * 1024 })).toThrow(
      PageStoreSettingsMismatch,
    );
    expect(() => openPageStore(rows, { level: 3 })).toThrow(
      PageStoreSettingsMismatch,
    );
    expect(() =>
      openPageStore(rows, { chunkSize: 16 * 1024, level: 1 }),
    ).not.toThrow();
  });

  it("keeps no staged row once a commit above the commit limit and below the spill limit ends, with no new open of the page store", async () => {
    const rows = memoryRowStore();
    const { engine } = await load(rows, {
      spillBytes: 64 * 1024 * 1024,
      commitBytes: 1024,
    });
    using _engine = engine;
    using database = engine.open({ file: "library.sqlite" });
    database.exec(
      `pragma journal_mode = truncate; create table notes (id integer primary key, body text not null); begin; ${fill(1, 3 * ROWS)}; commit`,
    );
    const staged = Array.from({ length: 2000 }, (_, segment) =>
      rows.readStaged("/library.sqlite", segment),
    ).filter((data) => data !== undefined);

    expect(staged).toHaveLength(0);
  });
});

describe("a memory file", () => {
  const pattern = (length: number) =>
    Uint8Array.from({ length }, (_, at) => (at % 251) + 1);
  const readAll = (file: MemoryFile, length: number) => {
    const bytes = new Uint8Array(length).fill(0xee);
    return { read: file.read(bytes, 0), bytes };
  };

  it("reads zeros in a part that no write reached and past its end", () => {
    const file = new MemoryFile();
    file.write(pattern(10), 5000);

    const expected = new Uint8Array(8192);
    expected.set(pattern(10), 5000);
    expect(readAll(file, 8192)).toEqual({ read: 5010, bytes: expected });
  });

  it("reads zeros past a truncate where a later write grows the file again", () => {
    const file = new MemoryFile();
    file.write(pattern(8192), 0);
    file.truncate(100);
    file.write(pattern(1), 8000);

    const expected = new Uint8Array(8001);
    expected.set(pattern(100));
    expected.set(pattern(1), 8000);
    expect(readAll(file, 8001)).toEqual({ read: 8001, bytes: expected });
  });
});

describe("a transaction above the spill limit", () => {
  const SPILL = 256 * 1024;
  const NOTES = 2000;
  const CHANGE =
    "update notes set body = 'changed ' || id || hex(zeroblob(150))";
  const setup = async (rows: RowStore, notes = NOTES) => {
    const loaded = await load(rows, { spillBytes: SPILL });
    const database = loaded.engine.open({ file: "library.sqlite" });
    database.exec(
      `pragma locking_mode = exclusive; pragma journal_mode = truncate; pragma cache_size = -256; create table notes (id integer primary key, body text not null); create index notes_body on notes (body); with recursive n(i) as (select 1 union all select i + 1 from n where i < ${notes}) insert into notes (id, body) select i, (i * 7919 % 100003) || hex(zeroblob(150)) from n`,
    );
    loaded.pages.takeCounters();
    return { ...loaded, database };
  };
  type Connection = ReturnType<SqliteWasm["open"]>;
  const bodiesOf = (database: Connection) =>
    database.db.all<{ id: number; body: string }>(
      "select id, body from notes order by id",
    );
  const bodies = (engine: SqliteWasm) => {
    using database = engine.open({ file: "library.sqlite", readOnly: true });
    return bodiesOf(database);
  };
  const reopen = (rows: RowStore) =>
    loadSqliteWasm({
      wasm,
      storage: "custom",
      install: openPageStore(rows, { spillBytes: SPILL }).install,
    });
  const stagedSegments = (rows: RowStore) =>
    Array.from({ length: 1000 }, (_, segment) =>
      rows.readStaged("/library.sqlite", segment),
    ).filter((data) => data !== undefined).length;

  it.each([NOTES, 4 * NOTES])(
    "holds at most the spill limit in memory for a commit that changes each page of %i notes",
    async (notes) => {
      const rows = memoryRowStore();
      const { engine, pages, database } = await setup(rows, notes);
      using _engine = engine;
      using _database = database;
      database.exec(`begin; ${CHANGE}; commit`);
      const { heldPeakBytes, dirtyPeakBytes } = pages.takeCounters();
      const changed = bodiesOf(database);

      expect(dirtyPeakBytes).toBeLessThanOrEqual(SPILL + 16 * 1024);
      expect(heldPeakBytes).toBeLessThanOrEqual(SPILL + 96 * 1024);
      using second = await reopen(rows);
      expect(bodies(second)).toEqual(changed);
      expect(noteCount(second, "library.sqlite")).toEqual({
        notes,
        integrity: "ok",
      });
      expect(stagedSegments(rows)).toBe(0);
    },
  );

  it("writes each row inside a transaction of the row store, and reads no chunk or page and encodes no chunk inside one, for a commit above the spill limit and the commit limit", async () => {
    const memory = memoryRowStore();
    const work = { writesOutside: 0, readsInside: 0, encodedInside: 0 };
    let depth = 0;
    let counters: (() => { rawBytesPut: number }) | undefined;
    const write =
      <A extends unknown[]>(method: (...args: A) => void) =>
      (...args: A) => {
        if (depth === 0) work.writesOutside++;
        method(...args);
      };
    const rows: RowStore = {
      ...memory,
      writeChunk: write((file, chunk) => memory.writeChunk(file, chunk)),
      writeStaged: write((file, staged) => memory.writeStaged(file, staged)),
      writeFile: write((file, facts) => memory.writeFile(file, facts)),
      deleteChunks: write((file, from) => memory.deleteChunks(file, from)),
      deleteStaged: write((file) => memory.deleteStaged(file)),
      deleteFile: write((file) => memory.deleteFile(file)),
      readChunks: (file, from, to) => {
        if (depth > 0) work.readsInside++;
        return memory.readChunks(file, from, to);
      },
      readStaged: (file, segment, range) => {
        if (depth > 0 && range !== undefined) work.readsInside++;
        return memory.readStaged(file, segment, range);
      },
      transaction: (body) => {
        if (depth++ === 0) counters?.();
        try {
          return memory.transaction(body);
        } finally {
          if (--depth === 0)
            work.encodedInside += counters?.().rawBytesPut ?? 0;
        }
      },
    };
    const { engine, pages } = await load(rows, {
      spillBytes: SPILL,
      commitBytes: SPILL / 4,
    });
    using _engine = engine;
    using database = engine.open({ file: "library.sqlite" });
    database.exec(
      `pragma locking_mode = exclusive; pragma journal_mode = truncate; pragma cache_size = -256; create table notes (id integer primary key, body text not null); create index notes_body on notes (body); with recursive n(i) as (select 1 union all select i + 1 from n where i < ${NOTES}) insert into notes (id, body) select i, (i * 7919 % 100003) || hex(zeroblob(150)) from n`,
    );
    counters = () => pages.takeCounters();
    database.exec(`begin; ${CHANGE}; commit`);
    const changed = bodiesOf(database);

    expect(work).toEqual({
      writesOutside: 0,
      readsInside: 0,
      encodedInside: 0,
    });
    using second = await reopen(memory);
    expect(bodies(second)).toEqual(changed);
    expect(stagedSegments(memory)).toBe(0);
  });

  it("keeps the last commit when the engine stops before the commit, and deletes the staged chunks at the next start", async () => {
    const rows = memoryRowStore();
    const { engine, database } = await setup(rows);
    using _engine = engine;
    using _database = database;
    const before = bodiesOf(database);
    database.exec(`begin; ${CHANGE}`);
    expect(stagedSegments(rows)).toBeGreaterThan(0);

    using second = await reopen(rows);
    expect(stagedSegments(rows)).toBe(0);
    expect(bodies(second)).toEqual(before);
    expect(noteCount(second, "library.sqlite")).toEqual({
      notes: NOTES,
      integrity: "ok",
    });
  });

  it.each([
    ["a rollback", `begin; ${CHANGE}; rollback`],
    [
      "a rollback to a savepoint",
      `begin; savepoint a; ${CHANGE}; rollback to a; release a; commit`,
    ],
    [
      "a rollback of a transaction that grows the file",
      `begin; insert into notes (id, body) select id + ${NOTES}, body from notes; ${CHANGE}; rollback`,
    ],
    [
      "a failed statement",
      `begin; update notes set body = case when id = ${NOTES} then null else 'changed ' || id || hex(zeroblob(150)) end; commit`,
    ],
  ])(
    "gives the pages of the last commit after %s",
    async (_name, statements) => {
      const rows = memoryRowStore();
      const { engine, database } = await setup(rows);
      using _engine = engine;
      using _database = database;
      const before = bodiesOf(database);
      try {
        database.exec(statements);
      } catch {
        database.exec("rollback");
      }
      expect(bodiesOf(database)).toEqual(before);
      database.exec("update notes set body = 'changed' where id = 7");
      const after = bodiesOf(database);

      using second = await reopen(rows);
      expect(bodies(second)).toEqual(after);
      expect(noteCount(second, "library.sqlite")).toEqual({
        notes: NOTES,
        integrity: "ok",
      });
    },
  );

  it.each([
    ["a read of a chunk", "readChunks"],
    ["a read of a staged segment", "readStaged"],
    ["a chunk write", "writeChunk"],
    ["the transaction", "transaction"],
  ] as const)(
    "keeps no byte of a spilled commit that fails at %s: a new engine on the same page store reads the last commit and commits a spilled transaction, and the next open reads it with no staged row",
    async (_point, method) => {
      const memory = memoryRowStore();
      const { rows, failing } = failingInCommit(memory, method);
      const failures: unknown[] = [];
      const first = await load(rows, {
        spillBytes: SPILL,
        onFailedCommit: (error) => failures.push(error),
      });
      using _first = first.engine;
      using database = first.engine.open({ file: "library.sqlite" });
      database.exec(
        `pragma locking_mode = exclusive; pragma journal_mode = truncate; pragma cache_size = -256; create table notes (id integer primary key, body text not null); create index notes_body on notes (body); with recursive n(i) as (select 1 union all select i + 1 from n where i < ${NOTES}) insert into notes (id, body) select i, (i * 7919 % 100003) || hex(zeroblob(150)) from n`,
      );
      const before = bodiesOf(database);
      database.exec(`begin; ${CHANGE} where id <= ${NOTES - 333}`);
      expect(stagedSegments(memory)).toBeGreaterThan(0);
      first.pages.setCacheBytes(0);
      first.pages.setCacheBytes(32 * 1024 * 1024);
      failing.armed = true;
      expect(() => database.exec("commit")).toThrow();
      expect(failures).toEqual([new Error(`the test fails ${method}`)]);

      using second = await loadSqliteWasm({
        wasm,
        storage: "custom",
        install: first.pages.install,
      });
      using writer = second.open({ file: "library.sqlite" });
      expect(bodiesOf(writer)).toEqual(before);
      writer.exec(
        "pragma cache_size = -256; begin; update notes set body = 'again ' || id || hex(zeroblob(150)); commit",
      );
      const after = bodiesOf(writer);
      expect(after[0]?.body.startsWith("again 1")).toBe(true);
      expect(stagedSegments(memory)).toBe(0);

      using third = await reopen(memory);
      expect(bodies(third)).toEqual(after);
      expect(noteCount(third, "library.sqlite")).toEqual({
        notes: NOTES,
        integrity: "ok",
      });
    },
  );

  it("writes a vacuum that shrinks the file above the spill limit", async () => {
    const rows = memoryRowStore();
    const { engine, database } = await setup(rows);
    using _engine = engine;
    using _database = database;
    database.exec(`delete from notes where id % 3 <> 0; ${CHANGE}; vacuum`);
    const after = bodiesOf(database);
    expect(after).toHaveLength(Math.floor(NOTES / 3));

    using second = await reopen(rows);
    expect(bodies(second)).toEqual(after);
    expect(noteCount(second, "library.sqlite")).toEqual({
      notes: Math.floor(NOTES / 3),
      integrity: "ok",
    });
    expect(stagedSegments(rows)).toBe(0);
  });

  it("keeps the last commit or the new one when the row store stops at any write of a spilled rollback and a spilled transaction of two statements", async () => {
    const WRITES = [
      "writeStaged",
      "deleteStaged",
      "writeChunk",
      "deleteChunks",
      "writeFile",
    ] as const;
    const stopping = (memory: RowStore) => {
      const state = { writes: 0, stopAt: Infinity };
      const rows: RowStore = { ...memory };
      for (const method of WRITES)
        Object.assign(rows, {
          [method]: (...args: never[]) => {
            if (++state.writes >= state.stopAt)
              throw new Error("the test stops the row store");
            return Reflect.apply(memory[method], memory, args) as unknown;
          },
        });
      return { rows, state };
    };
    const run = async (stopAt: number) => {
      const memory = memoryRowStore();
      const { rows, state } = stopping(memory);
      const { engine, database } = await setup(rows);
      using _engine = engine;
      using _database = database;
      database.exec("pragma temp_store = file");
      const before = bodiesOf(database);
      state.writes = 0;
      state.stopAt = stopAt;
      let stopped = false;
      try {
        database.exec(
          `begin; ${CHANGE}; rollback; begin; ${CHANGE}; update notes set body = 'again ' || id || hex(zeroblob(150)); commit`,
        );
      } catch {
        stopped = true;
      }
      return { memory, before, writes: state.writes, stopped };
    };

    const whole = await run(Infinity);
    using done = await reopen(whole.memory);
    const after = bodies(done);
    expect(whole.writes).toBeGreaterThan(20);

    const step = Math.ceil(whole.writes / 60);
    for (let stopAt = 1; stopAt <= whole.writes; stopAt += step) {
      const { memory, before, stopped } = await run(stopAt);
      expect(stopped).toBe(true);
      using second = await reopen(memory);
      expect([before, after]).toContainEqual(bodies(second));
      expect(noteCount(second, "library.sqlite")).toEqual({
        notes: NOTES,
        integrity: "ok",
      });
      expect(stagedSegments(memory)).toBe(0);
    }
  }, 120_000);

  it("keeps no staged row once no transaction is open, reads its last commit, and commits only its own changes, after any sequence of spilled commits, rollbacks, failed statements, failed staged writes and deletes", async () => {
    const memory = memoryRowStore();
    const failing = { stagedWritesLeft: Infinity };
    const rows: RowStore = {
      ...memory,
      writeStaged: (file, staged) => {
        if (--failing.stagedWritesLeft === 0)
          throw new Error("the test fails a staged write");
        memory.writeStaged(file, staged);
      },
    };
    const { engine, pages, remove } = await loadWithDelete(rows, {
      spillBytes: SPILL,
    });
    using _engine = engine;
    const change = (round: string) =>
      `update notes set body = '${round} ' || id || hex(zeroblob(150))`;
    const create = () => {
      const database = engine.open({ file: "library.sqlite" });
      database.exec(
        `pragma locking_mode = exclusive; pragma journal_mode = truncate; pragma temp_store = file; pragma cache_size = -256; create table notes (id integer primary key, body text not null); create index notes_body on notes (body); with recursive n(i) as (select 1 union all select i + 1 from n where i < ${NOTES}) insert into notes (id, body) select i, (i * 7919 % 100003) || hex(zeroblob(150)) from n`,
      );
      return database;
    };
    const attempt = (statements: string) => {
      try {
        database.exec(statements);
      } catch {
        try {
          database.exec("rollback");
        } catch {
          // SQLite rolled the transaction back itself.
        }
      }
    };
    let database = create();
    let last = bodiesOf(database);
    const steps = {
      commit: (round: string) => {
        database.exec(`begin; ${change(round)}; commit`);
        last = bodiesOf(database);
        expect(last[0]?.body.startsWith(`${round} `)).toBe(true);
      },
      rollback: (round: string) => {
        database.exec(`begin; ${change(round)}; rollback`);
      },
      "rollback to a savepoint": (round: string) => {
        database.exec(
          `begin; ${change(round)}; savepoint a; ${change(`inner ${round}`)}; rollback to a; release a; commit`,
        );
        last = bodiesOf(database);
        expect(last.at(-1)?.body.startsWith(`${round} `)).toBe(true);
      },
      "failed statement": (round: string) => {
        attempt(
          `begin; update notes set body = case when id = ${NOTES} then null else '${round} ' || id || hex(zeroblob(150)) end; commit`,
        );
      },
      "failed staged write": (round: string, draw: number) => {
        failing.stagedWritesLeft = 1 + draw;
        attempt(`begin; ${change(round)}; commit`);
        failing.stagedWritesLeft = Infinity;
      },
      "one-row commit": (round: string) => {
        pages.takeCounters();
        database.exec(`update notes set body = 'one ${round}' where id = 7`);
        expect(pages.takeCounters().rowsWritten).toBeLessThanOrEqual(4);
        last = bodiesOf(database);
      },
      delete: (round: string) => {
        database.exec(`begin; ${change(round)}`);
        database.db.get("select sum(length(body)) from notes");
        database.close();
        expect(remove("/library.sqlite")).toBe(0);
        expect(memory.stagedRows()).toBe(0);
        database = create();
        last = bodiesOf(database);
        expect(last[0]?.body).toBe(`7919${"00".repeat(150)}`);
      },
    };
    const names = Object.keys(steps) as (keyof typeof steps)[];
    const next = random(1219);
    try {
      for (let step = 0; step < 36; step++) {
        const name = names[next(names.length)]!;
        steps[name](`r${step}`, next(4));
        expect(bodiesOf(database)).toEqual(last);
        expect({ step, name, staged: memory.stagedRows() }).toEqual({
          step,
          name,
          staged: 0,
        });
      }
    } finally {
      database.close();
    }
    using second = await reopen(memory);
    expect(bodies(second)).toEqual(last);
    expect(noteCount(second, "library.sqlite")).toEqual({
      notes: NOTES,
      integrity: "ok",
    });
  }, 120_000);

  it("keeps no staged row and no change of a commit that fails in its first phase, before SQLite spills its cache", async () => {
    const memory = memoryRowStore();
    const failing = { stagedWritesLeft: Infinity };
    const rows: RowStore = {
      ...memory,
      writeStaged: (file, staged) => {
        if (--failing.stagedWritesLeft === 0)
          throw new Error("the test fails a staged write");
        memory.writeStaged(file, staged);
      },
    };
    const { engine, pages } = await load(rows, { spillBytes: SPILL });
    using _engine = engine;
    using database = engine.open({ file: "library.sqlite" });
    database.exec(
      `pragma locking_mode = exclusive; pragma journal_mode = truncate; pragma cache_size = -65536; create table notes (id integer primary key, body text not null); create index notes_body on notes (body); with recursive n(i) as (select 1 union all select i + 1 from n where i < ${NOTES}) insert into notes (id, body) select i, (i * 7919 % 100003) || hex(zeroblob(150)) from n`,
    );
    const before = bodiesOf(database);
    database.exec(`begin; ${CHANGE}`);
    expect(memory.stagedRows()).toBe(0);
    failing.stagedWritesLeft = 3;
    expect(() => database.exec("commit")).toThrow();
    failing.stagedWritesLeft = Infinity;
    try {
      database.exec("rollback");
    } catch {
      // SQLite rolled the transaction back itself.
    }

    expect(bodiesOf(database)).toEqual(before);
    expect(memory.stagedRows()).toBe(0);
    pages.takeCounters();
    database.exec("update notes set body = 'one' where id = 7");
    expect(pages.takeCounters().rowsWritten).toBeLessThanOrEqual(4);
  });

  it.each([
    {
      name: "a second statement that changes the pages of the first, with temp_store = file",
      statements: `pragma temp_store = file; begin; ${CHANGE}; update notes set body = 'again ' || id || hex(zeroblob(150)); commit`,
      prefix: "again ",
    },
    {
      name: "nested savepoints that change the same pages",
      statements: `pragma temp_store = file; begin; ${CHANGE}; savepoint a; update notes set body = 'a ' || id || hex(zeroblob(150)); savepoint b; update notes set body = 'b ' || id || hex(zeroblob(150)); rollback to a; release a; commit`,
      prefix: "changed ",
    },
    {
      name: "a transaction after a rollback in journal_mode = persist",
      statements: `pragma journal_mode = persist; begin; ${CHANGE}; rollback; begin; ${CHANGE}; commit`,
      prefix: "changed ",
    },
    {
      name: "a transaction after a rollback in journal_mode = delete with locking_mode = exclusive",
      statements: `pragma journal_mode = delete; begin; ${CHANGE}; rollback; begin; ${CHANGE}; commit`,
      prefix: "changed ",
    },
  ])(
    "holds at most the spill limit in memory for $name",
    async ({ statements, prefix }) => {
      const rows = memoryRowStore();
      const { engine, pages, database } = await setup(rows);
      using _engine = engine;
      using _database = database;
      pages.takeCounters();
      database.exec(statements);
      const { heldPeakBytes } = pages.takeCounters();
      const changed = bodiesOf(database);
      expect(changed.every(({ body }) => body.startsWith(prefix))).toBe(true);

      expect(heldPeakBytes).toBeLessThanOrEqual(SPILL + 96 * 1024);
      using second = await reopen(rows);
      expect(bodies(second)).toEqual(changed);
      expect(noteCount(second, "library.sqlite")).toEqual({
        notes: NOTES,
        integrity: "ok",
      });
      expect(rows.stagedRows()).toBe(0);
    },
  );

  it("commits the pages of each file when spilled transactions of two connections on two files interleave", async () => {
    const rows = memoryRowStore();
    const { engine } = await load(rows, { spillBytes: SPILL });
    using _engine = engine;
    using first = engine.open({ file: "first.sqlite" });
    using second = engine.open({ file: "second.sqlite" });
    for (const database of [first, second])
      database.exec(
        `pragma locking_mode = exclusive; pragma journal_mode = truncate; pragma cache_size = -256; create table notes (id integer primary key, body text not null); with recursive n(i) as (select 1 union all select i + 1 from n where i < ${NOTES}) insert into notes (id, body) select i, (i * 7919 % 100003) || hex(zeroblob(150)) from n`,
      );
    first.exec(`begin; ${CHANGE}`);
    expect(rows.stagedRows()).toBeGreaterThan(0);
    second.exec(`begin; ${CHANGE}; commit`);
    first.exec(
      "update notes set body = 'again ' || id || hex(zeroblob(150)) where id % 2 = 0; commit",
    );

    using reopened = await reopen(rows);
    const expected = {
      "first.sqlite":
        "iif(id % 2 = 0, 'again ', 'changed ') || id || hex(zeroblob(150))",
      "second.sqlite": "'changed ' || id || hex(zeroblob(150))",
    };
    for (const [file, body] of Object.entries(expected)) {
      using database = reopened.open({ file, readOnly: true });
      expect({
        file,
        notes: database.db.get(
          `select count(*) as n from notes where body = ${body}`,
        ),
        integrity: database.db.get("pragma integrity_check"),
      }).toEqual({
        file,
        notes: { n: NOTES },
        integrity: { integrity_check: "ok" },
      });
    }
    expect(rows.stagedRows()).toBe(0);
  });

  it("deletes the staged rows of a file and of its journals, at the delete of a file whose transaction did not end because the row store refused its commit", async () => {
    const memory = memoryRowStore();
    let refuse = false;
    const rows: RowStore = {
      ...memory,
      transaction: (body) => {
        if (refuse) throw new Error("the test refuses the transaction");
        return memory.transaction(body);
      },
    };
    const { engine, remove } = await loadWithDelete(rows, {
      spillBytes: SPILL,
    });
    using _engine = engine;
    const database = engine.open({ file: "library.sqlite" });
    database.exec(
      `pragma locking_mode = exclusive; pragma journal_mode = truncate; pragma cache_size = -256; create table notes (id integer primary key, body text not null); with recursive n(i) as (select 1 union all select i + 1 from n where i < ${NOTES}) insert into notes (id, body) select i, (i * 7919 % 100003) || hex(zeroblob(150)) from n`,
    );
    database.exec(
      `pragma temp_store = file; begin; ${CHANGE}; update notes set body = 'again ' || id || hex(zeroblob(150))`,
    );
    refuse = true;
    expect(() => database.exec("commit")).toThrow();
    database.close();
    refuse = false;
    expect(memory.stagedRows()).toBeGreaterThan(0);

    expect(remove("/library.sqlite")).toBe(0);
    expect(memory.stagedRows()).toBe(0);
  });

  it("holds at most the spill limit in memory for a commit of a database with pages of 1 KiB", async () => {
    const rows = memoryRowStore();
    const { engine, pages } = await load(rows, { spillBytes: SPILL });
    using _engine = engine;
    using database = engine.open({ file: "library.sqlite" });
    database.exec(
      `pragma page_size = 1024; pragma locking_mode = exclusive; pragma journal_mode = truncate; pragma cache_size = -256; create table notes (id integer primary key, body text not null); with recursive n(i) as (select 1 union all select i + 1 from n where i < ${NOTES}) insert into notes (id, body) select i, (i * 7919 % 100003) || hex(zeroblob(150)) from n`,
    );
    pages.takeCounters();
    database.exec(`begin; ${CHANGE}; commit`);
    const { heldPeakBytes } = pages.takeCounters();
    const changed = bodiesOf(database);

    expect(heldPeakBytes).toBeLessThanOrEqual(SPILL + 96 * 1024);
    using second = await reopen(rows);
    expect(bodies(second)).toEqual(changed);
    expect(noteCount(second, "library.sqlite")).toEqual({
      notes: NOTES,
      integrity: "ok",
    });
  });

  it("holds at most the spill limit in memory for nested savepoints while a second database is open in the same page store, and holds no byte after the commit", async () => {
    const rows = memoryRowStore();
    const { engine, pages } = await load(rows, { spillBytes: SPILL });
    using _engine = engine;
    using other = engine.open({ file: "other.sqlite" });
    other.exec(
      "pragma locking_mode = exclusive; pragma journal_mode = truncate; create table notes (id integer primary key, body text not null)",
    );
    using database = engine.open({ file: "library.sqlite" });
    database.exec(
      `pragma locking_mode = exclusive; pragma journal_mode = truncate; pragma temp_store = file; pragma cache_size = -256; create table notes (id integer primary key, body text not null); create index notes_body on notes (body); with recursive n(i) as (select 1 union all select i + 1 from n where i < ${NOTES}) insert into notes (id, body) select i, (i * 7919 % 100003) || hex(zeroblob(150)) from n`,
    );
    pages.takeCounters();
    database.exec(
      `begin; ${CHANGE}; savepoint a; update notes set body = 'a ' || id || hex(zeroblob(150)); savepoint b; update notes set body = 'b ' || id || hex(zeroblob(150)); rollback to a; release a; commit`,
    );
    const { heldPeakBytes } = pages.takeCounters();
    const held = pages.takeCounters().heldPeakBytes;
    const changed = bodiesOf(database);

    expect(held).toBe(0);
    expect(heldPeakBytes).toBeLessThanOrEqual(SPILL + 96 * 1024);
    expect(changed.every(({ body }) => body.startsWith("changed "))).toBe(true);
    using second = await reopen(rows);
    expect(bodies(second)).toEqual(changed);
    expect(rows.stagedRows()).toBe(0);
  });

  it("answers an error for a commit only when the commit is not durable, when the row store fails at any write of a commit with a statement journal", async () => {
    const WRITES = [
      "writeStaged",
      "deleteStaged",
      "writeChunk",
      "deleteChunks",
      "writeFile",
      "transaction",
    ] as const;
    const failing = (memory: RowStore) => {
      const state = { writes: 0, failAt: Infinity };
      const rows: RowStore = { ...memory };
      for (const method of WRITES)
        Object.assign(rows, {
          [method]: (...args: never[]) => {
            if (++state.writes === state.failAt)
              throw new Error(`the test fails ${method}`);
            return Reflect.apply(memory[method], memory, args) as unknown;
          },
        });
      return { rows, state };
    };
    const run = async (failAt: number) => {
      const memory = memoryRowStore();
      const { rows, state } = failing(memory);
      const { engine, database } = await setup(rows);
      using _engine = engine;
      using _database = database;
      database.exec("pragma temp_store = file; pragma cache_size = 5");
      const before = bodiesOf(database);
      database.exec(
        `begin; ${CHANGE}; savepoint a; update notes set body = 'again ' || id || hex(zeroblob(150)); release a`,
      );
      state.writes = 0;
      state.failAt = failAt;
      let answer = "ok";
      try {
        database.exec("commit");
      } catch {
        answer = "error";
      }
      const writes = state.writes;
      state.failAt = Infinity;
      database.exec("update notes set body = 'one' where id = 7");
      const staged = memory.stagedRows();
      using second = await reopen(memory);
      const read = bodies(second);
      return {
        writes,
        answer,
        staged,
        read: read.find(({ id }) => id === 8)?.body.split(" ")[0],
        before: before.find(({ id }) => id === 8)?.body.split(" ")[0],
        integrity: noteCount(second, "library.sqlite").integrity,
      };
    };

    const whole = await run(Infinity);
    expect(whole).toMatchObject({ answer: "ok", read: "again", staged: 0 });
    for (let failAt = 1; failAt <= whole.writes; failAt++) {
      const { answer, staged, read, before, integrity } = await run(failAt);
      expect({ failAt, answer, read, staged, integrity }).toEqual({
        failAt,
        answer,
        read: answer === "ok" ? "again" : before,
        staged: 0,
        integrity: "ok",
      });
    }
  }, 120_000);
});

describe("the end of a transaction", () => {
  const CHANGE_ALL = (round: number) =>
    `update t set v = v + ${round}, b = char(65 + ${round} % 26) || substr(b, 2)`;
  const CONFLICT = (clause: string) =>
    `update or ${clause} t set u = case when i = 50 then (select u from t where i = 100) else u + 1000 end`;
  const STEPS: Record<string, (round: number) => string> = {
    commit: (round) => `begin; ${CHANGE_ALL(round)}; commit`,
    rollback: (round) => `begin; ${CHANGE_ALL(round)}; rollback`,
    "a statement with no transaction": (round) => CHANGE_ALL(round),
    "a rollback to a savepoint, then a commit": (round) =>
      `begin; update t set v = v + 1 where i % 3 = 0; savepoint a; ${CHANGE_ALL(round)}; rollback to a; release a; commit`,
    "a rollback to a savepoint, then a rollback": (round) =>
      `begin; update t set v = v + 1 where i % 3 = 0; savepoint a; ${CHANGE_ALL(round)}; rollback to a; rollback`,
    "a rollback to the savepoint that began the transaction, then a release": (
      round,
    ) =>
      `savepoint a; ${CHANGE_ALL(round)}; rollback to a; update t set v = v + ${round} where i % 3 = 0; release a`,
    "a transaction that grows the file, then a rollback": () =>
      "begin; insert into t select i + 1000, v, u + 1000000, b from t where i <= 100; rollback",
    "a transaction that grows the file, then a commit and a delete": () =>
      "begin; insert into t select i + 1000, v, u + 1000000, b from t where i <= 100; commit; delete from t where i > 1000",
    ...Object.fromEntries(
      ["abort", "fail", "rollback", "ignore", "replace"].map((clause) => [
        `a statement that fails with or ${clause}, then a commit`,
        (round: number) =>
          `begin; ${CHANGE_ALL(round)}; ${CONFLICT(clause)}; commit`,
      ]),
    ),
    "a statement that fails with no transaction": () => CONFLICT("abort"),
  };
  const configurations = ["delete", "truncate", "persist"].flatMap((journal) =>
    ["normal", "exclusive"].flatMap((locking) =>
      ["normal", "off"].flatMap((synchronous) =>
        [-4096, 5].map((cache) => ({ journal, locking, synchronous, cache })),
      ),
    ),
  );

  it("keeps no staged row and no held byte once each transaction ends in any way, and reads what plain SQLite reads, in each journal mode, locking mode and cache size", async () => {
    const CREATE =
      "create table t (i integer primary key, v integer not null, u integer unique, b text not null); with recursive n(i) as (select 1 union all select i + 1 from n where i < 100) insert into t select i, 10, i, substr(replace(hex(zeroblob(1500)), '0', char(65 + i % 26)), 1, 3000) from n";
    const READ = "select i, v, u, b from t order by i";
    const names = Object.keys(STEPS);
    for (const configuration of configurations) {
      const { journal, locking, synchronous, cache } = configuration;
      const memory = memoryRowStore();
      const { engine, pages } = await load(memory, {
        spillBytes: 16 * 1024,
        cacheBytes: 64 * 1024,
      });
      using _engine = engine;
      using database = engine.open({ file: "library.sqlite" });
      database.exec(
        `pragma locking_mode = ${locking}; pragma journal_mode = ${journal}; pragma synchronous = ${synchronous}; pragma temp_store = file; pragma cache_size = ${cache}; ${CREATE}`,
      );
      const plain = new DatabaseSync(":memory:");
      plain.exec(CREATE);
      const run = (statements: string, exec: (text: string) => void) => {
        try {
          exec(statements);
          return "ok";
        } catch {
          return "failed";
        }
      };
      const next = random(1219);
      for (let round = 1; round <= 16; round++) {
        const name = names[next(names.length)]!;
        const statements = STEPS[name]!(round);
        const outcome = run(statements, (text) => database.exec(text));
        const expected = run(statements, (text) => plain.exec(text));
        if (plain.isTransaction) {
          database.exec("rollback");
          plain.exec("rollback");
        }
        pages.takeCounters();
        expect({
          configuration,
          name,
          outcome,
          staged: memory.stagedRows(),
          held: pages.takeCounters().heldPeakBytes,
        }).toEqual({
          configuration,
          name,
          outcome: expected,
          staged: 0,
          held: 0,
        });
        expect(database.db.all(READ)).toEqual(
          plain
            .prepare(READ)
            .all()
            .map((row) => ({ ...row })),
        );
      }
      using second = await loadSqliteWasm({
        wasm,
        storage: "custom",
        install: openPageStore(memory).install,
      });
      using reader = second.open({ file: "library.sqlite", readOnly: true });
      expect(reader.db.all(READ)).toEqual(
        plain
          .prepare(READ)
          .all()
          .map((row) => ({ ...row })),
      );
      expect(reader.db.get("pragma integrity_check")).toEqual({
        integrity_check: "ok",
      });
      plain.close();
    }
  }, 300_000);

  it("keeps each file of a commit on two files at its last commit or the new one when the row store stops at any of its transactions, with a persist journal longer than the transaction", async () => {
    const FILL = (table: string, rows: number) =>
      `with recursive n(i) as (select 1 union all select i + 1 from n where i < ${rows}) insert into ${table} (i, v) select i, printf('%0400d', i) from n`;
    const STATES = {
      "a.sqlite": {
        rows: 2000,
        before: "printf('%0400d', i) || 'big'",
        after: "printf('%0400d', i) || 'big' || iif(i < 400, 'x', '')",
      },
      "b.sqlite": {
        rows: 1000,
        before: "printf('%0400d', i)",
        after: "printf('%0400d', i) || 'y'",
      },
    };
    const run = async (stopAt: number) => {
      const memory = memoryRowStore();
      const state = { transactions: 0, stopAt: Infinity };
      const rows: RowStore = { ...memory };
      for (const method of [
        "writeStaged",
        "deleteStaged",
        "writeChunk",
        "deleteChunks",
        "writeFile",
        "transaction",
      ] as const)
        Object.assign(rows, {
          [method]: (...args: never[]) => {
            if (method === "transaction") state.transactions++;
            if (state.transactions >= state.stopAt)
              throw new Error("the test stops the row store");
            return Reflect.apply(memory[method], memory, args) as unknown;
          },
        });
      const { engine } = await load(rows, { spillBytes: 64 * 1024 });
      using _engine = engine;
      const database = engine.open({ file: "a.sqlite" });
      database.exec(
        `pragma journal_mode = persist; pragma cache_size = 20; create table t (i integer primary key, v text); ${FILL("t", 2000)}; attach '/b.sqlite' as b; pragma b.journal_mode = persist; pragma b.cache_size = 20; create table b.t (i integer primary key, v text); ${FILL("b.t", 1000)}; update t set v = v || 'big'`,
      );
      const attempt = (run: () => void) => {
        try {
          run();
          return "ok";
        } catch {
          return "stopped";
        }
      };
      state.transactions = 0;
      state.stopAt = stopAt;
      attempt(() =>
        database.exec(
          "begin; update t set v = v || 'x' where i < 400; update b.t set v = v || 'y'; commit",
        ),
      );
      attempt(() => database.close());
      const transactions = state.transactions;
      using reopened = await loadSqliteWasm({
        wasm,
        storage: "custom",
        install: openPageStore(memory).install,
      });
      const files = Object.entries(STATES).map(([file, expected]) => {
        using reader = reopened.open({ file, readOnly: true });
        const count = (v: string) =>
          reader.db.get<{ n: number }>(
            `select count(*) as n from t where v = ${v}`,
          )?.n;
        return {
          file,
          state:
            count(expected.after) === expected.rows
              ? "after"
              : count(expected.before) === expected.rows
                ? "before"
                : "mixed",
          integrity: reader.db.get("pragma integrity_check"),
        };
      });
      return { transactions, files };
    };

    const whole = await run(Infinity);
    expect(whole.files.map(({ state }) => state)).toEqual(["after", "after"]);
    for (let stopAt = 1; stopAt <= whole.transactions; stopAt++) {
      const { files } = await run(stopAt);
      for (const { file, state, integrity } of files)
        expect({ stopAt, file, state, integrity }).toEqual({
          stopAt,
          file,
          state: state === "mixed" ? "before or after" : state,
          integrity: { integrity_check: "ok" },
        });
    }
  }, 120_000);
});
