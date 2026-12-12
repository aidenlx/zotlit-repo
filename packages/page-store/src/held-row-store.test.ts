import type { RowStore } from "#index.ts";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

import type { SqliteWasm } from "@zotlit/drizzle-sqlite-wasm";
import { loadSqliteWasm } from "@zotlit/drizzle-sqlite-wasm";

import { heldRowStore, memoryRowStore, openPageStore } from "#index.ts";

const require = createRequire(import.meta.url);
const wasm = readFileSync(
  require.resolve("@sqlite.org/sqlite-wasm/sqlite3.wasm"),
);
const FILE = "library.sqlite";
const ROWS = 1000;

async function load(rows: RowStore) {
  return loadSqliteWasm({
    wasm,
    storage: "custom",
    install: openPageStore(rows).install,
  });
}

const fill = (from: number, to: number) =>
  `begin; with recursive n(i) as (select ${from} union all select i + 1 from n where i < ${to}) insert into notes (id, body) select i, hex(randomblob(150)) || i from n; commit`;

type Database = ReturnType<SqliteWasm["open"]>;

function notes(database: Database) {
  return {
    notes: database.db.get<{ n: number }>("select count(*) as n from notes")?.n,
    integrity: database.db.get<{ integrity_check: string }>(
      "pragma integrity_check",
    )?.integrity_check,
  };
}

function reopened(engine: SqliteWasm) {
  using database = engine.open({ file: FILE });
  return notes(database);
}

async function written(limitBytes: number) {
  const below = memoryRowStore();
  const held = heldRowStore(below, { limitBytes });
  using engine = await load(held);
  const writer = engine.open({ file: FILE });
  writer.exec(
    "pragma locking_mode = exclusive; pragma journal_mode = truncate; create table notes (id integer primary key, body text not null)",
  );
  for (let wave = 0; wave < 10; wave++)
    writer.exec(fill(wave * ROWS + 1, (wave + 1) * ROWS));
  writer.exec("delete from notes where id % 2 = 0");
  writer.exec("vacuum");
  expect(notes(writer)).toEqual({ notes: 5 * ROWS, integrity: "ok" });
  writer.close();
  held.flush();
  using after = await load(below);
  expect(reopened(after)).toEqual({ notes: 5 * ROWS, integrity: "ok" });
  return below.rows.written;
}

describe("the held row store", () => {
  it("keeps the held commits as they were when the write of the held commits fails, so the next flush writes no byte of the failed transaction", () => {
    const below = memoryRowStore();
    let refuse = false;
    const held = heldRowStore(
      {
        ...below,
        writeChunk: (file, chunk) => {
          if (refuse) throw new Error("the write fails");
          below.writeChunk(file, chunk);
        },
      },
      { limitBytes: 4 },
    );
    held.transaction(() => {
      held.writeChunk("file", { index: 1, data: Uint8Array.of(1, 1, 1) });
      held.writeFile("file", { size: 1 });
    });
    refuse = true;
    expect(() =>
      held.transaction(() => {
        held.writeChunk("file", { index: 2, data: Uint8Array.of(2, 2, 2) });
        held.writeFile("file", { size: 2 });
      }),
    ).toThrow("the write fails");

    expect(held.readChunks("file", 0, 10).map(({ index }) => index)).toEqual([
      1,
    ]);
    expect(held.readFile("file")).toEqual({ size: 1 });
    expect(held.heldBytes()).toBe(3);
    refuse = false;
    held.flush();
    expect(below.readChunks("file", 0, 10).map(({ index }) => index)).toEqual([
      1,
    ]);
    expect(below.readFile("file")).toEqual({ size: 1 });
  });

  it.each(["transaction", "writeChunk"] as const)(
    "keeps the held commits that reads see when %s of the store below fails in the flush, and writes them at the next flush",
    (refused) => {
      const below = memoryRowStore();
      let refuse = false;
      const held = heldRowStore(
        {
          ...below,
          transaction: (body) => {
            if (refuse && refused === "transaction")
              throw new Error("the flush fails");
            return below.transaction(body);
          },
          writeChunk: (file, chunk) => {
            if (refuse && refused === "writeChunk")
              throw new Error("the flush fails");
            below.writeChunk(file, chunk);
          },
        },
        { limitBytes: 1024 },
      );
      held.transaction(() => {
        held.writeChunk(FILE, { index: 0, data: Uint8Array.of(7) });
        held.writeFile(FILE, { size: 4096 });
      });
      refuse = true;
      expect(() => held.flush()).toThrow("the flush fails");
      refuse = false;

      expect(held.readFile(FILE)).toEqual({ size: 4096 });
      expect(held.readChunks(FILE, 0, 1)).toEqual([
        { index: 0, data: Uint8Array.of(7) },
      ]);
      held.flush();
      expect(below.readFile(FILE)).toEqual({ size: 4096 });
      expect(below.readChunks(FILE, 0, 1)).toEqual([
        { index: 0, data: Uint8Array.of(7) },
      ]);
    },
  );

  it("writes the files of the last commit, in fewer rows than a write for each commit", async () => {
    const each = await written(0);
    const held = await written(64 * 1024 * 1024);
    expect(held).toBeLessThan(each / 3);
  });

  it("leaves the store below at the last write, a commit, until the next write", async () => {
    const below = memoryRowStore();
    const held = heldRowStore(below, { limitBytes: 64 * 1024 * 1024 });
    using engine = await load(held);
    using writer = engine.open({ file: FILE });
    writer.exec(
      "pragma locking_mode = exclusive; pragma journal_mode = truncate; create table notes (id integer primary key, body text not null)",
    );
    writer.exec(fill(1, ROWS));
    held.flush();
    writer.exec(fill(ROWS + 1, 3 * ROWS));
    expect(held.heldBytes()).toBeGreaterThan(0);

    using stopped = await load(below);
    expect(reopened(stopped)).toEqual({ notes: ROWS, integrity: "ok" });
    expect(notes(writer)).toEqual({ notes: 3 * ROWS, integrity: "ok" });
  });

  it("drops the writes of a transaction that fails", () => {
    const below = memoryRowStore();
    const held = heldRowStore(below, { limitBytes: 1024 });
    held.writeChunk(FILE, { index: 0, data: new Uint8Array([1]) });
    expect(() =>
      held.transaction(() => {
        held.writeChunk(FILE, { index: 0, data: new Uint8Array([2]) });
        held.deleteFile(FILE);
        throw new Error("the commit fails");
      }),
    ).toThrow("the commit fails");
    expect(held.readChunks(FILE, 0, 1)).toEqual([
      { index: 0, data: new Uint8Array([1]) },
    ]);
    expect(below.rows.written).toBe(0);
  });

  it("writes a commit above the limit to the store below in its own transaction, with the held commits before it", () => {
    const below = memoryRowStore();
    const held = heldRowStore(below, { limitBytes: 1024 });
    held.writeChunk(FILE, { index: 0, data: new Uint8Array([1]) });
    held.transaction(() => {
      for (let index = 1; index <= 4; index++)
        held.writeChunk(FILE, { index, data: new Uint8Array(512).fill(index) });
      expect(held.readChunks(FILE, 0, 5).map(({ data }) => data[0])).toEqual([
        1, 1, 2, 3, 4,
      ]);
    });

    expect(held.heldBytes()).toBe(0);
    expect(below.readChunks(FILE, 0, 5).map(({ data }) => data[0])).toEqual([
      1, 1, 2, 3, 4,
    ]);
  });

  it("keeps the held commits when a commit above the limit fails", () => {
    const below = memoryRowStore();
    const held = heldRowStore(below, { limitBytes: 1024 });
    held.writeChunk(FILE, { index: 0, data: new Uint8Array([1]) });
    expect(() =>
      held.transaction(() => {
        for (let index = 0; index < 4; index++)
          held.writeChunk(FILE, { index, data: new Uint8Array(512) });
        throw new Error("the commit fails");
      }),
    ).toThrow("the commit fails");

    expect(below.readChunks(FILE, 0, 4)).toEqual([]);
    expect(held.heldBytes()).toBe(1);
    expect(held.readChunks(FILE, 0, 4)).toEqual([
      { index: 0, data: new Uint8Array([1]) },
    ]);
  });
});
