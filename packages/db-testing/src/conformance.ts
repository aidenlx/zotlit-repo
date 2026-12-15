import type { AnyRelations } from "drizzle-orm";
import { eq, sql } from "drizzle-orm";
import type { SQLiteAsyncDatabase } from "drizzle-orm/sqlite-core";
import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { describe, expect, it } from "vitest";

export type ConformanceClient = Pick<
  SQLiteAsyncDatabase<"sync", unknown, AnyRelations>,
  "all" | "get" | "run" | "select"
>;

export interface ConformanceConnection extends Disposable {
  readonly db: ConformanceClient;
}

export interface ConformanceDriver {
  open(setup: string): ConformanceConnection;
  openReadOnly(setup: string): ConformanceConnection;
  openShared?(setup: string): [ConformanceConnection, ConformanceConnection];
}

const probe = sqliteTable("probe", {
  id: integer().primaryKey(),
  label: text(),
  score: real(),
});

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

    it("reads an integer of a query with a mapper as a bigint until a number mapper converts it, as the integer rule of the readers expects", () => {
      using connection = driver.open(SETUP);
      const row = connection.db
        .select({
          id: probe.id,
          unmapped: sql<number>`${probe.id}`,
          mapped: sql`${probe.id}`.mapWith(Number),
          score: probe.score,
        })
        .from(probe)
        .where(eq(probe.id, 1))
        .get();
      expect(row).toEqual({ id: 1, unmapped: 1n, mapped: 1, score: 0.5 });
    });

    it("reads a text that holds U+0000 whole, as the text of an annotation from pdf.js can", () => {
      using connection = driver.open(SETUP);
      connection.db.run(
        sql`update probe set label = 'Écrits' || char(0) || ' 論文' where id = 1`,
      );
      const row = connection.db.get<Record<string, unknown>>(
        sql`select label, length(cast(label as blob)) as bytes from probe where id = 1`,
      );
      const read = connection.db
        .select({ label: probe.label })
        .from(probe)
        .where(eq(probe.id, 1))
        .get();
      expect({ row, read }).toEqual({
        row: { label: "Écrits\u0000 論文", bytes: 15 },
        read: { label: "Écrits\u0000 論文" },
      });
    });

    it("reads a text that starts with U+FEFF whole", () => {
      using connection = driver.open(SETUP);
      connection.db.run(
        sql`update probe set label = char(65279) || 'Écrits' where id = 1`,
      );
      const row = connection.db.get<Record<string, unknown>>(
        sql`select label, length(cast(label as blob)) as bytes from probe where id = 1`,
      );
      const read = connection.db
        .select({ label: probe.label })
        .from(probe)
        .where(eq(probe.id, 1))
        .get();
      expect({ row, read }).toEqual({
        row: { label: "\uFEFFÉcrits", bytes: 10 },
        read: { label: "\uFEFFÉcrits" },
      });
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
      const statement = connection.db
        .select({ id: probe.id, label: probe.label })
        .from(probe)
        .where(eq(probe.id, sql.placeholder("id")))
        .prepare();
      expect(statement.all({ id: 1 })).toEqual([{ id: 1, label: "Écrits" }]);
      expect(statement.all({ id: 2 })).toEqual([{ id: 2, label: "論文 📚" }]);
      expect(statement.all({ id: 3 })).toEqual([]);
      expect(statement.all({ id: 1 })).toEqual([{ id: 1, label: "Écrits" }]);
    });

    it("expands a JSON array parameter with json_each, as a keyed read binds its keys", () => {
      using connection = driver.open(SETUP);
      const statement = connection.db
        .select({ id: probe.id })
        .from(probe)
        .where(
          sql`${probe.id} in (select value from json_each(${sql.placeholder("keys")}))`,
        )
        .orderBy(probe.id)
        .prepare();
      expect(statement.all({ keys: JSON.stringify([2, 1, 5]) })).toEqual([
        { id: 1 },
        { id: 2 },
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
