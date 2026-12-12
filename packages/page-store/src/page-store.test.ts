import type { PageStoreOptions, RowStore } from "#index.ts";
import { sql } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

import { describeDriverConformance } from "@zotlit/db-testing/conformance";
import type { SqliteWasm } from "@zotlit/drizzle-sqlite-wasm";
import { loadSqliteWasm } from "@zotlit/drizzle-sqlite-wasm";

import {
  memoryRowStore,
  openPageStore,
  PageStoreSettingsMismatch,
} from "#index.ts";
import { MemoryFile } from "#page-store.ts";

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

  it.each(["-journal", "-wal", "-shm"])(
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
          "the page store does not open /library.sqlite-wal: SQLite gives the names that end in -journal, -wal or -shm to the files of another database; choose another name for the database",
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
      let failAt: number | undefined;
      const rows: RowStore = {
        ...memory,
        [method]: (...args: never[]) => {
          if (failAt !== undefined && --failAt === 0) {
            failAt = undefined;
            throw new Error(`the test fails ${method}`);
          }
          return (memory[method] as (...args: never[]) => unknown)(...args);
        },
      };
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
      pages.setCacheBytes(0);
      pages.setCacheBytes(32 * 1024 * 1024);
      failAt = method === "readChunks" ? 2 : 1;
      expect(() =>
        database.exec(
          `begin; update notes set body = 'changed' where id = 1; update notes set body = 'changed' where id = ${ROWS}; commit`,
        ),
      ).toThrow();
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
