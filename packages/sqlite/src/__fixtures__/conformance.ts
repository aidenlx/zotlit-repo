import { describe, expect, it } from "vitest";

import type { SqliteDatabase } from "#database.ts";

import { query, sql } from "#index.ts";

export interface ConformanceConnection extends Disposable {
  readonly db: SqliteDatabase;
}

export interface ConformanceDriver {
  open(setup: string): ConformanceConnection;
  openReadOnly(setup: string): ConformanceConnection;
  openShared?(setup: string): [ConformanceConnection, ConformanceConnection];
}

const SETUP = `
  create table probe (id integer primary key, label text, score real);
  insert into probe (id, label, score) values
    (1, 'Écrits', 0.5),
    (2, '論文 📚', null),
    (9007199254740991, null, -2.25);
`;

function innermost(error: unknown): unknown {
  let current = error;
  while (current instanceof Error && current.cause instanceof Error) {
    current = current.cause;
  }
  return current;
}

function thrownBy(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("the statement ran without an error");
}

export function describeDriverConformance(
  name: string,
  driver: ConformanceDriver,
): void {
  describe(`driver conformance: ${name}`, () => {
    it("reads integers, reals, text and null as JavaScript numbers, strings and null", () => {
      using connection = driver.open(SETUP);
      const rows = connection.db.all<Record<string, unknown>>(
        sql`select id, label, score from probe order by id`,
      );
      expect(rows).toEqual([
        { id: 1, label: "Écrits", score: 0.5 },
        { id: 2, label: "論文 📚", score: null },
        { id: Number.MAX_SAFE_INTEGER, label: null, score: -2.25 },
      ]);
      expect(rows.map((row) => typeof row.id)).toEqual([
        "number",
        "number",
        "number",
      ]);
    });

    it("reads an integer outside the safe range as a bigint, and one inside it as a number", () => {
      using connection = driver.open(SETUP);
      const row = connection.db.get(
        sql`select 9007199254740993 as above, -9007199254740993 as below, ${9223372036854775807n} as bound, 9007199254740991 as safe`,
      );
      expect(row).toEqual({
        above: 9007199254740993n,
        below: -9007199254740993n,
        bound: 9223372036854775807n,
        safe: Number.MAX_SAFE_INTEGER,
      });
    });

    it("reads and binds a blob as bytes", () => {
      using connection = driver.open(SETUP);
      const row = connection.db.get<{ data: Uint8Array; kind: string }>(
        sql`select ${new Uint8Array([0, 1, 255])} as data, typeof(${new Uint8Array([1])}) as kind`,
      );
      expect([...row!.data]).toEqual([0, 1, 255]);
      expect(row!.kind).toEqual("blob");
    });

    it("reads a text that holds U+0000 whole, as the text of an annotation from pdf.js can", () => {
      using connection = driver.open(SETUP);
      connection.db.run(
        sql`update probe set label = 'Écrits' || char(0) || ' 論文' where id = 1`,
      );
      const row = connection.db.get<Record<string, unknown>>(
        sql`select label, length(cast(label as blob)) as bytes from probe where id = 1`,
      );
      expect(row).toEqual({ label: "Écrits\u0000 論文", bytes: 15 });
    });

    it("reads a text that starts with U+FEFF whole", () => {
      using connection = driver.open(SETUP);
      connection.db.run(
        sql`update probe set label = char(65279) || 'Écrits' where id = 1`,
      );
      const row = connection.db.get<Record<string, unknown>>(
        sql`select label, length(cast(label as blob)) as bytes from probe where id = 1`,
      );
      expect(row).toEqual({ label: "\uFEFFÉcrits", bytes: 10 });
    });

    it("binds number, string and null parameters", () => {
      using connection = driver.open(SETUP);
      const row = connection.db.get<Record<string, unknown>>(
        sql`select ${7} as n, ${"Zotero"} as s, ${null} as z, ${1.5} as r`,
      );
      expect(row).toEqual({ n: 7, s: "Zotero", z: null, r: 1.5 });
    });

    it("runs a statement after a write of a rowid above 2^53, as the tombstone of a contentless FTS5 table has one", () => {
      using connection = driver.open(SETUP);
      connection.db.run(sql`create table tall (id integer primary key)`);
      connection.db.run(sql`insert into tall (id) values (9007336693694464)`);
      connection.db.run(sql`delete from probe where id = 2`);
      expect(connection.db.all(sql`select id from probe order by id`)).toEqual([
        { id: 1 },
        { id: Number.MAX_SAFE_INTEGER },
      ]);
    });

    it("runs one prepared statement again with new parameters", () => {
      using connection = driver.open(SETUP);
      const byID = query<{ id: number }, { id: number; label: string }>(
        "select id, label from probe where id = ?",
        ["id"],
      );
      const read = (id: number) => connection.db.all(byID({ id }));
      expect(read(1)).toEqual([{ id: 1, label: "Écrits" }]);
      expect(read(2)).toEqual([{ id: 2, label: "論文 📚" }]);
      expect(read(3)).toEqual([]);
      expect(read(1)).toEqual([{ id: 1, label: "Écrits" }]);
    });

    it("expands a JSON array parameter with json_each, as a keyed read binds its keys", () => {
      using connection = driver.open(SETUP);
      expect(
        connection.db.all(
          sql`select id from probe where id in (select value from json_each(${JSON.stringify([2, 1, 5])})) order by id`,
        ),
      ).toEqual([{ id: 1 }, { id: 2 }]);
    });

    it("commits a transaction, and rolls back a nested one that throws to its savepoint", () => {
      using connection = driver.open(SETUP);
      const { db } = connection;
      const failure = new Error("stop");
      db.transaction((tx) => {
        tx.run(sql`update probe set label = 'outer' where id = 1`);
        expect(
          thrownBy(() =>
            tx.transaction((inner) => {
              inner.run(sql`update probe set label = 'inner' where id = 1`);
              throw failure;
            }),
          ),
        ).toEqual(failure);
      });
      expect(db.get(sql`select label from probe where id = 1`)).toEqual({
        label: "outer",
      });
    });

    it("rolls back a transaction that throws, and opens the next one", () => {
      using connection = driver.open(SETUP);
      const { db } = connection;
      const failure = new Error("stop");
      expect(
        thrownBy(() =>
          db.transaction((tx) => {
            tx.run(sql`delete from probe`);
            throw failure;
          }),
        ),
      ).toEqual(failure);
      db.transaction((tx) => tx.run(sql`delete from probe where id = 2`));
      expect(db.all(sql`select id from probe order by id`)).toEqual([
        { id: 1 },
        { id: Number.MAX_SAFE_INTEGER },
      ]);
    });

    it("builds nested rows with json_object and json_group_array, as a relational query does", () => {
      using connection = driver.open(SETUP);
      const row = connection.db.get<{ rows: string }>(
        sql`select json_group_array(json_object('id', id, 'label', label)) as rows from (select id, label from probe where id < 3 order by id)`,
      );
      expect(row).toBeDefined();
      expect(JSON.parse(row!.rows)).toEqual([
        { id: 1, label: "Écrits" },
        { id: 2, label: "論文 📚" },
      ]);
    });

    it("lists the columns of each table through pragma_table_info, as the layout read does", () => {
      using connection = driver.open(SETUP);
      const rows = connection.db.all<{ tableName: string; columnName: string }>(
        sql`select m.name as tableName, c.name as columnName from sqlite_schema as m join pragma_table_info(m.name) as c where m.type in ('table', 'view') order by m.name, c.cid`,
      );
      expect(rows).toEqual([
        { tableName: "probe", columnName: "id" },
        { tableName: "probe", columnName: "label" },
        { tableName: "probe", columnName: "score" },
      ]);
    });

    it("throws a failed statement in the same call, with the SQLite message as the innermost cause", () => {
      using connection = driver.open(SETUP);
      const error = innermost(
        thrownBy(() => connection.db.all(sql`select * from missing`)),
      );
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toContain("no such table: missing");
    });

    it("refuses a write on a read-only database with the SQLite message as the innermost cause", () => {
      using connection = driver.openReadOnly(SETUP);
      expect(connection.db.all(sql`select id from probe`)).toHaveLength(3);
      const error = innermost(
        thrownBy(() => connection.db.run(sql`delete from probe`)),
      );
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toContain(
        "attempt to write a readonly database",
      );
    });

    it.skipIf(!driver.openShared)(
      "fails a read while another connection holds an exclusive lock, with the SQLite message as the innermost cause",
      () => {
        const [writer, reader] = driver.openShared!(SETUP);
        using _writer = writer;
        using _reader = reader;
        writer.db.run(sql`begin exclusive`);
        const error = innermost(
          thrownBy(() => reader.db.all(sql`select id from probe`)),
        );
        writer.db.run(sql`rollback`);
        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toContain("database is locked");
        expect(reader.db.all(sql`select id from probe`)).toHaveLength(3);
      },
    );
  });
}
